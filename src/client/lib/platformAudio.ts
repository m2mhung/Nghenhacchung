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
export type SyncGestureUnlockCallback = () => void;
export type PlatformSleepCleanupCallback = () => void;
export type PlatformAudioSessionType = 'playback' | 'play-and-record' | 'auto';
export type VoiceExitRecoveryPhase = 'gesture-sync' | 'post-settle';
export type VoiceExitAudioRecoveryCallback = (phase: VoiceExitRecoveryPhase) => void;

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
  onPrevious?: () => void;
  onSeekBackward?: (offsetSec: number) => void;
  onSeekForward?: (offsetSec: number) => void;
  defaultSeekOffsetSec?: number;
  onSeek?: (positionSec: number) => void;
  nav?: NavigatorLike | null;
}

type AudioContextConstructor = typeof AudioContext;

// Minimal valid 46-byte 1-sample 16-bit PCM mono silent RIFF/WAVE data URI for synchronous iOS <audio> priming
export const SILENT_WAV_DATA_URI =
  'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

let sharedAudioContext: AudioContext | null = null;
let sharedAudioContextCtor: AudioContextConstructor | null = null;
let sharedUnlockedAudioEl: HTMLAudioElement | null = null;
let sharedAudioPrimed = false;
let sharedAudioActiveOwner: symbol | null = null;
let sharedHtml5AudioEl: HTMLAudioElement | null = null;
let sharedHtml5AudioOwner: symbol | null = null;
let sharedHtml5AudioPrimed = false;
let voiceCaptureActive = false;
let audioUnlockGeneration = 0;
let audioUnlockedState = false;
const unlockListeners = new Set<AudioUnlockListener>();
const syncGestureUnlockCallbacks = new Set<SyncGestureUnlockCallback>();
const persistentSyncGestureUnlockCallbacks = new Set<SyncGestureUnlockCallback>();
const sleepCleanupCallbacks = new Set<PlatformSleepCleanupCallback>();
const persistentSleepCleanupCallbacks = new Set<PlatformSleepCleanupCallback>();
let voiceExitRecoverySeq = 0;
const voiceExitRecoveryCallbacks = new Set<VoiceExitAudioRecoveryCallback>();
const voiceExitSettleTimers = new Set<ReturnType<typeof setTimeout>>();
const voiceExitWaitResolvers = new Set<() => void>();

function clearPendingVoiceExitTimers(): void {
  for (const timerId of Array.from(voiceExitSettleTimers)) {
    clearTimeout(timerId);
  }
  voiceExitSettleTimers.clear();
  for (const resolveWait of Array.from(voiceExitWaitResolvers)) {
    try {
      resolveWait();
    } catch {
      // Ignore wait resolver cleanup errors
    }
  }
  voiceExitWaitResolvers.clear();
}

function invokeVoiceExitRecoveryCallbacks(phase: VoiceExitRecoveryPhase): void {
  for (const cb of Array.from(voiceExitRecoveryCallbacks)) {
    try {
      cb(phase);
    } catch {
      // Ignore recovery callback errors
    }
  }
}

