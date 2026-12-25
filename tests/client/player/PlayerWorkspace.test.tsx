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
import { EN } from '../../../src/client/i18n/en.js';
import type { PlaybackState, RoomSnapshot, TrackItem } from '../../../src/shared/types.js';

interface ControllableMockAdapter extends PlayerAdapter {
  currentTime: number;
  duration: number;
  lastVolume: number;
  lastPlaybackRate: number;
  blockAutoplay: boolean;
  callbacks: PlayerAdapterCallbacks;
  loadSpy: Mock<(track: TrackItem, startSec?: number) => Promise<void>>;
  playSpy: Mock<() => Promise<void>>;
  pauseSpy: Mock<() => void>;
  seekSpy: Mock<(sec: number) => void>;
  setVolumeSpy: Mock<(vol: number) => void>;
  setPlaybackRateSpy: Mock<(rate: number) => void>;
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
    lastPlaybackRate: 1,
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
    setPlaybackRateSpy: vi.fn((rate: number) => {
      adapter.lastPlaybackRate = rate;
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
    setPlaybackRate(rate) {
      adapter.setPlaybackRateSpy(rate);
    },
    getPlaybackRate() {
      return adapter.lastPlaybackRate;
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
  it('holds a failed adapter at zero, shows the error and reloads on retry', async () => {
    const currentTrack: TrackItem = {
      id: 'sc-failure', url: 'https://soundcloud.com/forss/flickermood',
      title: 'Flickermood', addedBy: 'Minh', addedAt: Date.now(), sourceType: 'soundcloud',
    };
    const { ctx } = makeRoomContextValue({}, { playback: {
      currentTrack, isPlaying: true, positionSec: 0, updatedAtServerMs: Date.now(), playbackRate: 1,
    } });
    const adapter = createMockAdapter('soundcloud');
    const factory: AdapterFactory = (_source, _container, callbacks) => {
      adapter.loadSpy.mockImplementationOnce(async () => callbacks?.onError?.('Widget failed'));
      return adapter;
    };
    vi.useFakeTimers();
    try {
      render(<RoomContext.Provider value={ctx}><PlayerWorkspace adapterFactory={factory} /></RoomContext.Provider>);
      await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
      expect(screen.getByTestId('now-playing-card')).toContainElement(screen.getByRole('alert'));
      expect(screen.getByTestId('playback-time')).toHaveTextContent('00:00 / 00:00');
      expect(screen.getByTestId('play-pause-btn')).toHaveAccessibleName('Thử phát lại');
      expect(adapter.playSpy).not.toHaveBeenCalled();
      expect(adapter.seekSpy).not.toHaveBeenCalled();
      fireEvent.click(screen.getByTestId('play-pause-btn'));
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(adapter.loadSpy).toHaveBeenCalledTimes(2);
      expect(screen.queryByTestId('player-error-banner')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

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

  it('renders URL input without sample track quick-pick chips, emits queue:add for play-now-btn and add-queue-btn, and manages queue items', async () => {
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

    const { container } = render(
      <RoomContext.Provider value={ctx}>
        <PlayerWorkspace />
      </RoomContext.Provider>
    );

    // T-24 + T-25: Header & status strip completely removed; PlayerWorkspace splits into player-pinned-main (now-playing-card at top) followed by player-scrollable-lower (add-music-bar, track-queue-list, library-panel)
    expect(screen.queryByTestId('player-header-strip')).toBeNull();
    expect(screen.queryByTestId('player-status-chips')).toBeNull();
    expect(screen.queryByText(/Trình phát nhạc đồng bộ/i)).toBeNull();
    expect(
      screen.queryByText(/Hỗ trợ YouTube, SoundCloud, MP3\/WAV trực tiếp & tải tệp lên/i)
    ).toBeNull();
    expect(screen.queryByTestId('toggle-room-lock-btn')).toBeNull();
    expect(screen.queryByTestId('room-control-mode-badge')).toBeNull();
    expect(screen.queryByTestId('smooth-rate-badge')).toBeNull();
    expect(screen.queryByTestId('resync-indicator')).toBeNull();
    expect(screen.queryByTestId('sync-status-badge')).toBeNull();
    expect(screen.queryByTestId('sleep-timer-btn')).toBeNull();
    expect(screen.queryByTestId('vinyl-artwork')).toBeNull();

    const sectionRoot = container.querySelector('section');
    const pinnedMain = screen.getByTestId('player-pinned-main');
    const scrollableLower = screen.getByTestId('player-scrollable-lower');
    expect(sectionRoot?.children[0]).toBe(pinnedMain);
    expect(sectionRoot?.children[1]).toBe(scrollableLower);
    expect(pinnedMain).toContainElement(screen.getByTestId('now-playing-card'));
    expect(scrollableLower).toContainElement(screen.getByTestId('add-music-bar'));
    expect(scrollableLower).toContainElement(screen.getByTestId('track-queue-list'));
    expect(scrollableLower).toContainElement(screen.getByTestId('library-panel'));

    // Sample track quick-pick row ("Thử nhanh nhạc mẫu") must be absent and /api/demo-tracks not fetched
    expect(screen.queryByText(/Thử nhanh nhạc mẫu/i)).not.toBeInTheDocument();
    expect(screen.queryByTestId('demo-track-chip-0')).not.toBeInTheDocument();
    const demoTrackFetches = vi
      .mocked(globalThis.fetch)
      .mock.calls.filter(([input]) => String(input).includes('/api/demo-tracks'));
    expect(demoTrackFetches).toHaveLength(0);

    // Two-row Add Music Bar structure: Row 1 full-width input (no scrollbar/resize when single-line), Row 2 single-line flex-nowrap actions
    const urlInput = screen.getByTestId('music-url-input');
    expect(urlInput).toHaveClass('w-full', 'overflow-hidden', 'resize-none');
    expect(urlInput).toHaveAttribute('rows', '1');
    const actionsRow = screen.getByTestId('add-music-actions-row');
    expect(actionsRow).toHaveClass('flex', 'w-full', 'flex-nowrap');
    expect(actionsRow).toContainElement(screen.getByTestId('play-now-btn'));
    expect(actionsRow).toContainElement(screen.getByTestId('add-queue-btn'));
    expect(actionsRow).toContainElement(screen.getByTestId('upload-audio-btn'));
    expect(actionsRow).not.toContainElement(urlInput);

    // Paste URL and click "Phát ngay" (playNow: true)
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

  it('repeats the current song from its own button, and shows the state the room is in', async () => {
    const show = (value: RoomContextValue) => (
      <RoomContext.Provider value={value}>
        <PlayerWorkspace adapterFactory={(kind) => createMockAdapter(kind)} />
      </RoomContext.Provider>
    );
    const off = makeRoomContextValue();
    const { rerender } = render(show(off.ctx));
    const button = screen.getByTestId('repeat-one-btn');
    expect(button).toHaveAttribute('aria-pressed', 'false');
    await act(async () => { fireEvent.click(button); });
    expect(off.emitSpy).toHaveBeenCalledWith('playback:set-repeat', { repeatOne: true }, expect.any(Function));

    const on = makeRoomContextValue({}, { repeatOne: true });
    rerender(show(on.ctx));
    expect(button).toHaveAttribute('aria-pressed', 'true');
    await act(async () => { fireEvent.click(button); });
    expect(on.emitSpy).toHaveBeenCalledWith('playback:set-repeat', { repeatOne: false }, expect.any(Function));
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

    // Advance 1000ms -> server target is 21.0s. Set local adapter to 20.6s (0.40s behind, Tier 2: 80ms..600ms) -> NO seek, smooth playbackRate 1.03x!
    await act(async () => {
      createdAdapter!.currentTime = 20.6;
      vi.advanceTimersByTime(1000);
    });
    expect(createdAdapter!.seekSpy).not.toHaveBeenCalled();
    expect(createdAdapter!.setPlaybackRateSpy).toHaveBeenLastCalledWith(1.03);
    expect(screen.queryByTestId('smooth-rate-badge')).toBeNull();

    // Advance another 1000ms -> server target is 22.0s. Set local adapter to 20.8s (1.20s drift > 0.60s, Tier 3) -> resets rate to 1.0x and MUST seek to 22.0s!
    await act(async () => {
      createdAdapter!.currentTime = 20.8;
      vi.advanceTimersByTime(1000);
    });
    expect(createdAdapter!.setPlaybackRateSpy).toHaveBeenLastCalledWith(1);
    expect(createdAdapter!.seekSpy).toHaveBeenCalledWith(22);
    expect(screen.queryByTestId('resync-indicator')).toBeNull();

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

  it('enforces Host/DJ/Member room lock permissions, renders consistent Chọn bởi badges, auto-records Đã nghe 1 lần, and imports multi-line links', async () => {
    const factory: AdapterFactory = (_source, _container, callbacks) =>
      createMockAdapter('html5', callbacks, false);

    const playingTrack: TrackItem = {
      id: 'track-m5-1',
      url: '/demo-tracks/dem-mua-sai-gon.wav',
      title: 'Đêm Mưa Sài Gòn',
      artist: 'Acoustic Studio',
      sourceType: 'audio',
      durationSec: 15,
      addedBy: 'Minh',
      addedAt: Date.now(),
    };

    const queuedTrack: TrackItem = {
      id: 'track-m5-2',
      url: '/demo-tracks/lofi-chieu-cuoi-tuan.wav',
      title: 'Lofi Chiều Cuối Tuần',
      artist: 'Chill Beats',
      sourceType: 'audio',
      durationSec: 14,
      addedBy: 'Lan',
      addedAt: Date.now(),
    };

    const { ctx: hostCtx, emitSpy } = makeRoomContextValue(
      { userId: 'user-1', nickname: 'Minh' },
      {
        controlMode: 'open',
        hostSocketId: 'sock-1',
        participants: [
          {
            socketId: 'sock-1',
            userId: 'user-1',
            nickname: 'Minh',
            joinedAt: 1,
            role: 'host',
            inVoice: false,
            isMuted: false,
            isDeafened: false,
            isSharingTabAudio: false,
          },
          {
            socketId: 'sock-2',
            userId: 'user-2',
            nickname: 'Lan',
            joinedAt: 2,
            role: 'dj',
            inVoice: false,
            isMuted: false,
            isDeafened: false,
            isSharingTabAudio: false,
          },
          {
            socketId: 'sock-3',
            userId: 'user-3',
            nickname: 'Hùng',
            joinedAt: 3,
            role: 'member',
            inVoice: false,
            isMuted: false,
            isDeafened: false,
            isSharingTabAudio: false,
          },
        ],
        playback: {
          currentTrack: playingTrack,
          isPlaying: true,
          positionSec: 2,
          updatedAtServerMs: Date.now(),
          playbackRate: 1,
        },
        queue: [queuedTrack],
      }
    );

    emitSpy.mockImplementation((event: unknown, payload: unknown, maybeAck?: unknown) => {
      if (event === 'queue:add' && typeof maybeAck === 'function') {
        const p = payload as { url: string; title?: string };
        (maybeAck as (ack: unknown) => void)({
          ok: true,
          track: {
            id: `added-${Math.random().toString(36).slice(2, 6)}`,
            url: p.url,
            title: p.title ?? 'Track',
            sourceType: 'audio',
            addedBy: 'Minh',
            addedAt: Date.now(),
          },
        });
      }
      if (event === 'room:set-control-mode' && typeof maybeAck === 'function') {
        const p = payload as { controlMode: string };
        (maybeAck as (ack: unknown) => void)({ ok: true, controlMode: p.controlMode });
      }
    });

    const { rerender } = render(
      <RoomContext.Provider value={hostCtx}>
        <PlayerWorkspace adapterFactory={factory} />
      </RoomContext.Provider>
    );

    // 1. Prominent "Chọn bởi: <Tên>" across Now Playing, Queue, and Library!
    expect(screen.getByTestId('now-playing-added-by')).toHaveTextContent('Chọn bởi: Minh');
    expect(screen.getByTestId('queue-added-by-track-m5-2')).toHaveTextContent('Chọn bởi: Lan');
    expect(screen.getByTestId('library-panel')).toBeInTheDocument();
    expect(screen.getByTestId('play-count-badge')).toHaveTextContent('Đã nghe 1 lần');

    // Verify playing & queueing a saved library track still passes track metadata cleanly
    fireEvent.click(screen.getByRole('button', { name: '▶ Phát ngay' }));
    expect(emitSpy).toHaveBeenCalledWith(
      'queue:add',
      expect.objectContaining({
        url: '/demo-tracks/dem-mua-sai-gon.wav',
        title: 'Đêm Mưa Sài Gòn',
        artist: 'Acoustic Studio',
        durationSec: 15,
        playNow: true,
      }),
      expect.any(Function)
    );
    fireEvent.click(screen.getByRole('button', { name: '+ Hàng chờ' }));
    expect(emitSpy).toHaveBeenCalledWith(
      'queue:add',
      expect.objectContaining({
        url: '/demo-tracks/dem-mua-sai-gon.wav',
        title: 'Đêm Mưa Sài Gòn',
        artist: 'Acoustic Studio',
        durationSec: 15,
        playNow: false,
      }),
      expect.any(Function)
    );

    // Switch Library to Stats & History tab -> "Chọn bởi: Minh" also in Recent History!
    fireEvent.click(screen.getByTestId('lib-tab-stats'));
    expect(screen.getAllByTestId('history-track-item')[0]).toHaveTextContent('Chọn bởi: Minh');

    // 2. Header lock toggle chip is removed from PlayerWorkspace (T-24)
    expect(screen.queryByTestId('toggle-room-lock-btn')).toBeNull();
    expect(screen.queryByTestId('room-control-mode-badge')).toBeNull();

    // 3. Paste multi-line links directly into main music-url-input
    const urlBar = screen.getByTestId('music-url-input');
    fireEvent.change(urlBar, {
      target: {
        value: 'https://youtu.be/jfKfPfyJRdk\nhttps://youtu.be/dQw4w9WgXcQ',
      },
    });
    expect(urlBar).toHaveAttribute('rows', '3');
    expect(urlBar).toHaveClass('overflow-y-auto', 'resize-y');
    fireEvent.click(screen.getByTestId('add-queue-btn'));

    await waitFor(() => {
      const queueAdds = emitSpy.mock.calls.filter(([ev]) => ev === 'queue:add');
      expect(queueAdds.length).toBeGreaterThanOrEqual(2);
    });

    // 4. Re-render as Member 'Hùng' while room is locked ('host-dj-only') -> controls disabled & locked-room-notice shown (without header strip badges)
    const memberSocket = {
      id: 'sock-3',
      connected: true,
      emit: vi.fn(),
      on: vi.fn(),
      off: vi.fn(),
    } as unknown as TypedClientSocket;

    const lockedMemberCtx: RoomContextValue = {
      ...hostCtx,
      socket: memberSocket,
      userId: 'user-3',
      nickname: 'Hùng',
      room: {
        ...hostCtx.room!,
        controlMode: 'host-dj-only',
      },
    };

    rerender(
      <RoomContext.Provider value={lockedMemberCtx}>
        <PlayerWorkspace adapterFactory={factory} />
      </RoomContext.Provider>
    );

    expect(screen.queryByTestId('toggle-room-lock-btn')).toBeNull();
    expect(screen.queryByTestId('room-control-mode-badge')).toBeNull();
    expect(screen.getByTestId('locked-room-notice')).toBeInTheDocument();
    expect(screen.getByTestId('music-url-input')).toBeDisabled();
    expect(screen.getByTestId('play-now-btn')).toBeDisabled();
    expect(screen.getByTestId('play-pause-btn')).toBeDisabled();
    expect(screen.getByTestId('skip-next-btn')).toBeDisabled();
  });

  it('applies T-22 mobile UX relayout: w-full + line-clamp-2 track title, compact status strip, balanced transport/volume row, concise placeholder & clean empty-state copy', async () => {
    const factory: AdapterFactory = (_source, _container, callbacks) =>
      createMockAdapter('html5', callbacks, false);

    // 1. Empty state check: concise 1-line placeholder + zero "nhạc mẫu" mention
    const { ctx: emptyCtx } = makeRoomContextValue(
      { userId: 'user-1', nickname: 'Minh' },
      {
        controlMode: 'open',
        hostSocketId: 'sock-1',
      }
    );

    const { rerender, container } = render(
      <RoomContext.Provider value={emptyCtx}>
        <PlayerWorkspace adapterFactory={factory} />
      </RoomContext.Provider>
    );

    const sectionEl = container.querySelector('section');
    expect(sectionEl).toHaveClass('flex', 'flex-col', 'min-h-0');
    const pinnedMain = screen.getByTestId('player-pinned-main');
    const scrollableLower = screen.getByTestId('player-scrollable-lower');
    expect(sectionEl?.firstElementChild).toBe(pinnedMain);
    expect(sectionEl?.children[1]).toBe(scrollableLower);
    expect(pinnedMain).toHaveClass('shrink-0');
    expect(pinnedMain).toContainElement(screen.getByTestId('now-playing-card'));
    expect(scrollableLower.className).toContain('[@media(min-height:560px)]:overflow-y-auto');
    expect(scrollableLower.className).toContain('[scrollbar-width:thin]');
    expect(scrollableLower).toContainElement(screen.getByTestId('add-music-bar'));
    expect(scrollableLower).toContainElement(screen.getByTestId('track-queue-list'));
    expect(scrollableLower).toContainElement(screen.getByTestId('library-panel'));
    expect(screen.queryByTestId('vinyl-artwork')).toBeNull();

    // T-24: Header & status strip elements remain completely absent
    expect(screen.queryByTestId('player-header-strip')).toBeNull();
    expect(screen.queryByTestId('player-status-chips')).toBeNull();
    expect(screen.queryByText(/Trình phát nhạc đồng bộ/i)).toBeNull();
    expect(
      screen.queryByText('Hỗ trợ YouTube, SoundCloud, MP3/WAV trực tiếp & tải tệp lên')
    ).toBeNull();
    expect(screen.queryByTestId('toggle-room-lock-btn')).toBeNull();
    expect(screen.queryByTestId('room-control-mode-badge')).toBeNull();
    expect(screen.queryByTestId('sleep-timer-btn')).toBeNull();
    expect(screen.queryByTestId('sync-status-badge')).toBeNull();

    const urlInput = screen.getByTestId('music-url-input');
    const placeholderVi = urlInput.getAttribute('placeholder') ?? '';
    expect(placeholderVi).toBe('Dán link YouTube, Playlist, MP3…');
    expect(placeholderVi.length).toBeLessThanOrEqual(42);
    expect(EN[placeholderVi]).toBe('Paste YouTube, playlist or MP3…');

    const emptyState = screen.getByTestId('player-empty-state');
    expect(emptyState).toHaveTextContent('Chưa có bài nhạc nào đang phát trong phòng');
    expect(emptyState.textContent).not.toMatch(/nhạc mẫu/i);

    // 2. Active long-title track check: w-full max-w-full metadata + line-clamp-2 break-words + compact vinyl + balanced transport/volume
    const longTrack: TrackItem = {
      id: 'track-long-t22',
      url: '/demo-tracks/dem-mua-sai-gon.wav',
      title:
        'Tình Yêu Màu Hồng - Hồ Văn Quý x Xám x Bình (Version Nữ Hot TikTok) | Trên một chiếc xe tay ga cùng người thương',
      artist: 'Hồ Văn Quý x Xám',
      sourceType: 'audio',
      durationSec: 185,
      addedBy: 'Minh',
      addedAt: Date.now(),
    };

    const { ctx: playingCtx } = makeRoomContextValue(
      { userId: 'user-1', nickname: 'Minh' },
      {
        controlMode: 'open',
        hostSocketId: 'sock-1',
        playback: {
          currentTrack: longTrack,
          isPlaying: true,
          positionSec: 12,
          updatedAtServerMs: Date.now(),
          playbackRate: 1,
          lastAction: `Minh đang phát "${longTrack.title}"`,
        },
      }
    );

    await act(async () => {
      rerender(
        <RoomContext.Provider value={playingCtx}>
          <PlayerWorkspace adapterFactory={factory} />
        </RoomContext.Provider>
      );
    });

    const titleEls = screen.getAllByTestId('now-playing-title');
    expect(titleEls).toHaveLength(1);
    expect(titleEls[0]).toHaveClass('line-clamp-2', 'break-words');
    expect(titleEls[0]).not.toHaveClass('truncate');
    // The note under the title does not say the title again.
    expect(screen.getByTestId('last-action-note')).toHaveTextContent(/^Minh đang phát$/);

    const metadataBox = screen.getByTestId('now-playing-metadata');
    expect(metadataBox).toHaveClass('w-full', 'max-w-full', 'min-w-0');

    // T-25: Circular spinning vinyl artwork inside now-playing-card is completely removed
    expect(screen.queryByTestId('vinyl-artwork')).toBeNull();

    const transportRow = screen.getByTestId('player-transport-row');
    expect(transportRow).toContainElement(screen.getByTestId('play-pause-btn'));
    expect(transportRow).toContainElement(screen.getByTestId('skip-next-btn'));
    expect(screen.getByTestId('play-pause-btn')).toHaveClass('flex-1', 'sm:flex-none');
    expect(screen.getByTestId('skip-next-btn')).toHaveClass('flex-1', 'sm:flex-none');

    const volumeRow = screen.getByTestId('player-volume-row');
    expect(volumeRow).toHaveClass('flex-nowrap', 'items-center', 'gap-2.5');
    expect(volumeRow).toContainElement(screen.getByTestId('music-mute-btn'));
    expect(volumeRow).toContainElement(screen.getByTestId('music-volume-slider'));
    expect(volumeRow).toContainElement(screen.getByTestId('music-volume-percent'));
    expect(screen.getByTestId('music-volume-slider')).toHaveClass('flex-1', 'min-w-0');
    expect(screen.getByTestId('music-volume-percent')).toHaveClass(
      'w-10',
      'shrink-0',
      'tabular-nums'
    );
  });
});
