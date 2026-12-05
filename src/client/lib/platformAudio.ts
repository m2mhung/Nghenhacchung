import type { TrackItem } from '../../shared/types.js';

export interface PlatformCapabilities {
  isIOS: boolean;
  isAndroid: boolean;
  isMobile: boolean;
  isMacOS: boolean;
  isWindows: boolean;
  canCaptureTabAudio: boolean;
  canVoiceChat: boolean;
}

export interface NavigatorLike {
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
  mediaDevices?: {
    getDisplayMedia?: unknown;
    getUserMedia?: unknown;
  };
  mediaSession?: Partial<MediaSession> | null;
}

export type AudioUnlockListener = (unlocked: boolean) => void;

export interface MediaSessionRoomSocket {
  emit(event: 'playback:play'): unknown;
  emit(event: 'playback:pause'): unknown;
  emit(event: 'playback:next'): unknown;
  emit(event: 'playback:seek', payload: { positionSec: number }): unknown;
}

export interface SyncMediaSessionOptions {
  track: TrackItem | null;
  isPlaying: boolean;
  positionSec?: number;
  durationSec?: number;
  playbackRate?: number;
  socket?: MediaSessionRoomSocket | null;
  onPlay?: () => void;
  onPause?: () => void;
  onNext?: () => void;
  onSeek?: (positionSec: number) => void;
  nav?: NavigatorLike | null;
}

type AudioContextConstructor = typeof AudioContext;

let sharedAudioContext: AudioContext | null = null;
let sharedAudioContextCtor: AudioContextConstructor | null = null;
let audioUnlockedState = false;
const unlockListeners = new Set<AudioUnlockListener>();

function notifyAudioUnlockListeners(unlocked: boolean): void {
  for (const listener of Array.from(unlockListeners)) {
    try {
      listener(unlocked);
    } catch {
      // Ignore listener errors
    }
  }
}

export function getAudioContextConstructor(
  win: (Window & typeof globalThis & { webkitAudioContext?: AudioContextConstructor }) | undefined =
    typeof window !== 'undefined' ? window : undefined
): AudioContextConstructor | null {
  if (!win) return null;
  return win.AudioContext ?? win.webkitAudioContext ?? null;
}

/**
 * Returns whether `unlockPlatformAudio()` has completed at least once in this session.
 */
export function isAudioUnlocked(): boolean {
  return audioUnlockedState;
}

/**
 * Subscribes to platform audio unlock state transitions.
 */
export function subscribeAudioUnlock(listener: AudioUnlockListener): () => void {
  unlockListeners.add(listener);
  return () => {
    unlockListeners.delete(listener);
  };
}

/**
 * Resets internal singleton state for unit tests.
 */
export function resetPlatformAudioForTests(): void {
  if (sharedAudioContext && sharedAudioContext.state !== 'closed') {
    try {
      if (typeof sharedAudioContext.close === 'function') {
        void sharedAudioContext.close().catch(() => {});
      }
    } catch {
      // Ignore close errors in mocks
    }
  }
  sharedAudioContext = null;
  sharedAudioContextCtor = null;
  audioUnlockedState = false;
  unlockListeners.clear();
}

/**
 * Unlocks Web Audio (`AudioContext` / `webkitAudioContext`) and iOS Safari / Android Chrome
 * media playback on a user tap/click gesture by resuming any suspended/interrupted context
 * and playing a 1-frame silent buffer.
 */