function playSilentBufferOnContext(ctx: AudioContext): void {
  try {
    if (
      typeof ctx.createBuffer === 'function' &&
      typeof ctx.createBufferSource === 'function'
    ) {
      const sampleRate =
        typeof ctx.sampleRate === 'number' &&
        Number.isFinite(ctx.sampleRate) &&
        ctx.sampleRate > 0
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
}

function invokeSyncGestureUnlockCallbacks(): void {
  const seen = new Set<SyncGestureUnlockCallback>();
  for (const cb of Array.from(persistentSyncGestureUnlockCallbacks)) {
    seen.add(cb);
    try {
      cb();
    } catch {
      // Ignore callback errors inside user gesture turn
    }
  }
  for (const cb of Array.from(syncGestureUnlockCallbacks)) {
    if (seen.has(cb)) continue;
    try {
      cb();
    } catch {
      // Ignore callback errors inside user gesture turn
    }
  }
}

function invokeSleepCleanupCallbacks(): void {
  const seen = new Set<PlatformSleepCleanupCallback>();
  for (const cb of Array.from(persistentSleepCleanupCallbacks)) {
    seen.add(cb);
    try {
      cb();
    } catch {
      // Ignore cleanup callback errors during sleep shutdown
    }
  }
  for (const cb of Array.from(sleepCleanupCallbacks)) {
    if (seen.has(cb)) continue;
    try {
      cb();
    } catch {
      // Ignore cleanup callback errors during sleep shutdown
    }
  }
}

/**
 * Registers a synchronous callback invoked inside `unlockPlatformAudio()` strictly BEFORE
 * any `await` or `.then()` boundary so cross-origin iframes (e.g. singleton `YT.Player`)
 * retain WebKit Transient User Activation on iOS Safari / Standalone PWA.
 */
export function registerSyncGestureUnlock(
  cb: SyncGestureUnlockCallback,
  options?: { persistent?: boolean }
): () => void {
  if (options?.persistent) {
    persistentSyncGestureUnlockCallbacks.add(cb);
    return () => {
      persistentSyncGestureUnlockCallbacks.delete(cb);
    };
  }
  syncGestureUnlockCallbacks.add(cb);
  return () => {
    syncGestureUnlockCallbacks.delete(cb);
  };
}

/**
 * Registers a cleanup callback invoked when `teardownPlatformAudioForSleep()` executes
 * (e.g. pausing singleton `YT.Player` and hiding `#nnc-yt-singleton-host`).
 */
export function registerPlatformSleepCleanup(
  cb: PlatformSleepCleanupCallback,
  options?: { persistent?: boolean }
): () => void {
  if (options?.persistent) {
    persistentSleepCleanupCallbacks.add(cb);
    return () => {
      persistentSleepCleanupCallbacks.delete(cb);
    };
  }
  sleepCleanupCallbacks.add(cb);
  return () => {
    sleepCleanupCallbacks.delete(cb);
  };
}

/**
 * Configures the W3C `navigator.audioSession.type` where supported (e.g. iOS Safari 17+ / PWA WebKit).
 * When `target === 'playback'` with `forceCycle: true`, cycles `'auto'` -> `'playback'` to force
 * iOS `AVAudioSession` out of `AVAudioSessionCategoryPlayAndRecord` earpiece (`Receiver`) routing
 * back into full-volume stereo `AVAudioSessionCategoryPlayback`.
 */
export function setPlatformAudioSessionType(
  target: PlatformAudioSessionType,
  options?: { forceCycle?: boolean }
): void {
  if (target === 'play-and-record') {
    voiceCaptureActive = true;
    cancelVoiceExitAudioRecovery();
  } else if (target === 'playback') {
    voiceCaptureActive = false;
  }
  if (typeof navigator === 'undefined') return;
  try {
    const audioSession = (
      navigator as Navigator & {
        audioSession?: { type?: string };
      }
    ).audioSession;
    if (!audioSession || typeof audioSession !== 'object') {
      return;
    }

    if (target === 'play-and-record') {
      audioSession.type = 'play-and-record';
      return;
    }

    if (target === 'playback' && options?.forceCycle) {
      try {
        audioSession.type = 'auto';
      } catch {
        // Ignore if browser rejects 'auto' before 'playback'
      }
      audioSession.type = 'playback';
      return;
    }

    audioSession.type = target;
  } catch {
    // Ignore unsupported or restricted navigator.audioSession implementations
  }
}

export function ensurePlaybackAudioSession(): void {
  if (!voiceCaptureActive) setPlatformAudioSessionType('playback');
}

/**
 * Cycles `sharedAudioContext` (`suspend()` -> `resume()`) and plays a 1-sample silent buffer
 * on `ctx.destination` to force WebKit's `CoreAudio`/`RemoteIO` graph to release its `VPIO`
 * voice-processing unit and restore normal media loudspeaker gain after Voice Chat exit.
 */
export async function cycleSharedAudioContextForRouteReset(): Promise<void> {
  const AudioCtx = getAudioContextConstructor();
  let ctx: AudioContext | null = sharedAudioContext;

  if (AudioCtx) {
    try {
      if (!ctx || ctx.state === 'closed' || sharedAudioContextCtor !== AudioCtx) {
        ctx = new AudioCtx();
        sharedAudioContext = ctx;
        sharedAudioContextCtor = AudioCtx;
      }
    } catch {
      ctx = null;
    }
  } else {
    ctx = null;
  }

  if (!ctx) {
    return;
  }

  const stateStr = String(ctx.state ?? '');
  if (stateStr === 'running' && typeof ctx.suspend === 'function') {
    try {
      await ctx.suspend();
    } catch {
      // Ignore partial mock or browser suspend errors
    }
    if (String(ctx.state ?? '') !== 'closed' && typeof ctx.resume === 'function') {
      try {
        await ctx.resume();
      } catch {
        // Ignore resume errors
      }
    }
  } else if (
    (stateStr === 'suspended' || stateStr === 'interrupted') &&
    typeof ctx.resume === 'function'
  ) {
    try {
      await ctx.resume();
    } catch {
      // Ignore resume errors
    }
  }

  playSilentBufferOnContext(ctx);
}

/**
 * Registers a listener invoked during post-Voice-Chat audio recovery (`'gesture-sync'` synchronously
 * inside the `"Rời Voice"` tap gesture, followed by `'post-settle'` ticks after mic & VAD teardown).
 */
export function registerVoiceExitAudioRecovery(cb: VoiceExitAudioRecoveryCallback): () => void {
  voiceExitRecoveryCallbacks.add(cb);
  return () => {
    voiceExitRecoveryCallbacks.delete(cb);
  };
}

/**
 * Cancels any pending asynchronous post-Voice-Exit `'playback'` settle timers (e.g. when the user
 * immediately re-joins Voice Chat or when Sleep Timer tears down all audio).
 */
export function cancelVoiceExitAudioRecovery(): void {
  voiceExitRecoverySeq += 1;
  clearPendingVoiceExitTimers();
}

/**
 * Coordinates 2-stage audio route & gain recovery when leaving Voice Chat:
 * - Stage 1 (`'gesture-sync'`): runs 100% synchronously inside the `"Rời Voice"` user gesture
 *   BEFORE any `await` (cycles `navigator.audioSession.type` `'auto'` -> `'playback'`, invokes
 *   `'gesture-sync'` player recovery callbacks, and primes `unlockPlatformAudio()`).
 * - Stage 2 (`'post-settle'`): awaits hardware mic & VAD `AudioContext.close()` (bounded by 250ms),
 *   re-cycles `navigator.audioSession.type`, cycles `sharedAudioContext` (`suspend()` -> `resume()`),
 *   invokes `'post-settle'` callbacks, and fires follow-up settle ticks at `90ms` and `260ms`.
 */
export function recoverPlatformAudioAfterVoiceExit(options?: {
  waitBeforeSettle?: Promise<unknown> | null;
  isStillInVoice?: () => boolean;
}): Promise<void> {
  if (options?.isStillInVoice?.()) {
    return Promise.resolve();
  }

  clearPendingVoiceExitTimers();
  const mySeq = ++voiceExitRecoverySeq;

  // Stage 1: 100% synchronous inside the user's "Rời Voice" click/tap call stack BEFORE any await
  setPlatformAudioSessionType('playback', { forceCycle: true });
  invokeVoiceExitRecoveryCallbacks('gesture-sync');
  void unlockPlatformAudio();

  // Stage 2: Asynchronous post-close settle recovery
  return (async () => {
    if (options?.waitBeforeSettle) {
      await new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(fallbackTimer);
          voiceExitSettleTimers.delete(fallbackTimer);
          voiceExitWaitResolvers.delete(finish);
          resolve();
        };

        const fallbackTimer = setTimeout(finish, 250);
        voiceExitSettleTimers.add(fallbackTimer);
        voiceExitWaitResolvers.add(finish);

        Promise.resolve(options.waitBeforeSettle).then(finish, finish);
      });
    }

    if (mySeq !== voiceExitRecoverySeq || options?.isStillInVoice?.()) {
      return;
    }

    setPlatformAudioSessionType('playback', { forceCycle: true });
    await cycleSharedAudioContextForRouteReset();

    if (mySeq !== voiceExitRecoverySeq || options?.isStillInVoice?.()) {
      return;
    }

    invokeVoiceExitRecoveryCallbacks('post-settle');

    for (const delayMs of [90, 260]) {
      const timerId = setTimeout(() => {
        voiceExitSettleTimers.delete(timerId);
        if (mySeq !== voiceExitRecoverySeq || options?.isStillInVoice?.()) {
          return;
        }
        setPlatformAudioSessionType('playback', { forceCycle: true });
        invokeVoiceExitRecoveryCallbacks('post-settle');
      }, delayMs);
      voiceExitSettleTimers.add(timerId);
    }
  })();
}

