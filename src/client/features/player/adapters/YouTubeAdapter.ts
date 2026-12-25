import { t } from '../../../i18n/index.js';
import { monitorDirectAudio } from './Html5AudioAdapter.js';
import {
  acquireSharedUnlockedAudio,
  applyInlineAudioAttributes,
  detectPlatformCapabilities,
  isStandaloneDisplayMode,
  registerPlatformSleepCleanup,
  registerSyncGestureUnlock,
  releaseSharedUnlockedAudio,
  shouldPreferDirectAudioStream,
} from '../../../lib/platformAudio.js';
import type { TrackItem } from '../../../../shared/types.js';
import {
  clamp01,
  DEFAULT_USER_VOLUME,
  extractYouTubeVideoIdClient,
  isAutoplayBlockedError,
} from '../syncMath.js';
import type {
  PlayerAdapter,
  PlayerAdapterCallbacks,
  YouTubeGlobalNamespace,
  YouTubePlayerInstance,
} from './types.js';

const YOUTUBE_IFRAME_API_URL = 'https://www.youtube.com/iframe_api';
export const YOUTUBE_SINGLETON_HOST_ID = 'nnc-yt-singleton-host';
export const DEFAULT_DIRECT_AUDIO_TIMEOUT_MS = 3000;
export const DEFAULT_IOS_WATCHDOG_MS = 650;
/** How long the room may say "playing" while the embedded player is not, before we ask for a tap. */
export const STALL_BLOCKED_AFTER_MS = 3000;
/** Buffering is given longer before it counts as blocked (slow mobile networks). */
export const STALL_BUFFERING_GRACE_MS = 10000;
const STALL_POLL_MS = 1000;

export interface YouTubeAdapterOptions {
  audioStallTimeoutMs?: number;
  preferDirectAudio?: boolean;
  directAudioTimeoutMs?: number;
  watchdogTimeoutMs?: number;
  persistentSingleton?: boolean;
  startPaused?: boolean;
  waitForMediaMetadata?: boolean;
}

let youtubeApiPromise: Promise<YouTubeGlobalNamespace> | null = null;

// Persistent singleton YT.Player state (never destroyed / never reparented in production)
let singletonHostEl: HTMLDivElement | null = null;
let singletonSlotEl: HTMLDivElement | null = null;
let singletonPlayer: YouTubePlayerInstance | null = null;
let singletonReady = false;
let singletonInitPromise: Promise<YouTubePlayerInstance | null> | null = null;
let singletonLoadedVideoId: string | null = null;
let singletonGesturePrimed = false;
let activeSingletonOwner: YouTubeAdapter | null = null;

function isJsdomEnv(): boolean {
  if (typeof window === 'undefined') return false;
  if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent ?? '')) {
    return true;
  }
  if (typeof process !== 'undefined' && Boolean(process.env?.VITEST)) {
    return true;
  }
  return false;
}

function isJsdomUserAgent(): boolean {
  return typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent ?? '');
}

function safeReloadMediaElement(el: HTMLMediaElement): void {
  if (typeof el.load !== 'function') return;
  if (
    typeof process !== 'undefined' &&
    Boolean(process.env?.VITEST) &&
    !('mock' in el.load)
  ) {
    return;
  }
  try {
    el.load();
  } catch {
    // ignore synthetic mock errors
  }
}

function nudgeElementHardwareVolume(el: HTMLMediaElement, targetVol: number): void {
  if (targetVol <= 0) {
    el.volume = 0;
    el.muted = true;
    return;
  }
  el.muted = false;
  el.volume =
    targetVol > 0.01
      ? Math.round((targetVol - 0.01) * 1000) / 1000
      : Math.min(1, Math.round((targetVol + 0.01) * 1000) / 1000);
  el.volume = targetVol;
}

function shouldUseSingletonByDefault(): boolean {
  if (!isJsdomEnv()) {
    return true;
  }
  const caps = detectPlatformCapabilities();
  return caps.isMobile || isStandaloneDisplayMode();
}

function shouldPreferDirectAudioByDefault(): boolean {
  return shouldPreferDirectAudioStream();
}

function createAutoplayBlockedDomException(): Error {
  if (typeof DOMException === 'function') {
    return new DOMException('YouTube iOS autoplay blocked', 'NotAllowedError');
  }
  const fallbackErr = new Error('YouTube iOS autoplay blocked');
  fallbackErr.name = 'NotAllowedError';
  return fallbackErr;
}

function setSingletonHostClipPath(host: HTMLElement, value: string): void {
  host.style.clipPath = value;
  host.style.setProperty('clip-path', value);
  host.style.setProperty('-webkit-clip-path', value);
  (host.style as CSSStyleDeclaration & { webkitClipPath?: string }).webkitClipPath = value;
}

function applyHiddenSingletonHostStyles(host: HTMLElement): void {
  host.style.position = 'fixed';
  host.style.width = '1px';
  host.style.height = '1px';
  host.style.opacity = '0.001';
  host.style.pointerEvents = 'none';
  host.style.left = '-9999px';
  host.style.top = '0px';
  host.style.overflow = 'hidden';
  host.style.zIndex = '-1';
  setSingletonHostClipPath(host, 'none');
}

function isElementVisiblyRendered(el: HTMLElement): boolean {
  if (!el.isConnected || el.hidden) return false;
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    try {
      const style = window.getComputedStyle(el);
      if (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        Number(style.opacity) === 0
      ) {
        return false;
      }
    } catch {
      // ignore style inspection errors
    }
  }
  return true;
}

function measureStickyHeaderBottom(): number {
  if (typeof document === 'undefined') return 0;
  const stickyHeader = document.querySelector<HTMLElement>('header.sticky');
  if (!stickyHeader || !isElementVisiblyRendered(stickyHeader)) {
    return 0;
  }
  const headerRect = stickyHeader.getBoundingClientRect();
  const headerTop = Number.isFinite(headerRect.top) ? headerRect.top : 0;
  const headerHeight = Number.isFinite(headerRect.height) ? headerRect.height : 0;
  const headerBottom = Number.isFinite(headerRect.bottom)
    ? headerRect.bottom
    : headerTop + headerHeight;
  if (headerHeight > 0 && headerTop <= 4) {
    return Math.max(0, headerBottom);
  }
  return 0;
}

function hasOpenBlockingDialog(
  stageLeft: number,
  stageTop: number,
  stageRight: number,
  stageBottom: number
): boolean {
  if (typeof document === 'undefined') return false;

  const modalDialogs = document.querySelectorAll<HTMLElement>(
    '[role="dialog"][aria-modal="true"]'
  );
  for (const modal of modalDialogs) {
    if (isElementVisiblyRendered(modal)) {
      return true;
    }
  }

  const nonModalDialogs = document.querySelectorAll<HTMLElement>(
    '[role="dialog"]:not([aria-modal="true"])'
  );
  for (const dialog of nonModalDialogs) {
    if (!isElementVisiblyRendered(dialog)) continue;
    const dRect = dialog.getBoundingClientRect();
    if (dRect.width <= 0 || dRect.height <= 0) continue;
    const dLeft = Number.isFinite(dRect.left) ? dRect.left : 0;
    const dTop = Number.isFinite(dRect.top) ? dRect.top : 0;
    const dRight = Number.isFinite(dRect.right) ? dRect.right : dLeft + dRect.width;
    const dBottom = Number.isFinite(dRect.bottom) ? dRect.bottom : dTop + dRect.height;
    if (
      dBottom > stageTop + 2 &&
      dTop < stageBottom - 2 &&
      dRight > stageLeft + 2 &&
      dLeft < stageRight - 2
    ) {
      return true;
    }
  }

  return false;
}

function applyIframeInlineAllowAttributes(root: ParentNode | null | undefined): void {
  if (!root) return;
  const iframeEl = root.querySelector('iframe');
  if (iframeEl) {
    iframeEl.setAttribute('playsinline', '1');
    iframeEl.setAttribute('webkit-playsinline', 'true');
    iframeEl.setAttribute('allow', 'autoplay; encrypted-media; picture-in-picture');
  }
}

/** Another place on the page for the video, such as the TV in the living room. */
let videoPlaceEl: HTMLElement | null = null;
let realignVideo: (() => void) | null = null;

