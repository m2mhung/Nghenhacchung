import '@testing-library/jest-dom/vitest';
import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import {
  RoomContext,
  type RoomContextValue,
  RoomProvider,
  type TypedClientSocket,
} from '../../../src/client/context/RoomContext.js';
import { App } from '../../../src/client/App.js';
import {
  getYouTubeSingletonHostElement,
  prewarmYouTubeSingleton,
  resetYouTubeLoaderForTests,
} from '../../../src/client/features/player/adapters/YouTubeAdapter.js';
import type {
  AdapterFactory,
  PlayerAdapter,
  PlayerAdapterCallbacks,
} from '../../../src/client/features/player/adapters/index.js';
import { PlayerWorkspace } from '../../../src/client/features/player/PlayerWorkspace.js';
import {
  computeSleepFadeFactor,
  formatSleepCountdownMmSs,
  SleepTimerControl,
  SleepTimerProvider,
} from '../../../src/client/features/sleep-timer/index.js';
import {
  isAudioUnlocked,
  isSharedAudioPrimed,
  resetPlatformAudioForTests,
  subscribeAudioUnlock,
  teardownPlatformAudioForSleep,
  unlockPlatformAudio,
} from '../../../src/client/lib/platformAudio.js';
import type { PlaybackState, RoomSnapshot, TrackItem } from '../../../src/shared/types.js';

interface ControllableMockAdapter extends PlayerAdapter {
  currentTime: number;
  duration: number;
  lastVolume: number;
  callbacks: PlayerAdapterCallbacks;
  loadSpy: Mock<(track: TrackItem, startSec?: number) => Promise<void>>;
  playSpy: Mock<() => Promise<void>>;
  pauseSpy: Mock<() => void>;
  setVolumeSpy: Mock<(vol: number) => void>;
  destroySpy: Mock<() => void>;
}

function createMockAdapter(
  kind: PlayerAdapter['kind'] = 'html5',
  callbacks: PlayerAdapterCallbacks = {}
): ControllableMockAdapter {
  const destroySpy = vi.fn();
  const adapter: ControllableMockAdapter = {
    kind,
    currentTime: 12,
    duration: 180,
    lastVolume: 0.85,
    callbacks,
    loadSpy: vi.fn(async (track: TrackItem, startSec = 0) => {
      adapter.currentTime = startSec;
      adapter.duration = track.durationSec ?? 180;
    }),
    playSpy: vi.fn(async () => {}),
    pauseSpy: vi.fn(),
    setVolumeSpy: vi.fn((vol: number) => {
      adapter.lastVolume = vol;
    }),
    destroySpy,
    load(track, startSec) {
      return adapter.loadSpy(track, startSec);
    },
    play() {
      return adapter.playSpy();
    },
    pause() {
      adapter.pauseSpy();
    },
    seekTo(sec) {
      adapter.currentTime = sec;
    },
    getCurrentTime() {
      return adapter.currentTime;
    },
    getDuration() {
      return adapter.duration;
    },
    setVolume(vol) {
      adapter.setVolumeSpy(vol);
    },
    setPlaybackRate() {},
    getPlaybackRate() {
      return 1;
    },
    destroy() {
      destroySpy();
    },
  };
  return adapter;
}

const SAMPLE_TRACK: TrackItem = {
  id: 'track-night-1',
  url: '/demo-tracks/dem-mua-sai-gon.wav',
  title: 'Đêm Mưa Sài Gòn',
  artist: 'Studio Lo-Fi',
  durationSec: 120,
  sourceType: 'audio',
  addedBy: 'Minh',
  addedAt: 1_700_000_000_000,
};

const NEXT_TRACK: TrackItem = {
  id: 'track-night-2',
  url: '/demo-tracks/ha-noi-mua-thu.wav',
  title: 'Hà Nội Mùa Thu',
  artist: 'Studio Lo-Fi',
  durationSec: 150,
  sourceType: 'audio',
  addedBy: 'Lan',
  addedAt: 1_700_000_010_000,
};