/**
 * Returns the persistent pre-unlocked `<audio playsInline>` singleton element used for
 * direct YouTube audio streaming (Layer 2) on iOS Safari, Android & Standalone PWA.
 */
export function getSharedUnlockedAudioElement(): HTMLAudioElement | null {
  if (typeof document === 'undefined') {
    return null;
  }
  if (!sharedUnlockedAudioEl) {
    const el = document.createElement('audio');
    applyInlineAudioAttributes(el);
    el.preload = 'auto';
    el.setAttribute('preload', 'auto');
    el.setAttribute('data-testid', 'youtube-direct-audio');
    el.style.display = 'none';
    sharedUnlockedAudioEl = el;
  }
  if (document.body && !sharedUnlockedAudioEl.isConnected) {
    try {
      document.body.appendChild(sharedUnlockedAudioEl);
    } catch {
      // Ignore synthetic DOM environments without appendChild support
    }
  }
  return sharedUnlockedAudioEl;
}

export function acquireSharedUnlockedAudio(owner: symbol): HTMLAudioElement | null {
  const el = getSharedUnlockedAudioElement();
  if (!el) return null;
  sharedAudioActiveOwner = owner;
  return el;
}

export function releaseSharedUnlockedAudio(owner: symbol): void {
  if (sharedAudioActiveOwner !== owner) return;
  sharedAudioActiveOwner = null;
  if (sharedUnlockedAudioEl) {
    try {
      sharedUnlockedAudioEl.pause();
      sharedUnlockedAudioEl.removeAttribute('src');
      sharedUnlockedAudioEl.playbackRate = 1;
    } catch {
      // Ignore teardown errors
    }
  }
}

