import { monitorDirectAudio } from './Html5AudioAdapter.js';
import type { TrackItem } from '../../../../shared/types.js';
import {
  acquireSharedUnlockedAudio,
  releaseSharedUnlockedAudio,
  shouldPreferDirectAudioStream,
} from '../../../lib/platformAudio.js';
import { clamp01, DEFAULT_USER_VOLUME, isAbortPlaybackError, isAutoplayBlockedError } from '../syncMath.js';
import type {
  PlaybackLayer,
  PlayerAdapter,
  PlayerAdapterCallbacks,
  SoundCloudGlobalNamespace,
  SoundCloudWidgetInstance,
} from './types.js';

const SOUNDCLOUD_WIDGET_API_URL = 'https://w.soundcloud.com/player/api.js';

/** Told to play, yet not one second of sound: how long before saying so. */
const SILENT_PAUSED_MS = 8000;
const SILENT_NO_DRM_MS = 4000;
const SILENT_LOADING_MS = 30_000;
/** A position frozen for this long means the widget is loading, not playing. */
const STALL_MS = 1500;
/** Typical time from play() to the first sound: start loading that far ahead of the room. */
const EXPECTED_LOAD_SEC = 3.5;
/** A first load slower than this means the connection is slow, so every seek will be too. */
const SLOW_LOAD_SEC = 6;
const CHEAP_SEEK_SEC = 0.6;
const MAX_AIM_SEC = 15;
/** Each jump is a gap in the music: at most this many before the song is let through. */
const MAX_CATCH_UPS = 2;
const RESYNC_TOLERANCE_SEC = 2;
const SEEK_COST_HALF_LIFE_MS = 120_000;
/** Heard before, silent now: the widget died (it does when the network drops) and must be reloaded. */
const DEAD_PAUSED_MS = 8000;
/** Thrown back to 0 in the middle of a song: play() never revives it, so do not wait long. */
const DEAD_REWOUND_MS = 1500;
const DEAD_LOADING_MS = 30_000;
const MAX_RELOADS = 6;
const READY_TIMEOUT_MS = 15_000;
const STEADY_MS = 30_000;
/** Stopped by something else this often in a short time: another tab, and resuming only stops that one. */
const MAX_INTERRUPTIONS = 5;
const INTERRUPTION_WINDOW_MS = 30_000;

export const SOUNDCLOUD_NO_DRM_ERROR =
  'Bài SoundCloud này được mã hoá bản quyền và trình duyệt đang dùng không giải mã được nên không có tiếng. Hãy mở phòng bằng Chrome, Edge hoặc Safari, hoặc bật nội dung được bảo vệ (DRM) trong cài đặt trình duyệt.';
export const SOUNDCLOUD_OTHER_TAB_ERROR =
  'SoundCloud chỉ cho một tab phát nhạc, mà trình duyệt này đang mở phòng ở nhiều tab nên chúng cứ dừng lẫn nhau. Hãy đóng bớt tab rồi bấm “Thử phát lại”.';
export const SOUNDCLOUD_SILENT_ERROR =
  'SoundCloud không phát ra tiếng bài này sau nhiều lần thử. Hãy bấm thử lại, kiểm tra mạng hoặc chọn bài khác.';

/** Most label releases on SoundCloud are now served as encrypted streams only. */
function isEncryptedOnly(sounds: unknown): boolean {
  const list = (sounds as Array<{ media?: { transcodings?: Array<{ format?: { protocol?: string } }> } }> | undefined)
    ?.[0]?.media?.transcodings;
  return Array.isArray(list) && list.length > 0 &&
    list.every((item) => /encrypted/.test(item?.format?.protocol ?? ''));
}

async function canDecryptAudio(): Promise<boolean> {
  if (typeof navigator.requestMediaKeySystemAccess !== 'function') return false;
  const config = [{
    initDataTypes: ['cenc', 'sinf', 'skd'],
    audioCapabilities: [{ contentType: 'audio/mp4; codecs="mp4a.40.2"' }],
  }];
  for (const system of ['com.widevine.alpha', 'com.apple.fps', 'com.microsoft.playready.recommendation']) {
    try {
      await navigator.requestMediaKeySystemAccess(system, config);
      return true;
    } catch {
      // try the next key system
    }
  }
  return false;
}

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
    let injectedScript: HTMLScriptElement | undefined;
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
      injectedScript?.remove();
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
      injectedScript = script;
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

export interface SoundCloudAdapterOptions {
  audioStallTimeoutMs?: number;
  preferDirectAudio?: boolean;
  directAudioTimeoutMs?: number;
  waitForMediaMetadata?: boolean;
}

