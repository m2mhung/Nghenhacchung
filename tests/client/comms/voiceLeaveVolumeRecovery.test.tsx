import '@testing-library/jest-dom/vitest';
import React, { useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RoomContext,
  type RoomContextValue,
  type TypedClientSocket,
} from '../../../src/client/context/RoomContext.js';
import { CommsPanel } from '../../../src/client/features/comms/CommsPanel.js';
import { VOICE_DUCKED_FACTOR } from '../../../src/client/features/comms/useVoiceChat.js';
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
import type { AdapterFactory } from '../../../src/client/features/player/adapters/index.js';
import { PlayerWorkspace } from '../../../src/client/features/player/PlayerWorkspace.js';
import { SleepTimerProvider, useSleepTimer } from '../../../src/client/features/sleep-timer/index.js';
import {
  getSharedUnlockedAudioElement,
  resetPlatformAudioForTests,
  unlockPlatformAudio,
} from '../../../src/client/lib/platformAudio.js';
import type { RoomSnapshot, TrackItem, VoiceJoinAck } from '../../../src/shared/types.js';

const UA_IOS_SAFARI =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

type EventHandler = (...args: unknown[]) => void;

class MockSocket {
  public id = 'socket-self';
  public connected = true;
  private listeners = new Map<string, Set<EventHandler>>();

  public emit = vi.fn((_event: string, ..._args: unknown[]) => this);
  public connect = vi.fn(() => {
    this.connected = true;
    return this;
  });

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
  public readyState: MediaStreamTrackState = 'live';
  public label: string;
  public onended: (() => void) | null = null;
  public enabledAtStop: boolean | null = null;
  public stop = vi.fn(() => {
    this.enabledAtStop = this.enabled;
    this.readyState = 'ended';
  });

  constructor(kind: 'audio' | 'video' = 'audio', label = 'Fake Mic') {
    this.kind = kind;
    this.label = label;
  }
}

class FakeMediaStream {
  public readonly streamTag: string;
  private tracks: FakeMediaStreamTrack[];

  constructor(tracks: FakeMediaStreamTrack[] = [], streamTag = 'local') {
    this.tracks = [...tracks];
    this.streamTag = streamTag;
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
}

class MockRTCPeerConnection {
  public static instances: MockRTCPeerConnection[] = [];

  public localDescription: RTCSessionDescriptionInit | null = null;
  public remoteDescription: RTCSessionDescriptionInit | null = null;
  public signalingState: RTCSignalingState = 'stable';
  public connectionState: RTCPeerConnectionState = 'connected';
  public iceConnectionState: RTCIceConnectionState = 'connected';

  public onicecandidate: ((event: RTCPeerConnectionIceEvent) => void) | null = null;
  public ontrack: ((event: RTCTrackEvent) => void) | null = null;
  public onconnectionstatechange: (() => void) | null = null;
  public oniceconnectionstatechange: (() => void) | null = null;

  private senders: RTCRtpSender[] = [];

  public addTrack = vi.fn((track: MediaStreamTrack) => {
    const sender = {
      track,
      replaceTrack: vi.fn(async (next: MediaStreamTrack | null) => {
        (sender as { track: MediaStreamTrack | null }).track = next;
      }),
    } as unknown as RTCRtpSender;
    this.senders.push(sender);
    return sender;
  });

  public getSenders = vi.fn(() => [...this.senders]);

  public createOffer = vi.fn(async (): Promise<RTCSessionDescriptionInit> => ({
    type: 'offer',
    sdp: 'v=0\r\no=- 2001 1 IN IP4 127.0.0.1\r\n',
  }));

  public createAnswer = vi.fn(async (): Promise<RTCSessionDescriptionInit> => ({
    type: 'answer',
    sdp: 'v=0\r\no=- 2002 1 IN IP4 127.0.0.1\r\n',
  }));

  public setLocalDescription = vi.fn(async (desc: RTCSessionDescriptionInit) => {
    this.localDescription = desc;
  });

  public setRemoteDescription = vi.fn(async (desc: RTCSessionDescriptionInit) => {
    this.remoteDescription = desc;
  });

  public addIceCandidate = vi.fn(async () => {});

  public close = vi.fn(() => {
    this.connectionState = 'closed';
    this.iceConnectionState = 'closed';
    this.signalingState = 'closed';
  });