export function getSharedHtml5AudioElement(): HTMLAudioElement | null {
  if (typeof document === 'undefined') return null;
  if (!sharedHtml5AudioEl) {
    const el = document.createElement('audio');
    applyInlineAudioAttributes(el);
    el.preload = 'auto';
    el.crossOrigin = 'anonymous';
    el.dataset.testid = 'html5-audio-element';
    el.style.display = 'none';
    sharedHtml5AudioEl = el;
  }
  if (!sharedHtml5AudioEl.isConnected) document.body?.appendChild(sharedHtml5AudioEl);
  return sharedHtml5AudioEl;
}

export function acquireSharedHtml5Audio(owner: symbol): HTMLAudioElement | null {
  const el = getSharedHtml5AudioElement();
  if (el) sharedHtml5AudioOwner = owner;
  return el;
}

export function releaseSharedHtml5Audio(owner: symbol): void {
  if (sharedHtml5AudioOwner !== owner) return;
  sharedHtml5AudioOwner = null;
  if (sharedHtml5AudioEl) clearSharedMedia(sharedHtml5AudioEl);
}

function clearSharedMedia(el: HTMLAudioElement): void {
  el.pause();
  el.removeAttribute('src');
  el.defaultPlaybackRate = 1;
  el.playbackRate = 1;
}