/** Lays the video over `place` while that is on screen, else over the player's own stage. */
export function setYouTubeVideoPlace(place: HTMLElement | null): void {
  videoPlaceEl = place;
  realignVideo?.();
}

/** Call after a change of layout that neither resizes nor scrolls the page. */
export function alignYouTubeVideo(): void {
  realignVideo?.();
}

function hasRoomForVideo(el: HTMLElement): boolean {
  const { width, height } = el.getBoundingClientRect();
  return width >= 8 && height >= 8 && isElementVisiblyRendered(el);
}

export function getYouTubeSingletonHostElement(): HTMLDivElement | null {
  return singletonHostEl;
}

function ensureSingletonHostMounted(): { host: HTMLDivElement; slot: HTMLDivElement } | null {
  if (typeof document === 'undefined' || !document.body) {
    return null;
  }

  let host = singletonHostEl;
  if (!host || !host.isConnected) {
    const existing = document.getElementById(YOUTUBE_SINGLETON_HOST_ID) as HTMLDivElement | null;
    if (existing) {
      host = existing;
    } else {
      host = document.createElement('div');
      host.id = YOUTUBE_SINGLETON_HOST_ID;
      applyHiddenSingletonHostStyles(host);
      document.body.appendChild(host);
    }
    singletonHostEl = host;
  }

  let slot = singletonSlotEl;
  if (!slot || !host.contains(slot)) {
    slot = host.querySelector<HTMLDivElement>('[data-nnc-yt-singleton-slot="true"]');
    if (!slot) {
      slot = document.createElement('div');
      slot.setAttribute('data-nnc-yt-singleton-slot', 'true');
      slot.style.width = '100%';
      slot.style.height = '100%';
      host.appendChild(slot);
    }
    singletonSlotEl = slot;
  }

  return { host, slot };
}

export function resetYouTubeLoaderForTests(): void {
  youtubeApiPromise = null;
  activeSingletonOwner = null;
  singletonInitPromise = null;
  singletonReady = false;
  singletonLoadedVideoId = null;
  singletonGesturePrimed = false;

  if (singletonPlayer) {
    try {
      singletonPlayer.destroy();
    } catch {
      // ignore mock destroy errors
    }
    singletonPlayer = null;
  }

  if (singletonHostEl) {
    try {
      singletonHostEl.remove();
    } catch {
      // ignore DOM removal errors
    }
    singletonHostEl = null;
  }
  singletonSlotEl = null;

  if (typeof document !== 'undefined') {
    document.getElementById(YOUTUBE_SINGLETON_HOST_ID)?.remove();
  }
}

export function loadYouTubeIframeApi(): Promise<YouTubeGlobalNamespace> {
  if (typeof window !== 'undefined' && window.YT?.Player) {
    return Promise.resolve(window.YT);
  }
  if (youtubeApiPromise) {
    return youtubeApiPromise;
  }

  youtubeApiPromise = new Promise<YouTubeGlobalNamespace>((resolve, reject) => {
    if (typeof document === 'undefined' || typeof window === 'undefined') {
      youtubeApiPromise = null;
      reject(new Error('Không có môi trường trình duyệt để tải YouTube API.'));
      return;
    }

    let settled = false;
    const finishResolve = (yt: YouTubeGlobalNamespace) => {
      if (settled) return;
      settled = true;
      window.clearInterval(pollTimer);
      window.clearTimeout(timeoutTimer);
      resolve(yt);
    };

    const finishReject = (err: Error) => {
      if (settled) return;
      settled = true;
      youtubeApiPromise = null;
      window.clearInterval(pollTimer);
      window.clearTimeout(timeoutTimer);
      reject(err);
    };

    const previousReady = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      previousReady?.();
      if (window.YT?.Player) {
        finishResolve(window.YT);
      }
    };

    const pollTimer = window.setInterval(() => {
      if (window.YT?.Player) {
        finishResolve(window.YT);
      }
    }, 100);

    const timeoutTimer = window.setTimeout(() => {
      if (window.YT?.Player) {
        finishResolve(window.YT);
      } else {
        finishReject(new Error('Quá thời gian tải trình phát YouTube.'));
      }
    }, 12000);

    const existingScript = document.querySelector<HTMLScriptElement>(
      `script[src="${YOUTUBE_IFRAME_API_URL}"]`
    );
    if (!existingScript) {
      const script = document.createElement('script');
      script.src = YOUTUBE_IFRAME_API_URL;
      script.async = true;
      script.dataset.nncYoutubeApi = 'true';
      script.onerror = () => {
        finishReject(new Error('Không thể kết nối tới YouTube IFrame API.'));
      };
      document.head.appendChild(script);
    }
  });

  return youtubeApiPromise;
}

async function ensureSingletonYouTubePlayer(
  initialVideoId?: string,
  initialStartSec = 0
): Promise<{ player: YouTubePlayerInstance | null; createdWithVideoId: string | null }> {
  if (singletonPlayer && singletonReady) {
    return { player: singletonPlayer, createdWithVideoId: null };
  }

  if (singletonInitPromise) {
    const existing = await singletonInitPromise;
    return { player: existing, createdWithVideoId: null };
  }

  const createdWithVideoId = initialVideoId ?? null;

  singletonInitPromise = (async (): Promise<YouTubePlayerInstance | null> => {
    const mounted = ensureSingletonHostMounted();
    if (!mounted) {
      singletonInitPromise = null;
      return null;
    }

    let yt: YouTubeGlobalNamespace;
    try {
      yt = await loadYouTubeIframeApi();
    } catch (err) {
      singletonInitPromise = null;
      throw err;
    }

    // Re-check in case resetYouTubeLoaderForTests ran across await
    const currentMounted = ensureSingletonHostMounted();
    if (!currentMounted) {
      singletonInitPromise = null;
      return null;
    }

    return new Promise<YouTubePlayerInstance | null>((resolve) => {
      let settled = false;
      const done = (instance: YouTubePlayerInstance | null) => {
        if (settled) return;
        settled = true;
        resolve(instance);
      };

      const readyFallbackTimer = window.setTimeout(() => {
        singletonInitPromise = null;
        done(singletonPlayer);
      }, 4000);

      try {
        const playerVars: Record<string, string | number> = {
          playsinline: 1,
          autoplay: 1,
          controls: 0,
          rel: 0,
          modestbranding: 1,
          enablejsapi: 1,
          origin: window.location.origin,
        };
        if (initialStartSec > 0) {
          playerVars.start = Math.floor(initialStartSec);
        }

        let created: YouTubePlayerInstance | null = null;
        created = new yt.Player(currentMounted.slot, {
          width: '100%',
          height: '100%',
          ...(initialVideoId ? { videoId: initialVideoId } : {}),
          playerVars,
          events: {
            onReady: (event) => {
              window.clearTimeout(readyFallbackTimer);
              const targetInstance =
                (event?.target as YouTubePlayerInstance | undefined) ?? created ?? singletonPlayer;
              if (targetInstance) {
                singletonPlayer = targetInstance;
              }
              singletonReady = true;
              singletonLoadedVideoId = initialVideoId ?? singletonLoadedVideoId;
              applyIframeInlineAllowAttributes(currentMounted.host);
              activeSingletonOwner?.notifySingletonReady();
              done(singletonPlayer);
            },
            onStateChange: (event) => {
              activeSingletonOwner?.notifySingletonStateChange(event.data);
            },
            onError: () => {
              window.clearTimeout(readyFallbackTimer);
              activeSingletonOwner?.notifySingletonError();
              done(singletonPlayer);
            },
          },
        });

        if (!singletonPlayer) {
          singletonPlayer = created;
        }
        applyIframeInlineAllowAttributes(currentMounted.host);
      } catch {
        window.clearTimeout(readyFallbackTimer);
        singletonInitPromise = null;
        activeSingletonOwner?.notifySingletonConstructError();
        done(null);
      }
    });
  })();

  const player = await singletonInitPromise;
  return { player, createdWithVideoId };
}

/**
 * Eagerly preloads `https://www.youtube.com/iframe_api` and initializes the persistent
 * `#nnc-yt-singleton-host` `YT.Player` so user tap gestures can synchronously bless it.
 */