export class SoundCloudAdapter implements PlayerAdapter {
  public readonly kind = 'soundcloud' as const;

  private readonly container: HTMLElement | null;
  private readonly callbacks: PlayerAdapterCallbacks;
  private iframe: HTMLIFrameElement | null = null;
  private widget: SoundCloudWidgetInstance | null = null;
  private pollTimer: number | null = null;
  private ready = false;
  private failed = false;
  private hasPlayedOnce = false;
  private postPlaySeekSec: number | null = null;
  private autoplayTimer: number | null = null;
  private settleLoad: (() => void) | null = null;
  private loadId = 0;
  private destroyed = false;
  private wantsPlay = false;
  private currentPositionSec = 0;
  private pendingSeekSec: number | null = null;
  private durationSec = 0;
  private volume = DEFAULT_USER_VOLUME;

  private activeLayer: PlaybackLayer = 'none';
  private readonly audioOwnerToken = Symbol('soundcloud-direct-audio');
  private audio: HTMLAudioElement | null = null;
  private directLoad: AbortController | null = null;
  private removeAudioListeners: (() => void) | null = null;
  private sampleAt = 0;
  private retries = 0;
  private retryAt = -Infinity;
  private interruptedAt: number[] = [];
  private widgetPaused = true;
  /** True only while the widget position really moves by itself (a seek does not count). */
  private advancing = false;
  private heardOnce = false;
  private noDrm = false;
  private anchorSec = 0;
  private waitingSince = 0;
  private movedAt = 0;
  private seekedToSec = -1;
  /** Seconds of silence the last seek cost here, and when that was measured. */
  private seekCostSec = CHEAP_SEEK_SEC;
  private seekCostAt = 0;
  /** Only silence after a seek tells what seeking costs; a stall or a pause does not. */
  private seekPending = false;
  private finished = false;
  private rewound = false;
  /** Muted until it plays at the right place: a burst followed by a jump sounds broken. */
  private settled = false;
  private primed = false;
  private playedAt = 0;
  private catchUps = 0;
  private holding = false;
  private holdTimer: number | null = null;
  private leadTimer: number | null = null;
  private everHeard = false;
  private reloads = 0;
  private reloadTimer: number | null = null;
  private advancingSince = 0;
  private track: TrackItem | null = null;
  private playbackRate = 1;
  private readonly preferDirectAudio: boolean;
  private readonly directAudioTimeoutMs: number;
  private readonly waitForMediaMetadata: boolean;

  constructor(
    container: HTMLElement | null,
    callbacks: PlayerAdapterCallbacks = {},
    private readonly options: SoundCloudAdapterOptions = {}
  ) {
    this.preferDirectAudio = options.preferDirectAudio ?? shouldPreferDirectAudioStream();
    this.directAudioTimeoutMs = options.directAudioTimeoutMs ?? 3000;
    this.waitForMediaMetadata = options.waitForMediaMetadata ?? !/jsdom/i.test(navigator.userAgent);
    this.container = container;
    this.callbacks = callbacks;
    window.addEventListener('online', this.onOnline);
  }

  public async load(track: TrackItem, startPositionSec = 0): Promise<void> {
    if (this.destroyed) return;

    this.cleanupDirectAudio();
    this.cleanupWidget();
    this.setLayer('none');
    this.track = track;
    this.everHeard = false;
    this.interruptedAt = [];
    this.reloads = 0;
    this.seekCostSec = CHEAP_SEEK_SEC;
    this.noDrm = false;
    this.resetWidgetState();
    this.playbackRate = 1;
    const loadId = ++this.loadId;
    this.failed = false;
    const safeStart = Number.isFinite(startPositionSec) ? Math.max(0, startPositionSec) : 0;
    this.currentPositionSec = 0;
    this.pendingSeekSec = safeStart > 0 ? safeStart : null;
    this.wantsPlay = false;
    this.durationSec =
      typeof track.durationSec === 'number' && Number.isFinite(track.durationSec) && track.durationSec > 0
        ? track.durationSec
        : 0;

    if (this.preferDirectAudio) {
      const startedAt = Date.now();
      if (await this.tryLoadDirectAudioLayer(track, loadId)) return;
      if (this.destroyed || loadId !== this.loadId) return;
      this.pendingSeekSec = (this.pendingSeekSec ?? safeStart) + (Date.now() - startedAt) / 1000;
    }
    await this.loadWidget(track, loadId);
  }

  private resetWidgetState(): void {
    this.widgetPaused = true;
    this.heardOnce = false;
    this.hasPlayedOnce = false;
    this.settled = false;
    this.primed = false;
    this.playedAt = 0;
    this.seekPending = false;
    this.finished = false;
    this.rewound = false;
    this.catchUps = 0;
    this.seekedToSec = -1;
    this.postPlaySeekSec = null;
    this.retries = 0;
    this.retryAt = -Infinity;
    this.startWaiting(0);
  }