function createTestRoomContext(
  playbackOverrides: Partial<PlaybackState> = {},
  roomOverrides: Partial<RoomSnapshot> = {}
): {
  ctx: RoomContextValue;
  emitSpy: Mock<(...args: unknown[]) => void>;
} {
  const emitSpy = vi.fn<(...args: unknown[]) => void>();
  const mockSocket = {
    id: 'sock-user-a',
    connected: true,
    emit: emitSpy,
    on: vi.fn(),
    off: vi.fn(),
    disconnect: vi.fn(),
  } as unknown as TypedClientSocket;

  const playback: PlaybackState = {
    currentTrack: SAMPLE_TRACK,
    isPlaying: true,
    positionSec: 10,
    updatedAtServerMs: Date.now(),
    playbackRate: 1,
    ...playbackOverrides,
  };

  const room: RoomSnapshot = {
    roomId: 'phong-dem-khuya',
    name: 'Phòng Đêm Khuya',
    createdAt: Date.now(),
    participants: [
      {
        socketId: 'sock-user-a',
        userId: 'user-a',
        nickname: 'Minh',
        role: 'host',
        joinedAt: Date.now(),
        inVoice: true,
        isMuted: false,
        isDeafened: false,
        isSharingTabAudio: false,
      },
      {
        socketId: 'sock-user-b',
        userId: 'user-b',
        nickname: 'Lan',
        role: 'member',
        joinedAt: Date.now(),
        inVoice: true,
        isMuted: false,
        isDeafened: false,
        isSharingTabAudio: false,
      },
    ],
    queue: [NEXT_TRACK],
    playback,
    messages: [],
    activeTabStreamerSocketId: null,
    ...roomOverrides,
  };

  const ctx: RoomContextValue = {
    socket: mockSocket,
    connected: true,
    reconnecting: false,
    roomId: room.roomId,
    userId: 'user-a',
    nickname: 'Minh',
    room,
    clockOffsetMs: 0,
    rttMs: 12,
    audioDuckingFactor: 1,
    setAudioDuckingFactor: vi.fn(),
    joinRoom: vi.fn(async () => ({ ok: true, room })),
    createRoom: vi.fn(async () => ({ ok: true, roomId: room.roomId, room })),
    leaveRoom: vi.fn(),
    updateNickname: vi.fn(),
  };

  return { ctx, emitSpy };
}

