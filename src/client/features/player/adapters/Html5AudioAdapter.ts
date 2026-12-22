import type { TrackItem } from '../../../../shared/types.js';
import {
  acquireSharedHtml5Audio,
  releaseSharedHtml5Audio,
  applyInlineAudioAttributes,
  detectPlatformCapabilities,
  isStandaloneDisplayMode,
  resolvePlatformAudioUrl,
} from '../../../lib/platformAudio.js';
import {
  buildAudioProxyUrl,
  clamp01,
  DEFAULT_USER_VOLUME,
  isAbortPlaybackError,
  isAutoplayBlockedError,
} from '../syncMath.js';
import type { PlayerAdapter, PlayerAdapterCallbacks } from './types.js';

function isJsdomEnv(): boolean {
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

// One monitor per direct stream. A metadata seek or a play() resolution alone
// does not prove the replacement connection is delivering audio.
export function monitorDirectAudio(
  audio: HTMLAudioElement,
  active: () => boolean,
  reload: (position: number, attempt: number) => void,
  fallback: (position: number) => void,
  timeoutMs?: number,
  limit = 1,
) {
  let position = 0;
  let advancedAt = Date.now();
  let waiting = false;
  let attempts = 0;
  let lastRetry = -Infinity;
  let reconnecting = false;
  let deadline: ReturnType<typeof setTimeout> | undefined;

  function reset() {
    clearTimeout(deadline);
    reconnecting = waiting = false;
    advancedAt = Date.now();
  }
  function recover() {
    reset();
    const now = Date.now();
    if (now - lastRetry >= 20000) attempts = 0;
    if (attempts >= limit) {
      fallback(position);
      return;
    }
    lastRetry = now;
    reconnecting = true;
    deadline = setTimeout(() => {
      if (active()) recover();
      else reset();
    }, 3500);
    reload(position, ++attempts);
  }
  function sample() {
    const time = audio.currentTime;
    if (!active()) {
      reset();
      return;
    }
    // Room sync can seek ahead every second while the stream is starved.
    // A pending seek is not playback progress and must not reset the stall timer.
    if (audio.seeking || (reconnecting && time < position + 0.05)) return;
    if (Number.isFinite(time) && Math.abs(time - position) >= 0.05) {
      position = time;
      reset();
    }
  }
  function stalled() {
    sample();
    waiting = true;
  }
  const timer = timeoutMs !== undefined || !isJsdomEnv() ? setInterval(() => {
    sample();
    if (!active() || reconnecting) return;
    if (audio.paused && !waiting) advancedAt = Date.now();
    else if (Date.now() - advancedAt >= (timeoutMs ?? 5500)) recover();
  }, 250) : undefined;
  audio.addEventListener('timeupdate', sample);
  audio.addEventListener('playing', sample);
  audio.addEventListener('waiting', stalled);
  audio.addEventListener('stalled', stalled);
  return {
    interrupted(duration: number) {
      if (!active()) return false;
      // Before metadata, currentTime can just be a requested seek.
      if ((audio.ended || audio.readyState >= 1) && audio.currentTime > 0) position = audio.currentTime;
      const expected = Number.isFinite(duration) && duration > 0 ? duration : audio.duration;
      if (!Number.isFinite(expected) || expected <= 15 || position <= 0 || position >= expected - 5) return false;
      recover();
      return true;
    },
    dispose() {
      reset();
      clearInterval(timer);
      audio.removeEventListener('timeupdate', sample);
      audio.removeEventListener('playing', sample);
      audio.removeEventListener('waiting', stalled);
      audio.removeEventListener('stalled', stalled);
    },
  };
}

export class Html5AudioAdapter implements PlayerAdapter {
  public readonly kind = 'html5' as const;

  private readonly ownerToken = Symbol('html5-audio');
  private readonly audio: HTMLAudioElement;
  private readonly callbacks: PlayerAdapterCallbacks;
  private monitor?: ReturnType<typeof monitorDirectAudio>;
  private originalUrl = '';
  private resolvedUrl = '';
  private fallbackDurationSec = 0;
  private retriedWithProxy = false;
  private pendingSeekSec: number | null = null;
  private wantsPlay = false;
  private volume = DEFAULT_USER_VOLUME;
  private playbackRate = 1;
  private loadGeneration = 0;
  private isRebindingAudioRoute = false;
  private rebindClearTimer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;

  private clearRebindGuard(): void {
    this.isRebindingAudioRoute = false;
    if (this.rebindClearTimer !== null) {
      clearTimeout(this.rebindClearTimer);
      this.rebindClearTimer = null;
    }
  }

  private applyPitchPreservation(): void {
    const media = this.audio as HTMLAudioElement & {
      preservesPitch?: boolean;
      mozPreservesPitch?: boolean;
      webkitPreservesPitch?: boolean;
    };
    try {
      if ('preservesPitch' in media) media.preservesPitch = true;
      if ('mozPreservesPitch' in media) media.mozPreservesPitch = true;
      if ('webkitPreservesPitch' in media) media.webkitPreservesPitch = true;
    } catch {
      // ignore read-only properties in synthetic environments
    }
  }

  private readonly handleLoadedMetadata = () => {
    if (this.destroyed) return;
    this.clearRebindGuard();
    this.applyPitchPreservation();
    if (Math.abs(this.audio.playbackRate - this.playbackRate) > 0.0005) {
      try {
        this.audio.playbackRate = this.playbackRate;
      } catch {
        // ignore
      }
    }
    if (this.pendingSeekSec !== null) {
      const target = this.pendingSeekSec;
      this.pendingSeekSec = null;
      try {
        this.audio.currentTime = target;
      } catch {
        // ignore if media not yet seekable
      }
    }
    const dur = this.getDuration();
    if (dur > 0) {
      this.callbacks.onDurationChange?.(dur);
    }
    this.callbacks.onReady?.();
  };

  private readonly handleDurationChange = () => {
    if (this.destroyed) return;
    const dur = this.getDuration();
    if (dur > 0) {
      this.callbacks.onDurationChange?.(dur);
    }
  };

  private readonly handleTimeUpdate = () => {
    if (this.destroyed) return;
    this.clearRebindGuard();
    this.callbacks.onTimeUpdate?.(this.getCurrentTime());
  };

  private readonly handleEnded = () => {
    if (this.destroyed || this.monitor?.interrupted(this.fallbackDurationSec)) return;
    this.wantsPlay = false;
    this.callbacks.onEnded?.();
  };

  private readonly handleError = () => {
    if (this.destroyed || !this.originalUrl || this.isRebindingAudioRoute) return;

    if (!this.retriedWithProxy) {
      const proxiedUrl = buildAudioProxyUrl(this.originalUrl);
      if (proxiedUrl) {
        this.retriedWithProxy = true;
        const resumeSec =
          this.pendingSeekSec ??
          (Number.isFinite(this.audio.currentTime) && this.audio.currentTime > 0
            ? this.audio.currentTime
            : 0);
        this.pendingSeekSec = resumeSec > 0 ? resumeSec : null;
        this.resolvedUrl = proxiedUrl;
        this.audio.src = proxiedUrl;
        this.callbacks.onProxyRetry?.(proxiedUrl);

        if (this.wantsPlay) {
          void this.play().catch((err: unknown) => {
            if (isAutoplayBlockedError(err)) {
              this.callbacks.onAutoplayBlocked?.();
            }
          });
        }
        return;
      }
    }

    this.callbacks.onError?.('Không thể tải hoặc phát nguồn âm thanh này.');
  };

  constructor(_container: HTMLElement | null, callbacks: PlayerAdapterCallbacks = {}, private readonly options: { audioStallTimeoutMs?: number } = {}) {
    this.callbacks = callbacks;
    const audio = acquireSharedHtml5Audio(this.ownerToken);
    if (!audio) throw new Error('HTML audio requires a document.');
    this.audio = audio;
    this.applyPitchPreservation();
    this.audio.volume = this.volume;
    this.audio.muted = this.volume <= 0;

    this.audio.addEventListener('loadedmetadata', this.handleLoadedMetadata);
    this.audio.addEventListener('durationchange', this.handleDurationChange);
    this.audio.addEventListener('timeupdate', this.handleTimeUpdate);
    this.audio.addEventListener('ended', this.handleEnded);
    this.audio.addEventListener('error', this.handleError);


  }

  public getActiveLayer() { return 'audio' as const; }

  public isPaused(): boolean { return this.audio.paused; }

  public getAudioElement(): HTMLAudioElement {
    return this.audio;
  }

  public async load(track: TrackItem, startPositionSec = 0): Promise<void> {
    if (this.destroyed) return;
    this.clearRebindGuard();

    this.loadGeneration += 1;
    this.pause();
    this.originalUrl = track.url;
    const resolvedUrl = resolvePlatformAudioUrl(track.url);
    this.resolvedUrl = resolvedUrl;
    this.fallbackDurationSec =
      typeof track.durationSec === 'number' && Number.isFinite(track.durationSec) && track.durationSec > 0
        ? track.durationSec
        : 0;
    this.retriedWithProxy = false;
    this.wantsPlay = false;

    const safeStart = Number.isFinite(startPositionSec) ? Math.max(0, startPositionSec) : 0;
    this.pendingSeekSec = safeStart > 0 ? safeStart : null;

    this.audio.crossOrigin = 'anonymous';
    this.audio.preload = 'auto';
    applyInlineAudioAttributes(this.audio);
    this.applyPitchPreservation();
    this.audio.volume = this.volume;
    this.playbackRate = 1;
    this.monitor?.dispose();
    this.audio.src = resolvedUrl;
    this.monitor = monitorDirectAudio(this.audio, () => this.wantsPlay, (pos, n) => {
      this.pendingSeekSec = pos;
      const url = this.resolvedUrl.split('#')[0];
      this.audio.src = url + (url.includes('?') ? '&' : '?') + 'retry=' + n;
      safeReloadMediaElement(this.audio);
      void this.audio.play().catch(() => {});
    }, () => {
      this.wantsPlay = false;
      this.callbacks.onError?.('Không thể tải hoặc phát nguồn âm thanh này.');
    }, this.options.audioStallTimeoutMs, 2);
    try {
      this.audio.playbackRate = 1;
    } catch {
      // ignore
    }

    if (safeStart >= 0) {
      try {
        this.audio.currentTime = safeStart;
      } catch {
        // will re-apply on loadedmetadata
      }
    }

    if (this.fallbackDurationSec > 0) {
      this.callbacks.onDurationChange?.(this.fallbackDurationSec);
    }
  }

  public async play(): Promise<void> {
    if (this.destroyed) return;
    const generation = this.loadGeneration;
    this.wantsPlay = true;
    this.audio.volume = this.volume;
    this.audio.muted = this.volume <= 0;

    if (!this.retriedWithProxy && this.originalUrl) {
      const latestResolved = resolvePlatformAudioUrl(this.originalUrl);
      if (latestResolved && latestResolved !== this.resolvedUrl) {
        this.resolvedUrl = latestResolved;
        this.audio.src = latestResolved;
      }
    }

    try {
      const playPromise = this.audio.play();
      if (playPromise && typeof playPromise.then === 'function') {
        await playPromise;
      }
    } catch (err: unknown) {
      if (this.destroyed || generation !== this.loadGeneration || isAbortPlaybackError(err)) {
        return;
      }
      if (isAutoplayBlockedError(err)) {
        throw err;
      }
      // If external media failed with NotSupportedError before error event fired, try proxy once
      if (!this.retriedWithProxy && this.originalUrl) {
        const proxiedUrl = buildAudioProxyUrl(this.originalUrl);
        if (proxiedUrl) {
          this.retriedWithProxy = true;
          this.audio.src = proxiedUrl;
          this.callbacks.onProxyRetry?.(proxiedUrl);
          try {
            const retryPromise = this.audio.play();
            if (retryPromise && typeof retryPromise.then === 'function') {
              await retryPromise;
            }
            return;
          } catch (retryErr: unknown) {
            if (this.destroyed || generation !== this.loadGeneration || isAbortPlaybackError(retryErr)) return;
            if (isAutoplayBlockedError(retryErr)) throw retryErr;
          }
        }
      }
      this.callbacks.onError?.('Không thể phát nguồn âm thanh này.');
    }
  }

  public pause(): void {
    if (this.destroyed) return;
    this.wantsPlay = false;
    if (!this.audio.paused) {
      try {
        this.audio.pause();
      } catch {
        // ignore environments without HTMLMediaElement.pause
      }
    }
  }

  public seekTo(positionSec: number): void {
    if (this.destroyed) return;
    const target = Number.isFinite(positionSec) ? Math.max(0, positionSec) : 0;
    if (this.audio.readyState < 1) {
      this.pendingSeekSec = target;
    } else {
      this.pendingSeekSec = null;
    }
    try {
      this.audio.currentTime = target;
    } catch {
      this.pendingSeekSec = target;
    }
  }

  public getCurrentTime(): number {
    if (this.destroyed) return 0;
    const current = this.audio.currentTime;
    if (Number.isFinite(current) && current >= 0) {
      if (current === 0 && this.pendingSeekSec !== null && this.audio.readyState < 1) {
        return this.pendingSeekSec;
      }
      return current;
    }
    return this.pendingSeekSec ?? 0;
  }

  public getDuration(): number {
    if (this.destroyed) return 0;
    const dur = this.audio.duration;
    if (Number.isFinite(dur) && dur > 0) {
      return dur;
    }
    return this.fallbackDurationSec;
  }

  public setVolume(effectiveVolume: number): void {
    this.volume = clamp01(effectiveVolume, DEFAULT_USER_VOLUME);
    if (!this.destroyed) {
      this.audio.volume = this.volume;
      this.audio.muted = this.volume <= 0;
    }
  }

  public recoverAudioOutput(options: {
    phase: 'gesture-sync' | 'post-settle';
    effectiveVolume: number;
    targetPositionSec?: number;
  }): void {
    if (this.destroyed) return;
    this.volume = clamp01(options.effectiveVolume, DEFAULT_USER_VOLUME);

    if (
      options.phase === 'gesture-sync' &&
      this.wantsPlay &&
      this.resolvedUrl &&
      !isJsdomEnv() &&
      (detectPlatformCapabilities().isMobile || isStandaloneDisplayMode())
    ) {
      const resumeSec =
        typeof options.targetPositionSec === 'number' &&
        Number.isFinite(options.targetPositionSec) &&
        options.targetPositionSec > 0
          ? options.targetPositionSec
          : this.getCurrentTime();
      this.pendingSeekSec = resumeSec > 0 ? resumeSec : null;
      this.clearRebindGuard();
      this.isRebindingAudioRoute = true;

      try {
        this.audio.pause();
      } catch {
        // ignore
      }
      this.audio.src = this.resolvedUrl;
      safeReloadMediaElement(this.audio);
      applyInlineAudioAttributes(this.audio);
      this.applyPitchPreservation();
      nudgeElementHardwareVolume(this.audio, this.volume);
      try {
        this.audio.playbackRate = this.playbackRate;
        if (resumeSec > 0) {
          this.audio.currentTime = resumeSec;
        }
      } catch {
        // pendingSeekSec will apply on loadedmetadata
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
        const playPromise = this.audio.play();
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

    nudgeElementHardwareVolume(this.audio, this.volume);
    if (this.wantsPlay && this.audio.paused) {
      try {
        const playPromise = this.audio.play();
        if (playPromise && typeof playPromise.catch === 'function') {
          void playPromise.catch(() => {});
        }
      } catch {
        // ignore
      }
    }
  }

  public setPlaybackRate(rate: number): void {
    const safeRate = Number.isFinite(rate) ? Math.max(0.5, Math.min(2, rate)) : 1;
    this.playbackRate = Math.round(safeRate * 10000) / 10000;
    if (!this.destroyed && Math.abs(this.audio.playbackRate - this.playbackRate) > 0.0005) {
      try {
        this.audio.playbackRate = this.playbackRate;
      } catch {
        // ignore environments without playbackRate setter
      }
    }
  }

  public getPlaybackRate(): number {
    if (this.destroyed) return 1;
    return this.playbackRate;
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.monitor?.dispose();
    this.destroyed = true;
    this.wantsPlay = false;
    this.clearRebindGuard();

    this.audio.removeEventListener('loadedmetadata', this.handleLoadedMetadata);
    this.audio.removeEventListener('durationchange', this.handleDurationChange);
    this.audio.removeEventListener('timeupdate', this.handleTimeUpdate);
    this.audio.removeEventListener('ended', this.handleEnded);
    this.audio.removeEventListener('error', this.handleError);

    releaseSharedHtml5Audio(this.ownerToken);
  }
}
