import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  alignYouTubeVideo,
  getYouTubeSingletonHostElement,
  setYouTubeVideoPlace,
  prewarmYouTubeSingleton,
  resetYouTubeLoaderForTests,
  YOUTUBE_SINGLETON_HOST_ID,
  YouTubeAdapter,
} from '../../../src/client/features/player/adapters/YouTubeAdapter.js';
import {
  getSharedUnlockedAudioElement,
  registerSyncGestureUnlock,
  resetPlatformAudioForTests,
  unlockPlatformAudio,
} from '../../../src/client/lib/platformAudio.js';
import type { TrackItem } from '../../../src/shared/types.js';

const UA_IOS_SAFARI =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

function makeYouTubeTrack(id: string, videoId: string, title = 'YouTube Song'): TrackItem {
  return {
    id,
    url: `https://youtu.be/${videoId}`,
    title,
    artist: 'Studio Artist',
    sourceType: 'youtube',
    externalId: videoId,
    durationSec: 210,
    addedBy: 'Minh',
    addedAt: Date.now(),
  };
}

describe('T-14 iOS Safari / Standalone PWA 2-Layer Instant YouTube Audio', () => {
  const originalUserAgent = navigator.userAgent;

  beforeEach(() => {
    resetYouTubeLoaderForTests();
    resetPlatformAudioForTests();
    delete window.YT;
    delete window.onYouTubeIframeAPIReady;
    Object.defineProperty(navigator, 'userAgent', {
      value: UA_IOS_SAFARI,
      configurable: true,
    });
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve());
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  });

  afterEach(() => {
    resetYouTubeLoaderForTests();
    resetPlatformAudioForTests();
    delete window.YT;
    delete window.onYouTubeIframeAPIReady;
    Object.defineProperty(navigator, 'userAgent', {
      value: originalUserAgent,
      configurable: true,
    });
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('unlockPlatformAudio() executes AudioContext.resume, shared <audio> prime, and sync gesture callbacks strictly BEFORE any await tick', async () => {
    const callOrder: string[] = [];
    let resolveCtxResume!: () => void;

    class DeferredAudioContext {
      public state = 'suspended';
      public sampleRate = 44100;
      public destination = { maxChannelCount: 2 };
      public resume = vi.fn(() => {
        callOrder.push('ctx.resume');
        return new Promise<void>((resolve) => {
          resolveCtxResume = () => {
            this.state = 'running';
            callOrder.push('ctx.resume.resolved');
            resolve();
          };
        });
      });
      public close = vi.fn(async () => {
        this.state = 'closed';
      });
      public createBuffer = vi.fn(() => ({ duration: 1 / 44100 } as unknown as AudioBuffer));
      public createBufferSource = vi.fn(() => ({
        buffer: null as AudioBuffer | null,
        connect: vi.fn(),
        start: vi.fn(() => {
          callOrder.push('ctx.bufferStart');
        }),
      }));
    }

    const win = window as Window & typeof globalThis;
    const savedAudioCtx = win.AudioContext;
    Object.defineProperty(win, 'AudioContext', {
      value: DeferredAudioContext,
      configurable: true,
      writable: true,
    });

    // Prewarm singleton YT.Player on the landing screen before user taps "Vào phòng"
    const ytPlaySpy = vi.fn(() => callOrder.push('yt.playVideo'));
    const ytPauseSpy = vi.fn(() => callOrder.push('yt.pauseVideo'));
    const ytUnMuteSpy = vi.fn(() => callOrder.push('yt.unMute'));
    const ytSetVolumeSpy = vi.fn(() => callOrder.push('yt.setVolume'));

    window.YT = {
      Player: class MockPrewarmYT {
        constructor(
          slot: HTMLElement | string,
          opts: { events?: { onReady?: (e: { target: never }) => void } }
        ) {
          if (typeof slot !== 'string') {
            slot.appendChild(document.createElement('iframe'));
          }
          opts.events?.onReady?.({ target: this as never });
        }
        playVideo = ytPlaySpy;
        pauseVideo = ytPauseSpy;
        seekTo = vi.fn();
        getCurrentTime = () => 0;
        getDuration = () => 0;
        setVolume = ytSetVolumeSpy;
        mute = vi.fn();
        unMute = ytUnMuteSpy;
        isMuted = () => true;
        getPlayerState = () => -1;
        loadVideoById = vi.fn();
        cueVideoById = vi.fn();
        destroy = vi.fn();
      } as never,
    };

    await prewarmYouTubeSingleton();

    const customSyncSpy = vi.fn(() => {
      callOrder.push('customSyncCallback');
    });
    const unregister = registerSyncGestureUnlock(customSyncSpy);

    const playMediaSpy = vi
      .spyOn(HTMLMediaElement.prototype, 'play')
      .mockImplementation(() => {
        callOrder.push('sharedAudio.play');
        return Promise.resolve();
      });
    const pauseMediaSpy = vi
      .spyOn(HTMLMediaElement.prototype, 'pause')
      .mockImplementation(() => {
        callOrder.push('sharedAudio.pause');
      });

    // Invoke unlockPlatformAudio() WITHOUT awaiting yet — verify everything ran synchronously in the tap stack!
    const unlockPromise = unlockPlatformAudio();

    expect(playMediaSpy).toHaveBeenCalledTimes(2);
    expect(pauseMediaSpy).toHaveBeenCalledTimes(2);
    expect(customSyncSpy).toHaveBeenCalledTimes(1);
    expect(ytUnMuteSpy).toHaveBeenCalledTimes(1);
    expect(ytSetVolumeSpy).toHaveBeenCalledTimes(1);
    expect(ytPlaySpy).toHaveBeenCalledTimes(1);
    expect(ytPauseSpy).toHaveBeenCalledTimes(1);
    expect(callOrder).not.toContain('ctx.resume.resolved');
    expect(callOrder).toEqual([
      'ctx.resume',
      'ctx.bufferStart',
      'sharedAudio.play',
      'sharedAudio.pause',
      'sharedAudio.play',
      'sharedAudio.pause',
      'yt.unMute',
      'yt.setVolume',
      'yt.playVideo',
      'yt.pauseVideo',
      'customSyncCallback',
    ]);

    const sharedAudio = getSharedUnlockedAudioElement();
    expect(sharedAudio).toBeTruthy();
    expect((sharedAudio as HTMLAudioElement & { playsInline?: boolean }).playsInline).toBe(true);
    expect(sharedAudio?.getAttribute('playsinline')).toBe('true');
    expect(sharedAudio?.getAttribute('webkit-playsinline')).toBe('true');

    resolveCtxResume();
    await expect(unlockPromise).resolves.toBe(true);

    unregister();
    Object.defineProperty(win, 'AudioContext', {
      value: savedAudioCtx,
      configurable: true,
      writable: true,
    });
  });

  it('plays Layer 2 direct <audio playsInline> stream on iOS Safari/PWA and supports seek, volume, smooth playbackRate & ended', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/youtube-audio?videoId=jfKfPfyJRdk')) {
        return new Response(new Uint8Array([0, 0]), {
          status: 206,
          headers: {
            'Content-Type': 'audio/mp4',
            'Accept-Ranges': 'bytes',
            'Content-Range': 'bytes 0-1/102400',
          },
        });
      }
      return new Response('Not found', { status: 404 });
    });

    const stage = document.createElement('div');
    document.body.appendChild(stage);

    const onEnded = vi.fn();
    const onError = vi.fn();
    const adapter = new YouTubeAdapter(stage, { onEnded, onError });

    await adapter.load(makeYouTubeTrack('yt-layer2-1', 'jfKfPfyJRdk', 'Chill Lofi Stream'), 18.5);
    expect(adapter.getActiveLayer()).toBe('audio');
    expect(stage.querySelector('[data-testid="youtube-player-frame"]')).toBeTruthy();

    const audioEl = getSharedUnlockedAudioElement()!;
    expect(audioEl.getAttribute('src')).toBe('/api/youtube-audio?videoId=jfKfPfyJRdk');
    expect(audioEl.currentTime).toBeCloseTo(18.5, 2);

    adapter.setVolume(0.55);
    expect(audioEl.volume).toBeCloseTo(0.55, 3);

    adapter.setPlaybackRate(1.022);
    expect(audioEl.playbackRate).toBeCloseTo(1.022, 4);
    expect(adapter.getPlaybackRate()).toBeCloseTo(1.022, 4);

    await adapter.play();
    adapter.seekTo(42.25);
    expect(audioEl.currentTime).toBeCloseTo(42.25, 2);

    audioEl.dispatchEvent(new Event('ended'));
    expect(onEnded).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();

    adapter.destroy();
    stage.remove();
  });

  it('persists singleton YT.Player across YouTubeAdapter.destroy() -> next track load without recreating or reparenting iframe, and uses loadVideoById', async () => {
    // Force /api/youtube-audio to 502 so iOS uses Layer 1 singleton YT.Player
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: false, fallback: 'iframe', error: 'Upstream blocked' }), {
        status: 502,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    let playerConstructCount = 0;
    let capturedPlayerVars: Record<string, string | number> | undefined;
    let capturedOnStateChange: ((e: { data: number; target: never }) => void) | undefined;
    const loadVideoByIdSpy = vi.fn();
    const cueVideoByIdSpy = vi.fn();
    const pauseVideoSpy = vi.fn();
    const destroySpy = vi.fn();

    window.YT = {
      Player: class MockSingletonYT {
        constructor(
          slot: HTMLElement | string,
          opts: {
            videoId?: string;
            playerVars?: Record<string, string | number>;
            events?: {
              onReady?: (e: { target: never }) => void;
              onStateChange?: (e: { data: number; target: never }) => void;
            };
          }
        ) {
          playerConstructCount += 1;
          capturedPlayerVars = opts.playerVars;
          capturedOnStateChange = opts.events?.onStateChange;
          if (typeof slot !== 'string') {
            const iframe = document.createElement('iframe');
            iframe.src = 'https://www.youtube.com/embed/jfKfPfyJRdk';
            slot.appendChild(iframe);
          }
          queueMicrotask(() => opts.events?.onReady?.({ target: this as never }));
        }
        playVideo = vi.fn();
        pauseVideo = pauseVideoSpy;
        seekTo = vi.fn();
        getCurrentTime = () => 15;
        getDuration = () => 200;
        setVolume = vi.fn();
        setPlaybackRate = vi.fn();
        mute = vi.fn();
        unMute = vi.fn();
        isMuted = () => false;
        getPlayerState = () => 1;
        loadVideoById = loadVideoByIdSpy;
        cueVideoById = cueVideoByIdSpy;
        destroy = destroySpy;
      } as never,
    };

    const stage1 = document.createElement('div');
    const stage2 = document.createElement('div');
    document.body.appendChild(stage1);
    document.body.appendChild(stage2);

    const onEnded1 = vi.fn();
    const onError1 = vi.fn();
    const adapter1 = new YouTubeAdapter(stage1, { onEnded: onEnded1, onError: onError1 });

    // Seamlessly falls back from Layer 2 502 -> Layer 1 singleton YT.Player!
    await adapter1.load(makeYouTubeTrack('yt-1', 'jfKfPfyJRdk', 'First Song'), 10);

    expect(adapter1.getActiveLayer()).toBe('iframe');
    expect(onError1).not.toHaveBeenCalled();
    expect(playerConstructCount).toBe(1);
    expect(capturedPlayerVars).toMatchObject({
      playsinline: 1,
      autoplay: 1,
      controls: 0,
      rel: 0,
      modestbranding: 1,
      enablejsapi: 1,
      origin: window.location.origin,
    });

    const singletonHost = getYouTubeSingletonHostElement()!;
    expect(singletonHost).toBeTruthy();
    expect(singletonHost.id).toBe(YOUTUBE_SINGLETON_HOST_ID);
    expect(singletonHost.parentElement).toBe(document.body);
    const originalIframe = singletonHost.querySelector('iframe')!;
    expect(originalIframe).toBeTruthy();
    expect(originalIframe.getAttribute('playsinline')).toBe('1');
    expect(originalIframe.getAttribute('webkit-playsinline')).toBe('true');
    expect(originalIframe.getAttribute('allow')).toContain('autoplay');

    // Destroy adapter1 (simulating song change or adapter switch) -> MUST NOT destroy singleton YT.Player!
    adapter1.destroy();
    expect(destroySpy).not.toHaveBeenCalled();
    expect(pauseVideoSpy).toHaveBeenCalledTimes(1);
    expect(singletonHost.isConnected).toBe(true);
    expect(singletonHost.parentElement).toBe(document.body);
    expect(singletonHost.style.left).toBe('-9999px');
    expect(singletonHost.style.pointerEvents).toBe('none');

    // Load next YouTube track in new adapter2 -> reuses exact same iframe and calls loadVideoById!
    const onEnded2 = vi.fn();
    const adapter2 = new YouTubeAdapter(stage2, { onEnded: onEnded2 });
    await adapter2.load(makeYouTubeTrack('yt-2', 'dQw4w9WgXcQ', 'Second Song'), 24.5);

    expect(playerConstructCount).toBe(1);
    expect(singletonHost.querySelector('iframe')).toBe(originalIframe);
    expect(loadVideoByIdSpy).toHaveBeenCalledTimes(1);
    expect(loadVideoByIdSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        videoId: 'dQw4w9WgXcQ',
      })
    );
    expect(cueVideoByIdSpy).not.toHaveBeenCalled();

    // Ended event routes ONLY to adapter2, NOT destroyed adapter1
    capturedOnStateChange?.({ data: 0, target: {} as never });
    expect(onEnded1).not.toHaveBeenCalled();
    expect(onEnded2).toHaveBeenCalledTimes(1);

    adapter2.destroy();
    stage1.remove();
    stage2.remove();
  });

  it('triggers 650ms iOS state watchdog (onAutoplayBlocked + NotAllowedError) when YT.Player stays stuck in -1, 5, or 2', async () => {
    vi.useFakeTimers();

    let currentYtState = -1; // UNSTARTED (silently ignored playVideo on unblessed iOS WebKit)
    let emitStateChange: ((e: { data: number; target: never }) => void) | undefined;

    window.YT = {
      Player: class MockBlockedYT {
        constructor(
          slot: HTMLElement | string,
          opts: {
            events?: {
              onReady?: (e: { target: never }) => void;
              onStateChange?: (e: { data: number; target: never }) => void;
            };
          }
        ) {
          emitStateChange = opts.events?.onStateChange;
          if (typeof slot !== 'string') {
            slot.appendChild(document.createElement('iframe'));
          }
          opts.events?.onReady?.({ target: this as never });
        }
        playVideo = vi.fn();
        pauseVideo = vi.fn();
        seekTo = vi.fn();
        getCurrentTime = () => 0;
        getDuration = () => 180;
        setVolume = vi.fn();
        setPlaybackRate = vi.fn();
        mute = vi.fn();
        unMute = vi.fn();
        isMuted = () => false;
        getPlayerState = () => currentYtState;
        loadVideoById = vi.fn();
        cueVideoById = vi.fn();
        destroy = vi.fn();
      } as never,
    };

    const stage = document.createElement('div');
    document.body.appendChild(stage);

    const onAutoplayBlocked = vi.fn();
    const adapter = new YouTubeAdapter(
      stage,
      { onAutoplayBlocked },
      { preferDirectAudio: false, persistentSingleton: true }
    );

    await adapter.load(makeYouTubeTrack('yt-watchdog-1', 'jfKfPfyJRdk'), 5);

    // 1. Stuck in -1 UNSTARTED after 650ms -> rejects with DOMException NotAllowedError & fires onAutoplayBlocked
    const blockedPromise1 = adapter.play();
    const caught1 = blockedPromise1.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(660);
    const err1 = (await caught1) as DOMException;
    expect(err1).toBeInstanceOf(DOMException);
    expect(err1.name).toBe('NotAllowedError');
    expect(onAutoplayBlocked).toHaveBeenCalledTimes(1);

    // 2. Stuck in 5 CUED -> also triggers watchdog
    currentYtState = 5;
    const blockedPromise2 = adapter.play();
    const caught2 = blockedPromise2.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(660);
    const err2 = (await caught2) as Error;
    expect(err2.name).toBe('NotAllowedError');
    expect(onAutoplayBlocked).toHaveBeenCalledTimes(2);

    // 3. Stuck in 2 PAUSED -> also triggers watchdog
    currentYtState = 2;
    const blockedPromise3 = adapter.play();
    const caught3 = blockedPromise3.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(660);
    const err3 = (await caught3) as Error;
    expect(err3.name).toBe('NotAllowedError');
    expect(onAutoplayBlocked).toHaveBeenCalledTimes(3);

    // 4. Transitions to 1 PLAYING within 200ms -> resolves cleanly without firing onAutoplayBlocked!
    const okPlayPromise = adapter.play();
    await vi.advanceTimersByTimeAsync(200);
    currentYtState = 1;
    emitStateChange?.({ data: 1, target: {} as never });
    await expect(okPlayPromise).resolves.toBeUndefined();
    expect(onAutoplayBlocked).toHaveBeenCalledTimes(3);

    adapter.destroy();
    stage.remove();
  });

  it('stall monitor: shows the tap-to-unmute banner when the phone silently stops after BUFFERING, and clears it once sound starts', async () => {
    vi.useFakeTimers();
    // Real phones: playVideo() -> BUFFERING (3) -> autoplay policy drops it back to UNSTARTED (-1).
    let currentYtState = 3;
    window.YT = {
      Player: class MockStallYT {
        constructor(
          slot: HTMLElement | string,
          opts: { events?: { onReady?: (e: { target: never }) => void } }
        ) {
          if (typeof slot !== 'string') slot.appendChild(document.createElement('iframe'));
          opts.events?.onReady?.({ target: this as never });
        }
        playVideo = vi.fn();
        pauseVideo = vi.fn();
        seekTo = vi.fn();
        getCurrentTime = () => 0;
        getDuration = () => 180;
        setVolume = vi.fn();
        setPlaybackRate = vi.fn();
        mute = vi.fn();
        unMute = vi.fn();
        isMuted = () => false;
        getPlayerState = () => currentYtState;
        loadVideoById = vi.fn();
        cueVideoById = vi.fn();
        destroy = vi.fn();
      } as never,
    };
    const stage = document.createElement('div');
    document.body.appendChild(stage);
    const onAutoplayBlocked = vi.fn();
    const onAutoplayResumed = vi.fn();
    const adapter = new YouTubeAdapter(
      stage,
      { onAutoplayBlocked, onAutoplayResumed },
      { preferDirectAudio: false, persistentSingleton: true }
    );
    await adapter.load(makeYouTubeTrack('yt-stall-1', 'jfKfPfyJRdk'), 0);

    // play() resolves immediately because the player reports BUFFERING (old watchdog exits here).
    await expect(adapter.play()).resolves.toBeUndefined();
    expect(onAutoplayBlocked).not.toHaveBeenCalled();

    // A moment later the phone's autoplay policy leaves it UNSTARTED: no sound.
    currentYtState = -1;
    await vi.advanceTimersByTimeAsync(2000);
    expect(onAutoplayBlocked).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1500);
    expect(onAutoplayBlocked).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(onAutoplayBlocked).toHaveBeenCalledTimes(1); // reported once, not spammed

    // User taps the video / unlock button -> PLAYING -> banner cleared.
    currentYtState = 1;
    await vi.advanceTimersByTimeAsync(1000);
    expect(onAutoplayResumed).toHaveBeenCalledTimes(1);

    // Long buffering on a slow network is not treated as a block until the grace runs out.
    currentYtState = 3;
    await vi.advanceTimersByTimeAsync(8000);
    expect(onAutoplayBlocked).toHaveBeenCalledTimes(1);

    // Pausing stops the monitor.
    adapter.pause();
    currentYtState = 2;
    await vi.advanceTimersByTimeAsync(10000);
    expect(onAutoplayBlocked).toHaveBeenCalledTimes(1);

    adapter.destroy();
    stage.remove();
  });

  it('seamlessly falls back from Layer 2 <audio> to Layer 1 YT.Player at current live timestamp on timeout or stream error', async () => {
    const loadVideoByIdSpy = vi.fn();
    const playVideoSpy = vi.fn();

    window.YT = {
      Player: class MockFallbackYT {
        constructor(
          slot: HTMLElement | string,
          opts: { events?: { onReady?: (e: { target: never }) => void } }
        ) {
          if (typeof slot !== 'string') {
            slot.appendChild(document.createElement('iframe'));
          }
          opts.events?.onReady?.({ target: this as never });
        }
        playVideo = playVideoSpy;
        pauseVideo = vi.fn();
        seekTo = vi.fn();
        getCurrentTime = () => 31.2;
        getDuration = () => 210;
        setVolume = vi.fn();
        setPlaybackRate = vi.fn();
        mute = vi.fn();
        unMute = vi.fn();
        isMuted = () => false;
        getPlayerState = () => 1;
        loadVideoById = loadVideoByIdSpy;
        cueVideoById = vi.fn();
        destroy = vi.fn();
      } as never,
    };

    // Prewarm singleton first so loadVideoById is called on fallback
    await prewarmYouTubeSingleton();

    // Simulate /api/youtube-audio timing out (> directAudioTimeoutMs)
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Timed out', 'AbortError'));
          });
        })
    );

    const stage = document.createElement('div');
    document.body.appendChild(stage);

    const onError = vi.fn();
    const adapter = new YouTubeAdapter(
      stage,
      { onError },
      { directAudioTimeoutMs: 260, persistentSingleton: true, preferDirectAudio: true }
    );

    await adapter.load(makeYouTubeTrack('yt-timeout-fb', 'jfKfPfyJRdk', 'Timeout Fallback'), 30);
    expect(adapter.getActiveLayer()).toBe('iframe');
    expect(onError).not.toHaveBeenCalled();
    expect(loadVideoByIdSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        videoId: 'jfKfPfyJRdk',
      })
    );
    const passedStartSec = (loadVideoByIdSpy.mock.calls[0]?.[0] as { startSeconds: number })
      .startSeconds;
    expect(passedStartSec).toBeGreaterThanOrEqual(30.2);

    await adapter.play();
    expect(playVideoSpy).toHaveBeenCalled();

    adapter.destroy();
    stage.remove();
  });

  it('falls back to Layer 1 when <audio> stalls without loadedmetadata/canplay, and suppresses stale ENDED events from previous iframe track during Layer-2 probe', async () => {
    let emitYtStateChange: ((e: { data: number; target: never }) => void) | undefined;
    const pauseVideoSpy = vi.fn();
    const loadVideoByIdSpy = vi.fn();

    window.YT = {
      Player: class MockRaceSafeYT {
        constructor(
          slot: HTMLElement | string,
          opts: {
            events?: {
              onReady?: (e: { target: never }) => void;
              onStateChange?: (e: { data: number; target: never }) => void;
            };
          }
        ) {
          emitYtStateChange = opts.events?.onStateChange;
          if (typeof slot !== 'string') {
            slot.appendChild(document.createElement('iframe'));
          }
          opts.events?.onReady?.({ target: this as never });
        }
        playVideo = vi.fn();
        pauseVideo = pauseVideoSpy;
        seekTo = vi.fn();
        getCurrentTime = () => 5;
        getDuration = () => 120;
        setVolume = vi.fn();
        setPlaybackRate = vi.fn();
        mute = vi.fn();
        unMute = vi.fn();
        isMuted = () => false;
        getPlayerState = () => 1;
        loadVideoById = loadVideoByIdSpy;
        cueVideoById = vi.fn();
        destroy = vi.fn();
      } as never,
    };

    await prewarmYouTubeSingleton();
    pauseVideoSpy.mockClear();

    // 1. Real-browser path (waitForMediaMetadata: true): 206 probe succeeds, but <audio> never fires loadedmetadata -> falls back to Layer 1
    let resolveSecondProbe!: (res: Response) => void;
    let callCount = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      callCount += 1;
      if (callCount === 1) {
        return Promise.resolve(
          new Response(new Uint8Array([0, 0]), {
            status: 206,
            headers: { 'Content-Type': 'audio/mp4' },
          })
        );
      }
      return new Promise<Response>((resolve) => {
        resolveSecondProbe = resolve;
      });
    });

    const stage = document.createElement('div');
    document.body.appendChild(stage);

    const onEnded = vi.fn();
    const adapter = new YouTubeAdapter(
      stage,
      { onEnded },
      {
        preferDirectAudio: true,
        persistentSingleton: true,
        waitForMediaMetadata: true,
        directAudioTimeoutMs: 260,
      }
    );

    await adapter.load(makeYouTubeTrack('yt-stall-1', 'jfKfPfyJRdk', 'Stalled Audio'), 8);
    expect(adapter.getActiveLayer()).toBe('iframe');
    expect(loadVideoByIdSpy).toHaveBeenCalledTimes(1);

    // 2. Now switch to Track 2 while Layer 1 was active: singleton must pause synchronously and ignore stale ENDED (0) mid-probe!
    pauseVideoSpy.mockClear();
    const loadTrack2Promise = adapter.load(
      makeYouTubeTrack('yt-race-2', 'dQw4w9WgXcQ', 'Next Track'),
      0
    );

    expect(pauseVideoSpy).toHaveBeenCalledTimes(1);
    expect(adapter.getActiveLayer()).toBe('none');

    // Simulate outgoing Track 1 firing a late ENDED (0) while Track 2's /api/youtube-audio fetch is still pending
    emitYtStateChange?.({ data: 0, target: {} as never });
    expect(onEnded).not.toHaveBeenCalled();

    resolveSecondProbe(
      new Response(JSON.stringify({ ok: false, fallback: 'iframe' }), {
        status: 502,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    await loadTrack2Promise;

    expect(adapter.getActiveLayer()).toBe('iframe');
    expect(loadVideoByIdSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ videoId: 'dQw4w9WgXcQ' })
    );
    expect(onEnded).not.toHaveBeenCalled();

    adapter.destroy();
    stage.remove();
  });

  it('T-21 clips #nnc-yt-singleton-host strictly below sticky header on scroll and hides behind open modal dialogs without reparenting iframe', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: false, fallback: 'iframe', error: 'Upstream blocked' }), {
        status: 502,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    const savedInnerWidth = window.innerWidth;
    const savedInnerHeight = window.innerHeight;
    Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 844, configurable: true });

    let playerConstructCount = 0;
    const pauseVideoSpy = vi.fn();
    const destroySpy = vi.fn();

    window.YT = {
      Player: class MockScrollClipYT {
        constructor(
          slot: HTMLElement | string,
          opts: { events?: { onReady?: (e: { target: never }) => void } }
        ) {
          playerConstructCount += 1;
          if (typeof slot !== 'string') {
            const iframe = document.createElement('iframe');
            iframe.src = 'https://www.youtube.com/embed/jfKfPfyJRdk';
            slot.appendChild(iframe);
          }
          opts.events?.onReady?.({ target: this as never });
        }
        playVideo = vi.fn();
        pauseVideo = pauseVideoSpy;
        seekTo = vi.fn();
        getCurrentTime = () => 12;
        getDuration = () => 180;
        setVolume = vi.fn();
        setPlaybackRate = vi.fn();
        mute = vi.fn();
        unMute = vi.fn();
        isMuted = () => false;
        getPlayerState = () => 1;
        loadVideoById = vi.fn();
        cueVideoById = vi.fn();
        destroy = destroySpy;
      } as never,
    };

    const stickyHeader = document.createElement('header');
    stickyHeader.className = 'sticky top-0 z-40';
    let headerRect = {
      left: 0,
      top: 0,
      right: 390,
      bottom: 108,
      width: 390,
      height: 108,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect;
    stickyHeader.getBoundingClientRect = () => headerRect;
    document.body.appendChild(stickyHeader);

    const stage = document.createElement('div');
    let stageRect = {
      left: 12,
      top: 124,
      right: 378,
      bottom: 330,
      width: 366,
      height: 206,
      x: 12,
      y: 124,
      toJSON: () => ({}),
    } as DOMRect;
    stage.getBoundingClientRect = () => stageRect;
    document.body.appendChild(stage);

    const adapter = new YouTubeAdapter(stage, {}, { persistentSingleton: true });
    await adapter.load(makeYouTubeTrack('yt-scroll-1', 'jfKfPfyJRdk', 'Scroll Clip Song'), 0);

    const host = getYouTubeSingletonHostElement()!;
    expect(host).toBeTruthy();
    const originalIframe = host.querySelector('iframe')!;
    expect(originalIframe).toBeTruthy();
    expect(playerConstructCount).toBe(1);

    // 1. Stage completely below sticky header (top=124 > stickyBottom=108): no clip
    expect(host.style.top).toBe('124px');
    expect(host.style.left).toBe('12px');
    expect(host.style.opacity).toBe('1');
    expect(host.style.pointerEvents).toBe('auto');
    expect(host.style.clipPath).toBe('none');
    expect((host.style as CSSStyleDeclaration & { webkitClipPath?: string }).webkitClipPath).toBe(
      'none'
    );

    // 2. Partial scroll under sticky header + mobile tabs (top=60 < stickyBottom=108 => topClipPx=48)
    stageRect = {
      ...stageRect,
      top: 60,
      bottom: 266,
      y: 60,
    };
    window.dispatchEvent(new Event('scroll'));

    expect(host.style.top).toBe('60px');
    expect(host.style.opacity).toBe('1');
    expect(host.style.pointerEvents).toBe('auto');
    expect(host.style.clipPath).toMatch(/^inset\(48px 0px 0px(?: 0px)?\)$/);
    expect((host.style as CSSStyleDeclaration & { webkitClipPath?: string }).webkitClipPath).toMatch(
      /^inset\(48px 0px 0px(?: 0px)?\)$/
    );
    expect(host.parentElement).toBe(document.body);
    expect(host.querySelector('iframe')).toBe(originalIframe);
    expect(pauseVideoSpy).not.toHaveBeenCalled();

    // 3. Opening a modal dialog ([role="dialog"][aria-modal="true"]) hides host interaction/visuals without reparenting
    const qrModal = document.createElement('div');
    qrModal.setAttribute('role', 'dialog');
    qrModal.setAttribute('aria-modal', 'true');
    document.body.appendChild(qrModal);
    await Promise.resolve();

    expect(host.style.opacity).toBe('0');
    expect(host.style.pointerEvents).toBe('none');
    expect(host.style.clipPath).toMatch(/^inset\(100% 0px 0px(?: 0px)?\)$/);
    expect((host.style as CSSStyleDeclaration & { webkitClipPath?: string }).webkitClipPath).toMatch(
      /^inset\(100% 0px 0px(?: 0px)?\)$/
    );
    expect(host.parentElement).toBe(document.body);
    expect(host.querySelector('iframe')).toBe(originalIframe);
    expect(pauseVideoSpy).not.toHaveBeenCalled();

    // Closing modal restores exact partial scroll clip
    qrModal.remove();
    await Promise.resolve();

    expect(host.style.opacity).toBe('1');
    expect(host.style.pointerEvents).toBe('auto');
    expect(host.style.clipPath).toMatch(/^inset\(48px 0px 0px(?: 0px)?\)$/);

    // 4. Scrolled almost/fully behind sticky header (rect.bottom <= stickyBottom + 8 => 114 <= 116)
    stageRect = {
      ...stageRect,
      top: -92,
      bottom: 114,
      y: -92,
    };
    window.dispatchEvent(new Event('scroll'));

    expect(host.style.opacity).toBe('0');
    expect(host.style.pointerEvents).toBe('none');
    expect(host.style.clipPath).toMatch(/^inset\(100% 0px 0px(?: 0px)?\)$/);
    expect(host.parentElement).toBe(document.body);
    expect(host.querySelector('iframe')).toBe(originalIframe);
    expect(destroySpy).not.toHaveBeenCalled();
    expect(pauseVideoSpy).not.toHaveBeenCalled();

    // 5. Scroll back to top -> restores unclipped visibility
    stageRect = {
      ...stageRect,
      top: 124,
      bottom: 330,
      y: 124,
    };
    window.dispatchEvent(new Event('scroll'));

    expect(host.style.opacity).toBe('1');
    expect(host.style.pointerEvents).toBe('auto');
    expect(host.style.getPropertyValue('clip-path')).toBe('none');
    expect(playerConstructCount).toBe(1);

    // 6. The TV of the living room takes the video over while it is on screen, and gives it back
    const tv = document.createElement('div');
    tv.getBoundingClientRect = () =>
      ({ left: 40, top: 200, right: 360, bottom: 380, width: 320, height: 180, x: 40, y: 200, toJSON: () => ({}) }) as DOMRect;
    document.body.appendChild(tv);
    setYouTubeVideoPlace(tv);
    expect([host.style.left, host.style.top, host.style.width]).toEqual(['40px', '200px', '320px']);
    tv.style.display = 'none';
    alignYouTubeVideo();
    expect([host.style.left, host.style.top]).toEqual(['12px', '124px']);
    tv.style.display = '';
    alignYouTubeVideo();
    expect(host.style.left).toBe('40px');
    setYouTubeVideoPlace(null);
    expect(host.style.left).toBe('12px');
    expect(host.querySelector('iframe')).toBe(originalIframe);
    tv.remove();

    adapter.destroy();
    stickyHeader.remove();
    stage.remove();
    Object.defineProperty(window, 'innerWidth', { value: savedInnerWidth, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: savedInnerHeight, configurable: true });
  });
});