  /** Loading after play or seek: seeking again now would only restart the loading. */
  public isBuffering(): boolean {
    return this.activeLayer === 'iframe' && this.wantsPlay &&
      (this.holding || !this.advancing || (!this.settled && this.roomClockSec() !== null));
  }

  /** Where seeking is slow, being some seconds behind the room beats another long silence. */
  public getResyncToleranceSec(): number {
    return Math.max(RESYNC_TOLERANCE_SEC, 3 * this.currentSeekCostSec());
  }

  private currentSeekCostSec(): number {
    return this.seekCostSec * 0.5 ** (Math.max(0, Date.now() - this.seekCostAt) / SEEK_COST_HALF_LIFE_MS);
  }

  public resync(): void {
    const roomSec = this.roomClockSec();
    if (roomSec === null || !this.widget || !this.ready || this.holding) return;
    this.settled = false;
    this.catchUps = 0;
    this.catchUp(roomSec);
  }

  private roomClockSec(): number | null {
    return this.callbacks.getRoomClockSec?.() ?? null;
  }

  /** Aim past the room by the expected silence; arriving early only means waiting for it. */
  private catchUp(roomSec: number): void {
    this.catchUps++;
    this.applyVolumeToWidget();
    const target = roomSec + Math.min(MAX_AIM_SEC, Math.max(CHEAP_SEEK_SEC, this.currentSeekCostSec() * 1.2));
    this.seekTo(this.durationSec > 0 ? Math.min(target, Math.max(0, this.durationSec - 1)) : target);
  }

  /** The widget plays, still muted: let it through once it is where the room is. */
  private settle(): void {
    const roomSec = this.roomClockSec();
    const behindSec = roomSec === null ? 0 : roomSec - this.currentPositionSec;
    if (roomSec !== null && this.catchUps < MAX_CATCH_UPS && (behindSec > 0.5 || behindSec < -MAX_AIM_SEC)) {
      this.catchUp(roomSec);
    } else if (-behindSec > (document.visibilityState === 'hidden' ? RESYNC_TOLERANCE_SEC : 0.25) &&
        -behindSec <= MAX_AIM_SEC) {
      this.holding = true;
      this.widget?.pause();
      this.waitForRoom();
    } else {
      this.letThrough();
    }
  }

  private waitForRoom(): void {
    const roomSec = this.roomClockSec();
    const aheadSec = roomSec === null ? 0 : Math.min(MAX_AIM_SEC, this.currentPositionSec - roomSec);
    if (aheadSec > 0.05) {
      this.holdTimer = window.setTimeout(() => this.waitForRoom(), aheadSec * 1000);
      return;
    }
    this.cancelHold();
    this.startWaiting(this.currentPositionSec);
    this.letThrough();
    this.widget?.play();
  }

  private letThrough(): void {
    this.settled = true;
    this.applyVolumeToWidget();
  }

  private cancelHold(): void {
    if (this.holdTimer !== null) window.clearTimeout(this.holdTimer);
    this.holdTimer = null;
    this.holding = false;
  }

  private startWaiting(anchorSec: number): void {
    this.advancing = false;
    this.anchorSec = anchorSec;
    this.waitingSince = Date.now();
  }

  private notePosition(positionSec: number): void {
    const now = Date.now();
    // At the end the widget rewinds to 0 before it says so: playing it again would replay the opening.
    if (this.advancing && this.isNearEnd() && positionSec < 1) this.finished = true;
    const step = positionSec - this.currentPositionSec;
    const jumped = step < 0 || step > (now - this.sampleAt) / 1000 + 0.5;
    if (this.settled && !this.finished && step < -RESYNC_TOLERANCE_SEC && positionSec < 1 && this.roomClockSec() !== null) {
      // A network error throws the widget back to 0: stay muted until it is with the room again.
      this.settled = false;
      this.rewound = true;
      this.catchUps = 0;
      this.startWaiting(positionSec);
      this.applyVolumeToWidget();
    }
    if (Math.abs(step) > 0.02) this.movedAt = now;
    this.sampleAt = now;
    this.currentPositionSec = positionSec;
    if (this.holding) return;
    if (this.advancing) {
      if (now - this.movedAt > STALL_MS) {
        this.startWaiting(positionSec);
      } else if (now - this.advancingSince > STEADY_MS) {
        this.reloads = 0;
      }
      return;
    }
    // A silent widget still reports 0 and the targets of past seeks: only steady movement is playback.
    if (jumped || positionSec < this.anchorSec || Math.abs(positionSec - this.seekedToSec) < 0.05) {
      this.anchorSec = positionSec;
    }
    const played = positionSec - this.anchorSec;
    if (played < 0.1) return;
    const silentSec = Math.max(0, (now - (this.heardOnce ? this.waitingSince : this.playedAt)) / 1000 - played);
    // The first start also fetches the player and the licence: only a very slow one says something.
    if (this.heardOnce ? this.seekPending : silentSec > SLOW_LOAD_SEC) {
      this.seekCostSec = silentSec;
      this.seekCostAt = now;
    }
    this.seekPending = false;
    this.rewound = false;
    this.advancing = true;
    this.heardOnce = true;
    this.everHeard = true;
    this.movedAt = now;
    this.advancingSince = now;
    if (!this.settled && this.wantsPlay) this.settle();
  }

