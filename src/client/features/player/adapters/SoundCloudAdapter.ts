import type { TrackItem } from '../../../../shared/types.js';
import { clamp01, DEFAULT_USER_VOLUME } from '../syncMath.js';
import type {
  PlayerAdapter,
  PlayerAdapterCallbacks,
  SoundCloudGlobalNamespace,
  SoundCloudWidgetInstance,
} from './types.js';

const SOUNDCLOUD_WIDGET_API_URL = 'https://w.soundcloud.com/player/api.js';

let soundCloudApiPromise: Promise<SoundCloudGlobalNamespace> | null = null;

export function resetSoundCloudLoaderForTests(): void {
  soundCloudApiPromise = null;
}

export function loadSoundCloudWidgetApi(): Promise<SoundCloudGlobalNamespace> {
  if (typeof window !== 'undefined' && window.SC?.Widget) {
    return Promise.resolve(window.SC);
  }
  if (soundCloudApiPromise) {
    return soundCloudApiPromise;
  }

  soundCloudApiPromise = new Promise<SoundCloudGlobalNamespace>((resolve, reject) => {
    if (typeof document === 'undefined') {
      soundCloudApiPromise = null;
      reject(new Error('Không có môi trường trình duyệt để tải SoundCloud API.'));
      return;
    }

    let settled = false;
    const finishResolve = (sc: SoundCloudGlobalNamespace) => {
      if (settled) return;
      settled = true;
      window.clearInterval(pollTimer);
      window.clearTimeout(timeoutTimer);
      resolve(sc);
    };

    const finishReject = (err: Error) => {
      if (settled) return;
      settled = true;
      soundCloudApiPromise = null;
      window.clearInterval(pollTimer);
      window.clearTimeout(timeoutTimer);
      reject(err);
    };

    const pollTimer = window.setInterval(() => {
      if (window.SC?.Widget) {
        finishResolve(window.SC);
      }
    }, 100);

    const timeoutTimer = window.setTimeout(() => {
      if (window.SC?.Widget) {
        finishResolve(window.SC);
      } else {
        finishReject(new Error('Quá thời gian tải trình phát SoundCloud.'));
      }
    }, 12000);

    const existingScript = document.querySelector<HTMLScriptElement>(
      `script[src="${SOUNDCLOUD_WIDGET_API_URL}"]`
    );
    if (!existingScript) {
      const script = document.createElement('script');
      script.src = SOUNDCLOUD_WIDGET_API_URL;
      script.async = true;
      script.dataset.nncSoundcloudApi = 'true';
      script.onload = () => {
        if (window.SC?.Widget) {
          finishResolve(window.SC);
        }
      };
      script.onerror = () => {
        finishReject(new Error('Không thể kết nối tới SoundCloud Widget API.'));
      };
      document.head.appendChild(script);
    }
  });

  return soundCloudApiPromise;
}

export class SoundCloudAdapter implements PlayerAdapter {
  public readonly kind = 'soundcloud' as const;

  private readonly container: HTMLElement | null;
  private readonly callbacks: PlayerAdapterCallbacks;
  private iframe: HTMLIFrameElement | null = null;
  private widget: SoundCloudWidgetInstance | null = null;
  private pollTimer: number | null = null;
  private ready = false;
  private destroyed = false;
  private wantsPlay = false;
  private currentPositionSec = 0;
  private pendingSeekSec: number | null = null;
  private durationSec = 0;
  private volume = DEFAULT_USER_VOLUME;

  constructor(container: HTMLElement | null, callbacks: PlayerAdapterCallbacks = {}) {
    this.container = container;
    this.callbacks = callbacks;
  }