export async function prewarmYouTubeSingleton(): Promise<YouTubePlayerInstance | null> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return null;
  }
  try {
    const { player } = await ensureSingletonYouTubePlayer();
    return player;
  } catch {
    return null;
  }
}

function syncBlessYouTubeSingleton(): void {
  if (typeof window === 'undefined') return;

  if (singletonPlayer && singletonReady) {
    const desiredVol = activeSingletonOwner?.getDesiredVolume() ?? DEFAULT_USER_VOLUME;
    const pct = Math.round(clamp01(desiredVol, DEFAULT_USER_VOLUME) * 100);

    try {
      singletonPlayer.unMute?.();
      singletonPlayer.setVolume?.(pct);
      if (pct === 0) {
        singletonPlayer.mute?.();
      }
    } catch {
      // ignore transient postMessage errors
    }

    if (
      activeSingletonOwner &&
      !activeSingletonOwner.isDestroyed() &&
      activeSingletonOwner.wantsPlayNow() &&
      activeSingletonOwner.getActiveLayer() === 'iframe'
    ) {
      try {
        singletonPlayer.playVideo();
        singletonGesturePrimed = true;
      } catch {
        // ignore
      }
      return;
    }

    if (!singletonGesturePrimed) {
      try {
        singletonPlayer.playVideo();
        singletonPlayer.pauseVideo();
        singletonGesturePrimed = true;
      } catch {
        // ignore
      }
    }
    return;
  }

  // Kick off background singleton prewarm on first user gesture if not yet initialized
  if (!isJsdomEnv() && !singletonInitPromise) {
    const nav = typeof navigator !== 'undefined' ? (navigator as Navigator & { webdriver?: boolean }) : undefined;
    if (!nav?.webdriver || window.YT?.Player) {
      void prewarmYouTubeSingleton();
    }
  }
}

function teardownYouTubeSingletonForSleep(): void {
  activeSingletonOwner = null;
  singletonGesturePrimed = false;

  if (singletonPlayer) {
    try {
      singletonPlayer.pauseVideo?.();
    } catch {
      // ignore postMessage / mock errors during sleep teardown
    }
  }

  if (singletonHostEl) {
    applyHiddenSingletonHostStyles(singletonHostEl);
  } else if (typeof document !== 'undefined') {
    const existingHost = document.getElementById(YOUTUBE_SINGLETON_HOST_ID);
    if (existingHost) {
      applyHiddenSingletonHostStyles(existingHost);
    }
  }
}

// Register persistent synchronous unlock callback so tapping "Tạo phòng", "Vào phòng", or
// "🔊 Bật âm thanh & đồng bộ ngay" synchronously blesses the singleton YT.Player in 0 awaits!
registerSyncGestureUnlock(syncBlessYouTubeSingleton, { persistent: true });
registerPlatformSleepCleanup(teardownYouTubeSingletonForSleep, { persistent: true });

if (typeof window !== 'undefined' && typeof document !== 'undefined' && !isJsdomEnv()) {
  const nav = typeof navigator !== 'undefined' ? (navigator as Navigator & { webdriver?: boolean }) : undefined;
  const forcePrewarm = (window as Window & { __nncForcePrewarmYouTube?: boolean }).__nncForcePrewarmYouTube;
  if (!nav?.webdriver || forcePrewarm || window.YT?.Player) {
    if (document.readyState === 'loading') {
      document.addEventListener(
        'DOMContentLoaded',
        () => {
          void prewarmYouTubeSingleton();
        },
        { once: true }
      );
    } else {
      queueMicrotask(() => {
        void prewarmYouTubeSingleton();
      });
    }
  }
}

interface PendingWatchdog {
  timerId: number;
  settleResolve: () => void;
  settleReject: (err: Error) => void;
}

export class YouTubeAdapter implements PlayerAdapter {
  public readonly kind = 'youtube' as const;

  private readonly container: HTMLElement | null;
  private readonly callbacks: PlayerAdapterCallbacks;
  private readonly options: YouTubeAdapterOptions;
  private readonly useSingleton: boolean;
  private readonly preferDirectAudio: boolean;
  private readonly audioOwnerToken = Symbol('YouTubeDirectAudioOwner');

  private activeLayer: 'none' | 'audio' | 'iframe' = 'none';
  private frameMarkerEl: HTMLDivElement | null = null;
  private legacyMountWrapper: HTMLDivElement | null = null;
  private player: YouTubePlayerInstance | null = null;
  private audioEl: HTMLAudioElement | null = null;
  private cleanupAudioListeners: (() => void) | null = null;
  private directAudioAbortController: AbortController | null = null;
  private cleanupAlignmentObservers: (() => void) | null = null;
  private pendingWatchdog: PendingWatchdog | null = null;
  // Persistent stall monitor: the one-shot watchdog misses blocks that happen after a
  // BUFFERING state (mobile autoplay policy pauses the iframe video a moment later).
  private stallTimerId: number | null = null;
  private stallNotPlayingMs = 0;
  private stallBufferingMs = 0;
  private stallReported = false;
  private stallRetryCount = 0;
  private hasPlayedOnceIframe = false;

  private ready = false;
  private destroyed = false;
  private wantsPlay = false;
  private loadSeq = 0;
  private pendingSeekSec: number | null = null;
  private lastKnownPositionSec = 0;
  private fallbackDurationSec = 0;
  private volume = DEFAULT_USER_VOLUME;
  private playbackRate = 1;
  private currentVideoId: string | null = null;
  private isRebindingAudioRoute = false;
  private rebindClearTimer: ReturnType<typeof setTimeout> | null = null;

  private clearAudioRebindGuard(): void {
    this.isRebindingAudioRoute = false;
    if (this.rebindClearTimer !== null) {
      clearTimeout(this.rebindClearTimer);
      this.rebindClearTimer = null;
    }
  }

  constructor(
    container: HTMLElement | null,
    callbacks: PlayerAdapterCallbacks = {},
    options: YouTubeAdapterOptions = {}
  ) {
    this.container = container;
    this.callbacks = callbacks;
    this.options = options;
    this.useSingleton =
      typeof options.persistentSingleton === 'boolean'
        ? options.persistentSingleton
        : shouldUseSingletonByDefault();
    this.preferDirectAudio =
      typeof options.preferDirectAudio === 'boolean'
        ? options.preferDirectAudio
        : shouldPreferDirectAudioByDefault();
  }

  public isDestroyed(): boolean {
    return this.destroyed;
  }

  public wantsPlayNow(): boolean {
    return this.wantsPlay;
  }

  public getDesiredVolume(): number {
    return this.volume;
  }

  public isPaused(): boolean {
    if (this.audioEl) return this.audioEl.paused;
    try {
      const state = this.player?.getPlayerState();
      return state !== 1 && state !== 3;
    } catch {
      return !this.wantsPlay;
    }
  }

  public getActiveLayer(): 'none' | 'audio' | 'iframe' {
    return this.activeLayer;
  }

  private ensureFrameMarker(): void {
    if (!this.container) return;
    if (this.frameMarkerEl && this.container.contains(this.frameMarkerEl)) {
      this.updateFrameMarkerVisual();
      return;
    }
    this.removeFrameMarker();
    const marker = document.createElement('div');
    marker.className = 'h-full w-full';
    marker.setAttribute('data-testid', 'youtube-player-frame');
    this.container.appendChild(marker);
    this.frameMarkerEl = marker;
    this.updateFrameMarkerVisual();
  }

  private updateFrameMarkerVisual(): void {
    if (!this.frameMarkerEl) return;
    const targetMode = this.activeLayer === 'audio' ? 'audio' : 'iframe';
    if (this.frameMarkerEl.dataset.nncLayerMode === targetMode) {
      return;
    }
    this.frameMarkerEl.dataset.nncLayerMode = targetMode;
    if (targetMode === 'audio') {
      this.frameMarkerEl.innerHTML =
        '<div style="display:flex;height:100%;width:100%;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:16px;text-align:center;background:radial-gradient(circle at 50% 35%, rgba(99,102,241,0.26), rgba(15,23,42,0.96) 72%);color:#e2e8f0;">' +
        '<div style="display:inline-flex;align-items:center;gap:6px;border-radius:9999px;border:1px solid rgba(129,140,248,0.35);background:rgba(79,70,229,0.18);padding:4px 12px;font-size:11px;font-weight:600;color:#c7d2fe;">' +
        t('🔊 Đang phát phần tiếng của YouTube') +
        '</div>' +
        '<div style="font-size:12px;color:#94a3b8;max-width:280px;line-height:1.45;">' +
        t('Nhạc vẫn phát khi bạn chuyển tab hoặc khoá màn hình') +
        '</div>' +
        '</div>';
    } else {
      this.frameMarkerEl.innerHTML = '';
    }
  }