  private isNearEnd(): boolean {
    return this.durationSec > 3 && this.currentPositionSec > this.durationSec - 1.5;
  }

  private readonly onOnline = (): void => {
    if (this.everHeard && this.wantsPlay && !this.advancing && !this.holding &&
        (this.rewound || Date.now() - this.waitingSince > STALL_MS)) this.reloadWidget();
  };

  /** Called each time something else pauses the song while it plays. */
  private isTakenOver(): boolean {
    const now = Date.now();
    this.interruptedAt = [...this.interruptedAt.filter((at) => now - at < INTERRUPTION_WINDOW_MS), now];
    // The tab in the background gives up first, so the one on screen keeps the music.
    return this.interruptedAt.length >= (document.visibilityState === 'hidden' ? 3 : MAX_INTERRUPTIONS);
  }

  private reloadIfDead(): void {
    if (!this.everHeard || !this.wantsPlay || this.advancing || this.holding || this.finished) return;
    const rewound = this.rewound && this.widgetPaused && navigator.onLine !== false;
    const limit = (rewound ? DEAD_REWOUND_MS : this.widgetPaused ? DEAD_PAUSED_MS : DEAD_LOADING_MS) *
      2 ** Math.min(3, this.reloads);
    if (Date.now() - this.waitingSince > limit) this.reloadWidget();
  }

  private reloadWidget(): void {
    if (!this.track || this.destroyed) return;
    if (this.reloads >= MAX_RELOADS) {
      this.fail(SOUNDCLOUD_SILENT_ERROR);
      return;
    }
    this.reloads++;
    const resumeSec = this.currentPositionSec;
    this.cleanupWidget();
    this.resetWidgetState();
    this.pendingSeekSec = resumeSec > 0 ? resumeSec : null;
    void this.loadWidget(this.track, ++this.loadId);
  }

  /** A song that played before gets another chance: what broke is most likely the network. */
  private failOrReload(message: string): void {
    if (!this.everHeard || this.reloads >= MAX_RELOADS) {
      this.fail(message);
      return;
    }
    this.cleanupWidget();
    this.startWaiting(this.currentPositionSec);
    this.reloadTimer = window.setTimeout(() => this.reloadWidget(), 5000 * 2 ** Math.min(3, this.reloads));
  }

  /** Never pretend to play: say why there is no sound. */
  private reportIfSilent(): void {
    if (!this.wantsPlay || this.heardOnce || this.everHeard) return;
    const limit = !this.widgetPaused ? SILENT_LOADING_MS : this.noDrm ? SILENT_NO_DRM_MS : SILENT_PAUSED_MS;
    if (Date.now() - this.waitingSince < limit) return;
    if (navigator.userActivation?.hasBeenActive === false) {
      this.waitingSince = Date.now();
      this.callbacks.onAutoplayBlocked?.();
      return;
    }
    this.fail(this.noDrm ? SOUNDCLOUD_NO_DRM_ERROR : SOUNDCLOUD_SILENT_ERROR);
  }

  private setLayer(layer: PlaybackLayer): void {
    if (this.activeLayer === layer) return;
    this.activeLayer = layer;
    this.callbacks.onLayerChange?.(layer);
  }

  public getActiveLayer(): PlaybackLayer {
    return this.activeLayer;
  }

  public isPaused(): boolean {
    return this.audio?.paused ?? (this.widgetPaused && !this.holding && !this.finished);
  }

  private cleanupDirectAudio(): void {
    this.directLoad?.abort();
    this.directLoad = null;
    this.removeAudioListeners?.();
    this.removeAudioListeners = null;
    releaseSharedUnlockedAudio(this.audioOwnerToken);
    this.audio = null;
  }