function removeSharedHtml5Audio(): void {
  if (sharedHtml5AudioEl) {
    clearSharedMedia(sharedHtml5AudioEl);
    sharedHtml5AudioEl.remove();
  }
  sharedHtml5AudioEl = null;
  sharedHtml5AudioOwner = null;
  sharedHtml5AudioPrimed = false;
}

export const FORCE_BG_AUDIO_STORAGE_KEY = 'nnc_force_bg_audio';
const backgroundAudioListeners = new Set<(enabled: boolean) => void>();
let forceBackgroundAudio: boolean | undefined;

export function getForceBackgroundAudio(): boolean {
  try {
    return forceBackgroundAudio ?? (window.localStorage.getItem(FORCE_BG_AUDIO_STORAGE_KEY) === '1');
  } catch {
    return forceBackgroundAudio ?? false;
  }
}

export function setForceBackgroundAudio(enabled: boolean): void {
  if (enabled === getForceBackgroundAudio()) return;
  forceBackgroundAudio = enabled;
  try {
    window.localStorage.setItem(FORCE_BG_AUDIO_STORAGE_KEY, enabled ? '1' : '0');
    forceBackgroundAudio = undefined;
  } catch {
    // Keep the session preference when storage is unavailable.
  }
  for (const listener of backgroundAudioListeners) listener(enabled);
}

export function subscribeForceBackgroundAudio(listener: (enabled: boolean) => void): () => void {
  backgroundAudioListeners.add(listener);
  return () => { backgroundAudioListeners.delete(listener); };
}

export function shouldPreferDirectAudioStream(): boolean {
  return detectPlatformCapabilities().isMobile || isStandaloneDisplayMode() || getForceBackgroundAudio();
}

export function isSharedAudioPrimed(): boolean {
  return sharedAudioPrimed;
}

/**
 * Detects Standalone PWA display mode (`Add to Home Screen` on iOS Safari `navigator.standalone`
 * or standard `(display-mode: standalone)` media query).
 */
export function isStandaloneDisplayMode(
  win: (Window & typeof globalThis) | undefined = typeof window !== 'undefined' ? window : undefined,
  nav?: (NavigatorLike & { standalone?: boolean }) | null
): boolean {
  const effectiveNav =
    nav === undefined
      ? typeof navigator !== 'undefined'
        ? (navigator as unknown as NavigatorLike & { standalone?: boolean })
        : undefined
      : nav ?? undefined;

  if (effectiveNav?.standalone === true) {
    return true;
  }
  if (win && typeof win.matchMedia === 'function') {
    try {
      if (win.matchMedia('(display-mode: standalone)')?.matches) {
        return true;
      }
    } catch {
      // Ignore matchMedia errors in partial mocks
    }
  }
  return false;
}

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
 * Tears down body-mounted platform audio & YouTube singletons when Sleep Timer shuts down:
 * - Pauses both shared audio elements, clears their sources, removes them from the DOM, and resets
 *   primed/owner/unlocked state (notifying `unlockListeners` with `false`) so `document.querySelectorAll('audio').length === 0`
 *   during `<SleepShutdownScreen />` and subsequent wake gestures cleanly re-create & re-prime it.
 * - Suspends `sharedAudioContext` if currently `'running'`.
 * - Invokes registered sleep cleanup callbacks (e.g. pausing `singletonPlayer` & hiding `#nnc-yt-singleton-host`).
 */
