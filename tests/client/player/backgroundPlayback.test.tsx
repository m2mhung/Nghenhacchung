import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlaybackState } from '../../../src/shared/types.js';
import type { TypedClientSocket } from '../../../src/client/context/RoomContext.js';
import type { PlayerAdapterCallbacks } from '../../../src/client/features/player/adapters/types.js';
import { useSyncedPlayback } from '../../../src/client/features/player/useSyncedPlayback.js';

describe('background playback synchronization', () => {
  const start = 100_000;
  const playback: PlaybackState = {
    currentTrack: { id: 'rain', sourceType: 'audio', title: 'Rain', url: '/rain.wav',
      durationSec: 200, addedAt: start, addedBy: 'Lan' },
    isPlaying: true, positionSec: 20, playbackRate: 1, updatedAtServerMs: start,
  };
  let callbacks: PlayerAdapterCallbacks;
  const adapter = {
    kind: 'html5' as const,
    load: vi.fn(async () => {}),
    play: vi.fn(async () => {}),
    pause: vi.fn(),
    seekTo: vi.fn(),
    getCurrentTime: vi.fn(),
    getDuration: () => 200,
    setVolume: vi.fn(),
    setPlaybackRate: vi.fn(),
    isPaused: vi.fn(),
    destroy: vi.fn(),
  };
  const emit = vi.fn();
  const factory = (_source: unknown, _element: unknown, events: PlayerAdapterCallbacks) => {
    callbacks = events;
    return adapter;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(start);
    adapter.getCurrentTime.mockReturnValue(20);
    adapter.isPaused.mockReturnValue(false);
  });

  afterEach(() => {
    cleanup();
    Reflect.deleteProperty(navigator, 'mediaSession');
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  async function mount(canControl = true) {
    const stageContainerRef = { current: null };
    const view = renderHook(() => useSyncedPlayback({
      playback, clockOffsetMs: 0, audioDuckingFactor: 1, canControl,
      socket: { emit } as unknown as TypedClientSocket,
      stageContainerRef, adapterFactory: factory,
    }));
    await act(async () => {});
    adapter.seekTo.mockClear();
    adapter.play.mockClear();
    return view;
  }

  it('resumes a locked-room listener locally and refreshes OS position every five seconds', async () => {
    const handlers = new Map<MediaSessionAction, MediaSessionActionHandler>();
    const position = vi.fn();
    Object.defineProperty(navigator, 'mediaSession', { configurable: true, value: {
      setActionHandler: (action: MediaSessionAction, handler: MediaSessionActionHandler) => handlers.set(action, handler),
      setPositionState: position,
    } });
    await mount(false);
    expect(position).toHaveBeenCalledWith({ duration: 200, position: 20, playbackRate: 1 });
    adapter.getCurrentTime.mockReturnValue(25);
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(position).toHaveBeenLastCalledWith({ duration: 200, position: 25, playbackRate: 1 });
    adapter.seekTo.mockClear();
    adapter.play.mockClear();
    await act(async () => {
      handlers.get('play')?.({ action: 'play' });
      handlers.get('pause')?.({ action: 'pause' });
      handlers.get('previoustrack')?.({ action: 'previoustrack' });
    });
    expect(adapter.seekTo).toHaveBeenCalledExactlyOnceWith(25);
    expect(adapter.play).toHaveBeenCalledOnce();
    expect(emit).not.toHaveBeenCalled();
  });

  it('uses timeupdate while timers are frozen and cancels stale hidden rate nudges', async () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await mount();
    vi.setSystemTime(start + 1000);
    adapter.getCurrentTime.mockReturnValue(20.7);
    act(() => callbacks.onTimeUpdate?.(20.7));
    expect(adapter.setPlaybackRate).toHaveBeenLastCalledWith(1.024);

    vi.setSystemTime(start + 1500);
    adapter.getCurrentTime.mockReturnValue(20);
    act(() => callbacks.onTimeUpdate?.(20));
    expect(adapter.seekTo).not.toHaveBeenCalled();

    vi.setSystemTime(start + 4500);
    adapter.getCurrentTime.mockReturnValue(23.5);
    act(() => callbacks.onTimeUpdate?.(23.5));
    expect(adapter.setPlaybackRate).toHaveBeenLastCalledWith(1);
    expect(adapter.seekTo).not.toHaveBeenCalled();

    vi.setSystemTime(start + 7500);
    adapter.getCurrentTime.mockReturnValue(26);
    act(() => callbacks.onTimeUpdate?.(26));
    expect(adapter.seekTo).toHaveBeenCalledExactlyOnceWith(27.5);
  });

  it('leaves aligned audio alone on wake and seeks and plays interrupted media', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await mount();
    vi.setSystemTime(start + 2000);
    visibility.mockReturnValue('visible');
    adapter.getCurrentTime.mockReturnValue(21.66);
    const wake = () => document.dispatchEvent(new Event('visibilitychange'));
    act(wake);
    expect(adapter.seekTo).not.toHaveBeenCalled();
    expect(adapter.play).not.toHaveBeenCalled();

    adapter.getCurrentTime.mockReturnValue(21.3);
    act(wake);
    expect(adapter.seekTo).toHaveBeenCalledExactlyOnceWith(22);
    expect(adapter.play).not.toHaveBeenCalled();

    adapter.seekTo.mockClear();
    adapter.isPaused.mockReturnValue(true);
    adapter.getCurrentTime.mockReturnValue(21.9);
    await act(async () => { wake(); });
    expect(adapter.seekTo).toHaveBeenCalledExactlyOnceWith(22);
    expect(adapter.play).toHaveBeenCalledOnce();
  });
});