  private async tryLoadDirectAudioLayer(track: TrackItem, loadId: number): Promise<boolean> {
    const audio = acquireSharedUnlockedAudio(this.audioOwnerToken);
    if (!audio) return false;
    const controller = new AbortController();
    this.directLoad = controller;
    const { signal } = controller;
    const timeout = window.setTimeout(() => controller.abort(), this.directAudioTimeoutMs);
    let loaded = false;
    try {
      const streamUrl = `/api/soundcloud-audio?url=${encodeURIComponent(track.url)}`;
      const probe = await fetch(streamUrl, { method: 'GET', headers: { Range: 'bytes=0-1' }, signal });
      const contentType = probe.headers.get('content-type')?.toLowerCase() ?? '';
      void probe.body?.cancel().catch(() => {});
      if (signal.aborted || !probe.ok || /application\/json|text\/html/.test(contentType)) return false;

      this.audio = audio;
      this.applyDirectSettings(audio);
      let metadataReady: Promise<boolean> | undefined;
      if (this.waitForMediaMetadata) {
        metadataReady = new Promise((resolve) => {
          const finish = (ok: boolean) => {
            audio.removeEventListener('loadedmetadata', onMetadata);
            audio.removeEventListener('error', onFailure);
            signal.removeEventListener('abort', onFailure);
            resolve(ok);
          };
          const onMetadata = () => finish(true);
          const onFailure = () => finish(false);
          audio.addEventListener('loadedmetadata', onMetadata);
          audio.addEventListener('error', onFailure);
          signal.addEventListener('abort', onFailure);
        });
      }
      audio.src = streamUrl;
      if (metadataReady && !await metadataReady) return false;
      if (signal.aborted) return false;

      const onMetadata = () => {
        this.applyDirectSettings(audio);
        if (this.pendingSeekSec !== null) this.seekTo(this.pendingSeekSec);
        onDuration();
      };
      const onDuration = () => {
        if (Number.isFinite(audio.duration) && audio.duration > 0) {
          this.durationSec = audio.duration;
          this.callbacks.onDurationChange?.(audio.duration);
        }
      };
      const onTime = () => this.callbacks.onTimeUpdate?.(audio.currentTime);
      const monitor = monitorDirectAudio(audio, () => this.wantsPlay && this.activeLayer === 'audio',
        (pos, n) => {
          this.pendingSeekSec = pos;
          audio.src = streamUrl + '&retry=' + Date.now() + '-' + n;
          void audio.play().catch(() => {});
        }, pos => switchToWidget(pos), this.options.audioStallTimeoutMs);
      const onEnded = () => {
        if (monitor.interrupted(track.durationSec || this.durationSec)) return;
        this.wantsPlay = false;
        this.callbacks.onEnded?.();
      };
      const onError = () => switchToWidget(this.pendingSeekSec ?? this.getCurrentTime());
      const switchToWidget = (position: number) => {
        if (this.audio !== audio || this.destroyed || loadId !== this.loadId) return;
        this.pendingSeekSec = position;
        this.cleanupDirectAudio();
        this.setLayer('none');
        void this.loadWidget(track, loadId);
      };
      audio.addEventListener('loadedmetadata', onMetadata);
      audio.addEventListener('durationchange', onDuration);
      audio.addEventListener('timeupdate', onTime);
      audio.addEventListener('ended', onEnded);
      audio.addEventListener('error', onError);
      this.removeAudioListeners = () => {
        monitor.dispose();
        audio.removeEventListener('loadedmetadata', onMetadata);
        audio.removeEventListener('durationchange', onDuration);
        audio.removeEventListener('timeupdate', onTime);
        audio.removeEventListener('ended', onEnded);
        audio.removeEventListener('error', onError);
      };
      loaded = true;
      this.setLayer('audio');
      onMetadata();
      this.callbacks.onReady?.();
      return true;
    } catch {
      return false;
    } finally {
      window.clearTimeout(timeout);
      if (this.directLoad === controller) {
        if (!loaded) this.cleanupDirectAudio();
        else this.directLoad = null;
      }
    }
  }

  private applyDirectSettings(audio: HTMLAudioElement): void {
    audio.preservesPitch = true;
    audio.volume = this.volume;
    audio.muted = this.volume <= 0;
    audio.defaultPlaybackRate = this.playbackRate;
    audio.playbackRate = this.playbackRate;
  }

