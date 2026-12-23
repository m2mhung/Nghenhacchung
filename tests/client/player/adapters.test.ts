import { getSharedHtml5AudioElement, resetPlatformAudioForTests, teardownPlatformAudioForSleep, unlockPlatformAudio } from '../../../src/client/lib/platformAudio.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TrackItem } from '../../../src/shared/types.js';
import { Html5AudioAdapter } from '../../../src/client/features/player/adapters/Html5AudioAdapter.js';
import {
  resetSoundCloudLoaderForTests,
  SoundCloudAdapter,
} from '../../../src/client/features/player/adapters/SoundCloudAdapter.js';
import { TabStreamAudioAdapter } from '../../../src/client/features/player/adapters/TabStreamAudioAdapter.js';
import {
  resetYouTubeLoaderForTests,
  YouTubeAdapter,
} from '../../../src/client/features/player/adapters/YouTubeAdapter.js';

describe('Multi-Source Player Adapters', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve());
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  });

  afterEach(() => {
    container.remove();
    delete window.YT;
    delete window.onYouTubeIframeAPIReady;
    delete window.SC;
    delete window.__ngheNhacTabAudioStream;
    document.querySelectorAll('script[data-nnc-youtube-api], script[data-nnc-soundcloud-api]').forEach((s) => s.remove());
    resetYouTubeLoaderForTests();
    resetSoundCloudLoaderForTests();
    resetPlatformAudioForTests();
    vi.restoreAllMocks();
  });

  it('Html5AudioAdapter mounts <audio crossOrigin="anonymous"> and retries once via /api/proxy-audio on media/CORS error', async () => {
    const onProxyRetry = vi.fn();
    const onError = vi.fn();
    const onEnded = vi.fn();

    const adapter = new Html5AudioAdapter(container, {
      onProxyRetry,
      onError,
      onEnded,
    });

    const externalTrack: TrackItem = {
      id: 'ext-1',
      url: 'https://cdn.example.com/audio/lofi-night.mp3',
      title: 'Lofi Night',
      sourceType: 'audio',
      addedBy: 'Minh',
      addedAt: Date.now(),
    };

    await adapter.load(externalTrack, 4.5);
    const audioEl = adapter.getAudioElement();
    expect(audioEl.crossOrigin).toBe('anonymous');
    expect(audioEl.preload).toBe('auto');
    expect(audioEl.getAttribute('src')).toBe('https://cdn.example.com/audio/lofi-night.mp3');

    await adapter.play();
    adapter.setVolume(0.42);
    expect(audioEl.volume).toBeCloseTo(0.42, 3);

    // Smooth 3-tier playbackRate adjustment preserves pitch and updates <audio>.playbackRate
    adapter.setPlaybackRate(1.024);
    expect(adapter.getPlaybackRate()).toBeCloseTo(1.024, 4);
    expect(audioEl.playbackRate).toBeCloseTo(1.024, 4);
    adapter.setPlaybackRate(0.976);
    expect(audioEl.playbackRate).toBeCloseTo(0.976, 4);
    adapter.setPlaybackRate(1);
    expect(audioEl.playbackRate).toBe(1);

    // Simulate CORS / media failure on direct external URL -> should retry once via /api/proxy-audio
    audioEl.dispatchEvent(new Event('error'));
    expect(onProxyRetry).toHaveBeenCalledTimes(1);
    expect(onProxyRetry).toHaveBeenCalledWith(
      '/api/proxy-audio?url=https%3A%2F%2Fcdn.example.com%2Faudio%2Flofi-night.mp3'
    );
    expect(audioEl.getAttribute('src')).toBe(
      '/api/proxy-audio?url=https%3A%2F%2Fcdn.example.com%2Faudio%2Flofi-night.mp3'
    );
    expect(onError).not.toHaveBeenCalled();

    // Second error after proxy retry should NOT loop infinitely -> reports error cleanly
    audioEl.dispatchEvent(new Event('error'));
    expect(onProxyRetry).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledTimes(1);

    // Track ended callback
    audioEl.dispatchEvent(new Event('ended'));
    expect(onEnded).toHaveBeenCalledTimes(1);

    adapter.destroy();
    expect(container.querySelector('audio')).toBeNull();
  });

  it('primes both native elements synchronously and reuses HTML5 audio across adapters until sleep', async () => {
    const play = vi.mocked(HTMLMediaElement.prototype.play);
    const unlocking = unlockPlatformAudio();
    expect(play).toHaveBeenCalledTimes(2);
    await unlocking;
    const primed = getSharedHtml5AudioElement();
    const first = new Html5AudioAdapter(container);
    expect(first.getAudioElement()).toBe(primed);
    first.setPlaybackRate(1.03);
    first.destroy();
    expect(primed?.parentElement).toBe(document.body);
    expect(primed?.hasAttribute('src')).toBe(false);
    expect(primed?.playbackRate).toBe(1);
    const next = new Html5AudioAdapter(container);
    expect(next.getAudioElement()).toBe(primed);
    expect(document.querySelectorAll('audio[data-testid="html5-audio-element"]')).toHaveLength(1);
    next.destroy();
    teardownPlatformAudioForSleep();
    expect(document.querySelectorAll('audio')).toHaveLength(0);
  });

  it.each(['http', 'metadata-timeout', 'runtime'] as const)('SoundCloud falls back to the widget after %s failure', async (failure) => {
    const seekTo = vi.fn();
    const play = vi.fn();
    window.SC = { Widget: Object.assign(() => ({
      bind: (event: string, callback: () => void) => { if (event === 'ready') queueMicrotask(callback); },
      unbind: vi.fn(), load: vi.fn(), play, pause: vi.fn(), seekTo,
      setVolume: vi.fn(), getDuration: vi.fn(), getPosition: vi.fn(), isPaused: vi.fn(),
    }), { Events: {
      READY: 'ready', PLAY: 'play', PAUSE: 'pause', SEEK: 'seek',
      PLAY_PROGRESS: 'progress', ERROR: 'error', FINISH: 'finish',
    } }) };
    const url = 'https://soundcloud.com/forss/flickermood';
    const fetchProbe = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(null, { status: failure === 'http' ? 502 : 206, headers: { 'Content-Type': 'audio/mpeg' } })
    );
    const adapter = new SoundCloudAdapter(container, {}, {
      preferDirectAudio: true,
      directAudioTimeoutMs: 10,
      waitForMediaMetadata: failure === 'metadata-timeout',
    });
    try {
      await adapter.load({ id: 'sc-direct', url, title: 'Flickermood', sourceType: 'soundcloud',
        addedBy: 'Minh', addedAt: Date.now() }, 4);
      expect(fetchProbe).toHaveBeenCalledWith(`/api/soundcloud-audio?url=${encodeURIComponent(url)}`,
        expect.objectContaining({ method: 'GET', headers: { Range: 'bytes=0-1' } }));
      const audio = document.querySelector<HTMLAudioElement>('[data-testid="youtube-direct-audio"]')!;
      if (failure === 'runtime') {
        expect(adapter.getActiveLayer()).toBe('audio');
        expect(audio.getAttribute('src')).toContain('/api/soundcloud-audio?url=');
        for (const rate of [0.97, 1.03]) {
          adapter.setPlaybackRate(rate);
          expect(adapter.getPlaybackRate()).toBe(rate);
        }
        await adapter.play();
        adapter.seekTo(12);
        audio.dispatchEvent(new Event('error'));
        await Promise.resolve();
        await Promise.resolve();
        expect(seekTo).toHaveBeenCalledWith(12000);
        expect(play).toHaveBeenCalledOnce();
      } else {
        expect(seekTo.mock.calls[0][0]).toBeGreaterThanOrEqual(4000);
        expect(play).not.toHaveBeenCalled();
      }
      expect(adapter.getActiveLayer()).toBe('iframe');
      expect(container.querySelector('[data-testid="soundcloud-player-iframe"]')).not.toBeNull();
      expect(audio.hasAttribute('src')).toBe(false);
      expect(audio.playbackRate).toBe(1);
    } finally {
      adapter.destroy();
    }
  });

  it('YouTubeAdapter loads iframe_api dynamically, mounts YT.Player, seeks, sets volume, and emits ended', async () => {
    const playVideo = vi.fn();
    const pauseVideo = vi.fn();
    const seekTo = vi.fn();
    const setVolume = vi.fn();
    const setPlaybackRate = vi.fn();
    const destroy = vi.fn();
    let capturedStateChange: ((e: { data: number; target: never }) => void) | undefined;

    // Intercept script injection and simulate YT IFrame API becoming ready
    const appendSpy = vi.spyOn(document.head, 'appendChild').mockImplementation((node: Node) => {
      const el = node as HTMLScriptElement;
      if (el.tagName === 'SCRIPT' && el.src.includes('youtube.com/iframe_api')) {
        window.YT = {
          Player: class MockYTPlayer {
            constructor(
              _slot: HTMLElement | string,
              opts: {
                videoId?: string;
                playerVars?: Record<string, string | number>;
                events?: {
                  onReady?: (e: { target: never }) => void;
                  onStateChange?: (e: { data: number; target: never }) => void;
                };
              }
            ) {
              expect(opts.videoId).toBe('jfKfPfyJRdk');
              expect(opts.playerVars?.playsinline).toBe(1);
              expect(opts.playerVars?.controls).toBe(0);
              expect(opts.playerVars?.rel).toBe(0);
              capturedStateChange = opts.events?.onStateChange;
              queueMicrotask(() => {
                opts.events?.onReady?.({ target: this as never });
              });
            }
            playVideo = playVideo;
            pauseVideo = pauseVideo;
            seekTo = seekTo;
            getCurrentTime = () => 33.4;
            getDuration = () => 240;
            setVolume = setVolume;
            setPlaybackRate = setPlaybackRate;
            mute = vi.fn();
            unMute = vi.fn();
            isMuted = () => false;
            getPlayerState = () => 1;
            loadVideoById = vi.fn();
            cueVideoById = vi.fn();
            destroy = destroy;
          } as never,
        };
        queueMicrotask(() => {
          window.onYouTubeIframeAPIReady?.();
        });
      }
      return node;
    });

    const onEnded = vi.fn();
    const adapter = new YouTubeAdapter(container, { onEnded });
    const ytTrack: TrackItem = {
      id: 'yt-1',
      url: 'https://youtu.be/jfKfPfyJRdk',
      title: 'Lofi Hip Hop Radio',
      sourceType: 'youtube',
      externalId: 'jfKfPfyJRdk',
      addedBy: 'Lan',
      addedAt: Date.now(),
    };

    await adapter.load(ytTrack, 12);
    expect(appendSpy).toHaveBeenCalled();

    adapter.setVolume(0.65);
    expect(setVolume).toHaveBeenCalledWith(65);

    adapter.setPlaybackRate(1.025);
    expect(setPlaybackRate).toHaveBeenCalledWith(1.025);
    expect(adapter.getPlaybackRate()).toBeCloseTo(1.025, 4);
    // Zero touch when same playbackRate is passed again
    adapter.setPlaybackRate(1.025);
    expect(setPlaybackRate).toHaveBeenCalledTimes(1);

    await adapter.play();
    expect(playVideo).toHaveBeenCalled();

    adapter.seekTo(48.5);
    expect(seekTo).toHaveBeenCalledWith(48.5, true);
    expect(adapter.getCurrentTime()).toBeCloseTo(33.4, 2);
    expect(adapter.getDuration()).toBe(240);

    adapter.pause();
    expect(pauseVideo).toHaveBeenCalled();

    capturedStateChange?.({ data: 0, target: {} as never });
    expect(onEnded).toHaveBeenCalledTimes(1);

    adapter.destroy();
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it.each(['error', 'timeout', 'empty'] as const)('SoundCloudAdapter stops on %s and ignores stale widget events', async (failure) => {
    vi.useFakeTimers();
    const handlers = new Map<string, () => void>();
    const widgetPlay = vi.fn();
    const widgetSeek = vi.fn();
    const onError = vi.fn();
    window.SC = { Widget: Object.assign(() => ({
      bind: (event: string, callback: () => void) => { handlers.set(event, callback); },
      unbind: vi.fn(), load: vi.fn(), play: widgetPlay, pause: vi.fn(), seekTo: widgetSeek,
      setVolume: vi.fn(), getDuration: vi.fn(), getPosition: vi.fn(), isPaused: vi.fn(),
      getSounds: (callback: (sounds: unknown) => void) => callback([]),
    }), { Events: {
      READY: 'ready', PLAY: 'play', PAUSE: 'pause', SEEK: 'seek',
      PLAY_PROGRESS: 'progress', ERROR: 'error', FINISH: 'finish',
    } }) };
    const adapter = new SoundCloudAdapter(container, { onError });
    try {
      const loaded = adapter.load({
        id: 'sc-error', url: 'https://soundcloud.com/forss/flickermood',
        title: 'Flickermood', sourceType: 'soundcloud', addedBy: 'Minh', addedAt: Date.now(),
      });
      await Promise.resolve();
      adapter.seekTo(7);
      if (failure === 'timeout') {
        await vi.advanceTimersByTimeAsync(14_999);
        expect(onError).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
      } else {
        handlers.get(failure === 'empty' ? 'ready' : 'error')?.();
      }
      await loaded;
      expect(onError).toHaveBeenCalledTimes(1);
      adapter.seekTo(8);
      await adapter.play();
      handlers.get('ready')?.();
      expect(adapter.getCurrentTime()).toBe(0);
      expect(widgetPlay).not.toHaveBeenCalled();
      expect(widgetSeek).not.toHaveBeenCalled();
    } finally {
      adapter.destroy();
      vi.useRealTimers();
    }
  });

  it('SoundCloudAdapter converts seconds <-> milliseconds for SC.Widget and handles PLAY_PROGRESS & FINISH', async () => {
    const widgetPlay = vi.fn();
    const widgetPause = vi.fn();
    const widgetSeekTo = vi.fn();
    const widgetSetVolume = vi.fn();
    const boundHandlers = new Map<string, (e?: { currentPosition?: number }) => void>();

    window.SC = {
      Widget: Object.assign(
        (_iframe: HTMLIFrameElement | string) => ({
          bind: (evt: string, cb: (e?: { currentPosition?: number }) => void) => {
            boundHandlers.set(evt, cb);
            if (evt === 'ready') {
              queueMicrotask(() => cb());
            }
          },
          unbind: vi.fn(),
          load: vi.fn(),
          play: widgetPlay,
          pause: widgetPause,
          seekTo: widgetSeekTo,
          setVolume: widgetSetVolume,
          getPosition: (cb: (ms: number) => void) => cb(19_500),
          getDuration: (cb: (ms: number) => void) => cb(185_000),
          isPaused: (cb: (paused: boolean) => void) => cb(true),
        }),
        {
          Events: {
            READY: 'ready',
            PLAY: 'play',
            PAUSE: 'pause',
            FINISH: 'finish',
            SEEK: 'seek',
            PLAY_PROGRESS: 'playProgress',
            ERROR: 'error',
          },
        }
      ),
    };

    const onEnded = vi.fn();
    const onAutoplayBlocked = vi.fn();
    const onAutoplayResumed = vi.fn();
    const adapter = new SoundCloudAdapter(container, { onEnded, onAutoplayBlocked, onAutoplayResumed });
    const scTrack: TrackItem = {
      id: 'sc-1',
      url: 'https://soundcloud.com/chillhopdotcom/warm-breeze',
      title: 'Warm Breeze',
      sourceType: 'soundcloud',
      addedBy: 'Minh',
      addedAt: Date.now(),
    };

    await adapter.load(scTrack, 7.25);
    expect(widgetSeekTo).toHaveBeenCalledWith(7250);
    expect(adapter.getDuration()).toBeCloseTo(185, 2);

    adapter.setVolume(0.5);
    expect(widgetSetVolume).toHaveBeenCalledWith(50);

    vi.useFakeTimers();
    try {
      await adapter.play();
      expect(widgetPlay).toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1600);
      expect(onAutoplayBlocked).toHaveBeenCalledTimes(1);
      boundHandlers.get('play')?.();
      expect(onAutoplayResumed).toHaveBeenCalledTimes(1);
      expect(widgetSeekTo.mock.calls.filter(([ms]) => ms === 7250)).toHaveLength(2);
      adapter.recoverAudioOutput({ phase: 'post-settle', effectiveVolume: 0.5 });
      expect(widgetSetVolume).toHaveBeenNthCalledWith(widgetSetVolume.mock.calls.length - 1, 49);
      expect(widgetSetVolume).toHaveBeenLastCalledWith(50);
      expect(widgetPlay).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }

    adapter.seekTo(22.4);
    expect(widgetSeekTo).toHaveBeenCalledWith(22400);

    boundHandlers.get('playProgress')?.({ currentPosition: 45_600 });
    expect(adapter.getCurrentTime()).toBeCloseTo(45.6, 2);

    boundHandlers.get('finish')?.();
    expect(onEnded).toHaveBeenCalledTimes(1);

    adapter.destroy();
  });

  it('TabStreamAudioAdapter applies effective ducked volume onto window.__ngheNhacTabAudioStream without duplicating audio', async () => {
    const fakeStream = { id: 'mock-tab-stream' } as unknown as MediaStream;
    window.__ngheNhacTabAudioStream = fakeStream;

    // Simulate CommsPanel already having mounted an <audio> playing that MediaStream
    const commsAudio = document.createElement('audio');
    Object.defineProperty(commsAudio, 'srcObject', {
      value: fakeStream,
      writable: true,
      configurable: true,
    });
    document.body.appendChild(commsAudio);

    const adapter = new TabStreamAudioAdapter(container);
    const tabTrack: TrackItem = {
      id: 'tab-1',
      url: 'tab-stream://sock-1',
      title: 'Âm thanh Tab trực tiếp từ Minh',
      sourceType: 'tab-stream',
      addedBy: 'Minh',
      addedAt: Date.now(),
    };

    await adapter.load(tabTrack, 0);
    adapter.setVolume(0.24);
    expect(commsAudio.volume).toBeCloseTo(0.24, 3);
    // Must not mount a second <audio> element when CommsPanel already plays the stream
    expect(container.querySelector('[data-testid="tab-stream-audio-element"]')).toBeNull();

    adapter.destroy();
    commsAudio.remove();
  });
});
