import '@testing-library/jest-dom/vitest';
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../../src/client/App.js';
import {
  RoomContext,
  RoomProvider,
  useRoom,
  type RoomContextValue,
  type TypedClientSocket,
} from '../../../src/client/context/RoomContext.js';
import { CommsPanel } from '../../../src/client/features/comms/CommsPanel.js';
import { Html5AudioAdapter } from '../../../src/client/features/player/adapters/Html5AudioAdapter.js';
import { TabStreamAudioAdapter } from '../../../src/client/features/player/adapters/TabStreamAudioAdapter.js';
import {
  resetYouTubeLoaderForTests,
  YouTubeAdapter,
} from '../../../src/client/features/player/adapters/YouTubeAdapter.js';
import { PlayerWorkspace } from '../../../src/client/features/player/PlayerWorkspace.js';
import {
  detectPlatformCapabilities,
  ensurePlaybackAudioSession,
  setPlatformAudioSessionType,
  getForceBackgroundAudio,
  setForceBackgroundAudio,
  shouldPreferDirectAudioStream,
  subscribeForceBackgroundAudio,
  isAudioUnlocked,
  resetPlatformAudioForTests,
  subscribeAudioUnlock,
  syncMediaSession,
  unlockPlatformAudio,
} from '../../../src/client/lib/platformAudio.js';
import type { PlaybackState, RoomSnapshot, TrackItem, VoiceJoinAck } from '../../../src/shared/types.js';

type EventHandler = (...args: unknown[]) => void;

class MockSocket {
  public id = 'sock-mobile-1';
  public connected = true;
  private listeners = new Map<string, Set<EventHandler>>();

  public emit = vi.fn((_event: string, ..._args: unknown[]) => this);

  public on = vi.fn((event: string, handler: EventHandler) => {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(handler);
    return this;
  });

  public off = vi.fn((event: string, handler?: EventHandler) => {
    if (!handler) {
      this.listeners.delete(event);
      return this;
    }
    this.listeners.get(event)?.delete(handler);
    return this;
  });

  public connect = vi.fn();
  public disconnect = vi.fn();

  public triggerServerEvent(event: string, payload: unknown): void {
    const handlers = Array.from(this.listeners.get(event) ?? []);
    for (const fn of handlers) {
      fn(payload);
    }
  }
}

class FakeMediaStreamTrack {
  public kind: 'audio' | 'video';
  public enabled = true;
  public label: string;
  public onended: (() => void) | null = null;
  public stop = vi.fn();

  constructor(kind: 'audio' | 'video' = 'audio', label = 'Fake Track') {
    this.kind = kind;
    this.label = label;
  }
}

class FakeMediaStream {
  private tracks: FakeMediaStreamTrack[];

  constructor(tracks: FakeMediaStreamTrack[] = []) {
    this.tracks = [...tracks];
  }

  public getTracks(): FakeMediaStreamTrack[] {
    return [...this.tracks];
  }

  public getAudioTracks(): FakeMediaStreamTrack[] {
    return this.tracks.filter((t) => t.kind === 'audio');
  }

  public getVideoTracks(): FakeMediaStreamTrack[] {
    return this.tracks.filter((t) => t.kind === 'video');
  }

  public removeTrack(track: FakeMediaStreamTrack): void {
    this.tracks = this.tracks.filter((t) => t !== track);
  }
}

class MockRTCPeerConnection {
  public static instances: MockRTCPeerConnection[] = [];
  public localDescription: RTCSessionDescriptionInit | null = null;
  public remoteDescription: RTCSessionDescriptionInit | null = null;
  public connectionState: RTCPeerConnectionState = 'new';
  public iceConnectionState: RTCIceConnectionState = 'new';
  public onicecandidate: ((e: RTCPeerConnectionIceEvent) => void) | null = null;
  public ontrack: ((e: RTCTrackEvent) => void) | null = null;
  public onconnectionstatechange: (() => void) | null = null;
  public oniceconnectionstatechange: (() => void) | null = null;

