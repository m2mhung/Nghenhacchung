import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  resetSoundCloudLoaderForTests,
  SOUNDCLOUD_NO_DRM_ERROR,
  SOUNDCLOUD_OTHER_TAB_ERROR,
  SOUNDCLOUD_SILENT_ERROR,
  SoundCloudAdapter,
} from '../../../src/client/features/player/adapters/SoundCloudAdapter.js';
import { useSyncedPlayback } from '../../../src/client/features/player/useSyncedPlayback.js';
import { resetPlatformAudioForTests } from '../../../src/client/lib/platformAudio.js';
import { SOUNDCLOUD_LEAD_MS } from '../../../src/shared/playbackStart.js';

const track = { id: 'drm', title: 'Encrypted', addedBy: 'Lan', addedAt: 1, durationSec: 240,
  url: 'https://soundcloud.com/label/encrypted', sourceType: 'soundcloud' as const };
const container = document.createElement('div');
let startedAt = 0;
const roomSec = () => (Date.now() - startedAt) / 1000;

/** Behaves like the real widget: play and seek are silent until the media has loaded. */
let widget: { positionMs: number; loadingUntil: number; playing: boolean; seeks: number[]; loaded: boolean; volume: number };
let loadMs = 3000;
let seekMs = 300;
let silent = false;
let widgets = 0;
let dead = false;
/** What the listener really hears: [wall clock, song position], every 100 ms. */
let heard: Array<[number, number]> = [];
const events: Record<string, (data?: { currentPosition: number }) => void> = {};

