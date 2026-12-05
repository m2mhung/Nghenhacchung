import type { TrackItem } from '../../../../shared/types.js';
import { clamp01, DEFAULT_USER_VOLUME, extractYouTubeVideoIdClient } from '../syncMath.js';
import type {
  PlayerAdapter,
  PlayerAdapterCallbacks,
  YouTubeGlobalNamespace,
  YouTubePlayerInstance,
} from './types.js';

const YOUTUBE_IFRAME_API_URL = 'https://www.youtube.com/iframe_api';

let youtubeApiPromise: Promise<YouTubeGlobalNamespace> | null = null;

export function resetYouTubeLoaderForTests(): void {
  youtubeApiPromise = null;
}

export function loadYouTubeIframeApi(): Promise<YouTubeGlobalNamespace> {
  if (typeof window !== 'undefined' && window.YT?.Player) {
    return Promise.resolve(window.YT);
  }
  if (youtubeApiPromise) {
    return youtubeApiPromise;
  }

  youtubeApiPromise = new Promise<YouTubeGlobalNamespace>((resolve, reject) => {
    if (typeof document === 'undefined') {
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

export class YouTubeAdapter implements PlayerAdapter {
  public readonly kind = 'youtube' as const;

  private readonly container: HTMLElement | null;
  private readonly callbacks: PlayerAdapterCallbacks;
  private mountWrapper: HTMLDivElement | null = null;
  private player: YouTubePlayerInstance | null = null;
  private ready = false;
  private destroyed = false;
  private wantsPlay = false;
  private pendingSeekSec: number | null = null;
  private lastKnownPositionSec = 0;
  private fallbackDurationSec = 0;
  private volume = DEFAULT_USER_VOLUME;
  private playbackRate = 1;
  private currentVideoId: string | null = null;

  constructor(container: HTMLElement | null, callbacks: PlayerAdapterCallbacks = {}) {
    this.container = container;
    this.callbacks = callbacks;
  }

  public async load(track: TrackItem, startPositionSec = 0): Promise<void> {
    if (this.destroyed) return;

    const videoId = extractYouTubeVideoIdClient(track);
    if (!videoId) {
      this.callbacks.onError?.('Không tìm thấy mã video YouTube hợp lệ.');
      return;
    }

    const safeStart = Number.isFinite(startPositionSec) ? Math.max(0, startPositionSec) : 0;
    this.lastKnownPositionSec = safeStart;
    this.pendingSeekSec = safeStart;
    this.wantsPlay = false;
    this.playbackRate = 1;
    this.fallbackDurationSec =
      typeof track.durationSec === 'number' && Number.isFinite(track.durationSec) && track.durationSec > 0
        ? track.durationSec
        : 0;
    this.currentVideoId = videoId;

    if (this.player && this.ready) {
      try {
        this.player.cueVideoById({
          videoId,
          startSeconds: safeStart,
        });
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
      if (!this.destroyed) {
        this.callbacks.onError?.(
          err instanceof Error ? err.message : 'Không thể khởi tạo trình phát YouTube.'
        );
      }
      return;
    }

    if (this.destroyed) return;

    this.cleanupMountWrapper();
    const wrapper = document.createElement('div');
    wrapper.className = 'h-full w-full';
    wrapper.setAttribute('data-testid', 'youtube-player-frame');
    const mountSlot = document.createElement('div');
    wrapper.appendChild(mountSlot);
    (this.container ?? document.body).appendChild(wrapper);
    this.mountWrapper = wrapper;

    await new Promise<void>((resolve) => {
      let resolved = false;
      const done = () => {
        if (!resolved) {
          resolved = true;
          resolve();
        }
      };

      // Safety fallback in case YT IFrame never triggers onReady (e.g. restricted embed)
      const readyFallbackTimer = window.setTimeout(done, 4000);

      try {
        this.player = new yt.Player(mountSlot, {
          width: '100%',
          height: '100%',
          videoId,
          playerVars: {
            playsinline: 1,
            controls: 0,
            rel: 0,
            modestbranding: 1,
            enablejsapi: 1,
            origin: window.location.origin,
            start: Math.floor(safeStart),
          },
          events: {
            onReady: () => {
              window.clearTimeout(readyFallbackTimer);
              if (this.destroyed) {
                done();
                return;
              }
              this.ready = true;
              const iframeEl = this.mountWrapper?.querySelector('iframe');
              if (iframeEl) {
                iframeEl.setAttribute('playsinline', '1');
                iframeEl.setAttribute('webkit-playsinline', 'true');
                iframeEl.setAttribute('allow', 'autoplay; encrypted-media; picture-in-picture');
              }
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
              this.callbacks.onReady?.();
              done();
            },
            onStateChange: (event) => {
              if (this.destroyed) return;
              const state = event.data;
              // YT.PlayerState: ENDED = 0, PLAYING = 1, PAUSED = 2, BUFFERING = 3, CUED = 5
              if (state === 0) {
                this.wantsPlay = false;
                this.callbacks.onEnded?.();
              } else if (state === 1) {
                this.pendingSeekSec = null;
                const dur = this.getDuration();
                if (dur > 0) {
                  this.callbacks.onDurationChange?.(dur);
                }
              }
            },
            onError: () => {
              window.clearTimeout(readyFallbackTimer);
              if (!this.destroyed) {
                this.callbacks.onError?.(
                  'Video YouTube này không cho phép nhúng hoặc hiện không khả dụng.'
                );
              }
              done();
            },
          },
        });
      } catch {
        window.clearTimeout(readyFallbackTimer);
        this.callbacks.onError?.('Lỗi khởi tạo khung phát YouTube.');
        done();
      }
    });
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
    if (this.player && this.ready) {
      this.applyVolumeToPlayer();
      try {
        this.player.playVideo();
      } catch {
        // ignore
      }
    }
  }

  public pause(): void {
    if (this.destroyed) return;
    this.wantsPlay = false;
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
    if (this.player && this.ready) {
      try {
        const state = typeof this.player.getPlayerState === 'function' ? this.player.getPlayerState() : 1;
        // When unstarted (-1) or cued (5), YT returns 0 even if startSeconds was set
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
    this.applyVolumeToPlayer();
  }

  public setPlaybackRate(rate: number): void {
    const safeRate = Number.isFinite(rate) ? Math.max(0.5, Math.min(2, rate)) : 1;
    const rounded = Math.round(safeRate * 10000) / 10000;
    if (Math.abs(this.playbackRate - rounded) <= 0.0005) return;
    this.playbackRate = rounded;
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

  private cleanupMountWrapper(): void {
    if (this.player) {
      try {
        this.player.destroy();
      } catch {
        // ignore
      }
      this.player = null;
    }
    if (this.mountWrapper) {
      this.mountWrapper.remove();
      this.mountWrapper = null;
    }
    this.ready = false;
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.wantsPlay = false;
    this.currentVideoId = null;
    this.cleanupMountWrapper();
  }
}