export function teardownPlatformAudioForSleep(): void {
  audioUnlockGeneration += 1;
  voiceCaptureActive = false;
  removeSharedHtml5Audio();
  cancelVoiceExitAudioRecovery();
  if (sharedUnlockedAudioEl) {
    try {
      sharedUnlockedAudioEl.pause();
      sharedUnlockedAudioEl.removeAttribute('src');
      sharedUnlockedAudioEl.playbackRate = 1;
      sharedUnlockedAudioEl.remove();
    } catch {
      // Ignore DOM cleanup errors
    }
  }
  if (typeof document !== 'undefined') {
    try {
      const strayEls = document.querySelectorAll<HTMLAudioElement>(
        'audio[data-testid="youtube-direct-audio"]'
      );
      for (const el of Array.from(strayEls)) {
        el.pause();
        el.removeAttribute('src');
        el.remove();
      }
    } catch {
      // Ignore synthetic DOM errors
    }
  }

  sharedUnlockedAudioEl = null;
  sharedAudioPrimed = false;
  sharedAudioActiveOwner = null;
  audioUnlockedState = false;
  notifyAudioUnlockListeners(false);

  if (sharedAudioContext && String(sharedAudioContext.state) === 'running') {
    try {
      if (typeof sharedAudioContext.suspend === 'function') {
        const maybePromise = sharedAudioContext.suspend();
        if (maybePromise && typeof maybePromise.catch === 'function') {
          void maybePromise.catch(() => {});
        }
      }
    } catch {
      // Ignore suspend errors in partial AudioContext mocks
    }
  }

  invokeSleepCleanupCallbacks();
}

/**
 * Resets internal singleton state for unit tests.
 */
export function resetPlatformAudioForTests(): void {
  audioUnlockGeneration += 1;
  voiceCaptureActive = false;
  removeSharedHtml5Audio();
  cancelVoiceExitAudioRecovery();
  if (sharedAudioContext && sharedAudioContext.state !== 'closed') {
    try {
      if (typeof sharedAudioContext.close === 'function') {
        void sharedAudioContext.close().catch(() => {});
      }
    } catch {
      // Ignore close errors in mocks
    }
  }
  if (sharedUnlockedAudioEl) {
    try {
      sharedUnlockedAudioEl.pause();
      sharedUnlockedAudioEl.removeAttribute('src');
      sharedUnlockedAudioEl.remove();
    } catch {
      // Ignore DOM cleanup errors
    }
  }
  sharedAudioContext = null;
  sharedAudioContextCtor = null;
  sharedUnlockedAudioEl = null;
  sharedAudioPrimed = false;
  sharedAudioActiveOwner = null;
  audioUnlockedState = false;
  forceBackgroundAudio = undefined;
  backgroundAudioListeners.clear();
  unlockListeners.clear();
  syncGestureUnlockCallbacks.clear();
  sleepCleanupCallbacks.clear();
  voiceExitRecoveryCallbacks.clear();
}