export async function unlockPlatformAudio(): Promise<boolean> {
  const AudioCtx = getAudioContextConstructor();

  if (!AudioCtx) {
    if (!audioUnlockedState) {
      audioUnlockedState = true;
      notifyAudioUnlockListeners(true);
    }
    return true;
  }

  let ctx = sharedAudioContext;
  try {
    if (!ctx || ctx.state === 'closed' || sharedAudioContextCtor !== AudioCtx) {
      ctx = new AudioCtx();
      sharedAudioContext = ctx;
      sharedAudioContextCtor = AudioCtx;
    }
  } catch {
    // Graceful fallback if AudioContext cannot be constructed in restricted/headless environments
    if (!audioUnlockedState) {
      audioUnlockedState = true;
      notifyAudioUnlockListeners(true);
    }
    return false;
  }

  // Play a 1-frame silent buffer synchronously within the user gesture turn before awaiting resume()
  // so iOS Safari unlocks both Web Audio and HTML5/iframe audio output.
  try {
    if (
      typeof ctx.createBuffer === 'function' &&
      typeof ctx.createBufferSource === 'function'
    ) {
      const sampleRate =
        typeof ctx.sampleRate === 'number' && Number.isFinite(ctx.sampleRate) && ctx.sampleRate > 0
          ? ctx.sampleRate
          : 22050;
      const silentBuffer = ctx.createBuffer(1, 1, sampleRate);
      const source = ctx.createBufferSource();
      source.buffer = silentBuffer;
      if (ctx.destination && typeof source.connect === 'function') {
        source.connect(ctx.destination);
      }
      if (typeof source.start === 'function') {
        source.start(0);
      }
    }
  } catch {
    // Ignore partial AudioContext mocks or transient buffer errors
  }

  const stateStr = String(ctx.state ?? '');
  if (
    (stateStr === 'suspended' || stateStr === 'interrupted') &&
    typeof ctx.resume === 'function'
  ) {
    try {
      await ctx.resume();
    } catch {
      // Ignore if browser still requires another direct gesture
    }
  }

  const nowRunning = !ctx.state || ctx.state === 'running';
  if (nowRunning && !audioUnlockedState) {
    audioUnlockedState = true;
    notifyAudioUnlockListeners(true);
  } else if (!audioUnlockedState && typeof ctx.resume !== 'function') {
    audioUnlockedState = true;
    notifyAudioUnlockListeners(true);
  }

  return audioUnlockedState;
}

/**
 * Applies `playsInline`, `playsinline="true"`, and `webkit-playsinline="true"`
 * to `<audio>` / `<video>` elements for iOS Safari & Android inline background-safe playback.
 */
export function applyInlineAudioAttributes(el: HTMLMediaElement | null | undefined): void {
  if (!el) return;
  (el as HTMLMediaElement & { playsInline?: boolean }).playsInline = true;
  el.setAttribute('playsinline', 'true');
  el.setAttribute('webkit-playsinline', 'true');
}

/**
 * Resolves P2P-streamed local audio URLs (`p2p-audio://...`) via `window.__nncResolveP2PAudioUrl`
 * when registered, falling back cleanly to the original URL.
 */
export function resolvePlatformAudioUrl(url: string): string {
  if (typeof window === 'undefined' || !url) return url;
  try {
    const resolver = (
      window as Window & {
        __nncResolveP2PAudioUrl?: (rawUrl: string) => string | null | undefined;
      }
    ).__nncResolveP2PAudioUrl;
    if (typeof resolver === 'function') {
      const resolved = resolver(url);
      if (typeof resolved === 'string' && resolved.length > 0) {
        return resolved;
      }
    }
  } catch {
    // Fall back to original URL if custom resolver throws
  }
  return url;
}

/**
 * Classifies browser platform capabilities across iOS Safari (including iPadOS desktop-mode UA),
 * Android Chrome, macOS, and Windows.
 */
export function detectPlatformCapabilities(
  nav?: NavigatorLike | null,
  ua?: string
): PlatformCapabilities {
  const effectiveNav: NavigatorLike | undefined =
    nav === undefined
      ? typeof navigator !== 'undefined'
        ? (navigator as unknown as NavigatorLike)
        : undefined
      : nav ?? undefined;

  const effectiveUa =
    typeof ua === 'string' ? ua : typeof effectiveNav?.userAgent === 'string' ? effectiveNav.userAgent : '';

  const maxTouchPoints =
    typeof effectiveNav?.maxTouchPoints === 'number' ? effectiveNav.maxTouchPoints : 0;

  // Detect iPhone, iPad, iPod, and iPadOS 13+ Safari (which reports Macintosh with multi-touch)
  const isIOS =
    /iPad|iPhone|iPod/i.test(effectiveUa) ||
    (/Macintosh|Mac OS X/i.test(effectiveUa) && maxTouchPoints > 1 && !/Windows|Android/i.test(effectiveUa));

  const isAndroid = !isIOS && /Android/i.test(effectiveUa);
  const isMobile =
    isIOS ||
    isAndroid ||
    /Mobile|IEMobile|Opera Mini|BlackBerry/i.test(effectiveUa);

  const isMacOS = !isIOS && !isAndroid && /Macintosh|Mac OS X/i.test(effectiveUa);
  const isWindows = !isIOS && !isAndroid && /Win(?:dows|32|64)/i.test(effectiveUa);

  const hasDisplayMedia = typeof effectiveNav?.mediaDevices?.getDisplayMedia === 'function';
  const canCaptureTabAudio = hasDisplayMedia && !isIOS && !isAndroid;
  const canVoiceChat = typeof effectiveNav?.mediaDevices?.getUserMedia === 'function';

  return {
    isIOS,
    isAndroid,
    isMobile,
    isMacOS,
    isWindows,
    canCaptureTabAudio,
    canVoiceChat,
  };
}