  private async loadWidget(track: TrackItem, loadId: number): Promise<void> {
    const isCurrent = () => !this.destroyed && loadId === this.loadId;
    let sc: SoundCloudGlobalNamespace;
    try {
      sc = await loadSoundCloudWidgetApi();
    } catch (err: unknown) {
      if (isCurrent()) {
        this.failOrReload(
          err instanceof Error ? err.message : 'Không thể khởi tạo trình phát SoundCloud.'
        );
      }
      return;
    }

    if (!isCurrent()) return;

    const iframe = document.createElement('iframe');
    iframe.setAttribute('data-testid', 'soundcloud-player-iframe');
    iframe.setAttribute('allow', 'autoplay; encrypted-media');
    // SoundCloud lets one player per browser play: two tabs of the room would keep pausing each other.
    // This gives each tab's player a storage of its own, so they do not see one another (Chrome, Edge).
    iframe.setAttribute('credentialless', '');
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
    this.setLayer('iframe');

    await new Promise<void>((resolve) => {
      const done = () => {
        window.clearTimeout(readyFallbackTimer);
        this.settleLoad = null;
        resolve();
      };
      const readyFallbackTimer = window.setTimeout(() => {
        if (isCurrent() && !this.ready) {
          this.failOrReload('Không thể tải trình phát SoundCloud cho liên kết này. Vui lòng kiểm tra lại link công khai.');
        }
      }, READY_TIMEOUT_MS);
      this.settleLoad = done;

      try {
        const widget = sc.Widget(iframe);
        this.widget = widget;
        const events = sc.Widget.Events;
        const isActive = () => isCurrent() && !this.failed;
        const onStarted = (checkPosition: boolean) => {
          this.widgetPaused = false;
          this.sampleAt = Date.now();
          this.retries = 0;
          this.clearAutoplayTimer();
          if (this.hasPlayedOnce) return;
          this.hasPlayedOnce = true;
          this.callbacks.onAutoplayResumed?.();
          const target = this.postPlaySeekSec;
          this.postPlaySeekSec = null;
          if (checkPosition && target !== null) {
            widget.getPosition((ms) => {
              if (isActive() && Math.abs(ms / 1000 - target) > 1) this.seekTo(target);
            });
          }
        };
        const onReady = (sounds?: unknown) => {
          if (!isActive() || this.ready) return;
          if (Array.isArray(sounds) && sounds.length === 0) {
            this.fail('Danh sách hoặc bài nhạc SoundCloud này không có luồng âm thanh công khai để phát.');
            return;
          }
          this.ready = true;
          this.startWaiting(0);
          if (isEncryptedOnly(sounds)) {
            void canDecryptAudio().then((ok) => { if (isCurrent()) this.noDrm = !ok; });
          }
          this.applyVolumeToWidget();
          widget.getDuration((durationMs) => {
            if (isActive() && Number.isFinite(durationMs) && durationMs > 0) {
              this.durationSec = durationMs / 1000;
              this.callbacks.onDurationChange?.(this.durationSec);
            }
          });
          if (this.pendingSeekSec !== null) this.seekTo(this.pendingSeekSec);
          if (this.wantsPlay) void this.play();
          if (!isActive()) return;
          this.startPositionPolling();
          this.callbacks.onReady?.();
          done();
        };
        widget.bind(events.READY, () => {
          if (!isActive()) return;
          if (typeof widget.getSounds === 'function') widget.getSounds(onReady);
          else onReady();
        });
        if (typeof events.PLAY === 'string') {
          widget.bind(events.PLAY, () => { if (isActive()) onStarted(true); });
        }
        if (typeof events.PAUSE === 'string') {
          widget.bind(events.PAUSE, () => {
            if (!isActive()) return;
            this.widgetPaused = true;
            if (this.advancing && this.isNearEnd()) this.finished = true;
            if (this.advancing && !this.holding) {
              if (this.wantsPlay && !this.finished && this.isTakenOver()) {
                this.fail(SOUNDCLOUD_OTHER_TAB_ERROR);
                return;
              }
              this.startWaiting(this.currentPositionSec);
            }
          });
        }
        widget.bind(events.PLAY_PROGRESS, (e) => {
          if (!isActive()) return;
          this.clearAutoplayTimer();
          if (typeof e?.currentPosition === 'number' && Number.isFinite(e.currentPosition)) {
            // A seek also reports progress, at its own target: only count what goes past it.
            if (e.currentPosition / 1000 > this.currentPositionSec + 0.05) onStarted(false);
            this.notePosition(e.currentPosition / 1000);
            this.callbacks.onTimeUpdate?.(this.currentPositionSec);
          }
        });
        widget.bind(events.FINISH, () => {
          if (!isActive()) return;
          this.finished = true;
          this.widgetPaused = true;
          this.wantsPlay = false;
          this.clearAutoplayTimer();
          this.callbacks.onEnded?.();
        });
        widget.bind(events.ERROR, () => {
          if (isActive()) {
            this.failOrReload('Không thể phát nguồn nhạc SoundCloud này (liên kết riêng tư, bị giới hạn hoặc không cho phép nhúng).');
          }
        });
      } catch {
        this.fail('Lỗi kết nối khung phát SoundCloud.');
      }
    });
  }

