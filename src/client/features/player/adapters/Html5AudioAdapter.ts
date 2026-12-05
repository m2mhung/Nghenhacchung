import type { TrackItem } from '../../../../shared/types.js';
import {
  applyInlineAudioAttributes,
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

export class Html5AudioAdapter implements PlayerAdapter {
  public readonly kind = 'html5' as const;

  private readonly audio: HTMLAudioElement;
  private readonly callbacks: PlayerAdapterCallbacks;
  private originalUrl = '';
  private resolvedUrl = '';
  private fallbackDurationSec = 0;
  private retriedWithProxy = false;
  private pendingSeekSec: number | null = null;
  private wantsPlay = false;
  private volume = DEFAULT_USER_VOLUME;
  private playbackRate = 1;
  private destroyed = false;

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
    this.callbacks.onTimeUpdate?.(this.getCurrentTime());
  };

  private readonly handleEnded = () => {
    if (this.destroyed) return;
    this.wantsPlay = false;
    this.callbacks.onEnded?.();
  };

  private readonly handleError = () => {
    if (this.destroyed || !this.originalUrl) return;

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

  constructor(container: HTMLElement | null, callbacks: PlayerAdapterCallbacks = {}) {
    this.callbacks = callbacks;
    this.audio = document.createElement('audio');
    this.audio.preload = 'auto';
    this.audio.crossOrigin = 'anonymous';
    applyInlineAudioAttributes(this.audio);
    this.applyPitchPreservation();
    this.audio.setAttribute('data-testid', 'html5-audio-element');
    this.audio.style.display = 'none';
    this.audio.volume = this.volume;

    this.audio.addEventListener('loadedmetadata', this.handleLoadedMetadata);
    this.audio.addEventListener('durationchange', this.handleDurationChange);
    this.audio.addEventListener('timeupdate', this.handleTimeUpdate);
    this.audio.addEventListener('ended', this.handleEnded);
    this.audio.addEventListener('error', this.handleError);

    const host = container ?? document.body;
    host.appendChild(this.audio);
  }

  public getAudioElement(): HTMLAudioElement {
    return this.audio;
  }

  public async load(track: TrackItem, startPositionSec = 0): Promise<void> {
    if (this.destroyed) return;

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
    this.audio.src = resolvedUrl;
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
    this.wantsPlay = true;
    this.audio.volume = this.volume;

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
      if (isAbortPlaybackError(err)) {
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
            if (isAbortPlaybackError(retryErr)) return;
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
    this.destroyed = true;
    this.wantsPlay = false;

    this.audio.removeEventListener('loadedmetadata', this.handleLoadedMetadata);
    this.audio.removeEventListener('durationchange', this.handleDurationChange);
    this.audio.removeEventListener('timeupdate', this.handleTimeUpdate);
    this.audio.removeEventListener('ended', this.handleEnded);
    this.audio.removeEventListener('error', this.handleError);

    if (!this.audio.paused) {
      try {
        this.audio.pause();
      } catch {
        // ignore
      }
    }
    this.audio.removeAttribute('src');
    this.audio.remove();
  }
}