  private removeFrameMarker(): void {
    if (this.frameMarkerEl) {
      this.frameMarkerEl.remove();
      this.frameMarkerEl = null;
    }
  }

  private startStallMonitor(): void {
    if (this.stallTimerId !== null || typeof window === 'undefined') return;
    this.stallNotPlayingMs = 0;
    this.stallBufferingMs = 0;
    this.stallRetryCount = 0;
    this.stallTimerId = window.setInterval(() => this.checkStall(), STALL_POLL_MS);
  }

  private stopStallMonitor(): void {
    if (this.stallTimerId !== null) {
      window.clearInterval(this.stallTimerId);
      this.stallTimerId = null;
    }
    this.stallNotPlayingMs = 0;
    this.stallBufferingMs = 0;
  }

  private checkStall(): void {
    if (this.destroyed || !this.wantsPlay || this.activeLayer !== 'iframe' || !this.player || !this.ready) {
      this.stopStallMonitor();
      return;
    }
    const state = this.safeGetPlayerState();
    if (state === 1) {
      this.stallNotPlayingMs = 0;
      this.stallBufferingMs = 0;
      this.hasPlayedOnceIframe = true;
      this.stallRetryCount = 0;
      if (this.stallReported) {
        this.stallReported = false;
        this.callbacks.onAutoplayResumed?.();
      }
      return;
    }
    if (state === 0 || state === null) return; // ended / unknown: not a block
    if (state === 2 && this.stallRetryCount < (this.hasPlayedOnceIframe ? 3 : 1)) {
      this.stallRetryCount++;
      try {
        this.player.playVideo();
      } catch {
        // ignore: the stall report below will ask for a tap
      }
      if (this.hasPlayedOnceIframe) return;
    }
    if (state === 3) {
      this.stallBufferingMs += STALL_POLL_MS;
      if (this.stallBufferingMs < STALL_BUFFERING_GRACE_MS) return;
    } else {
      this.stallNotPlayingMs += STALL_POLL_MS;
      if (this.stallNotPlayingMs < STALL_BLOCKED_AFTER_MS) return;
    }
    if (!this.stallReported) {
      this.stallReported = true;
      this.callbacks.onAutoplayBlocked?.();
    }
  }

  private cancelWatchdog(resolvePending = true): void {
    if (!this.pendingWatchdog) return;
    const wd = this.pendingWatchdog;
    this.pendingWatchdog = null;
    window.clearTimeout(wd.timerId);
    if (resolvePending) {
      wd.settleResolve();
    }
  }

  private detachDirectAudio(): void {
    this.clearAudioRebindGuard();
    if (this.directAudioAbortController) {
      this.directAudioAbortController.abort();
      this.directAudioAbortController = null;
    }
    if (this.cleanupAudioListeners) {
      this.cleanupAudioListeners();
      this.cleanupAudioListeners = null;
    }
    releaseSharedUnlockedAudio(this.audioOwnerToken);
    this.audioEl = null;
  }

  private stopAlignmentSync(): void {
    if (this.cleanupAlignmentObservers) {
      this.cleanupAlignmentObservers();
      this.cleanupAlignmentObservers = null;
    }
  }

  private syncSingletonHostPosition(): void {
    if (!singletonHostEl) return;

    if (
      this.destroyed ||
      activeSingletonOwner !== this ||
      this.activeLayer !== 'iframe' ||
      !this.container ||
      !this.container.isConnected
    ) {
      applyHiddenSingletonHostStyles(singletonHostEl);
      return;
    }

    const place = videoPlaceEl && hasRoomForVideo(videoPlaceEl) ? videoPlaceEl : this.container;
    const rect = place.getBoundingClientRect();
    if (!hasRoomForVideo(place)) {
      applyHiddenSingletonHostStyles(singletonHostEl);
      return;
    }

    const rectLeft = Number.isFinite(rect.left) ? rect.left : 0;
    const rectTop = Number.isFinite(rect.top) ? rect.top : 0;
    const rectRight = Number.isFinite(rect.right) ? rect.right : rectLeft + rect.width;
    const rectBottom = Number.isFinite(rect.bottom) ? rect.bottom : rectTop + rect.height;

    const roundedLeft = Math.round(rectLeft);
    const roundedTop = Math.round(rectTop);
    const roundedWidth = Math.round(rect.width);
    const roundedHeight = Math.round(rect.height);

    const viewportWidth =
      typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1024;
    const viewportHeight =
      typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 768;

    const stickyBottom = measureStickyHeaderBottom();
    const rawTopOverlap = stickyBottom - rectTop;
    const topClipPx =
      rawTopOverlap > 0.05 ? Math.max(0, Math.ceil(stickyBottom - roundedTop)) : 0;

    singletonHostEl.style.position = 'fixed';
    singletonHostEl.style.left = `${roundedLeft}px`;
    singletonHostEl.style.top = `${roundedTop}px`;
    singletonHostEl.style.width = `${roundedWidth}px`;
    singletonHostEl.style.height = `${roundedHeight}px`;
    singletonHostEl.style.overflow = 'hidden';
    singletonHostEl.style.borderRadius = '12px';
    singletonHostEl.style.zIndex = '20';

    const occludedOrOffscreen =
      rectBottom <= stickyBottom + 8 ||
      rectTop >= viewportHeight - 4 ||
      rectRight <= 4 ||
      rectLeft >= viewportWidth - 4 ||
      topClipPx >= roundedHeight ||
      hasOpenBlockingDialog(rectLeft, rectTop, rectRight, rectBottom);

    if (occludedOrOffscreen) {
      setSingletonHostClipPath(singletonHostEl, 'inset(100% 0px 0px 0px)');
      singletonHostEl.style.opacity = '0';
      singletonHostEl.style.pointerEvents = 'none';
      return;
    }

    if (topClipPx > 0) {
      setSingletonHostClipPath(singletonHostEl, `inset(${topClipPx}px 0px 0px 0px)`);
    } else {
      setSingletonHostClipPath(singletonHostEl, 'none');
    }
    singletonHostEl.style.opacity = '1';
    singletonHostEl.style.pointerEvents = 'auto';
  }

  private startAlignmentSync(): void {
    this.stopAlignmentSync();
    if (!this.useSingleton || typeof window === 'undefined') {
      return;
    }

    let rafId: number | null = null;
    const sync = () => {
      this.syncSingletonHostPosition();
      if (typeof window.requestAnimationFrame === 'function' && rafId === null) {
        rafId = window.requestAnimationFrame(() => {
          rafId = null;
          this.syncSingletonHostPosition();
        });
      }
    };
    this.syncSingletonHostPosition();
    realignVideo = sync;

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver === 'function' && this.container) {
      try {
        resizeObserver = new ResizeObserver(sync);
        resizeObserver.observe(this.container);
        if (document.body) {
          resizeObserver.observe(document.body);
        }
        const stickyHeader = document.querySelector<HTMLElement>('header.sticky');
        if (stickyHeader) {
          resizeObserver.observe(stickyHeader);
        }
      } catch {
        resizeObserver = null;
      }
    }

