import '@testing-library/jest-dom/vitest';
import React, { useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RoomContext,
  type RoomContextValue,
  type TypedClientSocket,
} from '../../../src/client/context/RoomContext.js';
import { CommsPanel } from '../../../src/client/features/comms/CommsPanel.js';
import {
  buildDefaultVoiceRtcConfig,
  useVoiceChat,
  type UseVoiceChatOptions,
} from '../../../src/client/features/comms/useVoiceChat.js';
import { VoiceChatBar } from '../../../src/client/features/comms/VoiceChatBar.js';
import {
  createPeerJsDriver,
  DEFAULT_FREE_STUN_URLS,
  parseConfiguredIceServers,
  type PeerJsInstanceLike,
} from '../../../src/client/transport/p2pSocketAdapter.js';
import type { Participant, RoomSnapshot, VoiceJoinAck } from '../../../src/shared/types.js';

type EventHandler = (...args: unknown[]) => void;

class MockSocket {
  public id: string;
  public connected = true;
  private listeners = new Map<string, Set<EventHandler>>();

  constructor(id = 'socket-self') {
    this.id = id;
  }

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

  public triggerServerEvent(event: string, payload?: unknown): void {
    const handlers = Array.from(this.listeners.get(event) ?? []);
    for (const fn of handlers) {
      fn(payload);
    }
  }
}

class StatefulFakeMediaStreamTrack {
  public kind: 'audio' | 'video';
  public enabled = true;
  public label: string;
  public readyState: MediaStreamTrackState = 'live';
  public onended: (() => void) | null = null;
  public onunmute: (() => void) | null = null;
  private listeners = new Map<string, Set<EventHandler>>();

  public stop = vi.fn(() => {
    this.readyState = 'ended';
  });

  constructor(kind: 'audio' | 'video' = 'audio', label = 'Fake Mic') {
    this.kind = kind;
    this.label = label;
  }

  public addEventListener(event: string, handler: EventHandler): void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(handler);
  }

  public removeEventListener(event: string, handler: EventHandler): void {
    this.listeners.get(event)?.delete(handler);
  }

  public simulateUnexpectedEnd(): void {
    this.readyState = 'ended';
    this.onended?.();
    for (const fn of Array.from(this.listeners.get('ended') ?? [])) {
      fn(new Event('ended'));
    }
  }

  public simulateUnmute(): void {
    this.onunmute?.();
    for (const fn of Array.from(this.listeners.get('unmute') ?? [])) {
      fn(new Event('unmute'));
    }
  }
}

class FakeMediaStream {
  private tracks: StatefulFakeMediaStreamTrack[];

  constructor(tracks: StatefulFakeMediaStreamTrack[] = []) {
    this.tracks = [...tracks];
  }

  public getTracks(): StatefulFakeMediaStreamTrack[] {
    return [...this.tracks];
  }

  public getAudioTracks(): StatefulFakeMediaStreamTrack[] {
    return this.tracks.filter((t) => t.kind === 'audio');
  }

  public getVideoTracks(): StatefulFakeMediaStreamTrack[] {
    return this.tracks.filter((t) => t.kind === 'video');
  }
}

class StatefulMockRTCRtpSender {
  public track: StatefulFakeMediaStreamTrack | null;
  public replaceTrack = vi.fn(async (nextTrack: StatefulFakeMediaStreamTrack | null) => {
    this.track = nextTrack;
  });

  constructor(track: StatefulFakeMediaStreamTrack | null) {
    this.track = track;
  }
}

class StatefulMockRTCPeerConnection {
  public static instances: StatefulMockRTCPeerConnection[] = [];
  private static nextSessionCounter = 1000;

  public readonly sessionId: string;
  public config: RTCConfiguration | undefined;
  public localDescription: RTCSessionDescriptionInit | null = null;
  public remoteDescription: RTCSessionDescriptionInit | null = null;
  public signalingState: RTCSignalingState = 'stable';
  public connectionState: RTCPeerConnectionState = 'new';
  public iceConnectionState: RTCIceConnectionState = 'new';

  public onicecandidate: ((event: RTCPeerConnectionIceEvent) => void) | null = null;
  public ontrack: ((event: RTCTrackEvent) => void) | null = null;
  public onconnectionstatechange: (() => void) | null = null;
  public oniceconnectionstatechange: (() => void) | null = null;

  public senders: StatefulMockRTCRtpSender[] = [];
  public offerOptionsHistory: Array<RTCOfferOptions | undefined> = [];
  public rollbackCount = 0;
  private sdpVersion = 1;

  public addTrack = vi.fn((track: StatefulFakeMediaStreamTrack, _stream: unknown) => {
    const sender = new StatefulMockRTCRtpSender(track);
    this.senders.push(sender);
    return sender as unknown as RTCRtpSender;
  });

  public getSenders = vi.fn(() => this.senders as unknown as RTCRtpSender[]);

  public restartIce = vi.fn(() => {});

  public createOffer = vi.fn(async (options?: RTCOfferOptions): Promise<RTCSessionDescriptionInit> => {
    this.offerOptionsHistory.push(options);
    this.sdpVersion += 1;
    const iceFlag = options?.iceRestart ? 'a=ice-options:trickle-restart\r\n' : '';
    return {
      type: 'offer',
      sdp: `v=0\r\no=- ${this.sessionId} ${this.sdpVersion} IN IP4 127.0.0.1\r\n${iceFlag}`,
    };
  });

