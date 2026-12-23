import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { isVoiceSpeech, VOICE_DUCKED_FACTOR } from '../../../src/client/features/comms/useVoiceChat.js';
import { Html5AudioAdapter } from '../../../src/client/features/player/adapters/Html5AudioAdapter.js';
import { SoundCloudAdapter, resetSoundCloudLoaderForTests } from '../../../src/client/features/player/adapters/SoundCloudAdapter.js';
import { YouTubeAdapter, resetYouTubeLoaderForTests } from '../../../src/client/features/player/adapters/YouTubeAdapter.js';
import { useSyncedPlayback } from '../../../src/client/features/player/useSyncedPlayback.js';
import { resetPlatformAudioForTests } from '../../../src/client/lib/platformAudio.js';

const track = { id: 'mix', title: 'Mix', addedBy: 'Lan', addedAt: 1, durationSec: 240,
  url: 'https://soundcloud.com/forss/flickermood', sourceType: 'soundcloud' as const };
const container = document.createElement('div');
const play = vi.fn();
const seekTo = vi.fn();
const events: Record<string, (data?: {currentPosition: number}) => void> = {};

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, {
    status: 206, headers: { 'Content-Type': 'audio/mpeg' },
  }));
  window.SC = { Widget: Object.assign(() => ({
    bind: (name: string, cb: () => void) => {
      events[name] = cb;
      if (name === 'ready') void Promise.resolve().then(cb);
    },
    unbind: vi.fn(), load: vi.fn(), play, pause: vi.fn(), seekTo,
    setVolume: vi.fn(), getDuration: vi.fn(), getPosition: vi.fn(), isPaused: vi.fn(),
  }), { Events: { READY: 'ready', PLAY: 'play', PAUSE: 'pause', SEEK: 'seek',
    PLAY_PROGRESS: 'progress', ERROR: 'error', FINISH: 'finish' } }) };
});