  public addTrack = vi.fn(() => ({} as RTCRtpSender));
  public createOffer = vi.fn(async (): Promise<RTCSessionDescriptionInit> => ({
    type: 'offer',
    sdp: 'v=0\r\no=- offer 1 IN IP4 127.0.0.1\r\n',
  }));
  public createAnswer = vi.fn(async (): Promise<RTCSessionDescriptionInit> => ({
    type: 'answer',
    sdp: 'v=0\r\no=- answer 1 IN IP4 127.0.0.1\r\n',
  }));
  public setLocalDescription = vi.fn(async (desc: RTCSessionDescriptionInit) => {
    this.localDescription = desc;
  });
  public setRemoteDescription = vi.fn(async (desc: RTCSessionDescriptionInit) => {
    this.remoteDescription = desc;
  });
  public addIceCandidate = vi.fn(async () => {});
  public close = vi.fn();

  constructor() {
    MockRTCPeerConnection.instances.push(this);
  }
}

function buildRoomSnapshot(overrides: Partial<RoomSnapshot> = {}): RoomSnapshot {
  const now = Date.now();
  return {
    roomId: 'phong-xplat-01',
    name: 'Phòng Đa Nền Tảng',
    createdAt: now,
    participants: [
      {
        socketId: 'sock-mobile-1',
        userId: 'u-mobile',
        nickname: 'Lan iPhone',
        joinedAt: now,
        inVoice: false,
        isMuted: false,
        isDeafened: false,
        isSharingTabAudio: false,
      },
      {
        socketId: 'sock-desktop-2',
        userId: 'u-desktop',
        nickname: 'Minh MacBook',
        joinedAt: now,
        inVoice: true,
        isMuted: false,
        isDeafened: false,
        isSharingTabAudio: false,
      },
    ],
    queue: [],
    playback: {
      currentTrack: null,
      isPlaying: false,
      positionSec: 0,
      updatedAtServerMs: now,
      playbackRate: 1,
    },
    messages: [],
    activeTabStreamerSocketId: null,
    ...overrides,
  };
}

function buildContext(
  mockSocket: MockSocket,
  room: RoomSnapshot | null,
  overrides: Partial<RoomContextValue> = {}
): RoomContextValue {
  return {
    socket: mockSocket as unknown as TypedClientSocket,
    connected: true,
    reconnecting: false,
    roomId: room?.roomId ?? null,
    userId: 'u-mobile',
    nickname: 'Lan iPhone',
    room,
    clockOffsetMs: 0,
    rttMs: 11,
    audioDuckingFactor: 1,
    setAudioDuckingFactor: vi.fn(),
    joinRoom: vi.fn().mockResolvedValue({ ok: true, room: room ?? buildRoomSnapshot() }),
    createRoom: vi
      .fn()
      .mockResolvedValue({ ok: true, roomId: 'phong-xplat-01', room: room ?? buildRoomSnapshot() }),
    leaveRoom: vi.fn(),
    updateNickname: vi.fn(),
    ...overrides,
  };
}

const UA_IOS_SAFARI =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const UA_IPADOS_DESKTOP_MODE =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15';
const UA_ANDROID_CHROME =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';
const UA_MACOS_CHROME =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const UA_WINDOWS_EDGE =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0';