  public createAnswer = vi.fn(async (): Promise<RTCSessionDescriptionInit> => {
    this.sdpVersion += 1;
    return {
      type: 'answer',
      sdp: `v=0\r\no=- ${this.sessionId} ${this.sdpVersion} IN IP4 127.0.0.1\r\n`,
    };
  });

  public setLocalDescription = vi.fn(async (desc: RTCSessionDescriptionInit): Promise<void> => {
    if (desc.type === 'rollback') {
      this.rollbackCount += 1;
      this.localDescription = null;
      this.signalingState = 'stable';
      return;
    }
    this.localDescription = desc;
    if (desc.type === 'offer') {
      this.signalingState = 'have-local-offer';
    } else if (desc.type === 'answer') {
      this.signalingState = 'stable';
    }
  });

  public setRemoteDescription = vi.fn(async (desc: RTCSessionDescriptionInit): Promise<void> => {
    if (desc.type === 'offer' && this.signalingState !== 'stable') {
      const err = new Error(`Failed to set remote offer sdp: Called in wrong state: ${this.signalingState}`);
      err.name = 'InvalidStateError';
      throw err;
    }
    if (desc.type === 'answer' && this.signalingState !== 'have-local-offer') {
      const err = new Error(`Failed to set remote answer sdp: Called in wrong state: ${this.signalingState}`);
      err.name = 'InvalidStateError';
      throw err;
    }
    this.remoteDescription = desc;
    if (desc.type === 'offer') {
      this.signalingState = 'have-remote-offer';
    } else if (desc.type === 'answer') {
      this.signalingState = 'stable';
    }
  });

  public addIceCandidate = vi.fn(async (_cand: RTCIceCandidateInit): Promise<void> => {});

  public close = vi.fn(() => {
    this.connectionState = 'closed';
    this.iceConnectionState = 'closed';
    this.signalingState = 'closed';
  });

  constructor(config?: RTCConfiguration) {
    this.config = config;
    StatefulMockRTCPeerConnection.nextSessionCounter += 1;
    this.sessionId = `sess-${StatefulMockRTCPeerConnection.nextSessionCounter}`;
    StatefulMockRTCPeerConnection.instances.push(this);
  }
}

let syntheticRmsAmplitude = 0;

class ControllableAudioContext {
  public static instances: ControllableAudioContext[] = [];
  public state: AudioContextState = 'running';

  public resume = vi.fn(async () => {
    this.state = 'running';
  });

  public suspend = vi.fn(async () => {
    this.state = 'suspended';
  });

  public close = vi.fn(async () => {
    this.state = 'closed';
  });

  public createMediaStreamSource = vi.fn(() => ({
    connect: vi.fn(),
    disconnect: vi.fn(),
  }));

  public createAnalyser = vi.fn(() => ({
    fftSize: 256,
    smoothingTimeConstant: 0.5,
    disconnect: vi.fn(),
    getFloatTimeDomainData: (buf: Float32Array) => {
      // Simulate real browser behavior where a suspended AudioContext leaves stale samples in buffer
      if (this.state === 'running') {
        buf.fill(syntheticRmsAmplitude);
      }
    },
  }));

  constructor() {
    ControllableAudioContext.instances.push(this);
  }
}

