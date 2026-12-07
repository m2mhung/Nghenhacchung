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
import {
  VOICE_DUCK_FADE_IN_MS,
  VOICE_DUCK_FADE_STEP_MS,
  VOICE_DUCK_HOLD_MS,
  VOICE_DUCKED_FACTOR,
} from '../../../src/client/features/comms/useVoiceChat.js';
import { computeEffectiveVolume } from '../../../src/client/features/player/syncMath.js';
import type { RoomSnapshot, VoiceJoinAck } from '../../../src/shared/types.js';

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
  public stop = vi.fn(() => {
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
  public connectionState: RTCPeerConnectionState = 'new';
  public iceConnectionState: RTCIceConnectionState = 'new';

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
    sdp: 'v=0\r\no=- 1001 1 IN IP4 127.0.0.1\r\n',
  }));

  public createAnswer = vi.fn(async (): Promise<RTCSessionDescriptionInit> => ({
    type: 'answer',
    sdp: 'v=0\r\no=- 1002 1 IN IP4 127.0.0.1\r\n',
  }));

  public setLocalDescription = vi.fn(async (desc: RTCSessionDescriptionInit) => {
    this.localDescription = desc;
    if (desc.type === 'offer') {
      this.signalingState = 'have-local-offer';
    } else if (desc.type === 'answer') {
      this.signalingState = 'stable';
    }
  });

  public setRemoteDescription = vi.fn(async (desc: RTCSessionDescriptionInit) => {
    this.remoteDescription = desc;
    if (desc.type === 'offer') {
      this.signalingState = 'have-remote-offer';
    } else if (desc.type === 'answer') {
      this.signalingState = 'stable';
    }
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
  public state: AudioContextState = 'running';

  public resume = vi.fn(async () => {
    this.state = 'running';
  });

  public close = vi.fn(async () => {
    this.state = 'closed';
  });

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
}

function buildRoomSnapshot(peerInVoice = false): RoomSnapshot {
  const now = Date.now();
  return {
    roomId: 'r-dck',
    name: 'Phòng Ducking 3s Fade-In',
    createdAt: now,
    participants: [
      {
        socketId: 'socket-self',
        userId: 'user-self',
        nickname: 'Minh',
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
        joinedAt: now,
        inVoice: peerInVoice,
        isMuted: false,
        isDeafened: false,
        isSharingTabAudio: false,
      },
    ],
    queue: [],
    playback: {
      currentTrack: null,
      isPlaying: true,
      positionSec: 12,
      updatedAtServerMs: now,
      playbackRate: 1,
    },
    messages: [],
    activeTabStreamerSocketId: null,
  };
}

interface DuckingVolumeSample {
  factor: number;
  userVolume: number;
  effectiveVolume: number;
}

function renderDuckingHarness(
  mockSocket: MockSocket,
  initialUserVolume = 0.6,
  peerInVoice = false
) {
  const duckingHistory: number[] = [];
  const volumeSamples: DuckingVolumeSample[] = [];
  let setUserVolumeExternal: (next: number) => void = () => {};

  function Wrapper() {
    const [duckingFactor, setDuckingFactor] = useState<number>(1.0);
    const [userVolume, setUserVolume] = useState<number>(initialUserVolume);
    const [room] = useState<RoomSnapshot>(() => buildRoomSnapshot(peerInVoice));

    setUserVolumeExternal = (next: number) => {
      setUserVolume(next);
      volumeSamples.push({
        factor: duckingFactor,
        userVolume: next,
        effectiveVolume: computeEffectiveVolume(next, duckingFactor, false),
      });
    };

    const effectiveMusicVolume = computeEffectiveVolume(userVolume, duckingFactor, false);

    const handleSetDucking = (factor: number) => {
      duckingHistory.push(factor);
      setDuckingFactor(factor);
      volumeSamples.push({
        factor,
        userVolume,
        effectiveVolume: computeEffectiveVolume(userVolume, factor, false),
      });
    };

    const ctxValue: RoomContextValue = {
      socket: mockSocket as unknown as TypedClientSocket,
      connected: true,
      reconnecting: false,
      roomId: room.roomId,
      userId: 'user-self',
      nickname: 'Minh',
      room,
      clockOffsetMs: 0,
      rttMs: 6,
      audioDuckingFactor: duckingFactor,
      setAudioDuckingFactor: handleSetDucking,
      joinRoom: vi.fn(),
      createRoom: vi.fn(),
      leaveRoom: vi.fn(),
      updateNickname: vi.fn(),
    };

    return (
      <RoomContext.Provider value={ctxValue}>
        <div data-testid="ducking-factor-readout">{duckingFactor}</div>
        <div data-testid="user-volume-readout">{userVolume}</div>
        <div data-testid="effective-music-volume-readout">{effectiveMusicVolume}</div>
        <CommsPanel />
      </RoomContext.Provider>
    );
  }

  const utils = render(<Wrapper />);
  return {
    ...utils,
    duckingHistory,
    volumeSamples,
    setUserVolume: (next: number) => setUserVolumeExternal(next),
  };
}

describe('T-20 Auto-Ducking 3-Second Hold & Smooth 1.2s Fade-In Ramp Back to User Volume', () => {
  let mockSocket: MockSocket;
  let getUserMediaMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    window.localStorage.clear();
    window.__ngheNhacTabAudioStream = null;
    streamRmsByTag.local = 0;
    streamRmsByTag.remote = 0;
    MockRTCPeerConnection.instances = [];

    mockSocket = new MockSocket();
    mockSocket.emit.mockImplementation((event: string, ...args: unknown[]) => {
      if (event === 'voice:join') {
        const ack = args.find((a) => typeof a === 'function') as
          | ((res: VoiceJoinAck) => void)
          | undefined;
        ack?.({ ok: true, peerSocketIds: [], peers: [] });
      }
      return mockSocket;
    });

    vi.stubGlobal('RTCPeerConnection', MockRTCPeerConnection);
    vi.stubGlobal('MediaStream', FakeMediaStream);
    vi.stubGlobal('AudioContext', MockAudioContext);

    getUserMediaMock = vi.fn(
      async () => new FakeMediaStream([new FakeMediaStreamTrack('audio', 'Local Mic')], 'local')
    );

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      writable: true,
      value: {
        getUserMedia: getUserMediaMock,
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('exports exact production timing constants and prevents volume bounce across <3s breathing pauses', async () => {
    expect(VOICE_DUCKED_FACTOR).toBe(0.28);
    expect(VOICE_DUCK_HOLD_MS).toBe(3000);
    expect(VOICE_DUCK_FADE_IN_MS).toBe(1200);
    expect(VOICE_DUCK_FADE_STEP_MS).toBe(50);

    const { duckingHistory } = renderDuckingHarness(mockSocket, 0.7);

    await act(async () => {
      fireEvent.click(screen.getByTestId('voice-join-btn'));
      await Promise.resolve();
      await Promise.resolve();
    });

    // 1. User begins speaking -> immediate duck to 0.28
    streamRmsByTag.local = 0.2;
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(Number(screen.getByTestId('ducking-factor-readout').textContent)).toBe(0.28);
    expect(screen.getByText('Đang giảm nhạc')).toBeInTheDocument();

    // 2. First breathing pause: silent for 2000ms (< 3000ms hold), then speaks again
    streamRmsByTag.local = 0;
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(Number(screen.getByTestId('ducking-factor-readout').textContent)).toBe(0.28);

    streamRmsByTag.local = 0.22;
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(Number(screen.getByTestId('ducking-factor-readout').textContent)).toBe(0.28);

    // 3. Second breathing pause: silent for 2500ms (< 3000ms hold), then speaks again
    streamRmsByTag.local = 0;
    act(() => {
      vi.advanceTimersByTime(2500);
    });
    expect(Number(screen.getByTestId('ducking-factor-readout').textContent)).toBe(0.28);

    streamRmsByTag.local = 0.19;
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(Number(screen.getByTestId('ducking-factor-readout').textContent)).toBe(0.28);

    // Zero upward volume bumps occurred across both breathing pauses
    expect(duckingHistory).toEqual([0.28]);
    expect(screen.getByText('Đang giảm nhạc')).toBeInTheDocument();
  });

  it('holds at 0.28 for a full 3000ms after silence, then smoothly ramps back to exact pre-duck userVolume (0.60) and honours live userVolume slider changes (0.60 -> 0.45)', async () => {
    const { duckingHistory, setUserVolume } = renderDuckingHarness(mockSocket, 0.6);

    await act(async () => {
      fireEvent.click(screen.getByTestId('voice-join-btn'));
      await Promise.resolve();
      await Promise.resolve();
    });

    // Before speech: effective music volume = userVolume = 0.60
    expect(Number(screen.getByTestId('effective-music-volume-readout').textContent)).toBe(0.6);

    // 1. Speech starts -> immediate duck to 0.60 * 0.28 = 0.168
    streamRmsByTag.local = 0.24;
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(Number(screen.getByTestId('ducking-factor-readout').textContent)).toBe(0.28);
    expect(Number(screen.getByTestId('effective-music-volume-readout').textContent)).toBe(0.168);

    // Tab audio player element receives the same ducking multiplier
    const tabAudioEl = screen.getByTestId('tab-audio-player') as HTMLAudioElement;
    expect(tabAudioEl.volume).toBeCloseTo(0.28, 3);

    // 2. Silence begins: let VAD detect silence on its next 100ms tick, then hold for 2950ms (< 3000ms)
    streamRmsByTag.local = 0;
    act(() => {
      vi.advanceTimersByTime(100); // VAD detects silence & starts 3000ms hold
    });
    act(() => {
      vi.advanceTimersByTime(2950);
    });
    expect(Number(screen.getByTestId('ducking-factor-readout').textContent)).toBe(0.28);
    expect(Number(screen.getByTestId('effective-music-volume-readout').textContent)).toBe(0.168);

    // 3. Complete the remaining 50ms of the 3000ms hold, then step through the 1200ms fade-in ramp
    act(() => {
      vi.advanceTimersByTime(50); // Hold completes at exactly 3000ms
    });

    const effectiveRampValues: number[] = [];
    for (let elapsed = 50; elapsed <= 1200; elapsed += 50) {
      act(() => {
        vi.advanceTimersByTime(50);
      });
      effectiveRampValues.push(
        Number(screen.getByTestId('effective-music-volume-readout').textContent)
      );
    }

    // Verify smooth monotonic intermediate progression from 0.168 -> 0.60 (never exceeding 0.60 or forcing 1.0!)
    const intermediateEffective = effectiveRampValues.slice(0, -1);
    expect(intermediateEffective.length).toBeGreaterThanOrEqual(15);
    for (let i = 0; i < intermediateEffective.length; i++) {
      expect(intermediateEffective[i]).toBeGreaterThan(0.168);
      expect(intermediateEffective[i]).toBeLessThan(0.6);
      if (i > 0) {
        expect(intermediateEffective[i]).toBeGreaterThan(intermediateEffective[i - 1]);
      }
    }

    // Final restored volume equals exact pre-duck userVolume = 0.60 (NOT 1.0!)
    expect(effectiveRampValues[effectiveRampValues.length - 1]).toBe(0.6);
    expect(Number(screen.getByTestId('ducking-factor-readout').textContent)).toBe(1);
    expect(tabAudioEl.volume).toBeCloseTo(1, 3);
    expect(screen.queryByText('Đang giảm nhạc')).not.toBeInTheDocument();
    expect(duckingHistory[duckingHistory.length - 1]).toBe(1);

    // 4. Live userVolume adjustment while ducked & fading: user lowers slider 0.60 -> 0.45
    streamRmsByTag.local = 0.25;
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(Number(screen.getByTestId('effective-music-volume-readout').textContent)).toBe(0.168);

    act(() => {
      setUserVolume(0.45);
    });
    // Ducked volume immediately reflects 0.45 * 0.28 = 0.126
    expect(Number(screen.getByTestId('effective-music-volume-readout').textContent)).toBe(0.126);

    streamRmsByTag.local = 0;
    act(() => {
      vi.advanceTimersByTime(100 + VOICE_DUCK_HOLD_MS + 600); // Halfway through fade-in (~0.64 factor)
    });
    const midAdjustedEffective = Number(
      screen.getByTestId('effective-music-volume-readout').textContent
    );
    expect(midAdjustedEffective).toBeGreaterThan(0.45 * 0.35);
    expect(midAdjustedEffective).toBeLessThan(0.45 * 0.9);

    act(() => {
      vi.advanceTimersByTime(650); // Finish fade-in
    });
    // Restores to exact updated userVolume = 0.45!
    expect(Number(screen.getByTestId('effective-music-volume-readout').textContent)).toBe(0.45);
    expect(Number(screen.getByTestId('ducking-factor-readout').textContent)).toBe(1);
  });

  it('immediately interrupts an in-progress fade-in ramp and drops straight back to 0.28 when speech resumes mid-fade', async () => {
    const { duckingHistory } = renderDuckingHarness(mockSocket, 0.8);

    await act(async () => {
      fireEvent.click(screen.getByTestId('voice-join-btn'));
      await Promise.resolve();
      await Promise.resolve();
    });

    // 1. Speak -> duck to 0.28
    streamRmsByTag.local = 0.21;
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(Number(screen.getByTestId('ducking-factor-readout').textContent)).toBe(0.28);

    // 2. Silence -> 100ms VAD tick + 3000ms hold + 600ms into 1200ms fade-in
    streamRmsByTag.local = 0;
    act(() => {
      vi.advanceTimersByTime(100 + VOICE_DUCK_HOLD_MS + 600);
    });

    const midFadeFactor = Number(screen.getByTestId('ducking-factor-readout').textContent);
    expect(midFadeFactor).toBeCloseTo(0.64, 2);
    expect(midFadeFactor).toBeGreaterThan(0.35);
    expect(midFadeFactor).toBeLessThan(0.9);

    // 3. Speaker resumes talking mid-fade -> immediately drops back to 0.28 on the very next 50ms tick with zero further upward step
    const historyLengthBeforeInterrupt = duckingHistory.length;
    streamRmsByTag.local = 0.26;
    act(() => {
      vi.advanceTimersByTime(50);
    });

    expect(Number(screen.getByTestId('ducking-factor-readout').textContent)).toBe(0.28);
    expect(duckingHistory.slice(historyLengthBeforeInterrupt)).toEqual([0.28]);
    expect(screen.getByText('Đang giảm nhạc')).toBeInTheDocument();

    // Verify old fade-in timer was completely cancelled (staying silent for 1000ms does NOT reach 1.0)
    streamRmsByTag.local = 0;
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(Number(screen.getByTestId('ducking-factor-readout').textContent)).toBe(0.28);

    // Full 3000ms hold + 1200ms fade-in after the second utterance restores to 1.0 cleanly
    act(() => {
      vi.advanceTimersByTime(3400);
    });
    expect(Number(screen.getByTestId('ducking-factor-readout').textContent)).toBe(1);
  });

  it('cancels timers and restores factor 1.0 immediately (0ms) when toggling "Tự giảm nhạc khi nói" OFF mid-hold or mid-fade', async () => {
    renderDuckingHarness(mockSocket, 0.55);

    await act(async () => {
      fireEvent.click(screen.getByTestId('voice-join-btn'));
      await Promise.resolve();
      await Promise.resolve();
    });

    // Case A: Toggle OFF mid-hold
    streamRmsByTag.local = 0.22;
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(Number(screen.getByTestId('ducking-factor-readout').textContent)).toBe(0.28);

    streamRmsByTag.local = 0;
    act(() => {
      vi.advanceTimersByTime(1500); // Halfway through 3000ms hold
    });
    expect(Number(screen.getByTestId('ducking-factor-readout').textContent)).toBe(0.28);

    act(() => {
      fireEvent.click(screen.getByTestId('auto-duck-toggle')); // OFF
    });
    expect(Number(screen.getByTestId('ducking-factor-readout').textContent)).toBe(1);
    expect(Number(screen.getByTestId('effective-music-volume-readout').textContent)).toBe(0.55);
    expect(screen.queryByText('Đang giảm nhạc')).not.toBeInTheDocument();

    // Advancing timers after toggle-off emits no stale ducking updates
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(Number(screen.getByTestId('ducking-factor-readout').textContent)).toBe(1);

    // Case B: Toggle back ON -> speak -> advance to mid-fade -> toggle OFF immediately restores 1.0
    act(() => {
      fireEvent.click(screen.getByTestId('auto-duck-toggle')); // ON
    });

    streamRmsByTag.local = 0.23;
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(Number(screen.getByTestId('ducking-factor-readout').textContent)).toBe(0.28);

    streamRmsByTag.local = 0;
    act(() => {
      vi.advanceTimersByTime(100 + VOICE_DUCK_HOLD_MS + 600); // Mid-fade (~0.64)
    });
    const midFade = Number(screen.getByTestId('ducking-factor-readout').textContent);
    expect(midFade).toBeGreaterThan(0.35);
    expect(midFade).toBeLessThan(0.9);

    act(() => {
      fireEvent.click(screen.getByTestId('auto-duck-toggle')); // OFF mid-fade
    });
    expect(Number(screen.getByTestId('ducking-factor-readout').textContent)).toBe(1);
    expect(Number(screen.getByTestId('effective-music-volume-readout').textContent)).toBe(0.55);
  });

  it('safely releases ducking when a speaking remote peer leaves, and resets immediately (0ms) on reconnectVoice() or leaveVoice() mid-duck and mid-fade', async () => {
    mockSocket.emit.mockImplementation((event: string, ...args: unknown[]) => {
      if (event === 'voice:join') {
        const ack = args.find((a) => typeof a === 'function') as
          | ((res: VoiceJoinAck) => void)
          | undefined;
        ack?.({
          ok: true,
          peerSocketIds: ['socket-peer'],
          peers: [
            {
              socketId: 'socket-peer',
              userId: 'user-peer',
              nickname: 'Lan',
              isMuted: false,
              isDeafened: false,
            },
          ],
        });
      }
      return mockSocket;
    });

    renderDuckingHarness(mockSocket, 0.65, true);

    await act(async () => {
      fireEvent.click(screen.getByTestId('voice-join-btn'));
      await Promise.resolve();
      await Promise.resolve();
    });

    const pc = MockRTCPeerConnection.instances[0];
    expect(pc).toBeDefined();

    const remoteTrack = new FakeMediaStreamTrack('audio', 'Remote Peer Voice');
    const remoteStream = new FakeMediaStream([remoteTrack], 'remote');

    act(() => {
      pc.ontrack?.({
        streams: [remoteStream as unknown as MediaStream],
        track: remoteTrack as unknown as MediaStreamTrack,
      } as unknown as RTCTrackEvent);
      pc.connectionState = 'connected';
      pc.iceConnectionState = 'connected';
      pc.onconnectionstatechange?.();
    });

    // 1. Remote peer speaks while local mic is silent -> ducks to 0.28
    streamRmsByTag.local = 0;
    streamRmsByTag.remote = 0.28;
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(Number(screen.getByTestId('ducking-factor-readout').textContent)).toBe(0.28);

    // 2. Remote peer abruptly leaves mid-speech -> releases cleanly back to 1.0 (never stuck at 0.28)
    act(() => {
      mockSocket.triggerServerEvent('voice:peer-left', {
        socketId: 'socket-peer',
        userId: 'user-peer',
        nickname: 'Lan',
      });
    });

    act(() => {
      vi.advanceTimersByTime(100 + VOICE_DUCK_HOLD_MS + VOICE_DUCK_FADE_IN_MS + 100);
    });
    expect(Number(screen.getByTestId('ducking-factor-readout').textContent)).toBe(1);
    streamRmsByTag.remote = 0;

    // 3. Local speech -> advance to mid-fade -> 1-tap reconnectVoice() resets immediately (0ms) to 1.0
    streamRmsByTag.local = 0.24;
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(Number(screen.getByTestId('ducking-factor-readout').textContent)).toBe(0.28);

    streamRmsByTag.local = 0;
    act(() => {
      vi.advanceTimersByTime(100 + VOICE_DUCK_HOLD_MS + 500);
    });
    expect(Number(screen.getByTestId('ducking-factor-readout').textContent)).toBeGreaterThan(0.35);
    expect(Number(screen.getByTestId('ducking-factor-readout').textContent)).toBeLessThan(0.9);

    await act(async () => {
      fireEvent.click(screen.getByTestId('voice-reconnect-btn'));
      await Promise.resolve();
    });
    expect(Number(screen.getByTestId('ducking-factor-readout').textContent)).toBe(1);

    // 4. Re-duck via local speech -> advance to mid-fade -> leaveVoice() resets immediately (0ms) to 1.0
    streamRmsByTag.local = 0.24;
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(Number(screen.getByTestId('ducking-factor-readout').textContent)).toBe(0.28);

    streamRmsByTag.local = 0;
    act(() => {
      vi.advanceTimersByTime(100 + VOICE_DUCK_HOLD_MS + 600);
    });
    expect(Number(screen.getByTestId('ducking-factor-readout').textContent)).toBeCloseTo(0.64, 2);

    act(() => {
      fireEvent.click(screen.getByTestId('voice-leave-btn'));
    });
    expect(Number(screen.getByTestId('ducking-factor-readout').textContent)).toBe(1);
    expect(Number(screen.getByTestId('effective-music-volume-readout').textContent)).toBe(0.65);
  });
});