    let mutationObserver: MutationObserver | null = null;
    if (typeof MutationObserver === 'function' && this.container) {
      try {
        mutationObserver = new MutationObserver((records) => {
          const hasExternalChange = records.some(
            (record) => !singletonHostEl || !singletonHostEl.contains(record.target)
          );
          if (hasExternalChange) {
            sync();
          }
        });
        let node: HTMLElement | null = this.container;
        while (node && node !== document.documentElement) {
          mutationObserver.observe(node, {
            attributes: true,
            attributeFilter: ['class', 'style', 'hidden'],
          });
          node = node.parentElement;
        }
        if (document.body) {
          mutationObserver.observe(document.body, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['class', 'hidden', 'aria-modal', 'data-open'],
          });
        }
      } catch {
        mutationObserver = null;
      }
    }

    window.addEventListener('resize', sync, { passive: true });
    window.addEventListener('scroll', sync, { capture: true, passive: true });

    this.cleanupAlignmentObservers = () => {
      if (realignVideo === sync) realignVideo = null;
      if (rafId !== null && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      window.removeEventListener('resize', sync);
      window.removeEventListener('scroll', sync, { capture: true });
    };
  }

  public async load(track: TrackItem, startPositionSec = 0): Promise<void> {
    if (this.destroyed) return;

    const videoId = extractYouTubeVideoIdClient(track);
    if (!videoId) {
      this.callbacks.onError?.('Không tìm thấy mã video YouTube hợp lệ.');
      return;
    }

    const opSeq = ++this.loadSeq;
    this.wantsPlay = false;
    this.ready = false;
    const wasIframeLayer = this.activeLayer === 'iframe';
    this.stopStallMonitor();
    this.hasPlayedOnceIframe = false;
    this.activeLayer = 'none';
    this.cancelWatchdog(true);
    this.detachDirectAudio();
    this.stopAlignmentSync();

    // Synchronously pause any previously playing iframe track before async Layer-2 probing
    // so the outgoing track cannot hit ENDED (0) mid-probe and prematurely skip the new track!
    if (wasIframeLayer && this.player) {
      try {
        this.player.pauseVideo();
      } catch {
        // ignore
      }
    } else if (this.useSingleton && activeSingletonOwner === this && singletonPlayer && singletonReady) {
      try {
        singletonPlayer.pauseVideo();
      } catch {
        // ignore
      }
    }

    const safeStart = Number.isFinite(startPositionSec) ? Math.max(0, startPositionSec) : 0;
    this.lastKnownPositionSec = safeStart;
    this.pendingSeekSec = safeStart;
    this.playbackRate = 1;
    this.fallbackDurationSec =
      typeof track.durationSec === 'number' &&
      Number.isFinite(track.durationSec) &&
      track.durationSec > 0
        ? track.durationSec
        : 0;
    this.currentVideoId = videoId;

    if (this.useSingleton) {
      this.ensureFrameMarker();
      if (singletonHostEl) {
        applyHiddenSingletonHostStyles(singletonHostEl);
      }
    }

    // Layer 2 (Primary on iOS / Android / Standalone PWA): Direct <audio playsInline> stream
    if (this.preferDirectAudio) {
      const attemptStartedMs = Date.now();
      const loadedViaAudio = await this.tryLoadDirectAudioLayer(videoId, safeStart, opSeq);
      if (this.destroyed || opSeq !== this.loadSeq) {
        return;
      }
      if (loadedViaAudio) {
        return;
      }
      // Seamless automatic fallback to Layer 1 (YT.Player singleton) at live target timestamp
      const elapsedSec = Math.max(0, (Date.now() - attemptStartedMs) / 1000);
      const liveFallbackStartSec = safeStart + elapsedSec;
      this.lastKnownPositionSec = liveFallbackStartSec;
      this.pendingSeekSec = liveFallbackStartSec;
      await this.loadIframeLayer(videoId, liveFallbackStartSec, opSeq);
      return;
    }

    await this.loadIframeLayer(videoId, safeStart, opSeq);
  }

  private applyAudioElementSettings(el: HTMLAudioElement): void {
    applyInlineAudioAttributes(el);
    const clampedVol = clamp01(this.volume, DEFAULT_USER_VOLUME);
    el.volume = clampedVol;
    el.muted = clampedVol <= 0;
    try {
      (el as HTMLAudioElement & { preservesPitch?: boolean; webkitPreservesPitch?: boolean }).preservesPitch = true;
      (el as HTMLAudioElement & { webkitPreservesPitch?: boolean }).webkitPreservesPitch = true;
      el.defaultPlaybackRate = this.playbackRate;
      el.playbackRate = this.playbackRate;
    } catch {
      // ignore unsupported pitch/rate setters
    }
  }

  private async tryLoadDirectAudioLayer(
    videoId: string,
    safeStart: number,
    opSeq: number
  ): Promise<boolean> {
    const audioEl = acquireSharedUnlockedAudio(this.audioOwnerToken);
    if (!audioEl) {
      return false;
    }

    const timeoutMs = Math.max(
      250,
      this.options.directAudioTimeoutMs ?? DEFAULT_DIRECT_AUDIO_TIMEOUT_MS
    );
    const attemptStartMs = Date.now();
    const streamUrl = `/api/youtube-audio?videoId=${encodeURIComponent(videoId)}`;

    const abortController = new AbortController();
    this.directAudioAbortController = abortController;

    // Fast probe so 502/403/400/timeout falls back immediately in both browsers and unit tests
    if (typeof fetch === 'function') {
      const probeTimer = window.setTimeout(() => {
        abortController.abort();
      }, timeoutMs);

      try {
        const probeRes = await fetch(streamUrl, {
          method: 'GET',
          headers: { Range: 'bytes=0-1' },
          signal: abortController.signal,
        });
        window.clearTimeout(probeTimer);

        if (this.destroyed || opSeq !== this.loadSeq) return false;

        const contentType = (probeRes.headers.get('content-type') ?? '').toLowerCase();
        if (
          !probeRes.ok ||
          contentType.startsWith('application/json') ||
          contentType.startsWith('text/html')
        ) {
          try {
            void probeRes.body?.cancel();
          } catch {
            // ignore
          }
          releaseSharedUnlockedAudio(this.audioOwnerToken);
          return false;
        }

        try {
          void probeRes.body?.cancel();
        } catch {
          // ignore
        }
      } catch {
        window.clearTimeout(probeTimer);
        if (!this.destroyed && opSeq === this.loadSeq) releaseSharedUnlockedAudio(this.audioOwnerToken);
        return false;
      }
    }

    if (this.destroyed || opSeq !== this.loadSeq) return false;

    this.audioEl = audioEl;
    this.applyAudioElementSettings(audioEl);

    const switchRuntimeToIframe = (resumeSec = this.pendingSeekSec ?? this.getCurrentTime()) => {
      if (this.destroyed || opSeq !== this.loadSeq || this.activeLayer !== 'audio') {
        return;
      }
      const shouldAutoPlay = this.wantsPlay;
      this.detachDirectAudio();
      void (async () => {
        await this.loadIframeLayer(videoId, resumeSec, opSeq);
        if (this.destroyed || opSeq !== this.loadSeq) return;
        if (shouldAutoPlay && this.wantsPlay) {
          void this.play().catch(() => {
            // onAutoplayBlocked already notified by watchdog if blocked
          });
        }
      })();
    };

    const onTimeUpdate = () => {
      if (this.destroyed || opSeq !== this.loadSeq || this.activeLayer !== 'audio') return;
      this.clearAudioRebindGuard();
      const cur = audioEl.currentTime;
      if (Number.isFinite(cur) && cur >= 0) {
        this.lastKnownPositionSec = cur;
        this.callbacks.onTimeUpdate?.(cur);
      }
    };

    const onDurationChange = () => {
      if (this.destroyed || opSeq !== this.loadSeq || this.activeLayer !== 'audio') return;
      const dur = audioEl.duration;
      if (Number.isFinite(dur) && dur > 0) {
        this.callbacks.onDurationChange?.(dur);
      }
    };

    const onLoadedMetadata = () => {
      if (this.destroyed || opSeq !== this.loadSeq) return;
      this.clearAudioRebindGuard();
      if (this.pendingSeekSec !== null && this.pendingSeekSec > 0) {
        try {
          audioEl.currentTime = this.pendingSeekSec;
          this.lastKnownPositionSec = this.pendingSeekSec;
          this.pendingSeekSec = null;
        } catch {
          // keep pendingSeekSec for canplay
        }
      } else {
        this.pendingSeekSec = null;
      }
      const dur = audioEl.duration;
      if (Number.isFinite(dur) && dur > 0) {
        this.callbacks.onDurationChange?.(dur);
      }
    };

    const monitor = monitorDirectAudio(audioEl, () => this.wantsPlay && this.activeLayer === 'audio',
      (pos, n) => {
        this.pendingSeekSec = pos;
        audioEl.src = streamUrl + '&retry=' + Date.now() + '-' + n;
        void audioEl.play().catch(() => {});
      }, pos => switchRuntimeToIframe(pos), this.options.audioStallTimeoutMs);
    const onEnded = () => {
      if (monitor.interrupted(this.fallbackDurationSec)) return;
      if (this.destroyed || opSeq !== this.loadSeq || this.activeLayer !== 'audio') return;
      this.wantsPlay = false;
      this.callbacks.onEnded?.();
    };

    let initialLoadSettled = false;
    let resolveInitialLoad: ((ok: boolean) => void) | null = null;

    const onError = () => {
      if (this.destroyed || opSeq !== this.loadSeq) return;
      if (this.isRebindingAudioRoute) return;
      if (!initialLoadSettled && resolveInitialLoad) {
        initialLoadSettled = true;
        resolveInitialLoad(false);
        return;
      }
      switchRuntimeToIframe();
    };

    audioEl.addEventListener('timeupdate', onTimeUpdate);
    audioEl.addEventListener('durationchange', onDurationChange);
    audioEl.addEventListener('loadedmetadata', onLoadedMetadata);
    audioEl.addEventListener('ended', onEnded);
    audioEl.addEventListener('error', onError);

    this.cleanupAudioListeners = () => {
      monitor.dispose();
      audioEl.removeEventListener('timeupdate', onTimeUpdate);
      audioEl.removeEventListener('durationchange', onDurationChange);
      audioEl.removeEventListener('loadedmetadata', onLoadedMetadata);
      audioEl.removeEventListener('ended', onEnded);
      audioEl.removeEventListener('error', onError);
    };

    audioEl.src = streamUrl;

    const skipMetadataWait =
      this.options.waitForMediaMetadata === false ||
      (this.options.waitForMediaMetadata !== true && isJsdomEnv());

    if (skipMetadataWait) {
      initialLoadSettled = true;
      this.activeLayer = 'audio';
      this.ready = true;
      this.updateFrameMarkerVisual();
      if (safeStart > 0) {
        try {
          audioEl.currentTime = safeStart;
          this.pendingSeekSec = null;
        } catch {
          // ignore
        }
      } else {
        this.pendingSeekSec = null;
      }
      this.callbacks.onReady?.();
      return true;
    }

    try {
      audioEl.load();
    } catch {
      // ignore if load() not implemented in mock
    }

    const remainingMs = Math.max(250, timeoutMs - (Date.now() - attemptStartMs));

    const metadataReady = await new Promise<boolean>((resolve) => {
      resolveInitialLoad = resolve;

      if (audioEl.readyState >= 1) {
        initialLoadSettled = true;
        resolve(true);
        return;
      }

      const finish = (ok: boolean) => {
        if (initialLoadSettled) return;
        initialLoadSettled = true;
        window.clearTimeout(timer);
        audioEl.removeEventListener('loadedmetadata', handleReady);
        audioEl.removeEventListener('canplay', handleReady);
        resolve(ok);
      };

      const handleReady = () => finish(true);
      audioEl.addEventListener('loadedmetadata', handleReady, { once: true });
      audioEl.addEventListener('canplay', handleReady, { once: true });

      const timer = window.setTimeout(() => {
        finish(false);
      }, remainingMs);
    });

    if (this.destroyed || opSeq !== this.loadSeq) return false;
    if (!metadataReady) {
      this.detachDirectAudio();
      return false;
    }

    this.activeLayer = 'audio';
    this.ready = true;
    this.updateFrameMarkerVisual();
    onLoadedMetadata();
    this.callbacks.onReady?.();
    return true;
  }

  private async loadIframeLayer(
    videoId: string,
    safeStart: number,
    opSeq: number
  ): Promise<void> {
    if (this.destroyed || opSeq !== this.loadSeq) return;

    if (this.useSingleton) {
      // Pause previous audio layer if any, claim singleton ownership, and align visually
      activeSingletonOwner = this;
      this.activeLayer = 'iframe';
      this.callbacks.onLayerChange?.(this.activeLayer);
      this.ensureFrameMarker();
      this.updateFrameMarkerVisual();

      let singletonRes: { player: YouTubePlayerInstance | null; createdWithVideoId: string | null };
      try {
        singletonRes = await ensureSingletonYouTubePlayer(videoId, safeStart);
      } catch (err: unknown) {
        if (!this.destroyed && opSeq === this.loadSeq) {
          this.callbacks.onError?.(
            err instanceof Error ? err.message : 'Không thể khởi tạo trình phát YouTube.'
          );
        }
        return;
      }

      if (this.destroyed || opSeq !== this.loadSeq) return;

      const player = singletonRes.player;
      if (!player) {
        this.callbacks.onError?.('Lỗi khởi tạo khung phát YouTube.');
        return;
      }

      this.player = player;
      this.ready = singletonReady;
      this.startAlignmentSync();

      if (singletonReady) {
        // When reusing an existing or prewarmed singleton YT.Player, load the requested videoId
        if (singletonRes.createdWithVideoId !== videoId) {
          try {
            if (this.options.startPaused && !this.wantsPlay) {
              player.cueVideoById({ videoId, startSeconds: safeStart });
            } else {
              player.loadVideoById({ videoId, startSeconds: safeStart });
            }
            singletonLoadedVideoId = videoId;
          } catch {
            this.callbacks.onError?.('Không thể chuyển video YouTube.');
            return;
          }
        } else {
          singletonLoadedVideoId = videoId;
        }

        this.applyPostReadyIframeState();
        this.callbacks.onReady?.();
      }
      return;
    }

    // Non-singleton legacy container mount (desktop jsdom unit tests)
    this.activeLayer = 'iframe';
    this.callbacks.onLayerChange?.(this.activeLayer);
    if (this.player && this.ready) {
      try {
        if (this.options.startPaused && !this.wantsPlay) {
          this.player.cueVideoById({ videoId, startSeconds: safeStart });
        } else {
          this.player.loadVideoById({ videoId, startSeconds: safeStart });
        }
        this.applyVolumeToPlayer();
      } catch {
        this.callbacks.onError?.('Không thể chuyển video YouTube.');
      }
      return;
    }

    let yt: YouTubeGlobalNamespace;
    try {
      yt = await loadYouTubeIframeApi();
    } catch (err: unknown) {
      if (!this.destroyed && opSeq === this.loadSeq) {
        this.callbacks.onError?.(
          err instanceof Error ? err.message : 'Không thể khởi tạo trình phát YouTube.'
        );
      }
      return;
    }

    if (this.destroyed || opSeq !== this.loadSeq) return;

    this.cleanupLegacyMountWrapper();
    const wrapper = document.createElement('div');
    wrapper.className = 'h-full w-full';
    wrapper.setAttribute('data-testid', 'youtube-player-frame');
    const mountSlot = document.createElement('div');
    wrapper.appendChild(mountSlot);
    (this.container ?? document.body).appendChild(wrapper);
    this.legacyMountWrapper = wrapper;

    await new Promise<void>((resolve) => {
      let resolved = false;
      const done = () => {
        if (!resolved) {
          resolved = true;
          resolve();
        }
      };

      const readyFallbackTimer = window.setTimeout(done, 4000);

      try {
        let createdLegacy: YouTubePlayerInstance | null = null;
        createdLegacy = new yt.Player(mountSlot, {
          width: '100%',
          height: '100%',
          videoId,
          playerVars: {
            playsinline: 1,
            autoplay: 1,
            controls: 0,
            rel: 0,
            modestbranding: 1,
            enablejsapi: 1,
            origin: window.location.origin,
            start: Math.floor(safeStart),
          },
          events: {
            onReady: (event) => {
              window.clearTimeout(readyFallbackTimer);
              if (this.destroyed || opSeq !== this.loadSeq) {
                done();
                return;
              }
              const targetInstance =
                (event?.target as YouTubePlayerInstance | undefined) ??
                createdLegacy ??
                this.player;
              if (targetInstance) {
                this.player = targetInstance;
              }
              this.ready = true;
              applyIframeInlineAllowAttributes(this.legacyMountWrapper);
              this.applyPostReadyIframeState();
              this.callbacks.onReady?.();
              done();
            },
            onStateChange: (event) => {
              this.notifySingletonStateChange(event.data);
            },
            onError: () => {
              window.clearTimeout(readyFallbackTimer);
              this.notifySingletonError();
              done();
            },
          },
        });
        if (!this.player) {
          this.player = createdLegacy;
        }
      } catch {
        window.clearTimeout(readyFallbackTimer);
        this.callbacks.onError?.('Lỗi khởi tạo khung phát YouTube.');
        done();
      }
    });
  }

  private applyPostReadyIframeState(): void {
    this.applyVolumeToPlayer();
    if (Math.abs(this.playbackRate - 1) > 0.0005) {
      try {
        this.player?.setPlaybackRate?.(this.playbackRate);
      } catch {
        // ignore
      }
    }
    if (this.pendingSeekSec !== null && this.pendingSeekSec > 0) {
      try {
        this.player?.seekTo(this.pendingSeekSec, true);
      } catch {
        // ignore
      }
    }
    const dur = this.getDuration();
    if (dur > 0) {
      this.callbacks.onDurationChange?.(dur);
    }
    if (this.wantsPlay) {
      try {
        this.player?.playVideo();
      } catch {
        // ignore
      }
    }
  }

  public notifySingletonReady(): void {
    if (this.destroyed || this.activeLayer !== 'iframe') return;
    this.player = singletonPlayer;
    this.ready = true;
    this.syncSingletonHostPosition();
    this.applyPostReadyIframeState();
    this.callbacks.onReady?.();
  }

  public notifySingletonStateChange(state: number): void {
    if (this.destroyed || this.activeLayer !== 'iframe') return;
    // YT.PlayerState: UNSTARTED = -1, ENDED = 0, PLAYING = 1, PAUSED = 2, BUFFERING = 3, CUED = 5
    if (state === 1 || state === 3) {
      this.cancelWatchdog(true);
    }
    if (state === 0) {
      this.wantsPlay = false;
      this.cancelWatchdog(true);
      this.callbacks.onEnded?.();
    } else if (state === 1) {
      this.hasPlayedOnceIframe = true;
      this.stallRetryCount = 0;
      this.pendingSeekSec = null;
      const dur = this.getDuration();
      if (dur > 0) {
        this.callbacks.onDurationChange?.(dur);
      }
    }
  }

  public notifySingletonError(): void {
    if (this.destroyed || this.activeLayer !== 'iframe') return;
    this.cancelWatchdog(true);
    this.callbacks.onError?.(
      'Video YouTube này không cho phép nhúng hoặc hiện không khả dụng.'
    );
  }

  public notifySingletonConstructError(): void {
    if (this.destroyed || this.activeLayer !== 'iframe') return;
    this.cancelWatchdog(true);
    this.callbacks.onError?.('Lỗi khởi tạo khung phát YouTube.');
  }

  private safeGetPlayerState(): number | null {
    if (!this.player || typeof this.player.getPlayerState !== 'function') {
      return null;
    }
    try {
      const state = this.player.getPlayerState();
      return typeof state === 'number' && Number.isFinite(state) ? state : null;
    } catch {
      return null;
    }
  }

  private applyVolumeToPlayer(): void {
    if (!this.player || !this.ready) return;
    const pct = Math.round(clamp01(this.volume, DEFAULT_USER_VOLUME) * 100);
    try {
      this.player.setVolume(pct);
      if (pct === 0) {
        this.player.mute();
      } else if (typeof this.player.isMuted === 'function' && this.player.isMuted()) {
        this.player.unMute();
      }
    } catch {
      // ignore
    }
  }

  public async play(): Promise<void> {
    if (this.destroyed) return;
    this.wantsPlay = true;

    if (this.activeLayer === 'audio' && this.audioEl) {
      const audioEl = this.audioEl;
      this.applyAudioElementSettings(audioEl);
      if (this.pendingSeekSec !== null && audioEl.readyState >= 1) {
        try {
          audioEl.currentTime = this.pendingSeekSec;
          this.pendingSeekSec = null;
        } catch {
          // ignore
        }
      }

      try {
        const playPromise = audioEl.play();
        if (playPromise && typeof playPromise.then === 'function') {
          await playPromise;
        }
        return;
      } catch (err: unknown) {
        if (this.destroyed) return;
        if (isAutoplayBlockedError(err)) {
          this.callbacks.onAutoplayBlocked?.();
          throw err;
        }
        const maybeName = (err as { name?: string })?.name;
        if (maybeName === 'AbortError') {
          return;
        }
        // Stream / codec error during play() -> seamlessly fall back to Layer 1 YT.Player
        if (this.currentVideoId) {
          const videoId = this.currentVideoId;
          const resumeSec = this.getCurrentTime();
          const opSeq = this.loadSeq;
          this.detachDirectAudio();
          await this.loadIframeLayer(videoId, resumeSec, opSeq);
          if (this.destroyed || opSeq !== this.loadSeq || !this.wantsPlay) {
            return;
          }
          // Continue into Layer 1 play() below
        } else {
          return;
        }
      }
    }

    if (this.activeLayer === 'iframe' && this.player && this.ready) {
      this.cancelWatchdog(true);
      this.syncSingletonHostPosition();
      this.applyVolumeToPlayer();
      if (Math.abs(this.playbackRate - 1) > 0.0005) {
        try {
          this.player.setPlaybackRate?.(this.playbackRate);
        } catch {
          // ignore
        }
      }

      const preState = this.safeGetPlayerState();
      try {
        if (preState === 5 && this.currentVideoId) {
          this.player.loadVideoById({
            videoId: this.currentVideoId,
            startSeconds: this.pendingSeekSec ?? this.lastKnownPositionSec,
          });
        } else if (
          this.pendingSeekSec !== null &&
          this.pendingSeekSec > 0 &&
          preState !== 1
        ) {
          this.player.seekTo(this.pendingSeekSec, true);
        }
        this.player.playVideo();
      } catch {
        // ignore synchronous postMessage exceptions
      }

      this.startStallMonitor();

      if (this.hasPlayedOnceIframe) return;
      const immediateState = this.safeGetPlayerState();
      if (immediateState === null || immediateState === 1 || immediateState === 3) {
        return;
      }

      const watchdogMs = Math.max(
        50,
        this.options.watchdogTimeoutMs ?? DEFAULT_IOS_WATCHDOG_MS
      );

      await new Promise<void>((resolve, reject) => {
        const timerId = window.setTimeout(() => {
          if (!this.pendingWatchdog || this.pendingWatchdog.timerId !== timerId) {
            return;
          }
          this.pendingWatchdog = null;

          if (this.destroyed || !this.wantsPlay || this.activeLayer !== 'iframe') {
            resolve();
            return;
          }

          const stateAfterWatchdog = this.safeGetPlayerState();
          if (
            stateAfterWatchdog === -1 ||
            stateAfterWatchdog === 5 ||
            stateAfterWatchdog === 2
          ) {
            this.callbacks.onAutoplayBlocked?.();
            reject(createAutoplayBlockedDomException());
            return;
          }

          resolve();
        }, watchdogMs);

        this.pendingWatchdog = {
          timerId,
          settleResolve: resolve,
          settleReject: reject,
        };
      });
    }
  }

  public pause(): void {
    if (this.destroyed) return;
    this.wantsPlay = false;
    this.cancelWatchdog(true);
    this.stopStallMonitor();
    this.stallReported = false;

    if (this.activeLayer === 'audio' && this.audioEl) {
      try {
        this.audioEl.pause();
      } catch {
        // ignore
      }
      return;
    }

    if (this.player && this.ready) {
      try {
        this.player.pauseVideo();
      } catch {
        // ignore
      }
    }
  }

  public seekTo(positionSec: number): void {
    if (this.destroyed) return;
    const target = Number.isFinite(positionSec) ? Math.max(0, positionSec) : 0;
    this.lastKnownPositionSec = target;
    this.pendingSeekSec = target;

    if (this.activeLayer === 'audio' && this.audioEl) {
      if (this.audioEl.readyState >= 1 || isJsdomEnv()) {
        try {
          this.audioEl.currentTime = target;
          this.pendingSeekSec = null;
        } catch {
          // keep pendingSeekSec for loadedmetadata
        }
      }
      return;
    }

    if (this.player && this.ready) {
      try {
        this.player.seekTo(target, true);
      } catch {
        // ignore
      }
    }
  }

  public getCurrentTime(): number {
    if (this.destroyed) return 0;

    if (this.activeLayer === 'audio' && this.audioEl) {
      if (this.pendingSeekSec !== null && this.audioEl.readyState < 1 && !isJsdomEnv()) {
        return this.pendingSeekSec;
      }
      const cur = this.audioEl.currentTime;
      if (Number.isFinite(cur) && cur > 0) {
        this.lastKnownPositionSec = cur;
        return cur;
      }
      if (this.pendingSeekSec !== null) {
        return this.pendingSeekSec;
      }
      if (Number.isFinite(cur) && cur >= 0) {
        return cur;
      }
      return this.lastKnownPositionSec;
    }

    if (this.player && this.ready) {
      try {
        const state =
          typeof this.player.getPlayerState === 'function' ? this.player.getPlayerState() : 1;
        const current = this.player.getCurrentTime();
        if (Number.isFinite(current) && current > 0) {
          this.lastKnownPositionSec = current;
          return current;
        }
        if ((state === -1 || state === 3 || state === 5) && this.pendingSeekSec !== null) {
          return this.pendingSeekSec;
        }
        if (Number.isFinite(current) && current >= 0) {
          return current;
        }
      } catch {
        // fall through to cached position
      }
    }
    return this.lastKnownPositionSec;
  }

  public getDuration(): number {
    if (this.destroyed) return 0;

    if (this.activeLayer === 'audio' && this.audioEl) {
      const dur = this.audioEl.duration;
      if (Number.isFinite(dur) && dur > 0) {
        return dur;
      }
      return this.fallbackDurationSec;
    }

    if (this.player && this.ready) {
      try {
        const dur = this.player.getDuration();
        if (Number.isFinite(dur) && dur > 0) {
          return dur;
        }
      } catch {
        // fall through
      }
    }
    return this.fallbackDurationSec;
  }

  public setVolume(effectiveVolume: number): void {
    this.volume = clamp01(effectiveVolume, DEFAULT_USER_VOLUME);
    if (this.activeLayer === 'audio' && this.audioEl) {
      this.audioEl.volume = this.volume;
      this.audioEl.muted = this.volume <= 0;
      return;
    }
    this.applyVolumeToPlayer();
  }

  public recoverAudioOutput(options: {
    phase: 'gesture-sync' | 'post-settle';
    effectiveVolume: number;
    targetPositionSec?: number;
  }): void {
    if (this.destroyed) return;
    this.volume = clamp01(options.effectiveVolume, DEFAULT_USER_VOLUME);

    if (this.activeLayer === 'audio' && this.audioEl) {
      const audioEl = this.audioEl;
      if (options.phase === 'gesture-sync' && this.wantsPlay) {
        const streamUrl =
          audioEl.getAttribute('src') ||
          (this.currentVideoId
            ? `/api/youtube-audio?videoId=${encodeURIComponent(this.currentVideoId)}`
            : '');
        const resumeSec =
          typeof options.targetPositionSec === 'number' &&
          Number.isFinite(options.targetPositionSec) &&
          options.targetPositionSec > 0
            ? options.targetPositionSec
            : this.getCurrentTime();

        if (
          streamUrl &&
          !isJsdomUserAgent() &&
          (detectPlatformCapabilities().isMobile || isStandaloneDisplayMode())
        ) {
          this.clearAudioRebindGuard();
          this.isRebindingAudioRoute = true;
          this.pendingSeekSec = resumeSec > 0 ? resumeSec : null;
          this.lastKnownPositionSec = resumeSec;

          try {
            audioEl.pause();
          } catch {
            // ignore
          }
          audioEl.src = streamUrl;
          safeReloadMediaElement(audioEl);
          this.applyAudioElementSettings(audioEl);
          nudgeElementHardwareVolume(audioEl, this.volume);
          if (resumeSec > 0) {
            try {
              audioEl.currentTime = resumeSec;
            } catch {
              // pendingSeekSec will apply on loadedmetadata
            }
          }

          const scheduleClearRebind = () => {
            if (this.destroyed) return;
            if (this.rebindClearTimer !== null) {
              clearTimeout(this.rebindClearTimer);
            }
            this.rebindClearTimer = setTimeout(() => {
              this.rebindClearTimer = null;
              this.isRebindingAudioRoute = false;
            }, 80);
          };

          try {
            const playPromise = audioEl.play();
            if (playPromise && typeof playPromise.then === 'function') {
              void playPromise.then(scheduleClearRebind, scheduleClearRebind);
            } else {
              scheduleClearRebind();
            }
          } catch {
            scheduleClearRebind();
          }
          return;
        }
      }

      nudgeElementHardwareVolume(audioEl, this.volume);
      if (this.wantsPlay && audioEl.paused) {
        try {
          const playPromise = audioEl.play();
          if (playPromise && typeof playPromise.catch === 'function') {
            void playPromise.catch(() => {});
          }
        } catch {
          // ignore
        }
      }
      return;
    }

    if (this.activeLayer === 'iframe' && this.player && this.ready) {
      const pct = Math.round(this.volume * 100);
      try {
        if (pct <= 0) {
          this.player.setVolume(0);
          this.player.mute?.();
        } else {
          this.player.unMute?.();
          this.player.setVolume(pct > 1 ? pct - 1 : 0);
          this.player.setVolume(pct);
        }
      } catch {
        // ignore postMessage errors
      }

      if (this.wantsPlay) {
        const state = this.safeGetPlayerState();
        if (state === 2 || state === 5 || state === -1) {
          try {
            this.player.playVideo();
          } catch {
            // ignore
          }
        }
      }
    }
  }

  public setPlaybackRate(rate: number): void {
    const safeRate = Number.isFinite(rate) ? Math.max(0.5, Math.min(2, rate)) : 1;
    const rounded = Math.round(safeRate * 10000) / 10000;
    if (Math.abs(this.playbackRate - rounded) <= 0.0005) return;
    this.playbackRate = rounded;

    if (this.activeLayer === 'audio' && this.audioEl) {
      try {
        this.audioEl.defaultPlaybackRate = rounded;
        this.audioEl.playbackRate = rounded;
      } catch {
        // ignore
      }
      return;
    }

    if (this.player && this.ready && typeof this.player.setPlaybackRate === 'function') {
      try {
        this.player.setPlaybackRate(rounded);
      } catch {
        // ignore if embed restricts dynamic rate adjustment
      }
    }
  }

  public getPlaybackRate(): number {
    if (this.destroyed) return 1;

    if (this.activeLayer === 'audio' && this.audioEl) {
      const current = this.audioEl.playbackRate;
      if (Number.isFinite(current) && current > 0) {
        return current;
      }
      return this.playbackRate;
    }

    if (this.player && this.ready && typeof this.player.getPlaybackRate === 'function') {
      try {
        const current = this.player.getPlaybackRate();
        if (Number.isFinite(current) && current > 0) {
          return current;
        }
      } catch {
        // fall back to cached rate
      }
    }
    return this.playbackRate;
  }

  private cleanupLegacyMountWrapper(): void {
    if (this.player && !this.useSingleton) {
      try {
        this.player.destroy();
      } catch {
        // ignore
      }
      this.player = null;
    }
    if (this.legacyMountWrapper) {
      this.legacyMountWrapper.remove();
      this.legacyMountWrapper = null;
    }
    this.ready = false;
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.wantsPlay = false;
    this.currentVideoId = null;
    this.loadSeq += 1;

    this.stopStallMonitor();
    this.cancelWatchdog(true);
    this.detachDirectAudio();
    this.stopAlignmentSync();
    this.removeFrameMarker();

    if (this.useSingleton) {
      if (activeSingletonOwner === this) {
        activeSingletonOwner = null;
        if (singletonPlayer && singletonReady) {
          try {
            singletonPlayer.pauseVideo();
          } catch {
            // ignore
          }
        }
        if (singletonHostEl) {
          applyHiddenSingletonHostStyles(singletonHostEl);
        }
      }
      this.player = null;
      this.ready = false;
      this.activeLayer = 'none';
      return;
    }

    this.cleanupLegacyMountWrapper();
    this.activeLayer = 'none';
  }
}
