import '@testing-library/jest-dom/vitest';
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import {
  RoomContext,
  type RoomContextValue,
  type TypedClientSocket,
} from '../../../src/client/context/RoomContext.js';
import type {
  AdapterFactory,
  PlayerAdapter,
  PlayerAdapterCallbacks,
} from '../../../src/client/features/player/adapters/index.js';
import { PlayerWorkspace } from '../../../src/client/features/player/PlayerWorkspace.js';
import type { PlaybackState, RoomSnapshot, TrackItem } from '../../../src/shared/types.js';

interface ControllableMockAdapter extends PlayerAdapter {
  currentTime: number;
  duration: number;
  lastVolume: number;
  blockAutoplay: boolean;
  callbacks: PlayerAdapterCallbacks;
  loadSpy: Mock<(track: TrackItem, startSec?: number) => Promise<void>>;
  playSpy: Mock<() => Promise<void>>;
  pauseSpy: Mock<() => void>;
  seekSpy: Mock<(sec: number) => void>;
  setVolumeSpy: Mock<(vol: number) => void>;
}

function createMockAdapter(
  kind: PlayerAdapter['kind'] = 'html5',
  callbacks: PlayerAdapterCallbacks = {},
  initialBlockAutoplay = false
): ControllableMockAdapter {
  const adapter: ControllableMockAdapter = {
    kind,
    currentTime: 0,
    duration: 180,
    lastVolume: 0.85,
    blockAutoplay: initialBlockAutoplay,
    callbacks,
    loadSpy: vi.fn(async (track: TrackItem, startSec = 0) => {
      adapter.currentTime = startSec;
      adapter.duration = track.durationSec ?? 180;
    }),
    playSpy: vi.fn(async () => {
      if (adapter.blockAutoplay) {
        throw new DOMException('play() failed without user gesture', 'NotAllowedError');
      }
    }),
    pauseSpy: vi.fn(),
    seekSpy: vi.fn((sec: number) => {
      adapter.currentTime = sec;
    }),
    setVolumeSpy: vi.fn((vol: number) => {
      adapter.lastVolume = vol;
    }),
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
      adapter.seekSpy(sec);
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
    destroy: vi.fn(),
  };
  return adapter;
}

function makeRoomContextValue(
  overrides: Partial<RoomContextValue> = {},
  roomOverrides: Partial<RoomSnapshot> = {}
): { ctx: RoomContextValue; emitSpy: Mock<(...args: unknown[]) => void> } {
  const emitSpy = vi.fn<(...args: unknown[]) => void>();
  const mockSocket = {
    connected: true,
    emit: emitSpy,
    on: vi.fn(),
    off: vi.fn(),
  } as unknown as TypedClientSocket;

  const basePlayback: PlaybackState = {
    currentTrack: null,
    isPlaying: false,
    positionSec: 0,
    updatedAtServerMs: Date.now(),
    playbackRate: 1,
  };

  const baseRoom: RoomSnapshot = {
    roomId: 'phong-test01',
    name: 'Phòng của Minh',
    createdAt: Date.now(),
    participants: [
      {
        socketId: 'sock-1',
        userId: 'user-1',
        nickname: 'Minh',
        joinedAt: Date.now(),
        inVoice: false,
        isMuted: false,
        isDeafened: false,
        isSharingTabAudio: false,
      },
    ],
    queue: [],
    playback: basePlayback,
    messages: [],
    activeTabStreamerSocketId: null,
    ...roomOverrides,
  };

  const ctx: RoomContextValue = {
    socket: mockSocket,
    connected: true,
    reconnecting: false,
    roomId: baseRoom.roomId,
    userId: 'user-1',
    nickname: 'Minh',
    room: baseRoom,
    clockOffsetMs: 0,
    rttMs: 14,
    audioDuckingFactor: 1,
    setAudioDuckingFactor: vi.fn(),
    joinRoom: vi.fn(),
    createRoom: vi.fn(),
    leaveRoom: vi.fn(),
    updateNickname: vi.fn(),
    ...overrides,
  };

  return { ctx, emitSpy };
}