describe('T-7 Cross-Platform Mobile (iOS Safari, Android Chrome) & Desktop (macOS, Windows) Polish', () => {
  const originalUserAgent = navigator.userAgent;
  const originalMediaDevices = navigator.mediaDevices;
  const originalMediaSession = (navigator as Navigator & { mediaSession?: MediaSession }).mediaSession;

  beforeEach(() => {
    window.localStorage.clear();
    window.history.replaceState({}, '', 'http://localhost:3000/');
    delete window.__nncResolveP2PAudioUrl;
    delete window.__ngheNhacTabAudioStream;
    delete window.YT;
    resetYouTubeLoaderForTests();
    resetPlatformAudioForTests();
    MockRTCPeerConnection.instances = [];

    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve());
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: true, tracks: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
  });

  afterEach(() => {
    resetPlatformAudioForTests();
    delete window.__nncResolveP2PAudioUrl;
    delete window.__ngheNhacTabAudioStream;
    Object.defineProperty(navigator, 'userAgent', {
      value: originalUserAgent,
      configurable: true,
    });
    Object.defineProperty(navigator, 'mediaDevices', {
      value: originalMediaDevices,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(navigator, 'mediaSession', {
      value: originalMediaSession,
      configurable: true,
      writable: true,
    });
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('chooses the AV playback session only outside voice capture', () => {
    const session = { type: 'auto' };
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(UA_IOS_SAFARI);
    Object.defineProperty(navigator, 'audioSession', { configurable: true, value: session });
    try {
      ensurePlaybackAudioSession();
      expect(session.type).toBe('playback');
      setPlatformAudioSessionType('play-and-record');
      ensurePlaybackAudioSession();
      expect(session.type).toBe('play-and-record');
      setPlatformAudioSessionType('playback');
      expect(session.type).toBe('playback');
    } finally {
      Reflect.deleteProperty(navigator, 'audioSession');
    }
  });

  it('defaults to direct streams on mobile and PWAs and opts in on desktop', () => {
    const ua = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(UA_WINDOWS_EDGE);
    expect(shouldPreferDirectAudioStream()).toBe(false);
    const listener = vi.fn();
    const unsubscribe = subscribeForceBackgroundAudio(listener);
    setForceBackgroundAudio(true);
    expect(getForceBackgroundAudio()).toBe(true);
    expect(localStorage.getItem('nnc_force_bg_audio')).toBe('1');
    expect(shouldPreferDirectAudioStream()).toBe(true);
    expect(listener).toHaveBeenCalledWith(true);
    unsubscribe();
    setForceBackgroundAudio(false);
    ua.mockReturnValue(UA_ANDROID_CHROME);
    expect(shouldPreferDirectAudioStream()).toBe(true);
    ua.mockReturnValue(UA_WINDOWS_EDGE);
    Object.defineProperty(navigator, 'standalone', { configurable: true, value: true });
    try {
      expect(shouldPreferDirectAudioStream()).toBe(true);
    } finally {
      Reflect.deleteProperty(navigator, 'standalone');
    }
  });

  it('reconnects a joined room on wake and sends immediate and follow-up clock pings', async () => {
    vi.useFakeTimers();
    const sock = new MockSocket();
    const room = buildRoomSnapshot();
    sock.emit.mockImplementation((event, ...args) => {
      if (event === 'room:join') {
        (args[1] as (ack: unknown) => void)({ ok: true, room });
      }
      return sock;
    });
    function JoinRoom() {
      const { joinRoom } = useRoom();
      return <button onClick={() => void joinRoom(room.roomId, 'Lan')}>Join test room</button>;
    }
    const view = render(<RoomProvider socketFactory={() => sock as unknown as TypedClientSocket}>
      <JoinRoom />
    </RoomProvider>);
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const countPings = () => sock.emit.mock.calls.filter(([event]) => event === 'sync:ping').length;
    try {
      await act(async () => { fireEvent.click(screen.getByText('Join test room')); });
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      sock.emit.mockClear();
      sock.connected = false;
      act(() => { document.dispatchEvent(new Event('visibilitychange')); });
      expect(sock.connect).toHaveBeenCalledOnce();
      sock.connected = true;
      act(() => { window.dispatchEvent(new Event('online')); });
      expect(countPings()).toBe(1);
      await act(async () => { await vi.advanceTimersByTimeAsync(250); });
      expect(countPings()).toBe(2);
      visibility.mockReturnValue('hidden');
      act(() => { document.dispatchEvent(new Event('visibilitychange')); });
      expect(countPings()).toBe(2);
      act(() => { window.dispatchEvent(new Event('online')); });
      view.unmount();
      await act(async () => { await vi.advanceTimersByTimeAsync(250); });
      expect(countPings()).toBe(3);
    } finally {
      view.unmount();
      vi.useRealTimers();
    }
  });

  it('detectPlatformCapabilities accurately classifies iOS Safari, iPadOS, Android Chrome, macOS, and Windows', () => {
    const getUserMedia = vi.fn();
    const getDisplayMedia = vi.fn();

    // 1. iPhone Safari (no getDisplayMedia)
    const iosCaps = detectPlatformCapabilities(
      {
        userAgent: UA_IOS_SAFARI,
        maxTouchPoints: 5,
        mediaDevices: { getUserMedia },
      },
      UA_IOS_SAFARI
    );
    expect(iosCaps).toEqual({
      isIOS: true,
      isAndroid: false,
      isMobile: true,
      isMacOS: false,
      isWindows: false,
      canCaptureTabAudio: false,
      canVoiceChat: true,
    });

    // 2. iPadOS Safari in desktop UA mode (Macintosh + maxTouchPoints > 1, even if getDisplayMedia exists)
    const ipadCaps = detectPlatformCapabilities(
      {
        userAgent: UA_IPADOS_DESKTOP_MODE,
        maxTouchPoints: 5,
        mediaDevices: { getUserMedia, getDisplayMedia },
      },
      UA_IPADOS_DESKTOP_MODE
    );
    expect(ipadCaps.isIOS).toBe(true);
    expect(ipadCaps.isMacOS).toBe(false);
    expect(ipadCaps.isMobile).toBe(true);
    expect(ipadCaps.canCaptureTabAudio).toBe(false);
    expect(ipadCaps.canVoiceChat).toBe(true);

    // 3. Android Chrome
    const androidCaps = detectPlatformCapabilities(
      {
        userAgent: UA_ANDROID_CHROME,
        maxTouchPoints: 5,
        mediaDevices: { getUserMedia },
      },
      UA_ANDROID_CHROME
    );
    expect(androidCaps).toEqual({
      isIOS: false,
      isAndroid: true,
      isMobile: true,
      isMacOS: false,
      isWindows: false,
      canCaptureTabAudio: false,
      canVoiceChat: true,
    });

    // 4. macOS Chrome/Safari Desktop
    const macCaps = detectPlatformCapabilities(
      {
        userAgent: UA_MACOS_CHROME,
        maxTouchPoints: 0,
        mediaDevices: { getUserMedia, getDisplayMedia },
      },
      UA_MACOS_CHROME
    );
    expect(macCaps).toEqual({
      isIOS: false,
      isAndroid: false,
      isMobile: false,
      isMacOS: true,
      isWindows: false,
      canCaptureTabAudio: true,
      canVoiceChat: true,
    });

    // 5. Windows Edge/Chrome Desktop
    const winCaps = detectPlatformCapabilities(
      {
        userAgent: UA_WINDOWS_EDGE,
        maxTouchPoints: 0,
        mediaDevices: { getUserMedia, getDisplayMedia },
      },
      UA_WINDOWS_EDGE
    );
    expect(winCaps).toEqual({
      isIOS: false,
      isAndroid: false,
      isMobile: false,
      isMacOS: false,
      isWindows: true,
      canCaptureTabAudio: true,
      canVoiceChat: true,
    });
  });

  it('unlockPlatformAudio() resumes suspended AudioContext (and webkitAudioContext fallback) and plays 1-frame silent buffer', async () => {
    const startSpy = vi.fn();
    const connectSpy = vi.fn();
    const resumeSpy = vi.fn(async function (this: { state: string }) {
      this.state = 'running';
    });
    const createBufferSpy = vi.fn(() => ({ duration: 1 / 44100 } as unknown as AudioBuffer));
    const createBufferSourceSpy = vi.fn(() => ({
      buffer: null as AudioBuffer | null,
      connect: connectSpy,
      start: startSpy,
    }));

    class MockWebkitAudioContext {
      public state = 'suspended';
      public sampleRate = 44100;
      public destination = { maxChannelCount: 2 };
      public resume = resumeSpy;
      public close = vi.fn(async () => {
        this.state = 'closed';
      });
      public createBuffer = createBufferSpy;
      public createBufferSource = createBufferSourceSpy;
    }

    // Remove standard AudioContext and provide only webkitAudioContext (older iOS Safari)
    const win = window as Window & typeof globalThis & { webkitAudioContext?: unknown };
    const savedAudioCtx = win.AudioContext;
    Object.defineProperty(win, 'AudioContext', {
      value: undefined,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(win, 'webkitAudioContext', {
      value: MockWebkitAudioContext,
      configurable: true,
      writable: true,
    });

    const unlockEvents: boolean[] = [];
    const unsubscribe = subscribeAudioUnlock((unlocked) => unlockEvents.push(unlocked));

    expect(isAudioUnlocked()).toBe(false);

    const unlocked = await unlockPlatformAudio();
    expect(unlocked).toBe(true);
    expect(isAudioUnlocked()).toBe(true);
    expect(unlockEvents).toEqual([true]);
    expect(createBufferSpy).toHaveBeenCalledWith(1, 1, 44100);
    expect(createBufferSourceSpy).toHaveBeenCalledTimes(1);
    expect(connectSpy).toHaveBeenCalledTimes(1);
    expect(startSpy).toHaveBeenCalledWith(0);
    expect(resumeSpy).toHaveBeenCalledTimes(1);

    unsubscribe();
    Object.defineProperty(win, 'AudioContext', {
      value: savedAudioCtx,
      configurable: true,
      writable: true,
    });
    delete win.webkitAudioContext;
  });

  it('sets playsInline & webkit-playsinline="true" across <audio>/YouTube adapters and resolves window.__nncResolveP2PAudioUrl', async () => {
    const stage = document.createElement('div');
    document.body.appendChild(stage);

    window.__nncResolveP2PAudioUrl = vi.fn((rawUrl: string) =>
      rawUrl === 'p2p-audio://room-1/local-guitar.mp3'
        ? 'blob:http://localhost:3000/reconstructed-p2p-audio'
        : undefined
    );

    // 1. Html5AudioAdapter: inline attributes + P2P URL resolution hook
    const html5Adapter = new Html5AudioAdapter(stage);
    const p2pTrack: TrackItem = {
      id: 'p2p-track-1',
      url: 'p2p-audio://room-1/local-guitar.mp3',
      title: 'Local Guitar P2P',
      sourceType: 'upload',
      addedBy: 'Minh',
      addedAt: Date.now(),
    };
    await html5Adapter.load(p2pTrack, 0);

    const audioEl = html5Adapter.getAudioElement();
    expect((audioEl as HTMLAudioElement & { playsInline?: boolean }).playsInline).toBe(true);
    expect(audioEl.getAttribute('playsinline')).toBe('true');
    expect(audioEl.getAttribute('webkit-playsinline')).toBe('true');
    expect(window.__nncResolveP2PAudioUrl).toHaveBeenCalledWith(
      'p2p-audio://room-1/local-guitar.mp3'
    );
    expect(audioEl.src).toBe('blob:http://localhost:3000/reconstructed-p2p-audio');
    html5Adapter.destroy();

    // 2. TabStreamAudioAdapter: inline attributes on internal <audio>
    const fakeStream = new FakeMediaStream([new FakeMediaStreamTrack('audio')]) as unknown as MediaStream;
    window.__ngheNhacTabAudioStream = fakeStream;
    const tabAdapter = new TabStreamAudioAdapter(stage);
    await tabAdapter.load(
      {
        id: 'tab-1',
        url: 'tab-stream://peer',
        title: 'Tab Live',
        sourceType: 'tab-stream',
        addedBy: 'Minh',
        addedAt: Date.now(),
      },
      0
    );
    const tabAudioEl = stage.querySelector(
      '[data-testid="tab-stream-audio-element"]'
    ) as HTMLAudioElement;
    expect(tabAudioEl).toBeTruthy();
    expect((tabAudioEl as HTMLAudioElement & { playsInline?: boolean }).playsInline).toBe(true);
    expect(tabAudioEl.getAttribute('playsinline')).toBe('true');
    expect(tabAudioEl.getAttribute('webkit-playsinline')).toBe('true');
    tabAdapter.destroy();

    // 3. YouTubeAdapter: playsinline: 1, enablejsapi: 1, origin: window.location.origin
    let capturedPlayerVars: Record<string, string | number> | undefined;
    window.YT = {
      Player: class MockYT {
        constructor(
          slot: HTMLElement | string,
          opts: {
            playerVars?: Record<string, string | number>;
            events?: { onReady?: (e: { target: never }) => void };
          }
        ) {
          capturedPlayerVars = opts.playerVars;
          if (typeof slot !== 'string') {
            const iframe = document.createElement('iframe');
            slot.appendChild(iframe);
          }
          queueMicrotask(() => opts.events?.onReady?.({ target: this as never }));
        }
        playVideo = vi.fn();
        pauseVideo = vi.fn();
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

    const ytAdapter = new YouTubeAdapter(stage);
    await ytAdapter.load(
      {
        id: 'yt-1',
        url: 'https://youtu.be/jfKfPfyJRdk',
        title: 'Lofi Stream',
        sourceType: 'youtube',
        externalId: 'jfKfPfyJRdk',
        addedBy: 'Lan',
        addedAt: Date.now(),
      },
      0
    );
    expect(capturedPlayerVars).toMatchObject({
      playsinline: 1,
      enablejsapi: 1,
      origin: window.location.origin,
    });
    const ytIframe = stage.querySelector('iframe');
    expect(ytIframe?.getAttribute('webkit-playsinline')).toBe('true');
    ytAdapter.destroy();
    stage.remove();
  });

  it('wires navigator.mediaSession metadata and play/pause/nexttrack/seekto lock-screen handlers to room socket events', async () => {
    const actionHandlers = new Map<MediaSessionAction, MediaSessionActionHandler | null>();
    const setPositionStateSpy = vi.fn();

    class MockMediaMetadata {
      public title: string;
      public artist: string;
      public album: string;
      public artwork: ReadonlyArray<MediaImage>;

      constructor(init: MediaMetadataInit = {}) {
        this.title = init.title ?? '';
        this.artist = init.artist ?? '';
        this.album = init.album ?? '';
        this.artwork = init.artwork ?? [];
      }
    }

    vi.stubGlobal('MediaMetadata', MockMediaMetadata);

    const mockMediaSession: MediaSession = {
      metadata: null,
      playbackState: 'none',
      setActionHandler: vi.fn((action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
        actionHandlers.set(action, handler);
      }),
      setPositionState: setPositionStateSpy,
      setCameraActive: vi.fn(),
      setMicrophoneActive: vi.fn(),
    };

    Object.defineProperty(navigator, 'mediaSession', {
      value: mockMediaSession,
      configurable: true,
      writable: true,
    });

    const mockSocket = new MockSocket();
    const activeTrack: TrackItem = {
      id: 'track-ms-1',
      url: '/demo-tracks/dem-mua-sai-gon.wav',
      title: 'Đêm Mưa Sài Gòn',
      artist: 'Acoustic Lounge',
      thumbnailUrl: 'https://cdn.example.com/covers/dem-mua.png',
      sourceType: 'audio',
      durationSec: 195,
      addedBy: 'Minh',
      addedAt: Date.now(),
    };

    const playback: PlaybackState = {
      currentTrack: activeTrack,
      isPlaying: true,
      positionSec: 24,
      updatedAtServerMs: Date.now(),
      playbackRate: 1,
    };

    const room = buildRoomSnapshot({ playback });
    const ctx = buildContext(mockSocket, room);

    render(
      <RoomContext.Provider value={ctx}>
        <PlayerWorkspace />
      </RoomContext.Provider>
    );

    await waitFor(() => {
      expect(mockMediaSession.metadata?.title).toBe('Đêm Mưa Sài Gòn');
    });
    expect(mockMediaSession.metadata?.artist).toBe('Acoustic Lounge');
    expect(mockMediaSession.metadata?.album).toBe('Nghe Nhạc Chung');
    expect(mockMediaSession.metadata?.artwork[0]?.src).toBe(
      'https://cdn.example.com/covers/dem-mua.png'
    );
    expect(mockMediaSession.playbackState).toBe('playing');
    expect(setPositionStateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        duration: 195,
        playbackRate: 1,
      })
    );

    expect([...actionHandlers.values()].filter(Boolean)).toHaveLength(7);
    // A playing room resumes locally. The other actions still control the room.
    act(() => {
      actionHandlers.get('pause')?.({ action: 'pause' });
      actionHandlers.get('play')?.({ action: 'play' });
      actionHandlers.get('nexttrack')?.({ action: 'nexttrack' });
      actionHandlers.get('previoustrack')?.({ action: 'previoustrack' });
      actionHandlers.get('seekbackward')?.({ action: 'seekbackward' });
      actionHandlers.get('seekforward')?.({ action: 'seekforward', seekOffset: 250 });
      actionHandlers.get('seekto')?.({ action: 'seekto', seekTime: 68.5 });
    });

    expect(mockSocket.emit).toHaveBeenCalledWith('playback:pause');
    expect(mockSocket.emit).not.toHaveBeenCalledWith('playback:play');
    expect(mockSocket.emit).toHaveBeenCalledWith('playback:next');
    expect(mockSocket.emit).toHaveBeenCalledWith('playback:seek', { positionSec: 0 });
    expect(mockSocket.emit).toHaveBeenCalledWith('playback:seek', { positionSec: 195 });
    expect(mockSocket.emit).toHaveBeenCalledWith('playback:seek', { positionSec: 68.5 });

    // Direct syncMediaSession safety check when setPositionState throws
    setPositionStateSpy.mockImplementationOnce(() => {
      throw new TypeError('Invalid position state');
    });
    expect(() =>
      syncMediaSession({
        track: activeTrack,
        isPlaying: false,
        positionSec: 50,
        durationSec: 195,
        socket: mockSocket,
      })
    ).not.toThrow();
    expect(mockMediaSession.playbackState).toBe('paused');
  });

  it('shows mobile-tab-audio-note on iOS/Android instead of broken getDisplayMedia button while preserving incoming WebRTC tab-audio & voice inline playback', async () => {
    vi.stubGlobal('RTCPeerConnection', MockRTCPeerConnection);
    vi.stubGlobal('MediaStream', FakeMediaStream);

    const getUserMediaMock = vi.fn(
      async () => new FakeMediaStream([new FakeMediaStreamTrack('audio', 'iPhone Mic')])
    );

    Object.defineProperty(navigator, 'userAgent', {
      value: UA_IOS_SAFARI,
      configurable: true,
    });
    Object.defineProperty(navigator, 'mediaDevices', {
      value: {
        getUserMedia: getUserMediaMock,
        // No getDisplayMedia on iPhone Safari
      },
      configurable: true,
      writable: true,
    });

    const mockSocket = new MockSocket();
    mockSocket.emit.mockImplementation((event: string, ...args: unknown[]) => {
      if (event === 'voice:join') {
        const ack = args.find((a) => typeof a === 'function') as
          | ((res: VoiceJoinAck) => void)
          | undefined;
        ack?.({
          ok: true,
          peerSocketIds: ['sock-desktop-2'],
          peers: [
            {
              socketId: 'sock-desktop-2',
              userId: 'u-desktop',
              nickname: 'Minh MacBook',
              isMuted: false,
              isDeafened: false,
            },
          ],
        });
      }
      return mockSocket;
    });

    const room = buildRoomSnapshot();
    const ctx = buildContext(mockSocket, room);

    render(
      <RoomContext.Provider value={ctx}>
        <CommsPanel />
      </RoomContext.Provider>
    );

    // Unsupported capture button is hidden on iOS Safari; helpful Vietnamese mobile note is rendered
    expect(screen.queryByTestId('share-tab-audio-btn')).toBeNull();
    const mobileNote = screen.getByTestId('mobile-tab-audio-note');
    expect(mobileNote).toHaveTextContent(
      'Trên điện thoại, bạn vẫn nghe trực tiếp âm thanh Tab phát từ máy tính, dán mọi link nhạc YouTube/SoundCloud/MP3, tải file nhạc & Voice/Text chat.'
    );

    // Incoming tab-audio:signal SDP offer from desktop peer STILL connects & attaches stream on mobile!
    const tabAudioPlayer = screen.getByTestId('tab-audio-player') as HTMLAudioElement;
    expect(tabAudioPlayer.getAttribute('playsinline')).toBe('true');
    expect(tabAudioPlayer.getAttribute('webkit-playsinline')).toBe('true');

    act(() => {
      mockSocket.triggerServerEvent('tab-audio:started', {
        streamerSocketId: 'sock-desktop-2',
        streamerName: 'Minh MacBook',
        title: 'Tab trực tiếp: Apple Music Web',
      });
      mockSocket.triggerServerEvent('tab-audio:signal', {
        fromSocketId: 'sock-desktop-2',
        fromNickname: 'Minh MacBook',
        type: 'offer',
        sdp: { type: 'offer', sdp: 'v=0\r\no=desktop-tab\r\n' },
        signal: { type: 'offer', sdp: { type: 'offer', sdp: 'v=0\r\no=desktop-tab\r\n' } },
      });
    });

    await waitFor(() => {
      expect(mockSocket.emit).toHaveBeenCalledWith(
        'tab-audio:signal',
        expect.objectContaining({
          targetSocketId: 'sock-desktop-2',
          type: 'answer',
        })
      );
    });

    const tabListenerPc = MockRTCPeerConnection.instances[0];
    const incomingTabStream = new FakeMediaStream([
      new FakeMediaStreamTrack('audio', 'Desktop Tab Stream'),
    ]);
    act(() => {
      tabListenerPc.ontrack?.({
        streams: [incomingTabStream as unknown as MediaStream],
        track: incomingTabStream.getAudioTracks()[0] as unknown as MediaStreamTrack,
      } as unknown as RTCTrackEvent);
    });

    expect(window.__ngheNhacTabAudioStream).toBe(incomingTabStream);
    expect(screen.getByTestId('tab-audio-status')).toHaveTextContent(
      'Đang nghe Tab trực tiếp từ Minh MacBook'
    );

    // Joining Voice Chat on iOS Safari unlocks platform audio & attaches webkit-playsinline remote <audio>
    expect(isAudioUnlocked()).toBe(false);
    await act(async () => {
      fireEvent.click(screen.getByTestId('voice-join-btn'));
    });
    expect(isAudioUnlocked()).toBe(true);

    const voicePc = MockRTCPeerConnection.instances[MockRTCPeerConnection.instances.length - 1];
    const remoteVoiceStream = new FakeMediaStream([
      new FakeMediaStreamTrack('audio', 'Remote Peer Voice'),
    ]);
    act(() => {
      voicePc.ontrack?.({
        streams: [remoteVoiceStream as unknown as MediaStream],
        track: remoteVoiceStream.getAudioTracks()[0] as unknown as MediaStreamTrack,
      } as unknown as RTCTrackEvent);
    });

    const peerAudioEl = document.querySelector(
      '[data-testid="voice-peer-audio-sock-desktop-2"]'
    ) as HTMLAudioElement;
    expect(peerAudioEl).toBeTruthy();
    expect((peerAudioEl as HTMLAudioElement & { playsInline?: boolean }).playsInline).toBe(true);
    expect(peerAudioEl.getAttribute('playsinline')).toBe('true');
    expect(peerAudioEl.getAttribute('webkit-playsinline')).toBe('true');
  });

  it('applies 100dvh + safe-area-inset classes in App and unlocks audio synchronously on room create/join gestures', async () => {
    Object.defineProperty(navigator, 'userAgent', {
      value: UA_IOS_SAFARI,
      configurable: true,
    });

    const mockSocket = new MockSocket();
    const createRoom = vi
      .fn()
      .mockResolvedValue({ ok: true, roomId: 'phong-ios-1', room: buildRoomSnapshot() });
    const ctx = buildContext(mockSocket, null, { createRoom });

    const { container, rerender } = render(
      <RoomContext.Provider value={ctx}>
        <App />
      </RoomContext.Provider>
    );

    const landingRoot = container.firstElementChild as HTMLElement;
    expect(landingRoot.className).toContain('min-h-[100dvh]');
    expect(landingRoot.className).toContain('pt-[env(safe-area-inset-top)]');
    expect(landingRoot.className).toContain('pb-[env(safe-area-inset-bottom)]');

    expect(isAudioUnlocked()).toBe(false);
    fireEvent.click(screen.getByTestId('create-room-btn'));
    expect(isAudioUnlocked()).toBe(true);

    await waitFor(() => {
      expect(createRoom).toHaveBeenCalledTimes(1);
    });

    // Reset unlock state and verify un-interacted mobile room render shows 1-tap unlock banner
    resetPlatformAudioForTests();
    const playingRoom = buildRoomSnapshot({
      playback: {
        currentTrack: {
          id: 'yt-mobile-1',
          url: 'https://youtu.be/jfKfPfyJRdk',
          title: 'Chill Lofi Beats',
          sourceType: 'audio',
          durationSec: 120,
          addedBy: 'Minh',
          addedAt: Date.now(),
        },
        isPlaying: true,
        positionSec: 15,
        updatedAtServerMs: Date.now(),
        playbackRate: 1,
      },
    });

    rerender(
      <RoomContext.Provider value={buildContext(mockSocket, playingRoom)}>
        <App />
      </RoomContext.Provider>
    );

    const roomRoot = container.firstElementChild as HTMLElement;
    expect(roomRoot.className).toContain('min-h-[100dvh]');

    const unlockBtn = await screen.findByTestId('unlock-audio-btn');
    expect(unlockBtn).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(unlockBtn);
    });

    expect(isAudioUnlocked()).toBe(true);
    expect(screen.queryByTestId('unlock-audio-btn')).toBeNull();
  });
});
