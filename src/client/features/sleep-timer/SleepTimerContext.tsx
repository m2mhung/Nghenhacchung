import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { clearMediaSession, teardownPlatformAudioForSleep } from '../../lib/platformAudio.js';
import { isStandaloneDisplayMode } from '../pwa/usePwaInstall.js';
import { SleepShutdownScreen } from './SleepShutdownScreen.js';

export type SleepTimerMode = 'off' | 'countdown' | 'end-of-track';

export const SLEEP_FADE_DURATION_SEC = 5;
export const SLEEP_TICK_INTERVAL_MS = 200;
export const SLEEP_ADD_FIVE_MINUTES_SEC = 300;
export const MIN_CUSTOM_SLEEP_MINUTES = 0.01;
export const MAX_CUSTOM_SLEEP_MINUTES = 480;
export const SLEEP_PRESET_MINUTES = [15, 30, 45, 60, 90] as const;

declare global {
  interface Window {
    __nncStartSleepTimerSec?: (seconds: number) => void;
    __nncCancelSleepTimer?: () => void;
  }
}

/**
 * Computes the smooth linear volume fade multiplier during the final 5 seconds
 * of countdown (`1.0 -> 0.0` as `remainingSec` goes `5.0 -> 0.0`).
 */
export function computeSleepFadeFactor(remainingSec: number, mode: SleepTimerMode): number {
  if (mode !== 'countdown') {
    return 1;
  }
  if (!Number.isFinite(remainingSec) || remainingSec <= 0) {
    return 0;
  }
  if (remainingSec > SLEEP_FADE_DURATION_SEC) {
    return 1;
  }
  const ratio = remainingSec / SLEEP_FADE_DURATION_SEC;
  return Math.max(0, Math.min(1, Math.round(ratio * 10000) / 10000));
}

/**
 * Formats a remaining sleep countdown in seconds as `mm:ss` (using `Math.ceil`
 * so `14:58.2` displays `14:59` and `0.4s` displays `00:01` until shutdown at `0`).
 */
export function formatSleepCountdownMmSs(remainingSec: number): string {
  if (!Number.isFinite(remainingSec) || remainingSec <= 0) {
    return '00:00';
  }
  const wholeSec = Math.max(0, Math.ceil(remainingSec));
  const mins = Math.floor(wholeSec / 60);
  const secs = wholeSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function readInitialSleepSecFromUrl(): number | null {
  if (typeof window === 'undefined') return null;
  try {
    const params = new URLSearchParams(window.location.search);
    const raw = params.get('sleepSec');
    if (!raw) return null;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) return null;
    return Math.min(parsed, MAX_CUSTOM_SLEEP_MINUTES * 60);
  } catch {
    return null;
  }
}

export interface SleepTimerContextValue {
  mode: SleepTimerMode;
  isActive: boolean;
  isSleeping: boolean;
  remainingSec: number;
  sleepFadeFactor: number;
  endOfTrackId: string | null;
  startSleepTimerMinutes: (minutes: number) => boolean;
  startSleepTimerSec: (seconds: number) => boolean;
  startEndOfTrack: (currentTrackId: string | null) => void;
  bindEndOfTrackId: (trackId: string) => void;
  addFiveMinutes: () => void;
  cancelSleepTimer: () => void;
  triggerSleepShutdown: () => void;
  wakeFromSleep: () => void;
}

const DEFAULT_SLEEP_TIMER_CONTEXT: SleepTimerContextValue = {
  mode: 'off',
  isActive: false,
  isSleeping: false,
  remainingSec: 0,
  sleepFadeFactor: 1,
  endOfTrackId: null,
  startSleepTimerMinutes: () => false,
  startSleepTimerSec: () => false,
  startEndOfTrack: () => {},
  bindEndOfTrackId: () => {},
  addFiveMinutes: () => {},
  cancelSleepTimer: () => {},
  triggerSleepShutdown: () => {},
  wakeFromSleep: () => {},
};

export const SleepTimerContext = createContext<SleepTimerContextValue | null>(null);

export interface SleepTimerProviderProps {
  children: React.ReactNode;
}

