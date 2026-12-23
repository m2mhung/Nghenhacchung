import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  resetSoundCloudLoaderForTests,
  SOUNDCLOUD_NO_DRM_ERROR,
  SOUNDCLOUD_SILENT_ERROR,
  SoundCloudAdapter,
} from '../../../src/client/features/player/adapters/SoundCloudAdapter.js';
import { useSyncedPlayback } from '../../../src/client/features/player/useSyncedPlayback.js';
import { resetPlatformAudioForTests } from '../../../src/client/lib/platformAudio.js';

const track = { id: 'drm', title: 'Encrypted', addedBy: 'Lan', addedAt: 1, durationSec: 240,
  url: 'https://soundcloud.com/label/encrypted', sourceType: 'soundcloud' as const };
const container = document.createElement('div');

/** Behaves like the real widget: play and seek are silent until the media has loaded. */
let widget: { positionMs: number; loadingUntil: number; playing: boolean; seeks: number[] };
let loadMs = 3000;
let silent = false;
const events: Record<string, (data?: { currentPosition: number }) => void> = {};

beforeEach(() => {
  vi.useFakeTimers();
  widget = { positionMs: 0, loadingUntil: 0, playing: false, seeks: [] };
  loadMs = 3000;
  silent = false;
  setInterval(() => {
    if (!widget.playing || silent || Date.now() < widget.loadingUntil) return;
    widget.positionMs += 100;
    events.progress?.({ currentPosition: widget.positionMs });
  }, 100);
  window.SC = { Widget: Object.assign(() => ({
    bind: (name: string, cb: () => void) => {
      events[name] = cb;
      if (name === 'ready') void Promise.resolve().then(cb);
    },
    unbind: vi.fn(), load: vi.fn(), setVolume: vi.fn(), getDuration: (cb: (ms: number) => void) => cb(240_000),
    play: () => {
      if (widget.playing) return;
      events.play?.();
      if (silent) {
        widget.positionMs = 0;
        events.pause?.();
        return;
      }
      widget.playing = true;
      widget.loadingUntil = Date.now() + loadMs;
    },
    pause: () => { widget.playing = false; },
    seekTo: (ms: number) => {
      widget.seeks.push(ms);
      widget.positionMs = ms;
      widget.loadingUntil = Math.max(widget.loadingUntil, Date.now() + loadMs / 2);
      events.progress?.({ currentPosition: ms });
      if (silent) widget.positionMs = 0;
    },
    getPosition: (cb: (ms: number) => void) => cb(widget.positionMs),
    getSounds: (cb: (sounds: unknown) => void) => cb([{ media: { transcodings: [
      { format: { protocol: 'cbc-encrypted-hls' } }, { format: { protocol: 'ctr-encrypted-hls' } },
    ] } }]),
    isPaused: (cb: (paused: boolean) => void) => cb(!widget.playing),
  }), { Events: { READY: 'ready', PLAY: 'play', PAUSE: 'pause', SEEK: 'seek',
    PLAY_PROGRESS: 'progress', ERROR: 'error', FINISH: 'finish' } }) } as never;
});

afterEach(() => {
  cleanup();
  resetPlatformAudioForTests();
  resetSoundCloudLoaderForTests();
  delete window.SC;
  Reflect.deleteProperty(navigator, 'requestMediaKeySystemAccess');
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function listen(seconds: number) {
  const playback = { currentTrack: track, isPlaying: true, playbackRate: 1, positionSec: 0, updatedAtServerMs: Date.now() };
  const stageContainerRef = { current: container };
  const adapterFactory = (_: unknown, el: HTMLElement | null, callbacks: object) =>
    new SoundCloudAdapter(el, callbacks, { preferDirectAudio: false });
  const hook = renderHook(() => useSyncedPlayback({ playback, stageContainerRef, adapterFactory: adapterFactory as never,
    clockOffsetMs: 0, audioDuckingFactor: 1, canControl: true, socket: null }));
  for (let i = 0; i < seconds * 4; i++) await act(async () => { await vi.advanceTimersByTimeAsync(250); });
  return hook.result;
}

it.each([3000, 6000])('lets a track that loads for %i ms play instead of seeking it over and over', async (ms) => {
  loadMs = ms;
  const result = await listen(30);
  // Seeks while playing: one catch-up, at most one refinement. It used to be one per second.
  expect(widget.seeks.filter((at) => at > 1000).length).toBeLessThanOrEqual(2);
  expect(widget.positionMs / 1000).toBeGreaterThan(27.5);
  expect(widget.positionMs / 1000).toBeLessThan(32.5);
  expect(result.current.adapterError).toBeNull();
});

it('says that the browser cannot decrypt the track instead of running a silent clock', async () => {
  silent = true;
  Object.defineProperty(navigator, 'requestMediaKeySystemAccess', {
    configurable: true, value: vi.fn(async () => { throw new DOMException('no', 'NotSupportedError'); }),
  });
  const result = await listen(8);
  expect(result.current.adapterError).toBe(SOUNDCLOUD_NO_DRM_ERROR);
  expect(result.current.localPositionSec).toBe(0);
});

it('reports a widget that stays silent although the browser can decrypt', async () => {
  silent = true;
  Object.defineProperty(navigator, 'requestMediaKeySystemAccess', { configurable: true, value: vi.fn(async () => ({})) });
  const result = await listen(6);
  expect(result.current.adapterError).toBeNull();
  for (let i = 0; i < 20; i++) await act(async () => { await vi.advanceTimersByTimeAsync(250); });
  expect(result.current.adapterError).toBe(SOUNDCLOUD_SILENT_ERROR);
});
