import { useCallback, useEffect, useState } from 'react';

export interface BeforeInstallPromptUserChoice {
  outcome: 'accepted' | 'dismissed';
  platform: string;
}

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms?: string[];
  readonly userChoice?: Promise<BeforeInstallPromptUserChoice>;
  prompt: () => Promise<BeforeInstallPromptUserChoice | void>;
}

export type PwaInstallMode = 'none' | 'native-prompt' | 'ios-guide';

export interface UsePwaInstallResult {
  canInstall: boolean;
  installMode: PwaInstallMode;
  isStandalone: boolean;
  isIosDevice: boolean;
  isIosGuideOpen: boolean;
  isPrompting: boolean;
  lastOutcome: 'accepted' | 'dismissed' | null;
  triggerInstall: () => Promise<'accepted' | 'dismissed' | 'ios-guide' | 'unavailable'>;
  closeIosGuide: () => void;
}

let mountedSubscriberCount = 0;
let earlyDeferredPrompt: BeforeInstallPromptEvent | null = null;
let earlyCaptureAttached = false;

function ensureEarlyBeforeInstallCapture(): void {
  if (earlyCaptureAttached || typeof window === 'undefined') return;
  earlyCaptureAttached = true;

  window.addEventListener('beforeinstallprompt', (rawEvent: Event) => {
    if (mountedSubscriberCount === 0) {
      const promptEvent = rawEvent as BeforeInstallPromptEvent;
      if (typeof promptEvent.prompt === 'function') {
        rawEvent.preventDefault();
        earlyDeferredPrompt = promptEvent;
      }
    }
  });

  window.addEventListener('appinstalled', () => {
    earlyDeferredPrompt = null;
  });
}

ensureEarlyBeforeInstallCapture();

export function isStandaloneDisplayMode(win?: Window, nav?: Navigator): boolean {
  const targetWin = win ?? (typeof window !== 'undefined' ? window : undefined);
  const targetNav = nav ?? (typeof navigator !== 'undefined' ? navigator : undefined);

  if (targetNav && (targetNav as Navigator & { standalone?: boolean }).standalone === true) {
    return true;
  }

  if (targetWin && typeof targetWin.matchMedia === 'function') {
    try {
      const mql = targetWin.matchMedia('(display-mode: standalone)');
      if (mql && mql.matches) {
        return true;
      }
    } catch {
      // ignore synthetic matchMedia errors
    }
  }

  return false;
}

export function isIosSafariCandidate(nav?: Navigator): boolean {
  const targetNav = nav ?? (typeof navigator !== 'undefined' ? navigator : undefined);
  if (!targetNav) return false;

  const ua = targetNav.userAgent ?? '';
  if (/iPhone|iPad|iPod/i.test(ua)) {
    return true;
  }

  // iPadOS 13+ desktop-class Safari reports Macintosh with multi-touch points
  if (/Macintosh/i.test(ua) && (targetNav.maxTouchPoints ?? 0) > 1) {
    return true;
  }

  return false;
}

export function usePwaInstall(): UsePwaInstallResult {
  const [isStandalone, setIsStandalone] = useState<boolean>(() => isStandaloneDisplayMode());
  const [isInstalled, setIsInstalled] = useState<boolean>(false);
  const [isIosDevice] = useState<boolean>(() => isIosSafariCandidate());
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isIosGuideOpen, setIsIosGuideOpen] = useState<boolean>(false);
  const [isPrompting, setIsPrompting] = useState<boolean>(false);
  const [lastOutcome, setLastOutcome] = useState<'accepted' | 'dismissed' | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    ensureEarlyBeforeInstallCapture();
    mountedSubscriberCount += 1;

    setIsStandalone(isStandaloneDisplayMode());

    if (earlyDeferredPrompt) {
      setDeferredPrompt(earlyDeferredPrompt);
      earlyDeferredPrompt = null;
    }

    const handleBeforeInstallPrompt = (rawEvent: Event) => {
      rawEvent.preventDefault();
      const promptEvent = rawEvent as BeforeInstallPromptEvent;
      if (typeof promptEvent.prompt === 'function') {
        setDeferredPrompt(promptEvent);
      }
    };

    const handleAppInstalled = () => {
      earlyDeferredPrompt = null;
      setIsInstalled(true);
      setDeferredPrompt(null);
      setIsIosGuideOpen(false);
      setLastOutcome('accepted');
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);

    let mql: MediaQueryList | null = null;
    const handleDisplayModeChange = (ev: MediaQueryListEvent | MediaQueryList) => {
      const nextStandalone = Boolean(ev.matches) || isStandaloneDisplayMode();
      setIsStandalone(nextStandalone);
      if (nextStandalone) {
        setIsIosGuideOpen(false);
      }
    };

    if (typeof window.matchMedia === 'function') {
      try {
        mql = window.matchMedia('(display-mode: standalone)');
        if (mql) {
          if (typeof mql.addEventListener === 'function') {
            mql.addEventListener('change', handleDisplayModeChange);
          } else if (typeof mql.addListener === 'function') {
            mql.addListener(handleDisplayModeChange);
          }
        }
      } catch {
        // ignore matchMedia subscription failures
      }
    }

    return () => {
      mountedSubscriberCount = Math.max(0, mountedSubscriberCount - 1);
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
      if (mql) {
        if (typeof mql.removeEventListener === 'function') {
          mql.removeEventListener('change', handleDisplayModeChange);
        } else if (typeof mql.removeListener === 'function') {
          mql.removeListener(handleDisplayModeChange);
        }
      }
    };
  }, []);

  const activeStandalone = isStandalone || isInstalled;

  let installMode: PwaInstallMode = 'none';
  if (!activeStandalone) {
    if (deferredPrompt) {
      installMode = 'native-prompt';
    } else if (isIosDevice) {
      installMode = 'ios-guide';
    }
  }

  const canInstall = installMode !== 'none';

  const closeIosGuide = useCallback(() => {
    setIsIosGuideOpen(false);
  }, []);

  const triggerInstall = useCallback(async (): Promise<
    'accepted' | 'dismissed' | 'ios-guide' | 'unavailable'
  > => {
    if (activeStandalone) {
      return 'unavailable';
    }

    if (deferredPrompt) {
      setIsPrompting(true);
      try {
        const directResult = await deferredPrompt.prompt();
        const choice = deferredPrompt.userChoice
          ? await deferredPrompt.userChoice
          : (directResult ?? undefined);

        const outcome = choice?.outcome === 'dismissed' ? 'dismissed' : 'accepted';
        setLastOutcome(outcome);
        setDeferredPrompt(null);
        if (outcome === 'accepted') {
          setIsInstalled(true);
        }
        return outcome;
      } catch {
        setDeferredPrompt(null);
        return 'dismissed';
      } finally {
        setIsPrompting(false);
      }
    }

    if (isIosDevice) {
      setIsIosGuideOpen((prev) => !prev);
      return 'ios-guide';
    }

    return 'unavailable';
  }, [activeStandalone, deferredPrompt, isIosDevice]);

  return {
    canInstall,
    installMode,
    isStandalone: activeStandalone,
    isIosDevice,
    isIosGuideOpen: !activeStandalone && isIosGuideOpen,
    isPrompting,
    lastOutcome,
    triggerInstall,
    closeIosGuide,
  };
}