beforeEach(() => {
  vi.useFakeTimers();
  widget = { positionMs: 0, loadingUntil: 0, playing: false, seeks: [], loaded: false, volume: 100 };
  loadMs = 3000;
  seekMs = 300;
  silent = false;
  dead = false;
  widgets = 0;
  heard = [];
  setInterval(() => {
    if (!widget.playing || silent || dead || Date.now() < widget.loadingUntil) return;
    widget.positionMs += 100;
    if (widget.volume > 0) heard.push([Date.now(), widget.positionMs]);
    events.progress?.({ currentPosition: widget.positionMs });
  }, 100);
  window.SC = { Widget: Object.assign(() => {
    widgets++;
    dead = false;
    Object.assign(widget, { positionMs: 0, playing: false, loaded: false });
    return {
    bind: (name: string, cb: () => void) => {
      events[name] = cb;
      if (name === 'ready') void Promise.resolve().then(cb);
    },
    unbind: vi.fn(), load: vi.fn(), setVolume: (pct: number) => { widget.volume = pct; }, getDuration: (cb: (ms: number) => void) => cb(240_000),
    play: () => {
      if (widget.playing || dead) return;
      events.play?.();
      if (silent) {
        widget.positionMs = 0;
        events.pause?.();
        return;
      }
      widget.playing = true;
      if (!widget.loaded) widget.loadingUntil = Date.now() + loadMs;
      widget.loaded = true;
    },
    pause: () => { widget.playing = false; },
    seekTo: (ms: number) => {
      widget.seeks.push(ms);
      widget.positionMs = ms;
      widget.loadingUntil = Math.max(widget.loadingUntil, Date.now() + seekMs);
      events.progress?.({ currentPosition: ms });
      if (silent) widget.positionMs = 0;
    },
    getPosition: (cb: (ms: number) => void) => cb(widget.positionMs),
    getSounds: (cb: (sounds: unknown) => void) => cb([{ media: { transcodings: [
      { format: { protocol: 'cbc-encrypted-hls' } }, { format: { protocol: 'ctr-encrypted-hls' } },
    ] } }]),
    isPaused: (cb: (paused: boolean) => void) => cb(!widget.playing),
  }; }, { Events: { READY: 'ready', PLAY: 'play', PAUSE: 'pause', SEEK: 'seek',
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

async function wait(seconds: number) {
  for (let i = 0; i < seconds * 4; i++) await act(async () => { await vi.advanceTimersByTimeAsync(250); });
}

/** Breaks a listener notices: silence, or the song jumping to another place. */
function breaks() {
  return heard.slice(1).filter(([at, pos], i) => at - heard[i][0] > 300 || Math.abs(pos - heard[i][1]) > 300).length;
}

const songMs = () => widget.positionMs / 1000;

async function listen(seconds: number, startsInMs = 0) {
  startedAt = Date.now() + startsInMs;
  const playback = { currentTrack: track, isPlaying: true, playbackRate: 1, positionSec: 0, updatedAtServerMs: startedAt };
  const stageContainerRef = { current: container };
  const adapterFactory = (_: unknown, el: HTMLElement | null, callbacks: object) =>
    new SoundCloudAdapter(el, callbacks, { preferDirectAudio: false });
  const hook = renderHook(() => useSyncedPlayback({ playback, stageContainerRef, adapterFactory: adapterFactory as never,
    clockOffsetMs: 0, audioDuckingFactor: 1, canControl: true, socket: null }));
  await wait(seconds);
  return hook.result;
}

it('starts a new song from its first second, without a burst and a jump', async () => {
  const result = await listen(4, SOUNDCLOUD_LEAD_MS);
  expect(heard).toEqual([]);
  expect(result.current.isPreparing).toBe(true);
  await wait(26);
  expect(heard[0][1]).toBeLessThan(500);
  expect(breaks()).toBe(0);
  expect(Math.abs(songMs() - roomSec())).toBeLessThan(0.5);
  expect(result.current.isPreparing).toBe(false);
});

it.each([1000, 3000, 6000, 12_000])('joins a running song at the right place when it loads for %i ms', async (ms) => {
  loadMs = ms;
  const result = await listen(40);
  expect(breaks()).toBe(0);
  expect(widget.seeks.filter((at) => at > 1000).length).toBeLessThanOrEqual(2);
  expect(Math.abs(songMs() - roomSec())).toBeLessThan(1.5);
  expect(result.current.adapterError).toBeNull();
});

it('keeps the music going on a connection where every seek costs ten seconds', async () => {
  loadMs = 12_000;
  seekMs = 10_000;
  await listen(150);
  expect(widget.seeks.filter((at) => at > 1000).length).toBeLessThanOrEqual(3);
  expect(breaks()).toBe(0);
  // One stall: the listener falls behind, and staying behind beats going silent again.
  widget.loadingUntil = Date.now() + 5000;
  await wait(30);
  expect(breaks()).toBe(1);
});

it('catches up in one step after a stall when seeking is quick', async () => {
  await listen(20);
  widget.loadingUntil = Date.now() + 6000;
  await wait(20);
  expect(Math.abs(songMs() - roomSec())).toBeLessThan(1.5);
  expect(breaks()).toBeLessThanOrEqual(2);
});

it('does not replay the opening when the song ends', async () => {
  await listen(24, -215_000);
  while (widget.positionMs < 239_500) await vi.advanceTimersByTimeAsync(50);
  heard = [];
  // The real widget stops, rewinds, reports it, and only then says that it finished.
  widget.playing = false;
  widget.positionMs = 0;
  events.pause?.();
  events.progress?.({ currentPosition: 0 });
  await wait(2);
  events.finish?.();
  await wait(3);
  expect(heard).toEqual([]);
});

it('does not replay the opening when a short network error rewinds the player', async () => {
  await listen(20);
  heard = [];
  widget.positionMs = 0;
  widget.playing = false;
  events.pause?.();
  await wait(10);
  expect(heard.length).toBeGreaterThan(30);
  expect(heard.every(([, pos]) => pos > 15_000)).toBe(true);
  expect(Math.abs(songMs() - roomSec())).toBeLessThan(1.5);
});

it.each([20, 4])('brings the song back when the network drop has killed the player after %i s', async (seconds) => {
  const result = await listen(seconds, seconds === 4 ? SOUNDCLOUD_LEAD_MS : 0);
  dead = true;
  widget.playing = false;
  widget.positionMs = 0;
  events.pause?.();
  await wait(25);
  expect(widgets).toBe(2);
  expect(result.current.adapterError).toBeNull();
  expect(Math.abs(songMs() - roomSec())).toBeLessThan(1.5);
  expect(heard.at(-1)![0]).toBeGreaterThan(Date.now() - 300);
});

const stoppedByAnotherTab = () => { widget.playing = false; events.pause?.(); };

it('goes on after a single interruption', async () => {
  const result = await listen(8);
  stoppedByAnotherTab();
  await wait(6);
  expect(result.current.adapterError).toBeNull();
  expect(Math.abs(songMs() - roomSec())).toBeLessThan(0.7);
});

it('notices a pause that the widget did not announce', async () => {
  const result = await listen(8);
  widget.playing = false;
  await wait(8);
  expect(result.current.adapterError).toBeNull();
  expect(widget.playing).toBe(true);
  expect(Math.abs(songMs() - roomSec())).toBeLessThan(0.7);
});

it('stops fighting with another tab that keeps pausing it, and says why', async () => {
  const result = await listen(8);
  for (let i = 0; i < 12 && !result.current.adapterError; i++) {
    stoppedByAnotherTab();
    await wait(1.5);
  }
  expect(result.current.adapterError).toBe(SOUNDCLOUD_OTHER_TAB_ERROR);
});

it('gives the widget of each tab a storage of its own', async () => {
  await listen(4);
  expect(container.querySelector('iframe')?.hasAttribute('credentialless')).toBe(true);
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