  public async load(track: TrackItem, startPositionSec = 0): Promise<void> {
    if (this.destroyed) return;

    const safeStart = Number.isFinite(startPositionSec) ? Math.max(0, startPositionSec) : 0;
    this.currentPositionSec = safeStart;
    this.pendingSeekSec = safeStart > 0 ? safeStart : null;
    this.wantsPlay = false;
    this.durationSec =
      typeof track.durationSec === 'number' && Number.isFinite(track.durationSec) && track.durationSec > 0
        ? track.durationSec
        : 0;

    let sc: SoundCloudGlobalNamespace;
    try {
      sc = await loadSoundCloudWidgetApi();
    } catch (err: unknown) {
      if (!this.destroyed) {
        this.callbacks.onError?.(
          err instanceof Error ? err.message : 'Không thể khởi tạo trình phát SoundCloud.'
        );
      }
      return;
    }

    if (this.destroyed) return;

    this.cleanupWidget();

    const iframe = document.createElement('iframe');
    iframe.setAttribute('data-testid', 'soundcloud-player-iframe');
    iframe.setAttribute('allow', 'autoplay');
    iframe.title = `SoundCloud: ${track.title}`;
    iframe.width = '100%';
    iframe.height = '120';
    iframe.style.border = '0';
    iframe.style.position = 'absolute';
    iframe.style.width = '1px';
    iframe.style.height = '1px';
    iframe.style.opacity = '0';
    iframe.style.pointerEvents = 'none';
    iframe.src = `https://w.soundcloud.com/player/?url=${encodeURIComponent(
      track.url
    )}&auto_play=false&hide_related=true&show_comments=false&show_user=true&show_reposts=false&visual=false`;

    (this.container ?? document.body).appendChild(iframe);
    this.iframe = iframe;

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
        const widget = sc.Widget(iframe);
        this.widget = widget;
        const events = sc.Widget.Events;

        widget.bind(events.READY, () => {
          window.clearTimeout(readyFallbackTimer);
          if (this.destroyed) {
            done();
            return;
          }
          this.ready = true;
          this.applyVolumeToWidget();

          widget.getDuration((durationMs) => {
            if (!this.destroyed && Number.isFinite(durationMs) && durationMs > 0) {
              this.durationSec = durationMs / 1000;
              this.callbacks.onDurationChange?.(this.durationSec);
            }
          });

          if (this.pendingSeekSec !== null && this.pendingSeekSec > 0) {
            const targetMs = Math.round(this.pendingSeekSec * 1000);
            this.pendingSeekSec = null;
            widget.seekTo(targetMs);
          }

          if (this.wantsPlay) {
            widget.play();
          }

          this.startPositionPolling();
          this.callbacks.onReady?.();
          done();
        });

        widget.bind(events.PLAY_PROGRESS, (e) => {
          if (this.destroyed) return;
          if (e && typeof e.currentPosition === 'number' && Number.isFinite(e.currentPosition)) {
            this.currentPositionSec = e.currentPosition / 1000;
            this.callbacks.onTimeUpdate?.(this.currentPositionSec);
          }
        });

        widget.bind(events.FINISH, () => {
          if (this.destroyed) return;
          this.wantsPlay = false;
          this.callbacks.onEnded?.();
        });

        widget.bind(events.ERROR, () => {
          window.clearTimeout(readyFallbackTimer);
          if (!this.destroyed) {
            this.callbacks.onError?.('Không thể phát bài nhạc SoundCloud này.');
          }
          done();
        });
      } catch {
        window.clearTimeout(readyFallbackTimer);
        this.callbacks.onError?.('Lỗi kết nối khung phát SoundCloud.');
        done();
      }
    });
  }

  private startPositionPolling(): void {
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
    }
    this.pollTimer = window.setInterval(() => {
      if (this.destroyed || !this.widget || !this.ready) return;
      try {
        this.widget.getPosition((ms) => {
          if (!this.destroyed && Number.isFinite(ms) && ms >= 0) {
            this.currentPositionSec = ms / 1000;
          }
        });
      } catch {
        // ignore
      }
    }, 500);
  }

  private applyVolumeToWidget(): void {
    if (!this.widget || !this.ready) return;
    const pct = Math.round(clamp01(this.volume, DEFAULT_USER_VOLUME) * 100);
    try {
      this.widget.setVolume(pct);
    } catch {
      // ignore
    }
  }

  public async play(): Promise<void> {
    if (this.destroyed) return;
    this.wantsPlay = true;
    if (this.widget && this.ready) {
      this.applyVolumeToWidget();
      try {
        this.widget.play();
      } catch {
        // ignore
      }
    }
  }

  public pause(): void {
    if (this.destroyed) return;
    this.wantsPlay = false;
    if (this.widget && this.ready) {
      try {
        this.widget.pause();
      } catch {
        // ignore
      }
    }
  }

  public seekTo(positionSec: number): void {
    if (this.destroyed) return;
    const targetSec = Number.isFinite(positionSec) ? Math.max(0, positionSec) : 0;
    this.currentPositionSec = targetSec;
    if (this.widget && this.ready) {
      try {
        this.widget.seekTo(Math.round(targetSec * 1000));
        this.pendingSeekSec = null;
      } catch {
        this.pendingSeekSec = targetSec;
      }
    } else {
      this.pendingSeekSec = targetSec;
    }
  }

  public getCurrentTime(): number {
    if (this.destroyed) return 0;
    if (!this.ready && this.pendingSeekSec !== null) {
      return this.pendingSeekSec;
    }
    return this.currentPositionSec;
  }

  public getDuration(): number {
    if (this.destroyed) return 0;
    return this.durationSec;
  }

  public setVolume(effectiveVolume: number): void {
    this.volume = clamp01(effectiveVolume, DEFAULT_USER_VOLUME);
    this.applyVolumeToWidget();
  }

  public recoverAudioOutput(options: {
    phase: 'gesture-sync' | 'post-settle';
    effectiveVolume: number;
    targetPositionSec?: number;
  }): void {
    if (this.destroyed) return;
    this.volume = clamp01(options.effectiveVolume, DEFAULT_USER_VOLUME);
    if (!this.widget || !this.ready) return;

    const pct = Math.round(this.volume * 100);
    try {
      if (pct <= 0) {
        this.widget.setVolume(0);
      } else {
        this.widget.setVolume(pct > 1 ? pct - 1 : 0);
        this.widget.setVolume(pct);
      }
    } catch {
      // ignore widget postMessage errors
    }

    if (this.wantsPlay) {
      try {
        if (typeof this.widget.isPaused === 'function') {
          this.widget.isPaused((paused) => {
            if (!this.destroyed && this.wantsPlay && paused) {
              try {
                this.widget?.play();
              } catch {
                // ignore
              }
            }
          });
        } else {
          this.widget.play();
        }
      } catch {
        // ignore
      }
    }
  }

  private cleanupWidget(): void {
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.widget && window.SC?.Widget?.Events) {
      const events = window.SC.Widget.Events;
      try {
        this.widget.unbind(events.READY);
        this.widget.unbind(events.PLAY_PROGRESS);
        this.widget.unbind(events.FINISH);
        this.widget.unbind(events.ERROR);
      } catch {
        // ignore
      }
    }
    this.widget = null;
    this.ready = false;
    if (this.iframe) {
      this.iframe.remove();
      this.iframe = null;
    }
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.wantsPlay = false;
    this.cleanupWidget();
  }
}