function primeSharedAudioSynchronously(audioEl: HTMLAudioElement | null): boolean {
  if (!audioEl) return false;
  try {
    const existingAttrSrc = audioEl.getAttribute('src');
    if (!existingAttrSrc) {
      audioEl.src = SILENT_WAV_DATA_URI;
    }
    audioEl.muted = false;
    const playResult = audioEl.play();
    audioEl.pause();
    if (playResult && typeof (playResult as Promise<void>).catch === 'function') {
      void (playResult as Promise<void>).catch(() => {});
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Unlocks Web Audio (`AudioContext` / `webkitAudioContext`), shared `<audio playsInline>`,
 * and registered synchronous gesture callbacks (e.g. singleton `YT.Player`) on a user
 * tap/click gesture strictly BEFORE any `await` tick.
 */
export async function unlockPlatformAudio(): Promise<boolean> {
  const generation = audioUnlockGeneration;
  const AudioCtx = getAudioContextConstructor();
  let ctx: AudioContext | null = sharedAudioContext;
  let constructFailed = false;

  if (AudioCtx) {
    try {
      if (!ctx || ctx.state === 'closed' || sharedAudioContextCtor !== AudioCtx) {
        ctx = new AudioCtx();
        sharedAudioContext = ctx;
        sharedAudioContextCtor = AudioCtx;
      }
    } catch {
      ctx = null;
      constructFailed = true;
    }
  } else {
    ctx = null;
  }

  // 1. Synchronously resume AudioContext & start 1-sample silent buffer BEFORE any await
  let resumePromise: Promise<void> | null = null;
  if (ctx) {
    const stateStr = String(ctx.state ?? '');
    if (
      (stateStr === 'suspended' || stateStr === 'interrupted') &&
      typeof ctx.resume === 'function'
    ) {
      try {
        const maybePromise = ctx.resume();
        if (maybePromise && typeof maybePromise.then === 'function') {
          resumePromise = maybePromise;
        }
      } catch {
        resumePromise = null;
      }
    }

    try {
      if (
        typeof ctx.createBuffer === 'function' &&
        typeof ctx.createBufferSource === 'function'
      ) {
        const sampleRate =
          typeof ctx.sampleRate === 'number' &&
          Number.isFinite(ctx.sampleRate) &&
          ctx.sampleRate > 0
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
  }

  // 2. Synchronously prime the shared native <audio playsInline> element if idle BEFORE any await
  if (!sharedAudioActiveOwner && !sharedAudioPrimed) {
    sharedAudioPrimed = primeSharedAudioSynchronously(getSharedUnlockedAudioElement());
  }
  if (!sharedHtml5AudioOwner && !sharedHtml5AudioPrimed) {
    sharedHtml5AudioPrimed = primeSharedAudioSynchronously(getSharedHtml5AudioElement());
  }

  // 3. Synchronously invoke all registered gesture-unlock callbacks BEFORE any await
  invokeSyncGestureUnlockCallbacks();

  // Now safe to await AudioContext resume completion
  if (resumePromise) {
    try {
      await resumePromise;
    } catch {
      // Ignore if browser still requires another direct gesture
    }
  }

  if (generation !== audioUnlockGeneration) return false;

  if (!AudioCtx) {
    if (!audioUnlockedState) {
      audioUnlockedState = true;
      notifyAudioUnlockListeners(true);
    }
    return true;
  }

  if (constructFailed || !ctx) {
    if (!audioUnlockedState) {
      audioUnlockedState = true;
      notifyAudioUnlockListeners(true);
    }
    return false;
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
    safeSetActionHandler(mediaSession, 'previoustrack', null);
    safeSetActionHandler(mediaSession, 'seekbackward', null);
    safeSetActionHandler(mediaSession, 'seekforward', null);
    safeSetActionHandler(mediaSession, 'seekto', null);
    try { mediaSession.setPositionState?.(); } catch { /* Optional API. */ }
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

  const offset = options.defaultSeekOffsetSec ?? 10;
  const seek = (targetSec: number) => {
    if (options.onSeek) options.onSeek(targetSec);
    else socket?.emit('playback:seek', { positionSec: targetSec });
  };
  safeSetActionHandler(mediaSession, 'previoustrack', isLiveTabStream ? null : () => {
    if (options.onPrevious) options.onPrevious();
    else seek(0);
  });
  safeSetActionHandler(mediaSession, 'seekbackward', isLiveTabStream ? null : (details) => {
    const seconds = details?.seekOffset ?? offset;
    if (options.onSeekBackward) options.onSeekBackward(seconds);
    else seek(Math.max(0, (positionSec ?? 0) - seconds));
  });
  safeSetActionHandler(mediaSession, 'seekforward', isLiveTabStream ? null : (details) => {
    const seconds = details?.seekOffset ?? offset;
    if (options.onSeekForward) options.onSeekForward(seconds);
    else seek(Math.min(durationSec && durationSec > 0 ? durationSec : Infinity, (positionSec ?? 0) + seconds));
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

  if (isLiveTabStream) {
    try { mediaSession.setPositionState?.(); } catch { /* Optional API. */ }
  } else {
    updateMediaSessionPosition({ positionSec, durationSec, playbackRate }, mediaSession);
  }
}

export function updateMediaSessionPosition(
  { positionSec, durationSec, playbackRate }: Pick<SyncMediaSessionOptions, 'positionSec' | 'durationSec' | 'playbackRate'>,
  mediaSession: Partial<MediaSession> | undefined = typeof navigator === 'undefined' ? undefined : navigator.mediaSession
): void {
  if (!mediaSession) return;
  if (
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