describe('Sleep Timer (Hẹn giờ tắt chương trình 🌙) — Unit & Integration Suite', () => {
  beforeEach(() => {
    resetYouTubeLoaderForTests();
    resetPlatformAudioForTests();
    delete window.YT;
    vi.useFakeTimers();
    vi.spyOn(window.HTMLMediaElement.prototype, 'play').mockImplementation(async () => {});
    vi.spyOn(window.HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.history.replaceState({}, '', '/?room=phong-dem-khuya');
  });

  afterEach(() => {
    resetYouTubeLoaderForTests();
    resetPlatformAudioForTests();
    delete window.YT;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('computes linear 5-second fade-out factor and mm:ss formatting accurately', () => {
    expect(computeSleepFadeFactor(60, 'countdown')).toBe(1);
    expect(computeSleepFadeFactor(5, 'countdown')).toBe(1);
    expect(computeSleepFadeFactor(4, 'countdown')).toBe(0.8);
    expect(computeSleepFadeFactor(2.5, 'countdown')).toBe(0.5);
    expect(computeSleepFadeFactor(1, 'countdown')).toBe(0.2);
    expect(computeSleepFadeFactor(0, 'countdown')).toBe(0);
    expect(computeSleepFadeFactor(2, 'end-of-track')).toBe(1);
    expect(computeSleepFadeFactor(2, 'off')).toBe(1);

    expect(formatSleepCountdownMmSs(900)).toBe('15:00');
    expect(formatSleepCountdownMmSs(898)).toBe('14:58');
    expect(formatSleepCountdownMmSs(0.4)).toBe('00:01');
    expect(formatSleepCountdownMmSs(0)).toBe('00:00');
  });

  it('supports 15/30/45/60/90m presets, custom minutes, +5m extension, and cancel restoring full volume', async () => {
    let createdAdapter: ControllableMockAdapter | null = null;
    const adapterFactory: AdapterFactory = (sourceType, _container, callbacks) => {
      createdAdapter = createMockAdapter(
        sourceType === 'youtube' ? 'youtube' : 'html5',
        callbacks
      );
      return createdAdapter;
    };

    const { ctx } = createTestRoomContext();

    render(
      <SleepTimerProvider>
        <RoomContext.Provider value={ctx}>
          <SleepTimerControl currentTrack={ctx.room?.playback.currentTrack ?? null} />
          <PlayerWorkspace adapterFactory={adapterFactory} />
        </RoomContext.Provider>
      </SleepTimerProvider>
    );

    await act(async () => {
      await Promise.resolve();
    });

    const triggerBtn = screen.getByTestId('sleep-timer-btn');
    expect(triggerBtn).toHaveTextContent('Hẹn giờ tắt');
    expect(screen.queryByTestId('sleep-timer-countdown')).not.toBeInTheDocument();

    // Open popover
    fireEvent.click(triggerBtn);
    expect(screen.getByTestId('sleep-timer-popover')).toBeInTheDocument();

    // Verify all 5 quick presets set exact countdowns
    const expectedPresets: Array<[number, string]> = [
      [15, '15:00'],
      [30, '30:00'],
      [45, '45:00'],
      [60, '60:00'],
      [90, '90:00'],
    ];

    for (const [mins, expectedLabel] of expectedPresets) {
      fireEvent.click(screen.getByTestId(`sleep-preset-${mins}`));
      expect(screen.getByTestId('sleep-timer-countdown')).toHaveTextContent(
        `🌙 ${expectedLabel}`
      );
    }

    // Custom minutes input (fractional e.g. 0.05 min = 3s)
    const customInput = screen.getByTestId('sleep-custom-minutes-input');
    fireEvent.change(customInput, { target: { value: '0.05' } });
    fireEvent.click(screen.getByTestId('sleep-custom-start-btn'));
    expect(screen.getByTestId('sleep-timer-countdown')).toHaveTextContent('🌙 00:03');

    // During 3s remaining (<= 5s), volume is already faded to 0.85 * (3 / 5) = 0.51
    expect(createdAdapter).not.toBeNull();
    expect(createdAdapter!.lastVolume).toBeCloseTo(0.85 * 0.6, 3);

    // +5 phút adds 300s -> 303s (05:03) and immediately restores fade factor to 1.0 (volume 0.85)
    fireEvent.click(screen.getByTestId('sleep-add-5m-btn'));
    expect(screen.getByTestId('sleep-timer-countdown')).toHaveTextContent('🌙 05:03');
    expect(createdAdapter!.lastVolume).toBeCloseTo(0.85, 3);

    // Cancel while in fade-out restores sleepFadeFactor = 1.0 and clears countdown badge
    fireEvent.change(customInput, { target: { value: '0.05' } });
    fireEvent.click(screen.getByTestId('sleep-custom-start-btn'));
    expect(createdAdapter!.lastVolume).toBeCloseTo(0.51, 3);

    fireEvent.click(screen.getByTestId('sleep-cancel-btn'));
    expect(screen.queryByTestId('sleep-timer-countdown')).not.toBeInTheDocument();
    expect(screen.getByTestId('sleep-timer-btn')).toHaveTextContent('Hẹn giờ tắt');
    expect(createdAdapter!.lastVolume).toBeCloseTo(0.85, 3);
  });

  it('smoothly fades volume over final 5 seconds and executes safe local-only shutdown with ZERO playback:pause emitted', async () => {
    const closeSpy = vi.spyOn(window, 'close').mockImplementation(() => {});
    const mediaSessionStub = {
      metadata: { title: 'Đêm Mưa Sài Gòn' } as unknown as MediaMetadata | null,
      playbackState: 'playing' as MediaSessionPlaybackState,
      setActionHandler: vi.fn(),
      setPositionState: vi.fn(),
    };
    Object.defineProperty(window.navigator, 'mediaSession', {
      configurable: true,
      value: mediaSessionStub,
    });

    let createdAdapter: ControllableMockAdapter | null = null;
    const adapterFactory: AdapterFactory = (_sourceType, _container, callbacks) => {
      createdAdapter = createMockAdapter('html5', callbacks);
      return createdAdapter;
    };

    const { ctx, emitSpy } = createTestRoomContext();

    render(
      <SleepTimerProvider>
        <RoomContext.Provider value={ctx}>
          <SleepTimerControl currentTrack={ctx.room?.playback.currentTrack ?? null} />
          <PlayerWorkspace adapterFactory={adapterFactory} />
        </RoomContext.Provider>
      </SleepTimerProvider>
    );

    await act(async () => {
      await Promise.resolve();
    });

    expect(createdAdapter).not.toBeNull();
    expect(createdAdapter!.lastVolume).toBeCloseTo(0.85, 3);

    // Start 0.1 min (6.0 seconds) sleep timer
    fireEvent.click(screen.getByTestId('sleep-timer-btn'));
    fireEvent.change(screen.getByTestId('sleep-custom-minutes-input'), {
      target: { value: '0.1' },
    });
    fireEvent.click(screen.getByTestId('sleep-custom-start-btn'));
    expect(screen.getByTestId('sleep-timer-countdown')).toHaveTextContent('🌙 00:06');

    // At 5.0s left (after 1000ms), fade factor is 1.0 -> volume 0.85
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(createdAdapter!.lastVolume).toBeCloseTo(0.85, 3);

    // At 2.5s left (after another 2500ms -> 2600ms tick at 2.4s left), fade factor ~ 0.48
    act(() => {
      vi.advanceTimersByTime(2600);
    });
    expect(createdAdapter!.lastVolume).toBeCloseTo(0.85 * (2.4 / 5), 2);

    // At 1.0s left (after another 1400ms), fade factor = 0.2 -> volume 0.17
    act(() => {
      vi.advanceTimersByTime(1400);
    });
    expect(createdAdapter!.lastVolume).toBeCloseTo(0.85 * 0.2, 2);

    // Clear any initial mount/sync calls so we inspect shutdown emissions cleanly
    const emittedEventsAll = () => emitSpy.mock.calls.map((c) => c[0]);

    // Advance remaining 1000ms -> hits 0s -> triggers local shutdown!
    act(() => {
      vi.advanceTimersByTime(1200);
    });

    // Sleep shutdown screen is rendered and PlayerWorkspace + RoomContext tree is unmounted
    expect(screen.getByTestId('sleep-shutdown-screen')).toBeInTheDocument();
    expect(
      screen.getByText('🌙 Đã tự động tắt chương trình theo hẹn giờ')
    ).toBeInTheDocument();
    expect(screen.queryByTestId('sleep-timer-btn')).not.toBeInTheDocument();

    // Audio adapter destroyed, mediaSession cleared, window.close attempted
    expect(createdAdapter!.destroySpy).toHaveBeenCalled();
    expect(mediaSessionStub.playbackState).toBe('none');
    expect(mediaSessionStub.metadata).toBeNull();
    expect(closeSpy).toHaveBeenCalledTimes(1);

    // CRITICAL: ZERO playback:pause, playback:seek, or queue:* events emitted to room!
    expect(emittedEventsAll()).not.toContain('playback:pause');
    expect(emittedEventsAll()).not.toContain('playback:seek');
    expect(emittedEventsAll().some((ev) => String(ev).startsWith('queue:'))).toBe(false);
  });

  it('triggers shutdown at End of Track ("Hết bài đang phát") without pausing or advancing the shared room', async () => {
    vi.spyOn(window, 'close').mockImplementation(() => {});

    let createdAdapter: ControllableMockAdapter | null = null;
    const adapterFactory: AdapterFactory = (_sourceType, _container, callbacks) => {
      createdAdapter = createMockAdapter('html5', callbacks);
      return createdAdapter;
    };

    const { ctx, emitSpy } = createTestRoomContext();

    render(
      <SleepTimerProvider>
        <RoomContext.Provider value={ctx}>
          <SleepTimerControl currentTrack={ctx.room?.playback.currentTrack ?? null} />
          <PlayerWorkspace adapterFactory={adapterFactory} />
        </RoomContext.Provider>
      </SleepTimerProvider>
    );

    await act(async () => {
      await Promise.resolve();
    });

    // Enable "Hết bài đang phát"
    fireEvent.click(screen.getByTestId('sleep-timer-btn'));
    fireEvent.click(screen.getByTestId('sleep-end-of-track-btn'));
    expect(screen.getByTestId('sleep-timer-countdown')).toHaveTextContent('🌙 Hết bài');

    // Simulate local audio track finishing naturally via adapter.callbacks.onEnded()
    act(() => {
      createdAdapter!.callbacks.onEnded?.();
    });

    expect(screen.getByTestId('sleep-shutdown-screen')).toBeInTheDocument();
    expect(createdAdapter!.destroySpy).toHaveBeenCalled();

    const emittedEvents = emitSpy.mock.calls.map((c) => c[0]);
    expect(emittedEvents).not.toContain('playback:pause');
    expect(emittedEvents).not.toContain('playback:ended');
  });

  it('supports switching from End-of-Track to +5 phút, and cleanly wakes back to App with ?room= preserved', async () => {
    vi.spyOn(window, 'close').mockImplementation(() => {});

    const disconnectSpy = vi.fn();
    const emitSpy = vi.fn();
    const socketFactory = vi.fn(
      () =>
        ({
          id: 'sock-live-1',
          connected: true,
          emit: emitSpy,
          on: vi.fn(),
          off: vi.fn(),
          connect: vi.fn(),
          disconnect: disconnectSpy,
        }) as unknown as TypedClientSocket
    );

    window.history.replaceState({}, '', '/?room=phong-ngu-ngon');

    render(
      <SleepTimerProvider>
        <RoomProvider socketFactory={socketFactory}>
          <App />
        </RoomProvider>
      </SleepTimerProvider>
    );

    // Join room via invite screen, mocking room:join ack
    emitSpy.mockImplementation((event: string, _payload: unknown, ack?: (res: unknown) => void) => {
      if (event === 'room:join' && typeof ack === 'function') {
        ack({
          ok: true,
          room: {
            roomId: 'phong-ngu-ngon',
            name: 'Phòng Ngủ Ngon',
            createdAt: Date.now(),
            participants: [
              {
                socketId: 'sock-live-1',
                userId: 'u-1',
                nickname: 'Minh',
                role: 'host',
                joinedAt: Date.now(),
                inVoice: false,
                isMuted: false,
                isDeafened: false,
                isSharingTabAudio: false,
              },
            ],
            queue: [],
            playback: {
              currentTrack: SAMPLE_TRACK,
              isPlaying: true,
              positionSec: 0,
              updatedAtServerMs: Date.now(),
              playbackRate: 1,
            },
            messages: [],
            activeTabStreamerSocketId: null,
          },
        });
      }
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('join-room-submit'));
      await Promise.resolve();
    });

    expect(screen.getByTestId('active-room-id')).toHaveTextContent('phong-ngu-ngon');

    // Open Sleep Timer, pick End-of-Track, then click +5 phút -> switches to 05:00 countdown
    fireEvent.click(screen.getByTestId('sleep-timer-btn'));
    fireEvent.click(screen.getByTestId('sleep-end-of-track-btn'));
    expect(screen.getByTestId('sleep-timer-countdown')).toHaveTextContent('🌙 Hết bài');

    fireEvent.click(screen.getByTestId('sleep-add-5m-btn'));
    expect(screen.getByTestId('sleep-timer-countdown')).toHaveTextContent('🌙 05:00');

    // Expire the 5:00 timer
    act(() => {
      vi.advanceTimersByTime(300_200);
    });

    // RoomProvider unmounted -> socket disconnected cleanly, ZERO playback:pause emitted
    expect(screen.getByTestId('sleep-shutdown-screen')).toBeInTheDocument();
    expect(disconnectSpy).toHaveBeenCalledTimes(1);
    expect(emitSpy.mock.calls.map((c) => c[0])).not.toContain('playback:pause');
    expect(window.location.pathname).toBe('/phong-ngu-ngon');
    expect(window.location.search).toBe('');

    // Click "Mở lại chương trình" -> remounts RoomProvider + App with /phong-ngu-ngon preserved!
    fireEvent.click(screen.getByTestId('wake-from-sleep-btn'));

    expect(screen.queryByTestId('sleep-shutdown-screen')).not.toBeInTheDocument();
    expect(screen.getByTestId('invited-room-code')).toHaveTextContent('#phong-ngu-ngon');
    expect(socketFactory).toHaveBeenCalledTimes(2);
  });

  it('triggers End-of-Track shutdown when room currentTrack advances via peer update without loading next track', async () => {
    vi.spyOn(window, 'close').mockImplementation(() => {});

    const loadedTracks: string[] = [];
    const adapterFactory: AdapterFactory = (_sourceType, _container, callbacks) => {
      const mock = createMockAdapter('html5', callbacks);
      mock.loadSpy.mockImplementation(async (track: TrackItem) => {
        loadedTracks.push(track.id);
      });
      return mock;
    };

    const { ctx, emitSpy } = createTestRoomContext();

    const { rerender } = render(
      <SleepTimerProvider>
        <RoomContext.Provider value={ctx}>
          <SleepTimerControl currentTrack={ctx.room?.playback.currentTrack ?? null} />
          <PlayerWorkspace adapterFactory={adapterFactory} />
        </RoomContext.Provider>
      </SleepTimerProvider>
    );

    await act(async () => {
      await Promise.resolve();
    });

    expect(loadedTracks).toEqual([SAMPLE_TRACK.id]);

    // Enable "Hết bài đang phát"
    fireEvent.click(screen.getByTestId('sleep-timer-btn'));
    fireEvent.click(screen.getByTestId('sleep-end-of-track-btn'));
    expect(screen.getByTestId('sleep-timer-countdown')).toHaveTextContent('🌙 Hết bài');

    // Simulate another peer advancing room playback to NEXT_TRACK
    const updatedCtx: RoomContextValue = {
      ...ctx,
      room: {
        ...ctx.room!,
        playback: {
          currentTrack: NEXT_TRACK,
          isPlaying: true,
          positionSec: 0,
          updatedAtServerMs: Date.now(),
          playbackRate: 1,
        },
      },
    };

    rerender(
      <SleepTimerProvider>
        <RoomContext.Provider value={updatedCtx}>
          <SleepTimerControl currentTrack={updatedCtx.room?.playback.currentTrack ?? null} />
          <PlayerWorkspace adapterFactory={adapterFactory} />
        </RoomContext.Provider>
      </SleepTimerProvider>
    );

    expect(screen.getByTestId('sleep-shutdown-screen')).toBeInTheDocument();
    // NEXT_TRACK was NEVER loaded on the sleeping device, and ZERO playback:pause sent!
    expect(loadedTracks).toEqual([SAMPLE_TRACK.id]);
    expect(emitSpy.mock.calls.map((c) => c[0])).not.toContain('playback:pause');
  });

  it('validates custom minutes bounds (rejects <= 0 or > 480)', () => {
    const { ctx } = createTestRoomContext();

    render(
      <SleepTimerProvider>
        <RoomContext.Provider value={ctx}>
          <SleepTimerControl currentTrack={ctx.room?.playback.currentTrack ?? null} />
          <PlayerWorkspace />
        </RoomContext.Provider>
      </SleepTimerProvider>
    );

    fireEvent.click(screen.getByTestId('sleep-timer-btn'));

    const customInput = screen.getByTestId('sleep-custom-minutes-input');
    fireEvent.change(customInput, { target: { value: '0' } });
    fireEvent.click(screen.getByTestId('sleep-custom-start-btn'));
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.queryByTestId('sleep-timer-countdown')).not.toBeInTheDocument();

    fireEvent.change(customInput, { target: { value: '600' } });
    fireEvent.click(screen.getByTestId('sleep-custom-start-btn'));
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.queryByTestId('sleep-timer-countdown')).not.toBeInTheDocument();
  });

  it('tears down body-mounted youtube-direct-audio <audio>, suspends AudioContext, pauses/hides YT singleton on sleep shutdown, and cleanly re-primes after wake + unlockPlatformAudio()', async () => {
    vi.spyOn(window, 'close').mockImplementation(() => {});

    const createdContexts: MockAudioContext[] = [];
    const resumeSpy = vi.fn(async function (this: MockAudioContext) {
      this.state = 'running';
    });
    const suspendSpy = vi.fn(async function (this: MockAudioContext) {
      this.state = 'suspended';
    });

    class MockAudioContext {
      public state: AudioContextState = 'suspended';
      public sampleRate = 44100;
      public destination = { maxChannelCount: 2 };
      public resume = resumeSpy;
      public suspend = suspendSpy;
      public close = vi.fn(async () => {
        this.state = 'closed';
      });
      public createBuffer = vi.fn(() => ({ duration: 1 / 44100 } as unknown as AudioBuffer));
      public createBufferSource = vi.fn(() => ({
        buffer: null as AudioBuffer | null,
        connect: vi.fn(),
        start: vi.fn(),
      }));

      constructor() {
        createdContexts.push(this);
      }
    }

    const win = window as Window & typeof globalThis;
    const savedAudioCtx = win.AudioContext;
    Object.defineProperty(win, 'AudioContext', {
      value: MockAudioContext,
      configurable: true,
      writable: true,
    });

    const ytPlaySpy = vi.fn();
    const ytPauseSpy = vi.fn();

    window.YT = {
      Player: class MockSingletonYT {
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
        getDuration = () => 180;
        setVolume = vi.fn();
        mute = vi.fn();
        unMute = vi.fn();
        isMuted = () => false;
        getPlayerState = () => 1;
        loadVideoById = vi.fn();
        cueVideoById = vi.fn();
        destroy = vi.fn();
      } as never,
    };

    const unlockEvents: boolean[] = [];
    const unsubscribe = subscribeAudioUnlock((unlocked) => unlockEvents.push(unlocked));

    try {
      await prewarmYouTubeSingleton();
      const singletonHost = getYouTubeSingletonHostElement()!;
      expect(singletonHost).toBeTruthy();
      singletonHost.style.left = '24px';
      singletonHost.style.pointerEvents = 'auto';

      // 1. Unlock platform audio (simulating user tapping "Tạo phòng" / "Vào phòng")
      await act(async () => {
        await unlockPlatformAudio();
      });

      const initialDirectAudio = document.querySelector<HTMLAudioElement>(
        'audio[data-testid="youtube-direct-audio"]'
      );
      expect(initialDirectAudio).not.toBeNull();
      expect(initialDirectAudio!.parentElement).toBe(document.body);
      expect(isSharedAudioPrimed()).toBe(true);
      expect(isAudioUnlocked()).toBe(true);
      expect(createdContexts[0]?.state).toBe('running');
      expect(unlockEvents).toEqual([true]);

      // 2. Render PlayerWorkspace inside SleepTimerProvider (mounts html5-audio-element alongside youtube-direct-audio)
      const { ctx } = createTestRoomContext();
      render(
        <SleepTimerProvider>
          <RoomContext.Provider value={ctx}>
            <SleepTimerControl currentTrack={ctx.room?.playback.currentTrack ?? null} />
            <PlayerWorkspace />
          </RoomContext.Provider>
        </SleepTimerProvider>
      );

      await act(async () => {
        await Promise.resolve();
      });

      expect(document.querySelectorAll('audio').length).toBe(2);
      ytPauseSpy.mockClear();

      // 3. Start 0.05-minute (3-second) Sleep Timer and advance past expiration
      fireEvent.click(screen.getByTestId('sleep-timer-btn'));
      fireEvent.change(screen.getByTestId('sleep-custom-minutes-input'), {
        target: { value: '0.05' },
      });
      fireEvent.click(screen.getByTestId('sleep-custom-start-btn'));

      act(() => {
        vi.advanceTimersByTime(3200);
      });

      // 4. Verify complete teardown: SleepShutdownScreen shown, ZERO <audio> elements remain in document!
      expect(screen.getByTestId('sleep-shutdown-screen')).toBeInTheDocument();
      expect(document.querySelector('audio[data-testid="youtube-direct-audio"]')).toBeNull();
      expect(document.querySelectorAll('audio').length).toBe(0);
      expect(isSharedAudioPrimed()).toBe(false);
      expect(isAudioUnlocked()).toBe(false);
      expect(suspendSpy).toHaveBeenCalledTimes(1);
      expect(createdContexts[0]?.state).toBe('suspended');
      expect(ytPauseSpy).toHaveBeenCalled();
      expect(singletonHost.style.left).toBe('-9999px');
      expect(singletonHost.style.pointerEvents).toBe('none');
      expect(unlockEvents).toEqual([true, false]);

      // 5. Wake from sleep ("Mở lại chương trình") + unlockPlatformAudio() cleanly re-creates and re-primes youtube-direct-audio
      ytPlaySpy.mockClear();
      await act(async () => {
        fireEvent.click(screen.getByTestId('wake-from-sleep-btn'));
        await unlockPlatformAudio();
      });

      expect(screen.queryByTestId('sleep-shutdown-screen')).not.toBeInTheDocument();
      const reprimedDirectAudio = document.querySelector<HTMLAudioElement>(
        'audio[data-testid="youtube-direct-audio"]'
      );
      expect(reprimedDirectAudio).not.toBeNull();
      expect(reprimedDirectAudio).not.toBe(initialDirectAudio);
      expect(reprimedDirectAudio!.parentElement).toBe(document.body);
      expect((reprimedDirectAudio as HTMLAudioElement & { playsInline?: boolean }).playsInline).toBe(
        true
      );
      expect(isSharedAudioPrimed()).toBe(true);
      expect(isAudioUnlocked()).toBe(true);
      expect(createdContexts[0]?.state).toBe('running');
      expect(ytPlaySpy).toHaveBeenCalled();
      expect(unlockEvents).toEqual([true, false, true]);

      // Direct API idempotency check: teardownPlatformAudioForSleep() + unlockPlatformAudio()
      act(() => {
        teardownPlatformAudioForSleep();
      });
      expect(document.querySelector('audio[data-testid="youtube-direct-audio"]')).toBeNull();
      expect(isSharedAudioPrimed()).toBe(false);

      await act(async () => {
        await unlockPlatformAudio();
      });
      expect(document.querySelector('audio[data-testid="youtube-direct-audio"]')).not.toBeNull();
      expect(isSharedAudioPrimed()).toBe(true);
    } finally {
      unsubscribe();
      Object.defineProperty(win, 'AudioContext', {
        value: savedAudioCtx,
        configurable: true,
        writable: true,
      });
    }
  });

  it('T-24: mounts SleepTimerControl solely inside #room-header-controls ("..." menu in App.tsx, 0 on landing, 0 in player-workspace-pane) and portals sleep-timer-popover to document.body with portal-safe interactions', async () => {
    const emitSpy = vi.fn();
    const socketFactory = vi.fn(
      () =>
        ({
          id: 'sock-t24-1',
          connected: true,
          emit: emitSpy,
          on: vi.fn(),
          off: vi.fn(),
          connect: vi.fn(),
          disconnect: vi.fn(),
        }) as unknown as TypedClientSocket
    );

    window.history.replaceState({}, '', '/');

    const { container } = render(
      <SleepTimerProvider>
        <RoomProvider socketFactory={socketFactory}>
          <App />
        </RoomProvider>
      </SleepTimerProvider>
    );

    // 1. Landing screen outside a room: 0 sleep-timer-btn in DOM
    expect(screen.queryByTestId('sleep-timer-btn')).toBeNull();

    // Join room
    emitSpy.mockImplementation((event: string, _payload: unknown, ack?: (res: unknown) => void) => {
      if (event === 'room:join' && typeof ack === 'function') {
        ack({
          ok: true,
          room: {
            roomId: 'r-7k2',
            name: 'Phòng T-24',
            createdAt: Date.now(),
            participants: [
              {
                socketId: 'sock-t24-1',
                userId: 'u-t24',
                nickname: 'Minh',
                role: 'host',
                joinedAt: Date.now(),
                inVoice: false,
                isMuted: false,
                isDeafened: false,
                isSharingTabAudio: false,
              },
            ],
            queue: [],
            playback: {
              currentTrack: SAMPLE_TRACK,
              isPlaying: true,
              positionSec: 0,
              updatedAtServerMs: Date.now(),
              playbackRate: 1,
            },
            messages: [],
            activeTabStreamerSocketId: null,
          },
        });
      }
    });

    fireEvent.change(screen.getByTestId('room-code-input'), { target: { value: 'r-7k2' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('join-room-submit'));
      await Promise.resolve();
    });

    // 2. Inside active room: exactly 1 sleep-timer-btn in DOM, solely inside #room-header-controls (0 in player-workspace-pane)
    expect(screen.getAllByTestId('sleep-timer-btn')).toHaveLength(1);
    const headerControls = screen.getByTestId('room-header-controls');
    const playerPane = screen.getByTestId('player-workspace-pane');
    expect(within(headerControls).getByTestId('sleep-timer-btn')).toBeInTheDocument();
    expect(within(playerPane).queryByTestId('sleep-timer-btn')).toBeNull();
    expect(screen.queryByTestId('player-header-strip')).toBeNull();

    // 3. Mobile '...' menu toggle (header-menu-btn) reveals #room-header-controls
    const headerMenuBtn = screen.getByTestId('header-menu-btn');
    expect(headerControls).toHaveAttribute('data-open', 'false');
    fireEvent.click(headerMenuBtn);
    expect(headerControls).toHaveAttribute('data-open', 'true');

    // 4. Opening sleep-timer-btn portals sleep-timer-popover directly to document.body (role="dialog", aria-modal="true")
    fireEvent.click(screen.getByTestId('sleep-timer-btn'));
    const popover = screen.getByTestId('sleep-timer-popover');
    expect(popover).toHaveAttribute('role', 'dialog');
    expect(popover).toHaveAttribute('aria-modal', 'true');
    expect(popover.parentElement).toBe(document.body);
    expect(container.querySelector('header')?.contains(popover)).toBe(false);
    expect(container.querySelector('header')?.querySelector('p')).toBeNull();

    // 5. Portal-safe outside-click guard: mousedown + click inside portalled dialog does NOT close it prematurely
    const preset30 = within(popover).getByTestId('sleep-preset-30');
    fireEvent.mouseDown(preset30);
    fireEvent.click(preset30);
    expect(screen.getByTestId('sleep-timer-popover')).toBeInTheDocument();
    expect(screen.getByTestId('sleep-timer-countdown')).toHaveTextContent('🌙 30:00');

    // Collapsing mobile '...' menu while timer is active shows subtle active dot on header-menu-btn without duplicating sleep-timer-btn
    fireEvent.click(headerMenuBtn);
    expect(headerControls).toHaveAttribute('data-open', 'false');
    expect(screen.getByTestId('header-menu-sleep-dot')).toBeInTheDocument();
    expect(screen.getAllByTestId('sleep-timer-btn')).toHaveLength(1);

    // Clicking outside both container and portalled popover closes sleep-timer-popover cleanly
    fireEvent.mouseDown(document.body);
    expect(screen.queryByTestId('sleep-timer-popover')).toBeNull();
  });
});