function buildRoomSnapshot(
  selfSocketId = 'socket-self',
  peerSocketId = 'socket-peer',
  peerInVoice = true
): RoomSnapshot {
  const now = Date.now();
  return {
    roomId: 'r-v18',
    name: 'Phòng Voice Tự Phục Hồi',
    createdAt: now,
    participants: [
      {
        socketId: selfSocketId,
        userId: 'user-self',
        nickname: 'Minh',
        joinedAt: now,
        inVoice: false,
        isMuted: false,
        isDeafened: false,
        isSharingTabAudio: false,
      },
      {
        socketId: peerSocketId,
        userId: 'user-peer',
        nickname: 'Lan',
        joinedAt: now + 10,
        inVoice: peerInVoice,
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
  };
}

function VoiceRecoveryTestView({ voiceOptions }: { voiceOptions?: UseVoiceChatOptions }) {
  const voice = useVoiceChat(undefined, voiceOptions);
  const dummyRef = React.useRef<HTMLAudioElement | null>(null);

  return (
    <VoiceChatBar
      inVoice={voice.inVoice}
      isJoining={voice.isJoining}
      isMuted={voice.isMuted}
      isDeafened={voice.isDeafened}
      voiceVolume={voice.voiceVolume}
      autoDuckEnabled={voice.autoDuckEnabled}
      isDuckingActive={voice.isDuckingActive}
      errorMessage={voice.errorMessage}
      onClearError={voice.clearError}
      peerStatuses={voice.peerStatuses}
      connectedCount={voice.connectedCount}
      isRecoveringVoice={voice.isRecoveringVoice}
      recoveryFailed={voice.recoveryFailed}
      onJoinVoice={() => {
        void voice.joinVoice();
      }}
      onLeaveVoice={voice.leaveVoice}
      onReconnectVoice={() => {
        void voice.reconnectVoice();
      }}
      onToggleMute={voice.toggleMute}
      onToggleDeafen={voice.toggleDeafen}
      onChangeVoiceVolume={voice.setVoiceVolume}
      onToggleAutoDuck={voice.toggleAutoDuck}
      audioContainerRef={voice.audioContainerRef}
      isSharingLocalTab={false}
      isStartingShare={false}
      isReceivingRemoteTab={false}
      activeStreamerName={null}
      activeStreamTitle={null}
      tabHintMessage={null}
      onClearTabHint={() => {}}
      onStartTabShare={() => {}}
      onStopTabShare={() => {}}
      remoteTabAudioRef={dummyRef}
    />
  );
}

function renderVoiceRecoveryHarness(
  mockSocket: MockSocket,
  options?: {
    voiceOptions?: UseVoiceChatOptions;
    initialRoom?: RoomSnapshot;
    useFullCommsPanel?: boolean;
  }
) {
  const duckingHistory: number[] = [];
  let updateParticipantsExternal!: (nextParticipants: Participant[]) => void;

  function Wrapper() {
    const [ducking, setDucking] = useState<number>(1);
    const [room, setRoom] = useState<RoomSnapshot>(
      () => options?.initialRoom ?? buildRoomSnapshot(mockSocket.id)
    );

    updateParticipantsExternal = (nextParticipants: Participant[]) => {
      setRoom((prev) => ({
        ...prev,
        participants: nextParticipants,
      }));
    };

    const handleSetDucking = (factor: number) => {
      duckingHistory.push(factor);
      setDucking(factor);
    };

    const value: RoomContextValue = {
      socket: mockSocket as unknown as TypedClientSocket,
      connected: mockSocket.connected,
      reconnecting: false,
      roomId: room.roomId,
      userId: 'user-self',
      nickname: 'Minh',
      room,
      clockOffsetMs: 0,
      rttMs: 6,
      audioDuckingFactor: ducking,
      setAudioDuckingFactor: handleSetDucking,
      joinRoom: vi.fn(),
      createRoom: vi.fn(),
      leaveRoom: vi.fn(),
      updateNickname: vi.fn(),
    };

    return (
      <RoomContext.Provider value={value}>
        <div data-testid="ducking-readout">{ducking}</div>
        {options?.useFullCommsPanel ? (
          <CommsPanel />
        ) : (
          <VoiceRecoveryTestView voiceOptions={options?.voiceOptions} />
        )}
      </RoomContext.Provider>
    );
  }

  const utils = render(<Wrapper />);
  return {
    ...utils,
    duckingHistory,
    setParticipants: (p: Participant[]) => updateParticipantsExternal(p),
  };
}

describe('T-18 — WebRTC Voice Chat Self-Healing Auto-Recovery & 1-Tap Reconnect', () => {
  let mockSocket: MockSocket;
  let getUserMediaMock: ReturnType<typeof vi.fn>;
  let mediaDevicesListeners: Map<string, Set<EventHandler>>;

  beforeEach(() => {
    window.localStorage.clear();
    syntheticRmsAmplitude = 0;
    StatefulMockRTCPeerConnection.instances = [];
    ControllableAudioContext.instances = [];
    mediaDevicesListeners = new Map();

    mockSocket = new MockSocket('socket-self');

    vi.stubGlobal('RTCPeerConnection', StatefulMockRTCPeerConnection);
    vi.stubGlobal('MediaStream', FakeMediaStream);
    vi.stubGlobal('AudioContext', ControllableAudioContext);

    getUserMediaMock = vi.fn(
      async () => new FakeMediaStream([new StatefulFakeMediaStreamTrack('audio', 'Primary Mic')])
    );

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      writable: true,
      value: {
        getUserMedia: getUserMediaMock,
        addEventListener: vi.fn((ev: string, fn: EventHandler) => {
          let set = mediaDevicesListeners.get(ev);
          if (!set) {
            set = new Set();
            mediaDevicesListeners.set(ev, set);
          }
          set.add(fn);
        }),
        removeEventListener: vi.fn((ev: string, fn: EventHandler) => {
          mediaDevicesListeners.get(ev)?.delete(fn);
        }),
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('performs ICE restart on sustained disconnected state and escalates to full RTCPeerConnection recreation on failed/timeout within <=5s', async () => {
    vi.useFakeTimers();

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

    renderVoiceRecoveryHarness(mockSocket, {
      voiceOptions: {
        disconnectedGraceMs: 400,
        iceRestartTimeoutMs: 700,
        recreateTimeoutMs: 900,
        retryBackoffBaseMs: 100,
        maxAutoRecoveryAttempts: 3,
      },
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('voice-join-btn'));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(StatefulMockRTCPeerConnection.instances).toHaveLength(1);
    const pc1 = StatefulMockRTCPeerConnection.instances[0];

    // Complete initial SDP answer + connected state
    await act(async () => {
      mockSocket.triggerServerEvent('voice:signal', {
        fromSocketId: 'socket-peer',
        fromNickname: 'Lan',
        type: 'answer',
        sdp: { type: 'answer', sdp: 'v=0\r\no=- peer-1 2 IN IP4 127.0.0.1\r\n' },
        signal: {
          type: 'answer',
          sdp: { type: 'answer', sdp: 'v=0\r\no=- peer-1 2 IN IP4 127.0.0.1\r\n' },
        },
      });
      await Promise.resolve();
      pc1.iceConnectionState = 'connected';
      pc1.connectionState = 'connected';
      pc1.oniceconnectionstatechange?.();
    });

    const statusBar = screen.getByTestId('voice-status-bar');
    expect(statusBar).toHaveAttribute('data-voice-connected-peers', '1');

    // 1. Brief transient disconnected (< 400ms grace) that immediately recovers -> NO ICE restart spam
    act(() => {
      pc1.iceConnectionState = 'disconnected';
      pc1.connectionState = 'disconnected';
      pc1.oniceconnectionstatechange?.();
      vi.advanceTimersByTime(200);
      pc1.iceConnectionState = 'connected';
      pc1.connectionState = 'connected';
      pc1.oniceconnectionstatechange?.();
      vi.advanceTimersByTime(500);
    });
    expect(pc1.restartIce).not.toHaveBeenCalled();
    expect(pc1.createOffer).toHaveBeenCalledTimes(1);

    // 2. Sustained disconnected (>= 400ms grace) -> triggers Step 1: ICE Restart offer ({ iceRestart: true })
    act(() => {
      pc1.iceConnectionState = 'disconnected';
      pc1.connectionState = 'disconnected';
      pc1.oniceconnectionstatechange?.();
    });

    expect(statusBar).toHaveAttribute('data-voice-connected-peers', '0');
    expect(screen.getByTestId('voice-recovery-status')).toHaveTextContent(
      'Đang tự kết nối lại âm thanh...'
    );

    await act(async () => {
      vi.advanceTimersByTime(420);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(pc1.restartIce).toHaveBeenCalledTimes(1);
    expect(pc1.offerOptionsHistory[pc1.offerOptionsHistory.length - 1]).toEqual({
      iceRestart: true,
    });

    // 3. ICE restart does not restore connection within 700ms (or peer fails) -> escalates to Step 2: Full Peer Recreation
    await act(async () => {
      vi.advanceTimersByTime(720);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(pc1.close).toHaveBeenCalledTimes(1);
    expect(StatefulMockRTCPeerConnection.instances).toHaveLength(2);
    const pc2 = StatefulMockRTCPeerConnection.instances[1];
    expect(pc2.senders).toHaveLength(1);
    expect(pc2.createOffer).toHaveBeenCalledTimes(1);

    // Answer arrives for recreated pc2 and connection recovers within <=5s total
    await act(async () => {
      mockSocket.triggerServerEvent('voice:signal', {
        fromSocketId: 'socket-peer',
        fromNickname: 'Lan',
        type: 'answer',
        sdp: { type: 'answer', sdp: 'v=0\r\no=- peer-2 2 IN IP4 127.0.0.1\r\n' },
        signal: {
          type: 'answer',
          sdp: { type: 'answer', sdp: 'v=0\r\no=- peer-2 2 IN IP4 127.0.0.1\r\n' },
        },
      });
      await Promise.resolve();
      pc2.iceConnectionState = 'connected';
      pc2.connectionState = 'connected';
      pc2.onconnectionstatechange?.();
    });

    expect(statusBar).toHaveAttribute('data-voice-connected-peers', '1');
    expect(statusBar).toHaveAttribute('data-voice-recovering', 'false');
    expect(statusBar).toHaveAttribute('data-voice-degraded', 'false');
  });

  it('enforces bounded retries without infinite loops, surfaces Vietnamese degraded status + voice-reconnect-btn, and recovers in 1 tap', async () => {
    vi.useFakeTimers();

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

    renderVoiceRecoveryHarness(mockSocket, {
      voiceOptions: {
        disconnectedGraceMs: 200,
        iceRestartTimeoutMs: 300,
        recreateTimeoutMs: 300,
        retryBackoffBaseMs: 50,
        maxAutoRecoveryAttempts: 3,
      },
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('voice-join-btn'));
      await Promise.resolve();
      await Promise.resolve();
    });

    // User mutes mic and sets custom volume before dropout (must be preserved across 1-tap reconnect)
    act(() => {
      fireEvent.click(screen.getByTestId('voice-mute-btn'));
      fireEvent.change(screen.getByTestId('voice-volume-slider'), { target: { value: '65' } });
    });

    const pcInitial = StatefulMockRTCPeerConnection.instances[0];
    act(() => {
      pcInitial.connectionState = 'connected';
      pcInitial.iceConnectionState = 'connected';
      pcInitial.onconnectionstatechange?.();
    });
    expect(screen.getByTestId('voice-status-bar')).toHaveAttribute('data-voice-connected-peers', '1');

    // Force peer into failed state and let all 3 bounded recovery attempts time out
    act(() => {
      pcInitial.connectionState = 'failed';
      pcInitial.iceConnectionState = 'failed';
      pcInitial.onconnectionstatechange?.();
    });

    for (let step = 0; step < 12; step++) {
      await act(async () => {
        vi.advanceTimersByTime(250);
        await Promise.resolve();
        await Promise.resolve();
      });
    }

    // 1 initial PC + exactly 3 bounded recreation attempts = 4 total instances
    const countAfterExhaustion = StatefulMockRTCPeerConnection.instances.length;
    expect(countAfterExhaustion).toBe(4);

    // Advance another 30 seconds: bounded retries MUST NOT spin or create any new peer connections
    await act(async () => {
      vi.advanceTimersByTime(30_000);
      await Promise.resolve();
    });
    expect(StatefulMockRTCPeerConnection.instances.length).toBe(countAfterExhaustion);

    // Degraded Vietnamese warning banner + 1-tap "Kết nối lại Voice" button are surfaced
    expect(screen.getByTestId('voice-degraded-banner')).toHaveTextContent(
      /Âm thanh Voice bị gián đoạn/
    );
    const reconnectBtn = screen.getByTestId('voice-reconnect-btn');
    expect(reconnectBtn).toHaveTextContent('Kết nối lại Voice');

    // Click 1-tap reconnect -> resets retry budget, re-emits voice:join, preserves mute & volume, and restores voice
    await act(async () => {
      fireEvent.click(reconnectBtn);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(StatefulMockRTCPeerConnection.instances.length).toBe(countAfterExhaustion + 1);
    const recoveredPc =
      StatefulMockRTCPeerConnection.instances[StatefulMockRTCPeerConnection.instances.length - 1];

    act(() => {
      const remoteStream = new FakeMediaStream([
        new StatefulFakeMediaStreamTrack('audio', 'Lan Mic'),
      ]);
      recoveredPc.ontrack?.({
        streams: [remoteStream as unknown as MediaStream],
        track: remoteStream.getAudioTracks()[0] as unknown as MediaStreamTrack,
      } as unknown as RTCTrackEvent);
      recoveredPc.connectionState = 'connected';
      recoveredPc.iceConnectionState = 'connected';
      recoveredPc.onconnectionstatechange?.();
    });

    expect(screen.getByTestId('voice-status-bar')).toHaveAttribute('data-voice-connected-peers', '1');
    expect(screen.queryByTestId('voice-degraded-banner')).not.toBeInTheDocument();
    expect(screen.getByTestId('voice-mute-btn')).toHaveAttribute('aria-pressed', 'true');
    const audioEl = document.querySelector(
      '[data-testid="voice-peer-audio-socket-peer"]'
    ) as HTMLAudioElement;
    expect(audioEl.volume).toBeCloseTo(0.65, 2);
  });

  it('resolves simultaneous SDP offer glare deterministically via polite rollback and impolite ignore without errors', async () => {
    // Part A: Polite peer ('socket-a' < 'socket-z') rolls back its local offer and answers remote offer
    const politeSocket = new MockSocket('socket-a');
    politeSocket.emit.mockImplementation((event: string, ...args: unknown[]) => {
      if (event === 'voice:join') {
        const ack = args.find((a) => typeof a === 'function') as
          | ((res: VoiceJoinAck) => void)
          | undefined;
        ack?.({
          ok: true,
          peerSocketIds: ['socket-z'],
          peers: [
            {
              socketId: 'socket-z',
              userId: 'user-peer',
              nickname: 'Lan',
              isMuted: false,
              isDeafened: false,
            },
          ],
        });
      }
      return politeSocket;
    });

    const politeRender = renderVoiceRecoveryHarness(politeSocket, {
      initialRoom: buildRoomSnapshot('socket-a', 'socket-z'),
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('voice-join-btn'));
    });

    await waitFor(() => {
      expect(StatefulMockRTCPeerConnection.instances).toHaveLength(1);
    });
    const politePc = StatefulMockRTCPeerConnection.instances[0];
    expect(politePc.signalingState).toBe('have-local-offer');

    // Simultaneous colliding offer arrives from 'socket-z' while politePc is in 'have-local-offer'
    await act(async () => {
      politeSocket.triggerServerEvent('voice:signal', {
        fromSocketId: 'socket-z',
        fromNickname: 'Lan',
        type: 'offer',
        sdp: { type: 'offer', sdp: 'v=0\r\no=- sess-z 2 IN IP4 127.0.0.1\r\n' },
        signal: {
          type: 'offer',
          sdp: { type: 'offer', sdp: 'v=0\r\no=- sess-z 2 IN IP4 127.0.0.1\r\n' },
        },
      });
    });

    await waitFor(() => {
      expect(politePc.rollbackCount).toBe(1);
      expect(politePc.signalingState).toBe('stable');
      expect(politeSocket.emit).toHaveBeenCalledWith(
        'voice:signal',
        expect.objectContaining({
          targetSocketId: 'socket-z',
          type: 'answer',
        })
      );
    });

    // Stale answer arriving when already 'stable' is safely ignored without throwing InvalidStateError
    await act(async () => {
      politeSocket.triggerServerEvent('voice:signal', {
        fromSocketId: 'socket-z',
        fromNickname: 'Lan',
        type: 'answer',
        sdp: { type: 'answer', sdp: 'v=0\r\no=- sess-z 3 IN IP4 127.0.0.1\r\n' },
        signal: {
          type: 'answer',
          sdp: { type: 'answer', sdp: 'v=0\r\no=- sess-z 3 IN IP4 127.0.0.1\r\n' },
        },
      });
    });
    expect(politePc.signalingState).toBe('stable');

    politeRender.unmount();
    StatefulMockRTCPeerConnection.instances = [];

    // Part B: Impolite peer ('socket-z' > 'socket-a') ignores colliding offer and completes on answer
    const impoliteSocket = new MockSocket('socket-z');
    impoliteSocket.emit.mockImplementation((event: string, ...args: unknown[]) => {
      if (event === 'voice:join') {
        const ack = args.find((a) => typeof a === 'function') as
          | ((res: VoiceJoinAck) => void)
          | undefined;
        ack?.({
          ok: true,
          peerSocketIds: ['socket-a'],
          peers: [
            {
              socketId: 'socket-a',
              userId: 'user-peer',
              nickname: 'Minh',
              isMuted: false,
              isDeafened: false,
            },
          ],
        });
      }
      return impoliteSocket;
    });

    renderVoiceRecoveryHarness(impoliteSocket, {
      initialRoom: buildRoomSnapshot('socket-z', 'socket-a'),
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('voice-join-btn'));
    });

    await waitFor(() => {
      expect(StatefulMockRTCPeerConnection.instances).toHaveLength(1);
    });
    const impolitePc = StatefulMockRTCPeerConnection.instances[0];
    expect(impolitePc.signalingState).toBe('have-local-offer');

    // Colliding offer from polite peer 'socket-a' is ignored cleanly
    await act(async () => {
      impoliteSocket.triggerServerEvent('voice:signal', {
        fromSocketId: 'socket-a',
        fromNickname: 'Minh',
        type: 'offer',
        sdp: { type: 'offer', sdp: 'v=0\r\no=- sess-a 2 IN IP4 127.0.0.1\r\n' },
        signal: {
          type: 'offer',
          sdp: { type: 'offer', sdp: 'v=0\r\no=- sess-a 2 IN IP4 127.0.0.1\r\n' },
        },
      });
    });

    expect(impolitePc.rollbackCount).toBe(0);
    expect(impolitePc.setRemoteDescription).not.toHaveBeenCalled();
    expect(impolitePc.signalingState).toBe('have-local-offer');

    // Polite peer's answer arrives and completes negotiation
    await act(async () => {
      impoliteSocket.triggerServerEvent('voice:signal', {
        fromSocketId: 'socket-a',
        fromNickname: 'Minh',
        type: 'answer',
        sdp: { type: 'answer', sdp: 'v=0\r\no=- sess-a 3 IN IP4 127.0.0.1\r\n' },
        signal: {
          type: 'answer',
          sdp: { type: 'answer', sdp: 'v=0\r\no=- sess-a 3 IN IP4 127.0.0.1\r\n' },
        },
      });
    });

    await waitFor(() => {
      expect(impolitePc.signalingState).toBe('stable');
      expect(impolitePc.setRemoteDescription).toHaveBeenCalledTimes(1);
    });
  });

  it('auto-reacquires microphone via getUserMedia and calls sender.replaceTrack when local mic track ends while preserving isMuted', async () => {
    const firstMicTrack = new StatefulFakeMediaStreamTrack('audio', 'Bluetooth Headset Mic');
    const replacementMicTrack = new StatefulFakeMediaStreamTrack('audio', 'Built-in Laptop Mic');
    getUserMediaMock
      .mockResolvedValueOnce(new FakeMediaStream([firstMicTrack]))
      .mockResolvedValueOnce(new FakeMediaStream([replacementMicTrack]));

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

    renderVoiceRecoveryHarness(mockSocket, {
      voiceOptions: {
        micRetryMaxAttempts: 2,
        micRetryDelayMs: 25,
      },
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('voice-join-btn'));
    });

    await waitFor(() => {
      expect(StatefulMockRTCPeerConnection.instances).toHaveLength(1);
    });
    const pc = StatefulMockRTCPeerConnection.instances[0];
    const sender = pc.senders[0];
    expect(sender.track).toBe(firstMicTrack);

    // Mute mic before headset unplugs
    fireEvent.click(screen.getByTestId('voice-mute-btn'));
    expect(firstMicTrack.enabled).toBe(false);

    // Simulate Bluetooth headset disconnecting unexpectedly (track 'ended')
    await act(async () => {
      firstMicTrack.simulateUnexpectedEnd();
    });

    await waitFor(() => {
      expect(getUserMediaMock).toHaveBeenCalledTimes(2);
      expect(sender.replaceTrack).toHaveBeenCalledWith(replacementMicTrack);
    });

    // Mute state MUST be preserved on the newly acquired microphone track
    expect(replacementMicTrack.enabled).toBe(false);
    expect(screen.queryByTestId('voice-error-banner')).not.toBeInTheDocument();
  });

  it('auto-resumes suspended AudioContext and paused remote <audio> on visibilitychange and releases ducking back to 1.0 without sticking at 0.28', async () => {
    vi.useFakeTimers();

    mockSocket.emit.mockImplementation((event: string, ...args: unknown[]) => {
      if (event === 'voice:join') {
        const ack = args.find((a) => typeof a === 'function') as
          | ((res: VoiceJoinAck) => void)
          | undefined;
        ack?.({
          ok: true,
          peerSocketIds: ['socket-peer'],
          peers: [],
        });
      }
      return mockSocket;
    });

    renderVoiceRecoveryHarness(mockSocket);

    await act(async () => {
      fireEvent.click(screen.getByTestId('voice-join-btn'));
      await Promise.resolve();
      await Promise.resolve();
    });

    const pc = StatefulMockRTCPeerConnection.instances[0];
    const remoteTrack = new StatefulFakeMediaStreamTrack('audio', 'Remote Mic');
    const remoteStream = new FakeMediaStream([remoteTrack]);

    act(() => {
      pc.ontrack?.({
        streams: [remoteStream as unknown as MediaStream],
        track: remoteTrack as unknown as MediaStreamTrack,
      } as unknown as RTCTrackEvent);
      pc.connectionState = 'connected';
      pc.iceConnectionState = 'connected';
      pc.onconnectionstatechange?.();
    });

    const remoteAudioEl = document.querySelector(
      '[data-testid="voice-peer-audio-socket-peer"]'
    ) as HTMLAudioElement;
    expect(remoteAudioEl).toBeTruthy();

    let audioPausedState = false;
    const playSpy = vi.fn(async () => {
      audioPausedState = false;
    });
    Object.defineProperty(remoteAudioEl, 'paused', {
      configurable: true,
      get: () => audioPausedState,
    });
    Object.defineProperty(remoteAudioEl, 'play', {
      configurable: true,
      writable: true,
      value: playSpy,
    });

    // 1. Trigger active speech so music ducks to 0.28
    syntheticRmsAmplitude = 0.25;
    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(screen.getByTestId('ducking-readout')).toHaveTextContent('0.28');

    // 2. Mobile OS / backgrounding suspends AudioContext & pauses remote <audio> mid-speech
    // (while hidden, browser blocks background AudioContext.resume() until tab becomes visible again)
    const audioCtx = ControllableAudioContext.instances[ControllableAudioContext.instances.length - 1];
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'hidden',
    });
    audioCtx.resume.mockImplementation(async () => {
      if (document.visibilityState === 'visible') {
        audioCtx.state = 'running';
      }
    });

    act(() => {
      audioCtx.state = 'suspended';
      audioPausedState = true;
    });

    // VAD loop sees suspended AudioContext and MUST release ducking (3s hold + 1.2s smooth fade-in) back to 1.0 instead of sticking at 0.28
    act(() => {
      vi.advanceTimersByTime(2500);
    });
    expect(screen.getByTestId('ducking-readout')).toHaveTextContent('0.28');

    act(() => {
      vi.advanceTimersByTime(1150);
    });
    const suspendedMidFade = Number(screen.getByTestId('ducking-readout').textContent);
    expect(suspendedMidFade).toBeGreaterThan(0.35);
    expect(suspendedMidFade).toBeLessThan(0.9);

    act(() => {
      vi.advanceTimersByTime(700);
    });
    expect(screen.getByTestId('ducking-readout')).toHaveTextContent('1');

    // 3. Returning tab to foreground (visibilitychange -> 'visible') resumes AudioContext & replays paused remote <audio>
    syntheticRmsAmplitude = 0;
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });

    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });

    expect(audioCtx.resume).toHaveBeenCalled();
    expect(audioCtx.state).toBe('running');
    expect(playSpy).toHaveBeenCalled();
    expect(audioPausedState).toBe(false);
  });

  it('re-joins voice mesh automatically on socket disconnect + reconnect and reconciles missing inVoice peers from room.participants', async () => {
    vi.useFakeTimers();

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

    const { setParticipants } = renderVoiceRecoveryHarness(mockSocket, {
      voiceOptions: {
        meshReconcileGraceMs: 300,
      },
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('voice-join-btn'));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(StatefulMockRTCPeerConnection.instances).toHaveLength(1);
    const pcBeforeDisconnect = StatefulMockRTCPeerConnection.instances[0];
    act(() => {
      pcBeforeDisconnect.connectionState = 'connected';
      pcBeforeDisconnect.iceConnectionState = 'connected';
      pcBeforeDisconnect.onconnectionstatechange?.();
    });

    // Mute mic so we can verify mute state is sent on automatic voice:join reconnect
    fireEvent.click(screen.getByTestId('voice-mute-btn'));

    // Simulate Socket.IO transport disconnect & reconnect with a brand-new socket.id ('socket-z-new')
    await act(async () => {
      mockSocket.id = 'socket-z-new';
      mockSocket.triggerServerEvent('connect');
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(pcBeforeDisconnect.close).toHaveBeenCalledTimes(1);
    expect(mockSocket.emit).toHaveBeenCalledWith(
      'voice:join',
      { isMuted: true, isDeafened: false },
      expect.any(Function)
    );
    expect(StatefulMockRTCPeerConnection.instances).toHaveLength(2);

    // Also verify room.participants mesh reconciliation for a newly discovered inVoice peer ('socket-a-missing')
    // Since 'socket-z-new' > 'socket-a-missing', impolite side initiates the missing offer after grace window!
    act(() => {
      const now = Date.now();
      setParticipants([
        {
          socketId: 'socket-z-new',
          userId: 'user-self',
          nickname: 'Minh',
          joinedAt: now,
          inVoice: true,
          isMuted: true,
          isDeafened: false,
          isSharingTabAudio: false,
        },
        {
          socketId: 'socket-peer',
          userId: 'user-peer',
          nickname: 'Lan',
          joinedAt: now,
          inVoice: true,
          isMuted: false,
          isDeafened: false,
          isSharingTabAudio: false,
        },
        {
          socketId: 'socket-a-missing',
          userId: 'user-hung',
          nickname: 'Hùng',
          joinedAt: now,
          inVoice: true,
          isMuted: false,
          isDeafened: false,
          isSharingTabAudio: false,
        },
      ]);
    });

    await act(async () => {
      vi.advanceTimersByTime(350);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(StatefulMockRTCPeerConnection.instances).toHaveLength(3);
    expect(mockSocket.emit).toHaveBeenCalledWith(
      'voice:signal',
      expect.objectContaining({
        targetSocketId: 'socket-a-missing',
        type: 'offer',
      })
    );
  });

  it('merges redundant free STUN servers with VITE_ICE_SERVERS_JSON and triggers bounded peer.reconnect() on PeerJS broker disconnect', async () => {
    vi.useFakeTimers();

    // 1. Verify parseConfiguredIceServers & buildDefaultVoiceRtcConfig
    const defaultServers = parseConfiguredIceServers('');
    expect(defaultServers).toEqual([{ urls: DEFAULT_FREE_STUN_URLS }]);
    expect(DEFAULT_FREE_STUN_URLS).toContain('stun:stun.cloudflare.com:3478');

    const customTurnJson = JSON.stringify([
      {
        urls: 'turn:turn.example.org:3478',
        username: 'demo',
        credential: 'secret',
      },
    ]);
    const mergedServers = parseConfiguredIceServers(customTurnJson);
    expect(mergedServers).toHaveLength(2);
    expect(mergedServers[0]).toEqual({ urls: DEFAULT_FREE_STUN_URLS });
    expect(mergedServers[1]).toEqual({
      urls: 'turn:turn.example.org:3478',
      username: 'demo',
      credential: 'secret',
    });

    // Malformed JSON safely falls back to free STUN defaults
    expect(parseConfiguredIceServers('{not-valid-json')).toEqual([
      { urls: DEFAULT_FREE_STUN_URLS },
    ]);
    expect(buildDefaultVoiceRtcConfig(customTurnJson).iceServers).toHaveLength(2);

    // 2. Verify createPeerJsDriver bounded peer.reconnect() behavior
    class FakePeerJsInstance implements PeerJsInstanceLike {
      public static latest: FakePeerJsInstance | null = null;
      public destroyed = false;
      public disconnected = false;
      private handlers = new Map<string, Set<(...args: any[]) => void>>();

      public reconnect = vi.fn(() => {
        // Remains disconnected until broker emits 'open'
      });

      public destroy = vi.fn(() => {
        this.destroyed = true;
      });

      public connect = vi.fn(() => ({
        peer: 'remote',
        open: true,
        send: vi.fn(),
        close: vi.fn(),
        on: vi.fn(),
      }));

      constructor(public readonly id: string) {
        FakePeerJsInstance.latest = this;
        queueMicrotask(() => {
          this.emit('open', id);
        });
      }

      public on(event: string, handler: (...args: any[]) => void): void {
        let set = this.handlers.get(event);
        if (!set) {
          set = new Set();
          this.handlers.set(event, set);
        }
        set.add(handler);
      }

      public emit(event: string, ...args: any[]): void {
        for (const fn of Array.from(this.handlers.get(event) ?? [])) {
          fn(...args);
        }
      }
    }

    const driver = createPeerJsDriver({
      peerCtor: FakePeerJsInstance,
      maxReconnectAttempts: 3,
      reconnectBaseDelayMs: 100,
    });

    const node = await driver.acquirePeer('nnc-v1-r-7k2-host');
    const rawPeer = FakePeerJsInstance.latest!;
    expect(rawPeer).toBeTruthy();

    const disconnectedSpy = vi.fn();
    node.onDisconnected(disconnectedSpy);

    // Simulate PeerJS cloud broker dropping idle WebSocket
    rawPeer.disconnected = true;
    rawPeer.emit('disconnected');

    expect(disconnectedSpy).toHaveBeenCalledTimes(1);
    // Attempt 1 fires immediately
    expect(rawPeer.reconnect).toHaveBeenCalledTimes(1);

    // Attempt 2 fires after 100ms backoff; Attempt 3 fires after 200ms backoff
    vi.advanceTimersByTime(110);
    expect(rawPeer.reconnect).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(210);
    expect(rawPeer.reconnect).toHaveBeenCalledTimes(3);

    // Bounded at 3 attempts: advancing another 10s or emitting 'disconnected' again does NOT call reconnect()
    vi.advanceTimersByTime(10_000);
    rawPeer.emit('disconnected');
    expect(rawPeer.reconnect).toHaveBeenCalledTimes(3);

    // Once 'open' fires again, retry budget resets; once node.destroy() is called, reconnect() is never called
    rawPeer.disconnected = false;
    rawPeer.emit('open', 'nnc-v1-r-7k2-host');

    node.destroy();
    rawPeer.disconnected = true;
    rawPeer.emit('disconnected');
    vi.advanceTimersByTime(5_000);
    expect(rawPeer.reconnect).toHaveBeenCalledTimes(3);
  });
});