function safeSetActionHandler(
  mediaSession: Partial<MediaSession>,
  action: MediaSessionAction,
  handler: MediaSessionActionHandler | null
): void {
  try {
    mediaSession.setActionHandler?.(action, handler);
  } catch {
    // Ignore unsupported MediaSessionAction on specific browsers/OS versions
  }
}

/**
 * Synchronizes `navigator.mediaSession` metadata, playback state, lock-screen / AirPods /
 * hardware media key action handlers, and position state safely across platforms.
 */
export function syncMediaSession(options: SyncMediaSessionOptions): void {
  const effectiveNav =
    options.nav === undefined
      ? typeof navigator !== 'undefined'
        ? (navigator as unknown as NavigatorLike)
        : undefined
      : options.nav ?? undefined;

  if (!effectiveNav || !('mediaSession' in effectiveNav) || !effectiveNav.mediaSession) {
    return;
  }

  const mediaSession = effectiveNav.mediaSession;
  const { track, isPlaying, positionSec, durationSec, playbackRate, socket } = options;

  if (!track) {
    try {
      mediaSession.metadata = null;
      mediaSession.playbackState = 'none';
    } catch {
      // Ignore read-only stub properties
    }
    safeSetActionHandler(mediaSession, 'play', null);
    safeSetActionHandler(mediaSession, 'pause', null);
    safeSetActionHandler(mediaSession, 'nexttrack', null);
    safeSetActionHandler(mediaSession, 'seekto', null);
    return;
  }

  const artwork: MediaImage[] = track.thumbnailUrl
    ? [
        {
          src: track.thumbnailUrl,
          sizes: '512x512',
          type: 'image/png',
        },
      ]
    : [];

  const metaInit: MediaMetadataInit = {
    title: track.title,
    artist: track.artist || 'Nghe Nhạc Chung',
    album: 'Nghe Nhạc Chung',
    artwork,
  };

  try {
    mediaSession.metadata =
      typeof MediaMetadata === 'function'
        ? new MediaMetadata(metaInit)
        : (metaInit as unknown as MediaMetadata);
  } catch {
    // Ignore environments with non-constructible MediaMetadata
  }

  try {
    mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
  } catch {
    // Ignore environments with read-only playbackState
  }

  const isLiveTabStream = track.sourceType === 'tab-stream';

  safeSetActionHandler(
    mediaSession,
    'play',
    isLiveTabStream
      ? null
      : () => {
          if (options.onPlay) {
            options.onPlay();
          } else {
            socket?.emit('playback:play');
          }
        }
  );

  safeSetActionHandler(
    mediaSession,
    'pause',
    isLiveTabStream
      ? null
      : () => {
          if (options.onPause) {
            options.onPause();
          } else {
            socket?.emit('playback:pause');
          }
        }
  );

  safeSetActionHandler(mediaSession, 'nexttrack', () => {
    if (options.onNext) {
      options.onNext();
    } else {
      socket?.emit('playback:next');
    }
  });

  safeSetActionHandler(
    mediaSession,
    'seekto',
    isLiveTabStream
      ? null
      : (details: MediaSessionActionDetails) => {
          const seekTime = details?.seekTime;
          if (typeof seekTime !== 'number' || !Number.isFinite(seekTime)) {
            return;
          }
          const clampedSeek = Math.max(0, seekTime);
          if (options.onSeek) {
            options.onSeek(clampedSeek);
          } else {
            socket?.emit('playback:seek', { positionSec: clampedSeek });
          }
        }
  );

  if (
    !isLiveTabStream &&
    typeof mediaSession.setPositionState === 'function' &&
    typeof durationSec === 'number' &&
    Number.isFinite(durationSec) &&
    durationSec > 0
  ) {
    try {
      const safeDuration = Math.max(0, durationSec);
      const safePosition = Math.min(
        Math.max(0, typeof positionSec === 'number' && Number.isFinite(positionSec) ? positionSec : 0),
        safeDuration
      );
      const safeRate =
        typeof playbackRate === 'number' && Number.isFinite(playbackRate) && playbackRate > 0
          ? playbackRate
          : 1;
      mediaSession.setPositionState({
        duration: safeDuration,
        playbackRate: safeRate,
        position: safePosition,
      });
    } catch {
      // Ignore WebKit/Blink position state range errors during track transitions
    }
  }
}

export function clearMediaSession(nav?: NavigatorLike | null): void {
  syncMediaSession({
    track: null,
    isPlaying: false,
    nav,
  });
}