  constructor() {
    MockRTCPeerConnection.instances.push(this);
  }
}

const streamRmsByTag: Record<string, number> = {
  local: 0,
  remote: 0,
};

interface TaggedAnalyser {
  streamTag: string;
  fftSize: number;
  smoothingTimeConstant: number;
  disconnect: ReturnType<typeof vi.fn>;
  getFloatTimeDomainData: (buf: Float32Array) => void;
}

class MockAudioContext {
  public static instances: MockAudioContext[] = [];
  public state: AudioContextState = 'running';
  public sampleRate = 44100;
  public destination = { maxChannelCount: 2 };
  public silentBufferStarts = 0;

  public suspend = vi.fn(async () => {
    this.state = 'suspended';
  });

  public resume = vi.fn(async () => {
    this.state = 'running';
  });

  public close = vi.fn(async () => {
    this.state = 'closed';
  });

  public createBuffer = vi.fn(
    () => ({ duration: 1 / 44100 } as unknown as AudioBuffer)
  );

  public createBufferSource = vi.fn(() => ({
    buffer: null as AudioBuffer | null,
    connect: vi.fn(),
    start: vi.fn(() => {
      this.silentBufferStarts += 1;
    }),
  }));

  public createMediaStreamSource = vi.fn((stream: FakeMediaStream) => {
    const tag = stream?.streamTag ?? 'local';
    return {
      connect: vi.fn((analyser: TaggedAnalyser) => {
        analyser.streamTag = tag;
      }),
      disconnect: vi.fn(),
    };
  });

  public createAnalyser = vi.fn((): TaggedAnalyser => {
    const analyser: TaggedAnalyser = {
      streamTag: 'local',
      fftSize: 256,
      smoothingTimeConstant: 0.5,
      disconnect: vi.fn(),
      getFloatTimeDomainData: (buf: Float32Array) => {
        buf.fill(streamRmsByTag[analyser.streamTag] ?? 0);
      },
    };
    return analyser;
  });