describe('PlayerWorkspace & useSyncedPlayback Integration', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/demo-tracks')) {
        return new Response(
          JSON.stringify({
            ok: true,
            tracks: [
              {
                url: '/demo-tracks/dem-mua-sai-gon.wav',
                title: 'Đêm Mưa Sài Gòn',
                artist: 'NgheNhacChung Studio',
                durationSec: 16,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/upload')) {
        return new Response(
          JSON.stringify({
            ok: true,
            url: '/uploads/1700000-guitar-solo.mp3',
            title: 'Guitar Solo',
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ ok: false }), { status: 404 });
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('renders URL input, emits queue:add for play-now-btn and add-queue-btn, renders demo tracks, and manages queue items', async () => {
    const queuedItems: TrackItem[] = [
      {
        id: 'q-track-1',
        url: 'https://youtu.be/jfKfPfyJRdk',
        title: 'Lofi Hip Hop Beats',
        artist: 'Lofi Girl',
        sourceType: 'youtube',
        externalId: 'jfKfPfyJRdk',
        durationSec: 210,
        addedBy: 'Lan',
        addedAt: Date.now(),
      },
      {
        id: 'q-track-2',
        url: 'https://soundcloud.com/chillhopdotcom/warm-breeze',
        title: 'Warm Breeze',
        artist: 'Chillhop',
        sourceType: 'soundcloud',
        addedBy: 'Minh',
        addedAt: Date.now(),
      },
    ];

    const { ctx, emitSpy } = makeRoomContextValue({}, { queue: queuedItems });

    render(
      <RoomContext.Provider value={ctx}>
        <PlayerWorkspace />
      </RoomContext.Provider>
    );

    expect(screen.getByTestId('sync-status-badge')).toHaveTextContent(
      'Đồng bộ trực tiếp · RTT 14ms'
    );

    // Demo track chip loaded from /api/demo-tracks
    await waitFor(() => {
      expect(screen.getByTestId('demo-track-chip-0')).toHaveTextContent('Đêm Mưa Sài Gòn');
    });

    // Paste URL and click "Phát ngay" (playNow: true)
    const urlInput = screen.getByTestId('music-url-input');
    fireEvent.change(urlInput, {
      target: { value: 'https://cdn.example.com/music/chill-guitar.mp3' },
    });
    fireEvent.click(screen.getByTestId('play-now-btn'));

    expect(emitSpy).toHaveBeenCalledWith(
      'queue:add',
      expect.objectContaining({
        url: 'https://cdn.example.com/music/chill-guitar.mp3',
        playNow: true,
      }),
      expect.any(Function)
    );

    // Paste second URL and click "Thêm vào hàng chờ" (playNow: false)
    fireEvent.change(urlInput, {
      target: { value: 'https://youtu.be/dQw4w9WgXcQ' },
    });
    fireEvent.click(screen.getByTestId('add-queue-btn'));

    expect(emitSpy).toHaveBeenCalledWith(
      'queue:add',
      expect.objectContaining({
        url: 'https://youtu.be/dQw4w9WgXcQ',
        playNow: false,
      }),
      expect.any(Function)
    );

    // Queue list renders both items with "Phát bài này" and "Xoá" actions
    const queueList = screen.getByTestId('track-queue-list');
    expect(queueList).toHaveTextContent('Lofi Hip Hop Beats');
    expect(queueList).toHaveTextContent('Warm Breeze');

    fireEvent.click(screen.getByTestId('queue-play-q-track-1'));
    expect(emitSpy).toHaveBeenCalledWith('queue:play-track', { trackId: 'q-track-1' });

    fireEvent.click(screen.getByTestId('queue-remove-q-track-2'));
    expect(emitSpy).toHaveBeenCalledWith('queue:remove', { trackId: 'q-track-2' });

    // Local audio upload flow
    const fileInput = screen.getByTestId('upload-audio-input');
    const fakeMp3 = new File(['fake-audio-bytes'], 'guitar-solo.mp3', { type: 'audio/mpeg' });
    fireEvent.change(fileInput, { target: { files: [fakeMp3] } });

    await waitFor(() => {
      expect(emitSpy).toHaveBeenCalledWith(
        'queue:add',
        expect.objectContaining({
          url: '/uploads/1700000-guitar-solo.mp3',
          title: 'Guitar Solo',
          sourceType: 'upload',
        }),
        expect.any(Function)
      );
    });
  });

  it('displays autoplay-blocked unlock banner on NotAllowedError and resyncs to live targetSec when clicked', async () => {
    let createdAdapter: ControllableMockAdapter | null = null;
    const factory: AdapterFactory = (_source, _container, callbacks) => {
      createdAdapter = createMockAdapter('html5', callbacks, true);
      return createdAdapter;
    };

    const baseNow = 1_700_500_000_000;
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(baseNow);

    const activeTrack: TrackItem = {
      id: 'track-autoplay-1',
      url: '/demo-tracks/dem-mua-sai-gon.wav',
      title: 'Đêm Mưa Sài Gòn',
      artist: 'Acoustic',
      sourceType: 'audio',
      durationSec: 120,
      addedBy: 'Minh',
      addedAt: baseNow - 5000,
    };

    const playback: PlaybackState = {
      currentTrack: activeTrack,
      isPlaying: true,
      positionSec: 10,
      updatedAtServerMs: baseNow - 3000, // 3s elapsed at render -> 13s
      playbackRate: 1,
    };

    const { ctx } = makeRoomContextValue({ clockOffsetMs: 500 }, { playback });

    render(
      <RoomContext.Provider value={ctx}>
        <PlayerWorkspace adapterFactory={factory} />
      </RoomContext.Provider>
    );

    // Wait for play() rejection -> unlock-audio-btn banner must appear
    const unlockBtn = await screen.findByTestId('unlock-audio-btn');
    expect(unlockBtn).toBeInTheDocument();
    expect(unlockBtn).toHaveTextContent('Nhấn để bật âm thanh & đồng bộ ngay');

    // User clicks unlock 4 seconds later -> live targetSec = 10 + ((baseNow + 4000 + 500 - (baseNow - 3000)) / 1000) = 17.5s
    nowSpy.mockReturnValue(baseNow + 4000);
    createdAdapter!.blockAutoplay = false;

    await act(async () => {
      fireEvent.click(unlockBtn);
    });

    expect(createdAdapter!.seekSpy).toHaveBeenCalledWith(17.5);
    expect(createdAdapter!.playSpy).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('unlock-audio-btn')).toBeNull();
  });

  it('applies periodic drift threshold (>0.65s seeks & flashes indicator, <=0.65s holds), ducked volume, seek, and playback:ended', async () => {
    vi.useFakeTimers();
    const startMs = 1_700_800_000_000;
    vi.setSystemTime(startMs);

    let createdAdapter: ControllableMockAdapter | null = null;
    const factory: AdapterFactory = (_source, _container, callbacks) => {
      createdAdapter = createMockAdapter('html5', callbacks, false);
      return createdAdapter;
    };

    const track: TrackItem = {
      id: 'track-sync-1',
      url: '/demo-tracks/nang-som-da-lat.wav',
      title: 'Nắng Sớm Đà Lạt',
      artist: 'Indie',
      sourceType: 'audio',
      durationSec: 160,
      addedBy: 'Minh',
      addedAt: startMs,
    };

    const playback: PlaybackState = {
      currentTrack: track,
      isPlaying: true,
      positionSec: 20,
      updatedAtServerMs: startMs,
      playbackRate: 1,
      lastAction: 'Minh vừa tua đến 00:20',
    };

    const { ctx, emitSpy } = makeRoomContextValue(
      { clockOffsetMs: 0, audioDuckingFactor: 0.3 },
      { playback }
    );

    render(
      <RoomContext.Provider value={ctx}>
        <PlayerWorkspace adapterFactory={factory} />
      </RoomContext.Provider>
    );

    // Flush async adapter.load() and adapter.play()
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(createdAdapter).not.toBeNull();
    createdAdapter!.seekSpy.mockClear();

    // Set local volume slider to 80% while audioDuckingFactor is 0.3 -> effectiveVolume = 0.24
    const volSlider = screen.getByTestId('music-volume-slider');
    fireEvent.change(volSlider, { target: { value: '80' } });
    expect(createdAdapter!.setVolumeSpy).toHaveBeenLastCalledWith(0.24);
    expect(screen.getByTestId('ducking-active-badge')).toBeInTheDocument();

    // Advance 1000ms -> server target is 21.0s. Set local adapter to 20.6s (0.40s drift < 0.65s) -> NO seek!
    await act(async () => {
      createdAdapter!.currentTime = 20.6;
      vi.advanceTimersByTime(1000);
    });
    expect(createdAdapter!.seekSpy).not.toHaveBeenCalled();

    // Advance another 1000ms -> server target is 22.0s. Set local adapter to 20.8s (1.20s drift > 0.65s) -> MUST seek to 22.0s!
    await act(async () => {
      createdAdapter!.currentTime = 20.8;
      vi.advanceTimersByTime(1000);
    });
    expect(createdAdapter!.seekSpy).toHaveBeenCalledWith(22);
    expect(screen.getByTestId('resync-indicator')).toHaveTextContent('Đã đồng bộ lại');

    // Interactive seek bar emits playback:seek
    const seekSlider = screen.getByTestId('seek-slider');
    fireEvent.change(seekSlider, { target: { value: '45.5' } });
    expect(emitSpy).toHaveBeenCalledWith('playback:seek', { positionSec: 45.5 });

    // Play/Pause button emits playback:pause when currently playing, Skip Next emits playback:next
    fireEvent.click(screen.getByTestId('play-pause-btn'));
    expect(emitSpy).toHaveBeenCalledWith('playback:pause');

    fireEvent.click(screen.getByTestId('skip-next-btn'));
    expect(emitSpy).toHaveBeenCalledWith('playback:next');

    // Natural track end emits playback:ended once
    act(() => {
      createdAdapter!.callbacks.onEnded?.();
      createdAdapter!.callbacks.onEnded?.();
    });
    expect(emitSpy).toHaveBeenCalledWith('playback:ended', { trackId: 'track-sync-1' });
    expect(
      emitSpy.mock.calls.filter(([evt]) => evt === 'playback:ended')
    ).toHaveLength(1);
  });

  it('renders live Tab Audio equalizer status and keeps YouTube stage mounted across collapse toggles', async () => {
    const factory: AdapterFactory = (source, _container, callbacks) =>
      createMockAdapter(source === 'youtube' ? 'youtube' : 'tab-stream', callbacks, false);

    const tabTrack: TrackItem = {
      id: 'tab-live-1',
      url: 'tab-stream://sock-1',
      title: 'Âm thanh Tab trực tiếp từ Minh',
      sourceType: 'tab-stream',
      addedBy: 'Minh',
      addedAt: Date.now(),
    };

    const { ctx: tabCtx } = makeRoomContextValue(
      {},
      {
        playback: {
          currentTrack: tabTrack,
          isPlaying: true,
          positionSec: 0,
          updatedAtServerMs: Date.now(),
          playbackRate: 1,
        },
      }
    );

    let rerenderFn!: (ui: React.ReactNode) => void;
    await act(async () => {
      const rendered = render(
        <RoomContext.Provider value={tabCtx}>
          <PlayerWorkspace adapterFactory={factory} />
        </RoomContext.Provider>
      );
      rerenderFn = rendered.rerender;
    });

    expect(screen.getByTestId('tab-stream-status')).toHaveTextContent(
      'Đang nghe phát trực tiếp âm thanh Tab từ Minh'
    );
    expect(screen.getByTestId('source-badge')).toHaveTextContent('Tab trực tiếp');

    const ytTrack: TrackItem = {
      id: 'yt-live-1',
      url: 'https://youtu.be/jfKfPfyJRdk',
      title: 'Lofi Girl Stream',
      sourceType: 'youtube',
      externalId: 'jfKfPfyJRdk',
      addedBy: 'Lan',
      addedAt: Date.now(),
    };

    const { ctx: ytCtx } = makeRoomContextValue(
      {},
      {
        playback: {
          currentTrack: ytTrack,
          isPlaying: true,
          positionSec: 0,
          updatedAtServerMs: Date.now(),
          playbackRate: 1,
        },
      }
    );

    await act(async () => {
      rerenderFn(
        <RoomContext.Provider value={ytCtx}>
          <PlayerWorkspace adapterFactory={factory} />
        </RoomContext.Provider>
      );
    });

    expect(screen.getByTestId('source-badge')).toHaveTextContent('YouTube');
    const stageEl = screen.getByTestId('player-adapter-stage');
    expect(stageEl).toBeInTheDocument();

    const toggleVideoBtn = screen.getByTestId('toggle-youtube-video-btn');
    expect(toggleVideoBtn).toHaveTextContent('Ẩn video');
    fireEvent.click(toggleVideoBtn);
    expect(toggleVideoBtn).toHaveTextContent('Hiện video');
    expect(screen.getByTestId('player-adapter-stage')).toBe(stageEl);
  });
});
