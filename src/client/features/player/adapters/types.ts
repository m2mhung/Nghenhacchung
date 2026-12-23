import type { TrackItem, TrackSourceType } from '../../../../shared/types.js';

export interface PlayerAdapterCallbacks {
  onEnded?: () => void;
  onDurationChange?: (durationSec: number) => void;
  onTimeUpdate?: (positionSec: number) => void;
  onLayerChange?: (layer: PlaybackLayer) => void;
  onReady?: () => void;
  onError?: (message: string) => void;
  onAutoplayBlocked?: () => void;
  /** Media really started producing sound after an autoplay block (e.g. user tapped the video). */
  onAutoplayResumed?: () => void;
  onProxyRetry?: (proxiedUrl: string) => void;
  /** Where the room is right now (negative: starts in that many seconds); null when not playing. */
  getRoomClockSec?: () => number | null;
}

export type PlaybackLayer = 'none' | 'audio' | 'iframe';

export interface PlayerAdapter {
  getActiveLayer?(): PlaybackLayer;
  isPaused?(): boolean;
  /** Loading after play/seek: silent, but not drifting. */
  isBuffering?(): boolean;
  /** How far behind the room this source may stay before a resync is worth its silence. */
  getResyncToleranceSec?(): number;
  /** Rejoin the room at once, for sources that must load again to seek. */
  resync?(): void;
  readonly kind: TrackSourceType | 'html5';
  load(track: TrackItem, startPositionSec?: number): Promise<void>;
  play(): Promise<void>;
  pause(): void;
  seekTo(positionSec: number): void;
  getCurrentTime(): number;
  getDuration(): number;
  setVolume(effectiveVolume: number): void;
  recoverAudioOutput?: (options: {
    phase: 'gesture-sync' | 'post-settle';
    effectiveVolume: number;
    targetPositionSec?: number;
  }) => void;
  setPlaybackRate?(rate: number): void;
  getPlaybackRate?(): number;
  destroy(): void;
}

// Browser global SDK types for YouTube IFrame API, SoundCloud Widget API & Tab Audio Stream
export interface YouTubePlayerInstance {
  playVideo(): void;
  pauseVideo(): void;
  seekTo(seconds: number, allowSeekAhead?: boolean): void;
  getCurrentTime(): number;
  getDuration(): number;
  setVolume(volumePercent: number): void;
  setPlaybackRate?(suggestedRate: number): void;
  getPlaybackRate?(): number;
  mute(): void;
  unMute(): void;
  isMuted(): boolean;
  getPlayerState(): number;
  loadVideoById(options: { videoId: string; startSeconds?: number } | string, startSeconds?: number): void;
  cueVideoById(options: { videoId: string; startSeconds?: number } | string, startSeconds?: number): void;
  destroy(): void;
}

export interface YouTubeGlobalNamespace {
  Player: new (
    element: HTMLElement | string,
    options: {
      width?: string | number;
      height?: string | number;
      videoId?: string;
      playerVars?: Record<string, string | number>;
      events?: {
        onLayerChange?: (layer: PlaybackLayer) => void;
  onReady?: (event: { target: YouTubePlayerInstance }) => void;
        onStateChange?: (event: { data: number; target: YouTubePlayerInstance }) => void;
        onError?: (event: { data: number }) => void;
      };
    }
  ) => YouTubePlayerInstance;
  PlayerState?: {
    UNSTARTED: number;
    ENDED: number;
    PLAYING: number;
    PAUSED: number;
    BUFFERING: number;
    CUED: number;
  };
}

export interface SoundCloudWidgetInstance {
  bind(eventName: string, listener: (event?: { currentPosition?: number }) => void): void;
  unbind(eventName: string): void;
  load(url: string, options?: Record<string, unknown>): void;
  play(): void;
  pause(): void;
  seekTo(milliseconds: number): void;
  setVolume(volumePercent: number): void;
  getPosition(callback: (positionMs: number) => void): void;
  getDuration(callback: (durationMs: number) => void): void;
  getSounds?(callback: (sounds: unknown) => void): void;
  isPaused(callback: (paused: boolean) => void): void;
}

export interface SoundCloudGlobalNamespace {
  Widget: {
    (iframe: HTMLIFrameElement | string): SoundCloudWidgetInstance;
    Events: {
      READY: string;
      PLAY: string;
      PAUSE: string;
      FINISH: string;
      SEEK: string;
      PLAY_PROGRESS: string;
      ERROR: string;
    };
  };
}

declare global {
  interface Window {
    YT?: YouTubeGlobalNamespace;
    onYouTubeIframeAPIReady?: () => void;
    SC?: SoundCloudGlobalNamespace;
    __ngheNhacTabAudioStream?: MediaStream | null;
    __nncResolveP2PAudioUrl?: (url: string) => string | null | undefined;
  }
}