  constructor() {
    MockAudioContext.instances.push(this);
  }
}

const DEMO_AUDIO_TRACK: TrackItem = {
  id: 'track-audio-1',
  url: '/demo-tracks/dem-mua-sai-gon.wav',
  title: 'Đêm Mưa Sài Gòn',
  artist: 'Studio Lo-Fi',
  sourceType: 'audio',
  durationSec: 180,
  addedBy: 'Minh',
  addedAt: 1_700_000_000_000,
};

const DEMO_YT_TRACK: TrackItem = {
  id: 'track-yt-1',
  url: 'https://youtu.be/jfKfPfyJRdk',
  title: 'Lofi Hip Hop Radio',
  artist: 'Lofi Girl',
  sourceType: 'youtube',
  externalId: 'jfKfPfyJRdk',
  durationSec: 240,
  addedBy: 'Minh',
  addedAt: 1_700_000_000_000,
};

function buildRoomSnapshot(track: TrackItem = DEMO_AUDIO_TRACK): RoomSnapshot {
  const now = Date.now();
  return {
    roomId: 'r-v26',
    name: 'Phòng Kiểm Chứng T-26',
    createdAt: now,
    participants: [
      {
        socketId: 'socket-self',
        userId: 'user-self',
        nickname: 'Minh',
        role: 'host',
        joinedAt: now,
        inVoice: false,
        isMuted: false,
        isDeafened: false,
        isSharingTabAudio: false,
      },
      {
        socketId: 'socket-peer',
        userId: 'user-peer',
        nickname: 'Lan',
        role: 'member',
        joinedAt: now,
        inVoice: true,
        isMuted: false,
        isDeafened: false,
        isSharingTabAudio: false,
      },
    ],
    queue: [],
    playback: {
      currentTrack: track,
      isPlaying: true,
      positionSec: 25,
      updatedAtServerMs: now,
      playbackRate: 1,
    },
    messages: [],
    activeTabStreamerSocketId: null,
  };
}

function IntegratedRoomHarness({
  socket,
  room,
  adapterFactory,
  sleepShutdownTriggerRef,
}: {
  socket: MockSocket;
  room: RoomSnapshot;
  adapterFactory?: AdapterFactory;
  sleepShutdownTriggerRef?: React.MutableRefObject<(() => void) | null>;
}) {
  const [audioDuckingFactor, setAudioDuckingFactor] = useState<number>(1.0);

  const ctxValue: RoomContextValue = {
    socket: socket as unknown as TypedClientSocket,
    connected: true,
    reconnecting: false,
    roomId: room.roomId,
    userId: 'user-self',
    nickname: 'Minh',
    room,
    clockOffsetMs: 0,
    rttMs: 8,
    audioDuckingFactor,
    setAudioDuckingFactor,
    joinRoom: vi.fn(),
    createRoom: vi.fn(),
    leaveRoom: vi.fn(),
    updateNickname: vi.fn(),
  };

  return (
    <SleepTimerProvider>
      <RoomContext.Provider value={ctxValue}>
        <SleepHarnessContent
          adapterFactory={adapterFactory}
          sleepShutdownTriggerRef={sleepShutdownTriggerRef}
        />
      </RoomContext.Provider>
    </SleepTimerProvider>
  );
}

function SleepHarnessContent({
  adapterFactory,
  sleepShutdownTriggerRef,
}: {
  adapterFactory?: AdapterFactory;
  sleepShutdownTriggerRef?: React.MutableRefObject<(() => void) | null>;
}) {
  const sleepTimer = useSleepTimer();
  if (sleepShutdownTriggerRef) {
    sleepShutdownTriggerRef.current = sleepTimer.triggerSleepShutdown;
  }
  if (sleepTimer.isSleeping) {
    return <div data-testid="sleep-screen-active">Sleeping</div>;
  }
  return (
    <div>
      <PlayerWorkspace adapterFactory={adapterFactory} />
      <CommsPanel />
    </div>
  );
}

describe('T-26 — Post-Voice-Chat AudioSession (PlayAndRecord -> Playback), sharedAudioContext & Media Pipeline Volume Recovery', () => {
  const originalUserAgent = navigator.userAgent;
  const originalMediaDevices = navigator.mediaDevices;
  const originalAudioSession = Object.getOwnPropertyDescriptor(navigator, 'audioSession');
  const win = window as Window & typeof globalThis;
  const originalAudioContext = win.AudioContext;
  const originalRtcPeerConnection = win.RTCPeerConnection;

  let audioSessionHistory: string[] = [];
  let currentAudioSessionType = 'auto';
  let acquiredTracks: FakeMediaStreamTrack[] = [];

  beforeEach(() => {
    vi.useFakeTimers();
    window.localStorage.clear();
    window.localStorage.setItem('nnc_music_volume', '1');
    window.localStorage.setItem('nnc_music_muted', '0');

    streamRmsByTag.local = 0;
    streamRmsByTag.remote = 0;
    audioSessionHistory = [];
    currentAudioSessionType = 'auto';
    acquiredTracks = [];
    MockRTCPeerConnection.instances = [];
    MockAudioContext.instances = [];

    resetYouTubeLoaderForTests();
    resetSoundCloudLoaderForTests();
    resetPlatformAudioForTests();

    Object.defineProperty(navigator, 'audioSession', {
      configurable: true,
      get: () => ({
        get type() {
          return currentAudioSessionType;
        },
        set type(next: string) {
          currentAudioSessionType = next;
          audioSessionHistory.push(next);
        },
      }),
    });

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      writable: true,
      value: {
        getUserMedia: vi.fn(async () => {
          const micTrack = new FakeMediaStreamTrack('audio', 'Mock Mic');
          acquiredTracks.push(micTrack);
          return new FakeMediaStream([micTrack], 'local') as unknown as MediaStream;
        }),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });

    Object.defineProperty(win, 'AudioContext', {
      configurable: true,
      writable: true,
      value: MockAudioContext,
    });

    Object.defineProperty(win, 'RTCPeerConnection', {
      configurable: true,
      writable: true,
      value: MockRTCPeerConnection,
    });

    Object.defineProperty(win, 'MediaStream', {
      configurable: true,
      writable: true,
      value: FakeMediaStream,
    });

    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve());
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  });

