import type { TrackItem } from '../../../../shared/types.js';
import { applyInlineAudioAttributes } from '../../../lib/platformAudio.js';
import {
  clamp01,
  DEFAULT_USER_VOLUME,
  isAbortPlaybackError,
  isAutoplayBlockedError,
} from '../syncMath.js';
import type { PlayerAdapter, PlayerAdapterCallbacks } from './types.js';

/**
 * Adapter for live WebRTC Tab Audio streams (`sourceType === 'tab-stream'`).
 * Coordinates seamlessly with `CommsPanel`:
 * - If `CommsPanel` already attached `window.__ngheNhacTabAudioStream` to an `<audio>` element,
 *   synchronizes local volume & voice auto-ducking directly onto that `<audio>` without duplicating output.
 * - If `window.__ngheNhacTabAudioStream` is exposed without a bound `<audio>` element, plays it via
 *   an internal `<audio autoPlay playsInline>` element with full volume & autoplay-unlock support.
 */
export class TabStreamAudioAdapter implements PlayerAdapter {
  public readonly kind = 'tab-stream' as const;

  private readonly container: HTMLElement | null;
  private readonly callbacks: PlayerAdapterCallbacks;
  private ownAudio: HTMLAudioElement | null = null;
  private streamWatchTimer: number | null = null;
  private startedAtMs = Date.now();
  private baseOffsetSec = 0;
  private volume = DEFAULT_USER_VOLUME;
  private wantsPlay = false;
  private destroyed = false;

  constructor(container: HTMLElement | null, callbacks: PlayerAdapterCallbacks = {}) {
    this.container = container;
    this.callbacks = callbacks;
  }

  public getActiveLayer() { return 'audio' as const; }

  public isPaused(): boolean {
    const stream = window.__ngheNhacTabAudioStream;
    return (this.ownAudio ?? (stream && this.findExternalStreamAudioElement(stream)))?.paused ?? !this.wantsPlay;
  }

  private findExternalStreamAudioElement(stream: MediaStream): HTMLAudioElement | null {
    const allAudios = document.querySelectorAll('audio');
    for (const el of allAudios) {
      if (el === this.ownAudio) continue;
      if (el.srcObject === stream) {
        return el;
      }
    }
    return null;
  }

  private ensureOwnAudio(): HTMLAudioElement {
    if (!this.ownAudio) {
      const audio = document.createElement('audio');
      audio.autoplay = true;
      applyInlineAudioAttributes(audio);
      audio.setAttribute('data-testid', 'tab-stream-audio-element');
      audio.style.display = 'none';
      audio.volume = this.volume;
      (this.container ?? document.body).appendChild(audio);
      this.ownAudio = audio;
    }
    return this.ownAudio;
  }

  private syncStreamAttachment(): HTMLAudioElement | null {
    if (this.destroyed || typeof window === 'undefined') return null;
    const stream = window.__ngheNhacTabAudioStream ?? null;
    if (!stream) {
      if (this.ownAudio && this.ownAudio.srcObject) {
        this.ownAudio.srcObject = null;
      }
      return null;
    }

    const externalEl = this.findExternalStreamAudioElement(stream);
    if (externalEl) {
      // CommsPanel owns playback element; detach our own to prevent double audio, and apply volume/ducking
      if (this.ownAudio && this.ownAudio.srcObject) {
        this.ownAudio.srcObject = null;
      }
      applyInlineAudioAttributes(externalEl);
      externalEl.volume = this.volume;
      externalEl.muted = this.volume <= 0;
      return externalEl;
    }

    const own = this.ensureOwnAudio();
    if (own.srcObject !== stream) {
      own.srcObject = stream;
    }
    own.volume = this.volume;
    own.muted = this.volume <= 0;
    return own;
  }

  public async load(_track: TrackItem, startPositionSec = 0): Promise<void> {
    if (this.destroyed) return;
    this.baseOffsetSec = Number.isFinite(startPositionSec) ? Math.max(0, startPositionSec) : 0;
    this.startedAtMs = Date.now();

    this.syncStreamAttachment();

    if (this.streamWatchTimer !== null) {
      window.clearInterval(this.streamWatchTimer);
    }
    this.streamWatchTimer = window.setInterval(() => {
      const targetEl = this.syncStreamAttachment();
      if (targetEl && this.wantsPlay && targetEl.paused) {
        try {
          const p = targetEl.play();
          if (p && typeof p.catch === 'function') {
            p.catch((err: unknown) => {
              if (isAutoplayBlockedError(err)) {
                this.callbacks.onAutoplayBlocked?.();
              }
            });
          }
        } catch {
          // ignore
        }
      }
    }, 400);

    this.callbacks.onReady?.();
  }

  public async play(): Promise<void> {
    if (this.destroyed) return;
    this.wantsPlay = true;
    const activeAudio = this.syncStreamAttachment();
    if (!activeAudio) return;

    activeAudio.volume = this.volume;
    if (activeAudio.paused) {
      try {
        const p = activeAudio.play();
        if (p && typeof p.then === 'function') {
          await p;
        }
      } catch (err: unknown) {
        if (isAbortPlaybackError(err)) return;
        if (isAutoplayBlockedError(err)) throw err;
      }
    }
  }

  public pause(): void {
    if (this.destroyed) return;
    this.wantsPlay = false;
    if (this.ownAudio && !this.ownAudio.paused) {
      try {
        this.ownAudio.pause();
      } catch {
        // ignore
      }
    }
  }

  public seekTo(_positionSec: number): void {
    // Live WebRTC tab broadcast is real-time and non-seekable
  }

  public getCurrentTime(): number {
    if (this.destroyed) return 0;
    return this.baseOffsetSec + Math.max(0, (Date.now() - this.startedAtMs) / 1000);
  }

  public getDuration(): number {
    return 0;
  }

  public setVolume(effectiveVolume: number): void {
    this.volume = clamp01(effectiveVolume, DEFAULT_USER_VOLUME);
    this.syncStreamAttachment();
  }

  public recoverAudioOutput(options: {
    phase: 'gesture-sync' | 'post-settle';
    effectiveVolume: number;
    targetPositionSec?: number;
  }): void {
    if (this.destroyed) return;
    this.volume = clamp01(options.effectiveVolume, DEFAULT_USER_VOLUME);
    const activeAudio = this.syncStreamAttachment();
    if (!activeAudio) return;

    if (this.volume <= 0) {
      activeAudio.volume = 0;
      activeAudio.muted = true;
    } else {
      activeAudio.muted = false;
      const preNudge =
        this.volume > 0.01
          ? Math.round((this.volume - 0.01) * 1000) / 1000
          : Math.min(1, Math.round((this.volume + 0.01) * 1000) / 1000);
      activeAudio.volume = preNudge;
      activeAudio.volume = this.volume;
    }

    if (this.wantsPlay && activeAudio.paused) {
      try {
        const p = activeAudio.play();
        if (p && typeof p.catch === 'function') {
          void p.catch(() => {});
        }
      } catch {
        // ignore
      }
    }
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.wantsPlay = false;

    if (this.streamWatchTimer !== null) {
      window.clearInterval(this.streamWatchTimer);
      this.streamWatchTimer = null;
    }

    if (this.ownAudio) {
      if (!this.ownAudio.paused) {
        try {
          this.ownAudio.pause();
        } catch {
          // ignore
        }
      }
      this.ownAudio.srcObject = null;
      this.ownAudio.remove();
      this.ownAudio = null;
    }
  }
}