afterEach(() => {
  cleanup();
  resetPlatformAudioForTests();
  resetSoundCloudLoaderForTests();
  resetYouTubeLoaderForTests();
  delete window.SC;
  delete window.YT;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it('reports speech-band activity from the shipped WASM and clears it on reset', async () => {
  const bytes = new Uint8Array(readFileSync('public/assets/voice-dsp.wasm'));
  const { instance } = await WebAssembly.instantiate(bytes, {});
  const dsp = instance.exports as { memory: WebAssembly.Memory } &
    Record<`dsp_${string}`, (...args: number[]) => number>;
  dsp.dsp_init(48000);
  const input = new Float32Array(dsp.memory.buffer, dsp.dsp_get_input_ptr(), 128);
  for (let block = 0; block < 38; block++) {
    for (let j = 0; j < 128; j++) input[j] = 0.15 * Math.sin(Math.PI * (128 * block + j) / 24);
    dsp.dsp_process_block(128);
  }
  expect(dsp.dsp_get_speech_prob()).toBeGreaterThan(0.35);
  dsp.dsp_reset();
  expect(dsp.dsp_get_speech_prob()).toBe(0);
});

it('rejects boosted ambience and low-probability local transients but ducks immediately for speech', () => {
  const factor = (rms: number, speechProb: number) =>
    isVoiceSpeech(rms, { mode: 'wasm-worklet', speechProb }) ? VOICE_DUCKED_FACTOR : 1;
  expect(factor(0.04, 1)).toBe(1);
  expect(factor(0.07, 0.12)).toBe(1);
  expect(factor(0.125, 0.85)).toBe(0.28);
  expect(isVoiceSpeech(0.07)).toBe(true);
  expect(isVoiceSpeech(0.07, { mode: 'wasm-worklet' })).toBe(true);
});

it('interpolates widget samples and retries only unexpected pauses', async () => {
  const adapter = new SoundCloudAdapter(container, {}, { preferDirectAudio: false });
  await adapter.load(track);
  await adapter.play();
  events.play();
  events.progress({currentPosition: 19900});
  vi.advanceTimersByTime(100);
  events.progress({currentPosition: 20000});
  vi.advanceTimersByTime(400);
  expect(adapter.getCurrentTime()).toBeCloseTo(20.4);
  vi.advanceTimersByTime(450);
  expect(adapter.getCurrentTime()).toBe(20.75);
  events.pause();
  vi.advanceTimersByTime(4000);
  expect(play).toHaveBeenCalledTimes(4);
  events.play();
  adapter.pause();
  vi.advanceTimersByTime(2000);
  expect(play).toHaveBeenCalledTimes(4);
  adapter.destroy();
});

for (const sourceType of ['youtube', 'soundcloud', 'audio'] as const) {
  it.each(['ended', 'waiting', 'stalled'])('%s at 62/240s recovers ' + sourceType, async event => {
    const onEnded = vi.fn();
    const onError = vi.fn();
    const options = { preferDirectAudio: true, audioStallTimeoutMs: 5500 };
    const Adapter = sourceType === 'youtube' ? YouTubeAdapter :
      sourceType === 'soundcloud' ? SoundCloudAdapter : Html5AudioAdapter;
    const adapter = new Adapter(container, { onEnded, onError }, options);
    const iframe = vi.spyOn(YouTubeAdapter.prototype as unknown as {
      loadIframeLayer: (id: string, pos: number, seq: number) => Promise<void>
    }, 'loadIframeLayer').mockResolvedValue();
    await adapter.load({ ...track, sourceType, url: sourceType === 'youtube'
      ? 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' : sourceType === 'audio' ? '/mix.wav?mix=live#start' : track.url });
    await adapter.play();
    const audio = document.querySelector('audio')!;
    audio.currentTime = 62;
    audio.dispatchEvent(new Event('timeupdate'));
    audio.dispatchEvent(new Event(event));
    if (event !== 'ended') {
      vi.advanceTimersByTime(5499);
      expect(audio.src).not.toContain('retry=');
      vi.advanceTimersByTime(1);
    }
    expect(audio.src).toContain('retry=');
    audio.currentTime = 0;
    audio.dispatchEvent(new Event('loadedmetadata'));
    expect(audio.currentTime).toBe(62);
    await vi.advanceTimersByTimeAsync(3500);
    if (sourceType === 'youtube') expect(iframe).toHaveBeenCalledWith('dQw4w9WgXcQ', 62, expect.any(Number));
    if (sourceType === 'soundcloud') expect(seekTo).toHaveBeenCalledWith(62000);
    if (sourceType === 'audio') {
      expect(audio.src).toContain('/mix.wav?mix=live&retry=2');
      await vi.advanceTimersByTimeAsync(3500);
      expect(onError).toHaveBeenCalledOnce();
    }
    expect(onEnded).not.toHaveBeenCalled();
    adapter.destroy();
  });
}

it('ignores 850ms widget jitter and nudges externally paused room playback within one tick', async () => {
  const adapter = { kind: 'soundcloud' as const, getActiveLayer: () => 'iframe' as const,
    load: vi.fn(async () => {}), play: vi.fn(async () => {}), pause: vi.fn(), seekTo,
    getCurrentTime: () => 20.15, getDuration: () => 240, setVolume: vi.fn(),
    isPaused: vi.fn(() => false), destroy: vi.fn() };
  const playback = { currentTrack: track, isPlaying: true, playbackRate: 1,
    positionSec: 20, updatedAtServerMs: Date.now() };
  const stageContainerRef = { current: container };
  const adapterFactory = () => adapter;
  renderHook(() => useSyncedPlayback({ playback, stageContainerRef, adapterFactory,
    clockOffsetMs: 0, audioDuckingFactor: 1, canControl: true, socket: null }));
  await act(async () => {});
  seekTo.mockClear();
  adapter.play.mockClear();
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(seekTo).not.toHaveBeenCalled();
  adapter.isPaused.mockReturnValue(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(adapter.play).toHaveBeenCalledOnce();
  await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
  expect(adapter.play).toHaveBeenCalledTimes(3);
});

it('spaces three YouTube retries after playback and resets the budget on PLAYING', async () => {
  let state = 1;
  const playVideo = vi.fn();
  window.YT = {
    Player: class {
      constructor(_slot: HTMLElement, opts: { events: { onReady: (event: unknown) => void } }) {
        opts.events.onReady({ target: this });
      }
      playVideo = playVideo;
      pauseVideo = vi.fn();
      seekTo = vi.fn();
      getCurrentTime = () => 62;
      getDuration = () => 240;
      setVolume = vi.fn();
      mute = vi.fn();
      unMute = vi.fn();
      isMuted = () => false;
      getPlayerState = () => state;
      destroy = vi.fn();
    } as never,
  };
  const onAutoplayBlocked = vi.fn();
  const adapter = new YouTubeAdapter(container, { onAutoplayBlocked },
    { preferDirectAudio: false, persistentSingleton: false });
  await adapter.load({ ...track, sourceType: 'youtube', url: 'https://youtu.be/dQw4w9WgXcQ' });
  await adapter.play();
  adapter.notifySingletonStateChange(1);
  playVideo.mockClear();
  state = 2;
  for (let n = 1; n <= 3; n++) {
    vi.advanceTimersByTime(1000);
    expect(playVideo).toHaveBeenCalledTimes(n);
    expect(onAutoplayBlocked).not.toHaveBeenCalled();
  }
  state = 1;
  vi.advanceTimersByTime(1000);
  state = 2;
  vi.advanceTimersByTime(6000);
  expect(playVideo).toHaveBeenCalledTimes(6);
  expect(onAutoplayBlocked).toHaveBeenCalledOnce();
  adapter.destroy();
});