  afterEach(() => {
    resetYouTubeLoaderForTests();
    resetSoundCloudLoaderForTests();
    resetPlatformAudioForTests();
    delete window.YT;
    delete window.onYouTubeIframeAPIReady;
    delete window.SC;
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
    if (originalAudioSession) {
      Object.defineProperty(navigator, 'audioSession', originalAudioSession);
    } else {
      delete (navigator as unknown as Record<string, unknown>).audioSession;
    }
    Object.defineProperty(win, 'AudioContext', {
      value: originalAudioContext,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(win, 'RTCPeerConnection', {
      value: originalRtcPeerConnection,
      configurable: true,
      writable: true,
    });

    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('restores 1.0 volume synchronously on tick 0 when leaving idle Voice Chat (audioDuckingFactor === 1.0), stops mic tracks (enabled=false, stop), cycles audioSession & sharedAudioContext, and micro-nudges Html5AudioAdapter with 0 playback:pause events', async () => {
    const socket = new MockSocket();
    socket.emit.mockImplementation((event: string, ...args: unknown[]) => {
      if (event === 'voice:join') {
        const ackCb = args[args.length - 1];
        if (typeof ackCb === 'function') {
          (ackCb as (ack: VoiceJoinAck) => void)({
            ok: true,
            peers: [],
            peerSocketIds: ['socket-peer'],
          });
        }
      }
      return socket;
    });

    const room = buildRoomSnapshot(DEMO_AUDIO_TRACK);
    render(<IntegratedRoomHarness socket={socket} room={room} />);

    // Flush initial Html5AudioAdapter load
    await act(async () => {
      await Promise.resolve();
    });

    const musicAudio = document.querySelector<HTMLAudioElement>(
      'audio[data-testid="html5-audio-element"]'
    )!;
    expect(musicAudio).toBeTruthy();
    expect(musicAudio.volume).toBe(1);

    // Join Voice Chat -> sets navigator.audioSession.type = 'play-and-record'
    await act(async () => {
      fireEvent.click(screen.getByTestId('voice-join-btn'));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(currentAudioSessionType).toBe('play-and-record');
    expect(audioSessionHistory).toContain('play-and-record');
    expect(acquiredTracks).toHaveLength(1);
    expect(MockRTCPeerConnection.instances.length).toBeGreaterThanOrEqual(1);

    // Simulate incoming remote voice track so peer <audio> is mounted
    const pc = MockRTCPeerConnection.instances[0];
    const remoteTrack = new FakeMediaStreamTrack('audio', 'Peer Track');
    const remoteStream = new FakeMediaStream([remoteTrack], 'remote');
    act(() => {
      pc.ontrack?.({
        track: remoteTrack as unknown as MediaStreamTrack,
        streams: [remoteStream as unknown as MediaStream],
      } as unknown as RTCTrackEvent);
    });
    expect(
      document.querySelectorAll('audio[data-testid^="voice-peer-audio-"]').length
    ).toBe(1);

    const sharedCtx = MockAudioContext.instances[0];
    const vadCtx = MockAudioContext.instances[1];
    expect(sharedCtx).toBeTruthy();
    expect(vadCtx).toBeTruthy();

    // Track every volume assignment onto musicAudio during synchronous leaveVoice()
    const volumeWrites: number[] = [];
    let currentVol = musicAudio.volume;
    Object.defineProperty(musicAudio, 'volume', {
      configurable: true,
      get: () => currentVol,
      set: (v: number) => {
        currentVol = v;
        volumeWrites.push(v);
      },
    });

    audioSessionHistory = [];

    // Click "Rời Voice" while idle (audioDuckingFactor is ALREADY 1.0!) — NO await yet (tick 0)!
    fireEvent.click(screen.getByTestId('voice-leave-btn'));

    // Assert synchronous tick-0 guarantees BEFORE any promise / timer resolves:
    expect(acquiredTracks[0].enabled).toBe(false);
    expect(acquiredTracks[0].enabledAtStop).toBe(false);
    expect(acquiredTracks[0].stop).toHaveBeenCalledTimes(1);
    expect(pc.close).toHaveBeenCalledTimes(1);
    expect(vadCtx.close).toHaveBeenCalledTimes(1);
    expect(
      document.querySelectorAll('audio[data-testid^="voice-peer-audio-"]').length
    ).toBe(0);

    // Stage 1 ('gesture-sync') synchronously cycled audioSession 'auto' -> 'playback' AND micro-nudged 0.99 -> 1.0!
    expect(audioSessionHistory.slice(0, 2)).toEqual(['auto', 'playback']);
    expect(currentAudioSessionType).toBe('playback');
    expect(volumeWrites).toEqual([0.99, 1]);
    expect(musicAudio.volume).toBe(1);
    expect(musicAudio.muted).toBe(false);

    // Flush Stage 2 ('post-settle') after vadCtx.close() resolves + 90ms + 260ms settle ticks
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(sharedCtx.suspend).toHaveBeenCalledTimes(1);
    expect(sharedCtx.resume).toHaveBeenCalled();
    expect(sharedCtx.silentBufferStarts).toBeGreaterThanOrEqual(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });

    // Post-settle ticks also cycled 'auto' -> 'playback' and micro-nudged 0.99 -> 1
    expect(audioSessionHistory).toEqual([
      'auto',
      'playback',
      'auto',
      'playback',
      'auto',
      'playback',
      'auto',
      'playback',
    ]);
    expect(musicAudio.volume).toBe(1);
    expect(musicAudio.muted).toBe(false);

    const emittedEvents = socket.emit.mock.calls.map((c) => c[0]);
    expect(emittedEvents).toContain('voice:leave');
    expect(emittedEvents).not.toContain('playback:pause');
  });

  it('restores 100% volume synchronously on tick 0 when leaving mid-speech (0.28), mid-3s-hold, or mid-1.2s-fade-in on YouTubeAdapter Layer 1 (setVolume(99) -> setVolume(100) + unMute)', async () => {
    const ytSetVolumeSpy = vi.fn();
    const ytUnMuteSpy = vi.fn();
    const ytPlayVideoSpy = vi.fn();

    window.YT = {
      Player: class MockDesktopYT {
        constructor(
          _slot: HTMLElement | string,
          opts: { events?: { onReady?: (e: { target: never }) => void } }
        ) {
          opts.events?.onReady?.({ target: this as never });
        }
        playVideo = ytPlayVideoSpy;
        pauseVideo = vi.fn();
        seekTo = vi.fn();
        getCurrentTime = () => 25;
        getDuration = () => 240;
        setVolume = ytSetVolumeSpy;
        setPlaybackRate = vi.fn();
        mute = vi.fn();
        unMute = ytUnMuteSpy;
        isMuted = () => false;
        getPlayerState = () => 1;
        loadVideoById = vi.fn();
        cueVideoById = vi.fn();
        destroy = vi.fn();
      } as never,
    };

    const socket = new MockSocket();
    socket.emit.mockImplementation((event: string, ...args: unknown[]) => {
      if (event === 'voice:join') {
        const ackCb = args[args.length - 1];
        if (typeof ackCb === 'function') {
          (ackCb as (ack: VoiceJoinAck) => void)({ ok: true, peers: [], peerSocketIds: [] });
        }
      }
      return socket;
    });

    const room = buildRoomSnapshot(DEMO_YT_TRACK);
    render(<IntegratedRoomHarness socket={socket} room={room} />);

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    for (const phaseCase of ['mid-speech', 'mid-hold', 'mid-fade'] as const) {
      // Join voice
      await act(async () => {
        fireEvent.click(screen.getByTestId('voice-join-btn'));
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(currentAudioSessionType).toBe('play-and-record');

      // Trigger local speech -> ducks to 28%
      streamRmsByTag.local = 0.25;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(150);
      });
      expect(ytSetVolumeSpy).toHaveBeenLastCalledWith(Math.round(VOICE_DUCKED_FACTOR * 100));

      if (phaseCase === 'mid-hold') {
        // Stop speaking, advance 1200ms into the 3000ms hold window (still ducked at 28%)
        streamRmsByTag.local = 0;
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1200);
        });
        expect(ytSetVolumeSpy).toHaveBeenLastCalledWith(28);
      } else if (phaseCase === 'mid-fade') {
        // Stop speaking, advance past 3000ms hold + 500ms into the 1200ms fade-in ramp (~58%)
        streamRmsByTag.local = 0;
        await act(async () => {
          await vi.advanceTimersByTimeAsync(3600);
        });
        const midFadeVol = ytSetVolumeSpy.mock.calls.at(-1)?.[0] as number;
        expect(midFadeVol).toBeGreaterThan(28);
        expect(midFadeVol).toBeLessThan(100);
      }

      ytSetVolumeSpy.mockClear();
      ytUnMuteSpy.mockClear();

      // Leave Voice synchronously on tick 0 -> immediately micro-nudges 99 -> 100 + unMute()!
      fireEvent.click(screen.getByTestId('voice-leave-btn'));

      expect(ytUnMuteSpy).toHaveBeenCalled();
      const syncVolumeCalls = ytSetVolumeSpy.mock.calls.map((c) => c[0] as number);
      expect(syncVolumeCalls.slice(0, 2)).toEqual([99, 100]);
      expect(syncVolumeCalls.at(-1)).toBe(100);
      expect(currentAudioSessionType).toBe('playback');

      // Advance 5000ms -> no stale hold/fade timer ever drops volume below 99/100, final volume === 100
      await act(async () => {
        await Promise.resolve();
        await vi.advanceTimersByTimeAsync(5000);
      });

      const postLeaveCalls = ytSetVolumeSpy.mock.calls.map((c) => c[0] as number);
      expect(postLeaveCalls.every((v) => v === 99 || v === 100)).toBe(true);
      expect(postLeaveCalls.at(-1)).toBe(100);
      streamRmsByTag.local = 0;
    }

    const emittedEvents = socket.emit.mock.calls.map((c) => c[0]);
    expect(emittedEvents).not.toContain('playback:pause');
  });

  it('re-binds mobile iOS Safari <audio> stream at exact targetPositionSec on gesture-sync for Html5AudioAdapter & YouTubeAdapter Layer 2 without iframe fallback, and micro-nudges SoundCloud & TabStream adapters', async () => {
    Object.defineProperty(navigator, 'userAgent', {
      value: UA_IOS_SAFARI,
      configurable: true,
    });

    const loadMediaSpy = vi
      .spyOn(HTMLMediaElement.prototype, 'load')
      .mockImplementation(() => undefined);
    const playMediaSpy = vi
      .spyOn(HTMLMediaElement.prototype, 'play')
      .mockImplementation(() => Promise.resolve());
    const pauseMediaSpy = vi
      .spyOn(HTMLMediaElement.prototype, 'pause')
      .mockImplementation(() => undefined);

    // 1. Html5AudioAdapter on iOS Safari UA
    const stage1 = document.createElement('div');
    document.body.appendChild(stage1);
    const html5OnError = vi.fn();
    const html5OnProxyRetry = vi.fn();
    const html5Adapter = new Html5AudioAdapter(stage1, {
      onError: html5OnError,
      onProxyRetry: html5OnProxyRetry,
    });

    await html5Adapter.load(
      {
        ...DEMO_AUDIO_TRACK,
        url: 'https://cdn.example.com/music/chill.mp3',
      },
      10
    );
    await html5Adapter.play();
    html5Adapter.setVolume(0.28);

    const html5El = html5Adapter.getAudioElement();
    const html5VolWrites: number[] = [];
    let html5Vol = html5El.volume;
    Object.defineProperty(html5El, 'volume', {
      configurable: true,
      get: () => html5Vol,
      set: (v: number) => {
        html5Vol = v;
        html5VolWrites.push(v);
      },
    });

    loadMediaSpy.mockClear();
    playMediaSpy.mockClear();
    pauseMediaSpy.mockClear();

    html5Adapter.recoverAudioOutput({
      phase: 'gesture-sync',
      effectiveVolume: 1.0,
      targetPositionSec: 47.25,
    });

    expect(pauseMediaSpy).toHaveBeenCalledTimes(1);
    expect(loadMediaSpy).toHaveBeenCalledTimes(1);
    expect(playMediaSpy).toHaveBeenCalledTimes(1);
    expect(html5El.getAttribute('src')).toBe('https://cdn.example.com/music/chill.mp3');
    expect(html5El.currentTime).toBeCloseTo(47.25, 2);
    expect(html5VolWrites).toEqual([0.99, 1]);
    expect(html5El.muted).toBe(false);

    // Transient reload abort error must be ignored without proxy retry or adapter error
    html5El.dispatchEvent(new Event('error'));
    expect(html5OnProxyRetry).not.toHaveBeenCalled();
    expect(html5OnError).not.toHaveBeenCalled();

    html5Adapter.destroy();
    stage1.remove();

    // 2. YouTubeAdapter Layer 2 (youtube-direct-audio) on iOS Safari UA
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

    const stage2 = document.createElement('div');
    document.body.appendChild(stage2);
    const ytOnError = vi.fn();
    const ytAdapter = new YouTubeAdapter(stage2, { onError: ytOnError });

    await unlockPlatformAudio();
    await ytAdapter.load(DEMO_YT_TRACK, 18.5);
    expect(ytAdapter.getActiveLayer()).toBe('audio');
    await ytAdapter.play();
    ytAdapter.setVolume(0.28);

    const directAudioEl = getSharedUnlockedAudioElement()!;
    const ytVolWrites: number[] = [];
    let ytVol = directAudioEl.volume;
    Object.defineProperty(directAudioEl, 'volume', {
      configurable: true,
      get: () => ytVol,
      set: (v: number) => {
        ytVol = v;
        ytVolWrites.push(v);
      },
    });

    loadMediaSpy.mockClear();
    playMediaSpy.mockClear();
    pauseMediaSpy.mockClear();

    ytAdapter.recoverAudioOutput({
      phase: 'gesture-sync',
      effectiveVolume: 1.0,
      targetPositionSec: 53.8,
    });

    expect(pauseMediaSpy).toHaveBeenCalledTimes(1);
    expect(loadMediaSpy).toHaveBeenCalledTimes(1);
    expect(playMediaSpy).toHaveBeenCalledTimes(1);
    expect(directAudioEl.getAttribute('src')).toBe(
      '/api/youtube-audio?videoId=jfKfPfyJRdk'
    );
    expect(directAudioEl.currentTime).toBeCloseTo(53.8, 2);
    expect(ytAdapter.getCurrentTime()).toBeCloseTo(53.8, 2);
    // applyAudioElementSettings sets 1, followed immediately by hardware-gain micro-nudge 0.99 -> 1
    expect(ytVolWrites.slice(-2)).toEqual([0.99, 1]);
    expect(directAudioEl.volume).toBe(1);
    expect(directAudioEl.muted).toBe(false);

    // Transient error from old aborted HTTP Range connection MUST NOT trigger switchRuntimeToIframe()!
    directAudioEl.dispatchEvent(new Event('error'));
    await Promise.resolve();
    expect(ytAdapter.getActiveLayer()).toBe('audio');
    expect(ytOnError).not.toHaveBeenCalled();

    // Post-settle phase micro-nudges without reloading stream again
    loadMediaSpy.mockClear();
    ytVolWrites.length = 0;
    ytAdapter.recoverAudioOutput({
      phase: 'post-settle',
      effectiveVolume: 1.0,
      targetPositionSec: 54.0,
    });
    expect(loadMediaSpy).not.toHaveBeenCalled();
    expect(ytVolWrites).toEqual([0.99, 1]);

    ytAdapter.destroy();
    stage2.remove();

    // 3. SoundCloudAdapter & TabStreamAudioAdapter micro-nudge verification
    const scSetVolSpy = vi.fn();
    const scPlaySpy = vi.fn();
    window.SC = {
      Widget: Object.assign(
        () => ({
          bind: (evt: string, cb: () => void) => {
            if (evt === 'ready') cb();
          },
          unbind: vi.fn(),
          load: vi.fn(),
          play: scPlaySpy,
          pause: vi.fn(),
          seekTo: vi.fn(),
          setVolume: scSetVolSpy,
          getPosition: (cb: (ms: number) => void) => cb(12_000),
          getDuration: (cb: (ms: number) => void) => cb(180_000),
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
    const stage3 = document.createElement('div');
    document.body.appendChild(stage3);
    const scAdapter = new SoundCloudAdapter(stage3);
    await scAdapter.load(
      {
        id: 'sc-track',
        url: 'https://soundcloud.com/artist/song',
        title: 'SC Song',
        sourceType: 'soundcloud',
        addedBy: 'Minh',
        addedAt: Date.now(),
      },
      0
    );
    await scAdapter.play();
    scSetVolSpy.mockClear();
    scPlaySpy.mockClear();
    scAdapter.recoverAudioOutput({ phase: 'gesture-sync', effectiveVolume: 1.0 });
    expect(scSetVolSpy.mock.calls.map((c) => c[0])).toEqual([99, 100]);
    expect(scPlaySpy).toHaveBeenCalledTimes(1);
    scAdapter.destroy();
    stage3.remove();

    window.__ngheNhacTabAudioStream = { id: 'tab-stream-1' } as unknown as MediaStream;
    const stage4 = document.createElement('div');
    document.body.appendChild(stage4);
    const tabAdapter = new TabStreamAudioAdapter(stage4);
    await tabAdapter.load(
      {
        id: 'tab-track',
        url: 'tab-stream://socket-peer',
        title: 'Tab Stream',
        sourceType: 'tab-stream',
        addedBy: 'Lan',
        addedAt: Date.now(),
      },
      0
    );
    await tabAdapter.play();
    const tabEl = stage4.querySelector<HTMLAudioElement>(
      'audio[data-testid="tab-stream-audio-element"]'
    )!;
    const tabVolWrites: number[] = [];
    let tabVol = tabEl.volume;
    Object.defineProperty(tabEl, 'volume', {
      configurable: true,
      get: () => tabVol,
      set: (v: number) => {
        tabVol = v;
        tabVolWrites.push(v);
      },
    });
    tabAdapter.recoverAudioOutput({ phase: 'gesture-sync', effectiveVolume: 1.0 });
    expect(tabVolWrites.slice(-2)).toEqual([0.99, 1]);
    expect(tabEl.muted).toBe(false);
    tabAdapter.destroy();
    stage4.remove();
  });

  it('cancels pending post-settle playback timers when user rapidly leaves and immediately re-joins Voice Chat', async () => {
    const socket = new MockSocket();
    socket.emit.mockImplementation((event: string, ...args: unknown[]) => {
      if (event === 'voice:join') {
        const ackCb = args[args.length - 1];
        if (typeof ackCb === 'function') {
          (ackCb as (ack: VoiceJoinAck) => void)({ ok: true, peers: [], peerSocketIds: [] });
        }
      }
      return socket;
    });

    const room = buildRoomSnapshot(DEMO_AUDIO_TRACK);
    render(<IntegratedRoomHarness socket={socket} room={room} />);

    // 1. Join Voice Chat
    await act(async () => {
      fireEvent.click(screen.getByTestId('voice-join-btn'));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(currentAudioSessionType).toBe('play-and-record');

    // 2. Leave Voice Chat (schedules post-vadClose + 90ms + 260ms 'playback' settle ticks)
    act(() => {
      fireEvent.click(screen.getByTestId('voice-leave-btn'));
    });
    expect(currentAudioSessionType).toBe('playback');

    // 3. Immediately re-join Voice Chat BEFORE post-settle timers run!
    audioSessionHistory = [];
    await act(async () => {
      fireEvent.click(screen.getByTestId('voice-join-btn'));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(currentAudioSessionType).toBe('play-and-record');

    // 4. Advance 1000ms past 90ms/260ms settle windows -> audioSession MUST stay 'play-and-record'!
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(currentAudioSessionType).toBe('play-and-record');
    expect(audioSessionHistory).toEqual(['play-and-record']);
  });

  it('does NOT re-trigger playback or create stray <audio> elements during Sleep Timer shutdown (teardownPlatformAudioForSleep)', async () => {
    const socket = new MockSocket();
    socket.emit.mockImplementation((event: string, ...args: unknown[]) => {
      if (event === 'voice:join') {
        const ackCb = args[args.length - 1];
        if (typeof ackCb === 'function') {
          (ackCb as (ack: VoiceJoinAck) => void)({
            ok: true,
            peers: [],
            peerSocketIds: ['socket-peer'],
          });
        }
      }
      return socket;
    });

    const sleepTriggerRef: React.MutableRefObject<(() => void) | null> = { current: null };
    const room = buildRoomSnapshot(DEMO_AUDIO_TRACK);
    render(
      <IntegratedRoomHarness
        socket={socket}
        room={room}
        sleepShutdownTriggerRef={sleepTriggerRef}
      />
    );

    await act(async () => {
      await Promise.resolve();
    });

    // Join Voice Chat while music is playing
    await act(async () => {
      fireEvent.click(screen.getByTestId('voice-join-btn'));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(acquiredTracks[0].readyState).toBe('live');

    const playMediaSpy = vi.spyOn(HTMLMediaElement.prototype, 'play');
    playMediaSpy.mockClear();
    audioSessionHistory = [];

    // Trigger Sleep Timer shutdown -> unmounts PlayerWorkspace & CommsPanel + calls teardownPlatformAudioForSleep()
    await act(async () => {
      sleepTriggerRef.current?.();
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(500);
    });

    expect(screen.getByTestId('sleep-shutdown-screen')).toBeInTheDocument();
    expect(acquiredTracks[0].enabled).toBe(false);
    expect(acquiredTracks[0].stop).toHaveBeenCalledTimes(1);
    // Zero stray <audio> elements left in the DOM and zero playback re-triggers!
    expect(document.querySelectorAll('audio').length).toBe(0);
    expect(playMediaSpy).not.toHaveBeenCalled();
    expect(audioSessionHistory).toEqual([]);
    expect(socket.emit.mock.calls.map((c) => c[0])).not.toContain('playback:pause');
  });
});