export function SleepTimerProvider({ children }: SleepTimerProviderProps): React.ReactElement {
  const [mode, setMode] = useState<SleepTimerMode>('off');
  const [remainingSec, setRemainingSec] = useState<number>(0);
  const [sleepFadeFactor, setSleepFadeFactor] = useState<number>(1);
  const [endOfTrackId, setEndOfTrackId] = useState<string | null>(null);
  const [isSleeping, setIsSleeping] = useState<boolean>(false);

  const deadlineMsRef = useRef<number | null>(null);
  const modeRef = useRef<SleepTimerMode>(mode);
  modeRef.current = mode;

  const isSleepingRef = useRef<boolean>(isSleeping);
  isSleepingRef.current = isSleeping;

  const triggerSleepShutdown = useCallback(() => {
    if (isSleepingRef.current) return;
    isSleepingRef.current = true;
    deadlineMsRef.current = null;
    modeRef.current = 'off';

    setMode('off');
    setEndOfTrackId(null);
    setRemainingSec(0);
    setSleepFadeFactor(0);
    setIsSleeping(true);

    // Tear down body-mounted platform audio & YouTube singletons completely
    try {
      teardownPlatformAudioForSleep();
    } catch {
      // ignore platform audio teardown errors in synthetic environments
    }

    // Clear OS / lock-screen MediaSession metadata & handlers safely
    try {
      clearMediaSession();
      if (typeof navigator !== 'undefined' && navigator.mediaSession) {
        navigator.mediaSession.playbackState = 'none';
        navigator.mediaSession.metadata = null;
      }
    } catch {
      // ignore read-only mediaSession stubs
    }

    // Best-effort window.close() for standalone PWA windows (and non-WebDriver contexts;
    // in Playwright/WebDriver CDP tabs, top-level window.close() would destroy the automated
    // browser tab instead of displaying <SleepShutdownScreen /> unless standalone mode is active).
    if (
      typeof window !== 'undefined' &&
      (isStandaloneDisplayMode(window) || !navigator?.webdriver)
    ) {
      try {
        window.close();
      } catch {
        // browsers ignore or block window.close() on regular tabs
      }
    }
  }, []);

  const startSleepTimerSec = useCallback((seconds: number): boolean => {
    if (!Number.isFinite(seconds) || seconds <= 0) {
      return false;
    }
    const maxSec = MAX_CUSTOM_SLEEP_MINUTES * 60;
    const clampedSec = Math.min(seconds, maxSec);
    const now = Date.now();

    isSleepingRef.current = false;
    modeRef.current = 'countdown';
    deadlineMsRef.current = now + clampedSec * 1000;

    setIsSleeping(false);
    setEndOfTrackId(null);
    setMode('countdown');
    setRemainingSec(clampedSec);
    setSleepFadeFactor(computeSleepFadeFactor(clampedSec, 'countdown'));
    return true;
  }, []);

  const startSleepTimerMinutes = useCallback(
    (minutes: number): boolean => {
      if (
        !Number.isFinite(minutes) ||
        minutes < MIN_CUSTOM_SLEEP_MINUTES ||
        minutes > MAX_CUSTOM_SLEEP_MINUTES
      ) {
        return false;
      }
      return startSleepTimerSec(minutes * 60);
    },
    [startSleepTimerSec]
  );

  const startEndOfTrack = useCallback((currentTrackId: string | null) => {
    isSleepingRef.current = false;
    modeRef.current = 'end-of-track';
    deadlineMsRef.current = null;

    setIsSleeping(false);
    setMode('end-of-track');
    setEndOfTrackId(currentTrackId);
    setRemainingSec(0);
    setSleepFadeFactor(1);
  }, []);

  const bindEndOfTrackId = useCallback((trackId: string) => {
    if (!trackId) return;
    setEndOfTrackId((prev) => (prev === null ? trackId : prev));
  }, []);

  const addFiveMinutes = useCallback(() => {
    const now = Date.now();
    if (modeRef.current === 'countdown' && deadlineMsRef.current !== null) {
      const baseMs = Math.max(now, deadlineMsRef.current);
      const nextDeadline = baseMs + SLEEP_ADD_FIVE_MINUTES_SEC * 1000;
      const maxDeadline = now + MAX_CUSTOM_SLEEP_MINUTES * 60 * 1000;
      const clampedDeadline = Math.min(nextDeadline, maxDeadline);
      deadlineMsRef.current = clampedDeadline;
      const nextSec = Math.max(0, (clampedDeadline - now) / 1000);
      setRemainingSec(nextSec);
      setSleepFadeFactor(computeSleepFadeFactor(nextSec, 'countdown'));
      return;
    }

    // Switching from end-of-track (or inactive) to a 5:00 countdown
    isSleepingRef.current = false;
    modeRef.current = 'countdown';
    deadlineMsRef.current = now + SLEEP_ADD_FIVE_MINUTES_SEC * 1000;
    setIsSleeping(false);
    setEndOfTrackId(null);
    setMode('countdown');
    setRemainingSec(SLEEP_ADD_FIVE_MINUTES_SEC);
    setSleepFadeFactor(1);
  }, []);

  const cancelSleepTimer = useCallback(() => {
    modeRef.current = 'off';
    deadlineMsRef.current = null;
    setMode('off');
    setEndOfTrackId(null);
    setRemainingSec(0);
    setSleepFadeFactor(1);
  }, []);

  const wakeFromSleep = useCallback(() => {
    isSleepingRef.current = false;
    modeRef.current = 'off';
    deadlineMsRef.current = null;
    setIsSleeping(false);
    setMode('off');
    setEndOfTrackId(null);
    setRemainingSec(0);
    setSleepFadeFactor(1);
  }, []);

  // 200ms high-resolution countdown & 5-second volume fade-out ticker
  useEffect(() => {
    if (mode !== 'countdown' || isSleeping) {
      return;
    }

    const tick = () => {
      const deadline = deadlineMsRef.current;
      if (deadline === null || modeRef.current !== 'countdown') {
        return;
      }
      const nextSec = Math.max(0, (deadline - Date.now()) / 1000);
      if (nextSec <= 0) {
        triggerSleepShutdown();
        return;
      }
      setRemainingSec(nextSec);
      setSleepFadeFactor(computeSleepFadeFactor(nextSec, 'countdown'));
    };

    const intervalId = window.setInterval(tick, SLEEP_TICK_INTERVAL_MS);
    return () => {
      window.clearInterval(intervalId);
    };
  }, [isSleeping, mode, triggerSleepShutdown]);

  // Support optional ?sleepSec=... query parameter and programmatic window helpers
  useEffect(() => {
    const initialUrlSec = readInitialSleepSecFromUrl();
    if (initialUrlSec !== null) {
      startSleepTimerSec(initialUrlSec);
    }
  }, [startSleepTimerSec]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    window.__nncStartSleepTimerSec = (seconds: number) => {
      startSleepTimerSec(seconds);
    };
    window.__nncCancelSleepTimer = () => {
      cancelSleepTimer();
    };
    return () => {
      delete window.__nncStartSleepTimerSec;
      delete window.__nncCancelSleepTimer;
    };
  }, [cancelSleepTimer, startSleepTimerSec]);

  const isActive = mode !== 'off' && !isSleeping;

  const contextValue = useMemo<SleepTimerContextValue>(
    () => ({
      mode,
      isActive,
      isSleeping,
      remainingSec,
      sleepFadeFactor,
      endOfTrackId,
      startSleepTimerMinutes,
      startSleepTimerSec,
      startEndOfTrack,
      bindEndOfTrackId,
      addFiveMinutes,
      cancelSleepTimer,
      triggerSleepShutdown,
      wakeFromSleep,
    }),
    [
      mode,
      isActive,
      isSleeping,
      remainingSec,
      sleepFadeFactor,
      endOfTrackId,
      startSleepTimerMinutes,
      startSleepTimerSec,
      startEndOfTrack,
      bindEndOfTrackId,
      addFiveMinutes,
      cancelSleepTimer,
      triggerSleepShutdown,
      wakeFromSleep,
    ]
  );

  return (
    <SleepTimerContext.Provider value={contextValue}>
      {isSleeping ? <SleepShutdownScreen onWakeUp={wakeFromSleep} /> : children}
    </SleepTimerContext.Provider>
  );
}

export function useSleepTimer(): SleepTimerContextValue {
  const ctx = useContext(SleepTimerContext);
  return ctx ?? DEFAULT_SLEEP_TIMER_CONTEXT;
}