  private fail(message: string): void {
    this.failed = true;
    this.ready = false;
    this.wantsPlay = false;
    this.currentPositionSec = 0;
    this.pendingSeekSec = null;
    this.postPlaySeekSec = null;
    this.cleanupWidget();
    this.setLayer('none');
    this.callbacks.onError?.(message);
  }

  private clearAutoplayTimer(): void {
    if (this.autoplayTimer !== null) window.clearTimeout(this.autoplayTimer);
    this.autoplayTimer = null;
  }

  private watchAutoplay(widget: SoundCloudWidgetInstance): void {
    if (this.hasPlayedOnce || typeof widget.isPaused !== 'function' || this.autoplayTimer !== null) return;
    const stillWaiting = () => this.widget === widget && this.ready && this.wantsPlay && !this.hasPlayedOnce;
    this.autoplayTimer = window.setTimeout(() => {
      this.autoplayTimer = null;
      if (!stillWaiting()) return;
      try {
        widget.isPaused((paused) => {
          if (paused && stillWaiting()) this.callbacks.onAutoplayBlocked?.();
        });
      } catch {
        this.fail('Lỗi kết nối khung phát SoundCloud.');
      }
    }, 1600);
  }

  private startPositionPolling(): void {
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
    }
    this.pollTimer = window.setInterval(() => {
      if (this.destroyed || !this.widget || !this.ready) return;
      try {
        const widget = this.widget;
        if (this.wantsPlay && !this.holding && !this.finished && this.hasPlayedOnce && this.widgetPaused &&
            this.retries < 3 && Date.now() - this.retryAt >= 1000) {
          this.retryAt = Date.now();
          this.retries++;
          widget.play();
        }
        if (this.wantsPlay && this.heardOnce && !this.advancing && !this.holding && !this.finished &&
            !this.widgetPaused && Date.now() - this.waitingSince > STALL_MS && typeof widget.isPaused === 'function') {
          // Paused right after it was told to play, the widget does not always say so: ask it.
          widget.isPaused((paused) => {
            if (paused && this.widget === widget && !this.advancing && !this.holding) this.widgetPaused = true;
          });
        }
        widget.getPosition((ms) => {
          if (this.widget === widget && this.ready && Number.isFinite(ms) && ms >= 0) {
            this.notePosition(ms / 1000);
          }
        });
      } catch {
        // ignore
      }
      this.reportIfSilent();
      this.reloadIfDead();
    }, 500);
  }

  private applyVolumeToWidget(): void {
    if (!this.widget || !this.ready) return;
    const muted = !this.settled && this.callbacks.getRoomClockSec !== undefined;
    const pct = muted ? 0 : Math.round(clamp01(this.volume, DEFAULT_USER_VOLUME) * 100);
    try {
      this.widget.setVolume(pct);
    } catch {
      // ignore
    }
  }

  public async play(): Promise<void> {
    if (this.destroyed || this.failed || this.finished) return;
    if (!this.wantsPlay) this.startWaiting(this.currentPositionSec);
    this.wantsPlay = true;
    const audio = this.audio;
    if (audio && this.activeLayer === 'audio') {
      const startsInSec = -(this.roomClockSec() ?? 0);
      this.clearLeadTimer();
      if (startsInSec > 0.05) {
        this.leadTimer = window.setTimeout(() => {
          if (this.wantsPlay) void this.play().catch(() => this.callbacks.onAutoplayBlocked?.());
        }, startsInSec * 1000);
        return;
      }
      try {
        await audio.play();
      } catch (error) {
        if (this.audio !== audio || isAbortPlaybackError(error)) return;
        if (isAutoplayBlockedError(error)) throw error;
        audio.dispatchEvent(new Event('error'));
      }
      return;
    }
    if (this.widget && this.ready) {
      this.applyVolumeToWidget();
      if (this.holding) return;
      if (!this.playedAt) this.playedAt = Date.now();
      try {
        this.aimAtRoom();
        this.watchAutoplay(this.widget);
        this.widget.play();
      } catch {
        this.fail('Lỗi kết nối khung phát SoundCloud.');
      }
    }
  }

  /** The first sound comes seconds after play(): load the part the room will have reached by then. */
  private aimAtRoom(): void {
    const roomSec = this.roomClockSec();
    if (this.heardOnce || this.primed || roomSec === null) return;
    this.primed = true;
    const startSec = roomSec + EXPECTED_LOAD_SEC < 1.5 ? 0 : roomSec + EXPECTED_LOAD_SEC;
    if (this.durationSec > 0 && startSec >= this.durationSec) return;
    if (Math.abs(startSec - this.currentPositionSec) > 0.5) this.seekTo(startSec);
  }

  private clearLeadTimer(): void {
    if (this.leadTimer !== null) window.clearTimeout(this.leadTimer);
    this.leadTimer = null;
  }

  public pause(): void {
    if (this.destroyed) return;
    this.clearAutoplayTimer();
    this.clearLeadTimer();
    this.cancelHold();
    this.primed = false;
    this.playedAt = 0;
    this.wantsPlay = false;
    this.audio?.pause();
    this.widgetPaused = true;
    if (this.widget && this.ready) {
      try {
        this.widget.pause();
      } catch {
        // ignore
      }
    }
  }

  public seekTo(positionSec: number): void {
    if (this.destroyed || this.failed) return;
    const targetSec = Number.isFinite(positionSec) ? Math.max(0, positionSec) : 0;
    if (this.audio) {
      this.pendingSeekSec = targetSec;
      try {
        this.audio.currentTime = targetSec;
        if (this.audio.readyState >= 1) this.pendingSeekSec = null;
      } catch {
        // Retry at loadedmetadata.
      }
      return;
    }
    if (this.widget && this.ready) {
      try {
        this.finished = false;
        this.sampleAt = Date.now();
        this.currentPositionSec = targetSec;
        this.seekedToSec = targetSec;
        this.seekPending = this.heardOnce;
        if (this.heardOnce) this.startWaiting(targetSec);
        else this.anchorSec = targetSec;
        this.widget.seekTo(Math.round(targetSec * 1000));
        if (!this.hasPlayedOnce) this.postPlaySeekSec = targetSec > 0 ? targetSec : null;
        this.pendingSeekSec = null;
        if (this.holding) {
          this.cancelHold();
          this.widget.play();
        }
      } catch {
        this.pendingSeekSec = targetSec;
      }
    } else {
      this.pendingSeekSec = targetSec;
    }
  }

  public getCurrentTime(): number {
    if (this.destroyed || this.failed) return 0;
    if (this.audio) return this.pendingSeekSec ?? this.audio.currentTime;
    if (!this.ready && this.pendingSeekSec !== null) {
      return this.pendingSeekSec;
    }
    if (!this.widgetPaused && this.ready && this.advancing) {
      const estimate = this.currentPositionSec + Math.min(0.75, Math.max(0, (Date.now() - this.sampleAt) / 1000));
      return this.durationSec > 0 ? Math.min(this.durationSec, estimate) : estimate;
    }
    return this.currentPositionSec;
  }

  public getDuration(): number {
    if (this.destroyed) return 0;
    return this.durationSec;
  }

  public setVolume(effectiveVolume: number): void {
    this.volume = clamp01(effectiveVolume, DEFAULT_USER_VOLUME);
    if (this.audio) this.applyDirectSettings(this.audio);
    this.applyVolumeToWidget();
  }

  public setPlaybackRate(rate: number): void {
    this.playbackRate = Number.isFinite(rate) ? Math.max(0.5, Math.min(2, rate)) : 1;
    if (this.audio) this.applyDirectSettings(this.audio);
  }

  public getPlaybackRate(): number {
    return this.audio?.playbackRate ?? 1;
  }

  public recoverAudioOutput(options: {
    phase: 'gesture-sync' | 'post-settle';
    effectiveVolume: number;
    targetPositionSec?: number;
  }): void {
    if (this.destroyed) return;
    this.volume = clamp01(options.effectiveVolume, DEFAULT_USER_VOLUME);
    if (this.audio) {
      this.audio.volume = Math.max(0, this.volume - 0.01);
      this.applyDirectSettings(this.audio);
      if (this.wantsPlay && this.audio.paused) void this.play().catch(() => {});
      return;
    }
    if (!this.widget || !this.ready) return;
    if (!this.settled && this.callbacks.getRoomClockSec) return; // Still muted: it gets this volume when it starts.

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
    this.clearAutoplayTimer();
    this.cancelHold();
    if (this.reloadTimer !== null) window.clearTimeout(this.reloadTimer);
    this.reloadTimer = null;
    this.settleLoad?.();
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.widget && window.SC?.Widget?.Events) {
      const events = window.SC.Widget.Events;
      try {
        this.widget.unbind(events.READY);
        if (typeof events.PLAY === 'string') this.widget.unbind(events.PLAY);
        if (typeof events.PAUSE === 'string') this.widget.unbind(events.PAUSE);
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
    window.removeEventListener('online', this.onOnline);
    this.clearLeadTimer();
    this.cleanupDirectAudio();
    this.activeLayer = 'none';
    this.wantsPlay = false;
    this.cleanupWidget();
  }
}
