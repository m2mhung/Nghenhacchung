import '@testing-library/jest-dom/vitest';
import React, { useState } from 'react';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RoomContext,
  type RoomContextValue,
  type TypedClientSocket,
} from '../../../src/client/context/RoomContext.js';
import { CommsPanel } from '../../../src/client/features/comms/CommsPanel.js';
import { useLivingRoomFeed } from '../../../src/client/features/living-room/feed.js';
import { setRoomLayout } from '../../../src/client/features/living-room/layoutStore.js';
import { MISSING_TAB_AUDIO_HINT } from '../../../src/client/features/comms/useTabAudioShare.js';
import type { RoomSnapshot, VoiceJoinAck } from '../../../src/shared/types.js';

type EventHandler = (...args: unknown[]) => void;

class MockSocket {
  public id = 'socket-self';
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
  public stop = vi.fn(() => {});

  constructor(kind: 'audio' | 'video' = 'audio', label = 'Fake Mic') {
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
  public static deferredSetRemoteDescription: (() => Promise<void>) | null = null;

  public config: RTCConfiguration | undefined;
  public localDescription: RTCSessionDescriptionInit | null = null;
  public remoteDescription: RTCSessionDescriptionInit | null = null;
  public connectionState: RTCPeerConnectionState = 'new';
  public iceConnectionState: RTCIceConnectionState = 'new';

  public onicecandidate: ((event: RTCPeerConnectionIceEvent) => void) | null = null;
  public ontrack: ((event: RTCTrackEvent) => void) | null = null;
  public onconnectionstatechange: (() => void) | null = null;
  public oniceconnectionstatechange: (() => void) | null = null;

  public addedTracks: Array<{ track: unknown; stream: unknown }> = [];
  public callOrder: string[] = [];

  public addTrack = vi.fn((track: unknown, stream: unknown) => {
    this.addedTracks.push({ track, stream });
    return {} as RTCRtpSender;
  });

  public createOffer = vi.fn(async (): Promise<RTCSessionDescriptionInit> => {
    this.callOrder.push('createOffer');
    return { type: 'offer', sdp: 'v=0\r\no=- offer 1 IN IP4 127.0.0.1\r\n' };
  });

  public createAnswer = vi.fn(async (): Promise<RTCSessionDescriptionInit> => {
    this.callOrder.push('createAnswer');
    return { type: 'answer', sdp: 'v=0\r\no=- answer 1 IN IP4 127.0.0.1\r\n' };
  });

  public setLocalDescription = vi.fn(async (desc: RTCSessionDescriptionInit): Promise<void> => {
    this.callOrder.push(`setLocalDescription:${desc.type}`);
    this.localDescription = desc;
  });

  public setRemoteDescription = vi.fn(async (desc: RTCSessionDescriptionInit): Promise<void> => {
    this.callOrder.push(`setRemoteDescription:start:${desc.type}`);
    if (MockRTCPeerConnection.deferredSetRemoteDescription) {
      await MockRTCPeerConnection.deferredSetRemoteDescription();
    }
    this.remoteDescription = desc;
    this.callOrder.push(`setRemoteDescription:done:${desc.type}`);
  });

  public addIceCandidate = vi.fn(async (cand: RTCIceCandidateInit): Promise<void> => {
    this.callOrder.push(`addIceCandidate:${cand.candidate}`);
  });

  public close = vi.fn(() => {
    this.connectionState = 'closed';
  });

  constructor(config?: RTCConfiguration) {
    this.config = config;
    MockRTCPeerConnection.instances.push(this);
  }
}

let currentSyntheticRmsAmplitude = 0;

class MockAudioContext {
  public state: AudioContextState = 'running';
  public resume = vi.fn(async () => {
    this.state = 'running';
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
      buf.fill(currentSyntheticRmsAmplitude);
    },
  }));
}

function buildSnapshot(): RoomSnapshot {
  const now = Date.now();
  return {
    roomId: 'phong-voice-test',
    name: 'Phòng Voice P2P',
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
  };
}

function renderHarness(mockSocket: MockSocket, initialDucking = 1) {
  const duckingHistory: number[] = [];

  function Wrapper() {
    const [ducking, setDucking] = useState<number>(initialDucking);
    const [room] = useState<RoomSnapshot>(() => buildSnapshot());

    const handleSetDucking = (factor: number) => {
      duckingHistory.push(factor);
      setDucking(factor);
    };

    const value: RoomContextValue = {
      socket: mockSocket as unknown as TypedClientSocket,
      connected: true,
      reconnecting: false,
      roomId: room.roomId,
      userId: 'user-self',
      nickname: 'Minh',
      room,
      clockOffsetMs: 0,
      rttMs: 8,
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
        <CommsPanel />
      </RoomContext.Provider>
    );
  }

  const utils = render(<Wrapper />);
  return { ...utils, duckingHistory };
}

describe('WebRTC Voice Chat, Early ICE Buffering, Auto-Ducking & Live Tab Audio Share', () => {
  let mockSocket: MockSocket;
  let getUserMediaMock: ReturnType<typeof vi.fn>;
  let getDisplayMediaMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    window.localStorage.clear();
    window.__ngheNhacTabAudioStream = null;
    currentSyntheticRmsAmplitude = 0;
    MockRTCPeerConnection.instances = [];
    MockRTCPeerConnection.deferredSetRemoteDescription = null;

    mockSocket = new MockSocket();

    vi.stubGlobal('RTCPeerConnection', MockRTCPeerConnection);
    vi.stubGlobal('MediaStream', FakeMediaStream);
    vi.stubGlobal('AudioContext', MockAudioContext);

    getUserMediaMock = vi.fn(async () => new FakeMediaStream([new FakeMediaStreamTrack('audio')]));
    getDisplayMediaMock = vi.fn(
      async () =>
        new FakeMediaStream([
          new FakeMediaStreamTrack('video', 'Tab Video'),
          new FakeMediaStreamTrack('audio', 'ZingMP3 Tab'),
        ])
    );

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      writable: true,
      value: {
        getUserMedia: getUserMediaMock,
        getDisplayMedia: getDisplayMediaMock,
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('joins voice, initiates SDP offer to existing voice peers, updates data-voice-connected-peers, and syncs mute/deafen/volume', async () => {
    const localMicTrack = new FakeMediaStreamTrack('audio', 'Built-in Mic');
    getUserMediaMock.mockResolvedValueOnce(new FakeMediaStream([localMicTrack]));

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

    renderHarness(mockSocket);

    const statusBar = screen.getByTestId('voice-status-bar');
    expect(statusBar).toHaveAttribute('data-voice-connected-peers', '0');

    // Click Join Voice
    await act(async () => {
      fireEvent.click(screen.getByTestId('voice-join-btn'));
    });

    expect(getUserMediaMock).toHaveBeenCalledWith({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });

    // Newly joined peer initiates SDP offer to existing peer 'socket-peer'
    await waitFor(() => {
      expect(MockRTCPeerConnection.instances).toHaveLength(1);
      expect(mockSocket.emit).toHaveBeenCalledWith(
        'voice:signal',
        expect.objectContaining({
          targetSocketId: 'socket-peer',
          type: 'offer',
          signal: expect.objectContaining({ type: 'offer' }),
        })
      );
    });

    const pc = MockRTCPeerConnection.instances[0];
    expect(pc.addedTracks).toHaveLength(1);

    // Simulate remote audio track arriving + ICE connection becoming 'connected'
    const remoteStream = new FakeMediaStream([new FakeMediaStreamTrack('audio', 'Remote Peer Mic')]);
    act(() => {
      pc.ontrack?.({
        streams: [remoteStream as unknown as MediaStream],
        track: remoteStream.getAudioTracks()[0] as unknown as MediaStreamTrack,
      } as unknown as RTCTrackEvent);
      pc.connectionState = 'connected';
      pc.onconnectionstatechange?.();
    });

    expect(statusBar).toHaveAttribute('data-voice-connected-peers', '1');

    const remoteAudioEl = document.querySelector(
      '[data-testid="voice-peer-audio-socket-peer"]'
    ) as HTMLAudioElement;
    expect(remoteAudioEl).toBeTruthy();
    expect(remoteAudioEl.muted).toBe(false);
    expect(remoteAudioEl.volume).toBe(1);

    // Toggle Mic Mute -> disables local audio track & emits voice:state
    fireEvent.click(screen.getByTestId('voice-mute-btn'));
    expect(localMicTrack.enabled).toBe(false);
    expect(mockSocket.emit).toHaveBeenCalledWith('voice:state', {
      isMuted: true,
      isDeafened: false,
    });

    // Toggle Deafen -> mutes remote <audio> element & emits voice:state
    fireEvent.click(screen.getByTestId('voice-deafen-btn'));
    expect(remoteAudioEl.muted).toBe(true);
    expect(mockSocket.emit).toHaveBeenCalledWith('voice:state', {
      isMuted: true,
      isDeafened: true,
    });

    // Adjust Voice Volume slider to 45% -> updates remote <audio> volume independently
    fireEvent.change(screen.getByTestId('voice-volume-slider'), { target: { value: '45' } });
    expect(remoteAudioEl.volume).toBeCloseTo(0.45, 2);

    // One person's own volume (living room) comes on top of it
    act(() => setRoomLayout('living'));
    const { result: feed } = renderHook(() => useLivingRoomFeed());
    const setPeerVolume = (volume: number) => act(() => feed.current.comms!.setPeerVolume('socket-peer', volume));
    fireEvent.click(screen.getByTestId('voice-deafen-btn'));
    setPeerVolume(0.5);
    expect(feed.current.comms!.peerVolumes).toEqual({ 'socket-peer': 0.5 });
    expect(remoteAudioEl.muted).toBe(false);
    expect(remoteAudioEl.volume).toBeCloseTo(0.225, 3);
    fireEvent.change(screen.getByTestId('voice-volume-slider'), { target: { value: '100' } });
    expect(remoteAudioEl.volume).toBeCloseTo(0.5, 2);

    // Zero also mutes, because iPhones ignore the volume; hearing everybody again must not undo it
    setPeerVolume(0);
    expect(remoteAudioEl.muted).toBe(true);
    fireEvent.click(screen.getByTestId('voice-deafen-btn'));
    fireEvent.click(screen.getByTestId('voice-deafen-btn'));
    expect(remoteAudioEl.muted).toBe(true);
    setPeerVolume(1);
    expect(remoteAudioEl.muted).toBe(false);
    act(() => setRoomLayout('classic'));
    expect(feed.current.comms).toBeNull();
  });

  it('answers incoming SDP offers and buffers early ICE candidates until setRemoteDescription resolves', async () => {
    mockSocket.emit.mockImplementation((event: string, ...args: unknown[]) => {
      if (event === 'voice:join') {
        const ack = args.find((a) => typeof a === 'function') as
          | ((res: VoiceJoinAck) => void)
          | undefined;
        ack?.({ ok: true, peerSocketIds: [], peers: [] });
      }
      return mockSocket;
    });

    let resolveRemoteDesc!: () => void;
    MockRTCPeerConnection.deferredSetRemoteDescription = () =>
      new Promise<void>((resolve) => {
        resolveRemoteDesc = resolve;
      });

    renderHarness(mockSocket);

    await act(async () => {
      fireEvent.click(screen.getByTestId('voice-join-btn'));
    });

    // 1. Early ICE candidate arrives BEFORE offer!
    act(() => {
      mockSocket.triggerServerEvent('voice:signal', {
        fromSocketId: 'socket-late-peer',
        fromNickname: 'Hải',
        type: 'ice-candidate',
        candidate: { candidate: 'candidate:early-1', sdpMid: '0' },
        signal: {
          type: 'ice-candidate',
          candidate: { candidate: 'candidate:early-1', sdpMid: '0' },
        },
      });
    });

    expect(MockRTCPeerConnection.instances).toHaveLength(1);
    const pc = MockRTCPeerConnection.instances[0];
    // Must NOT call addIceCandidate before remoteDescription is set!
    expect(pc.addIceCandidate).not.toHaveBeenCalled();

    // 2. Incoming SDP Offer arrives from 'socket-late-peer'
    await act(async () => {
      mockSocket.triggerServerEvent('voice:signal', {
        fromSocketId: 'socket-late-peer',
        fromNickname: 'Hải',
        type: 'offer',
        sdp: { type: 'offer', sdp: 'v=0\r\no=peer\r\n' },
        signal: {
          type: 'offer',
          sdp: { type: 'offer', sdp: 'v=0\r\no=peer\r\n' },
        },
      });
    });

    await waitFor(() => {
      expect(pc.setRemoteDescription).toHaveBeenCalledTimes(1);
    });

    // 3. Another early ICE candidate arrives WHILE setRemoteDescription is still pending in-flight!
    await act(async () => {
      mockSocket.triggerServerEvent('voice:signal', {
        fromSocketId: 'socket-late-peer',
        fromNickname: 'Hải',
        type: 'ice-candidate',
        candidate: { candidate: 'candidate:early-2', sdpMid: '0' },
        signal: {
          type: 'ice-candidate',
          candidate: { candidate: 'candidate:early-2', sdpMid: '0' },
        },
      });
    });

    expect(pc.addIceCandidate).not.toHaveBeenCalled();

    // 4. Resolve setRemoteDescription -> buffered ICE candidates flush immediately in order, then answer is sent!
    await act(async () => {
      resolveRemoteDesc();
    });

    await waitFor(() => {
      expect(pc.addIceCandidate).toHaveBeenCalledTimes(2);
      expect(mockSocket.emit).toHaveBeenCalledWith(
        'voice:signal',
        expect.objectContaining({
          targetSocketId: 'socket-late-peer',
          type: 'answer',
          signal: expect.objectContaining({ type: 'answer' }),
        })
      );
    });

    expect(pc.callOrder).toEqual([
      'setRemoteDescription:start:offer',
      'setRemoteDescription:done:offer',
      'addIceCandidate:candidate:early-1',
      'addIceCandidate:candidate:early-2',
      'createAnswer',
      'setLocalDescription:answer',
    ]);
  });

  it('activates Auto-Ducking (0.28) + speaking indicator on voice activity, holds for 3s then smoothly fades back to 1.0 over 1.2s, and always resets to 1.0 on leave', async () => {
    vi.useFakeTimers();

    mockSocket.emit.mockImplementation((event: string, ...args: unknown[]) => {
      if (event === 'voice:join') {
        const ack = args.find((a) => typeof a === 'function') as
          | ((res: VoiceJoinAck) => void)
          | undefined;
        ack?.({ ok: true, peerSocketIds: [], peers: [] });
      }
      return mockSocket;
    });

    const { duckingHistory } = renderHarness(mockSocket);

    await act(async () => {
      fireEvent.click(screen.getByTestId('voice-join-btn'));
    });

    // Simulate active speech energy above threshold
    currentSyntheticRmsAmplitude = 0.18;
    act(() => {
      vi.advanceTimersByTime(150);
    });

    expect(screen.getByTestId('ducking-readout')).toHaveTextContent('0.28');
    expect(screen.getByTestId('participant-chip-socket-self')).toHaveAttribute(
      'data-speaking',
      'true'
    );

    // Silence for 2000ms (< 3000ms hold window) keeps music ducked steady at 0.28
    currentSyntheticRmsAmplitude = 0;
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.getByTestId('ducking-readout')).toHaveTextContent('0.28');

    // Mid-fade (~3650ms after silence started: 50ms next VAD tick + 3000ms hold + 600ms into 1200ms fade-in)
    act(() => {
      vi.advanceTimersByTime(1650);
    });
    const midFadeFactor = Number(screen.getByTestId('ducking-readout').textContent);
    expect(midFadeFactor).toBeGreaterThan(0.35);
    expect(midFadeFactor).toBeLessThan(0.9);

    // After full 3000ms hold + 1200ms fade-in completes, ducking smoothly restores to 1.0
    act(() => {
      vi.advanceTimersByTime(700);
    });
    expect(screen.getByTestId('ducking-readout')).toHaveTextContent('1');

    // Speak again so ducking drops to 0.28, then immediately click Leave Voice -> must reset to 1.0 immediately!
    currentSyntheticRmsAmplitude = 0.22;
    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(screen.getByTestId('ducking-readout')).toHaveTextContent('0.28');

    act(() => {
      fireEvent.click(screen.getByTestId('voice-leave-btn'));
    });

    expect(screen.getByTestId('ducking-readout')).toHaveTextContent('1');
    expect(duckingHistory[duckingHistory.length - 1]).toBe(1);
    expect(mockSocket.emit).toHaveBeenCalledWith('voice:leave');
  });

  it('shows a friendly Vietnamese banner without crashing when microphone permission is denied', async () => {
    const deniedErr = new Error('Permission denied');
    deniedErr.name = 'NotAllowedError';
    getUserMediaMock.mockRejectedValueOnce(deniedErr);

    renderHarness(mockSocket);

    await act(async () => {
      fireEvent.click(screen.getByTestId('voice-join-btn'));
    });

    const banner = screen.getByTestId('voice-error-banner');
    expect(banner).toHaveTextContent(/từ chối quyền micro/i);
    expect(screen.getByTestId('voice-join-btn')).toBeInTheDocument();
  });

  it('shares live browser tab audio, warns in Vietnamese when audio checkbox is missed, stops video tracks, and attaches remote stream', async () => {
    // 1. User forgets to tick "Share tab audio" -> video-only stream returned
    const forgottenVideoTrack = new FakeMediaStreamTrack('video', 'Window Video');
    getDisplayMediaMock.mockResolvedValueOnce(new FakeMediaStream([forgottenVideoTrack]));

    renderHarness(mockSocket);

    await act(async () => {
      fireEvent.click(screen.getByTestId('share-tab-audio-btn'));
    });

    expect(forgottenVideoTrack.stop).toHaveBeenCalled();
    expect(screen.getByTestId('tab-audio-hint')).toHaveTextContent(MISSING_TAB_AUDIO_HINT);
    expect(mockSocket.emit).not.toHaveBeenCalledWith('tab-audio:start', expect.anything(), expect.anything());

    // 2. User selects tab WITH audio -> video track stopped, audio streamed to room peers
    const tabVideoTrack = new FakeMediaStreamTrack('video', 'Tab Video');
    const tabAudioTrack = new FakeMediaStreamTrack('audio', 'Spotify Web');
    getDisplayMediaMock.mockResolvedValueOnce(new FakeMediaStream([tabVideoTrack, tabAudioTrack]));

    mockSocket.emit.mockImplementation((event: string, ...args: unknown[]) => {
      if (event === 'tab-audio:start') {
        const ack = args.find((a) => typeof a === 'function') as
          | ((res: { ok: boolean; peerSocketIds: string[] }) => void)
          | undefined;
        ack?.({ ok: true, peerSocketIds: ['socket-peer'] });
      }
      return mockSocket;
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('share-tab-audio-btn'));
    });

    expect(tabVideoTrack.stop).toHaveBeenCalled();
    expect(tabAudioTrack.stop).not.toHaveBeenCalled();
    expect(screen.getByTestId('share-tab-audio-btn')).toHaveTextContent('Dừng chia sẻ Tab');

    await waitFor(() => {
      expect(mockSocket.emit).toHaveBeenCalledWith(
        'tab-audio:signal',
        expect.objectContaining({
          targetSocketId: 'socket-peer',
          type: 'offer',
        })
      );
    });

    // Stop sharing when track ends natively
    act(() => {
      tabAudioTrack.onended?.();
    });
    expect(mockSocket.emit).toHaveBeenCalledWith('tab-audio:stop');
    expect(screen.getByTestId('share-tab-audio-btn')).toHaveTextContent('Chia sẻ âm thanh Tab');

    // 3. Listener side: incoming tab-audio:signal offer attaches MediaStream to <audio> & window.__ngheNhacTabAudioStream
    act(() => {
      mockSocket.triggerServerEvent('tab-audio:signal', {
        fromSocketId: 'socket-peer',
        fromNickname: 'Lan',
        type: 'offer',
        sdp: { type: 'offer', sdp: 'v=0\r\no=tab\r\n' },
        signal: { type: 'offer', sdp: { type: 'offer', sdp: 'v=0\r\no=tab\r\n' } },
      });
    });

    await waitFor(() => {
      expect(mockSocket.emit).toHaveBeenCalledWith(
        'tab-audio:signal',
        expect.objectContaining({
          targetSocketId: 'socket-peer',
          type: 'answer',
        })
      );
    });

    const listenerPc = MockRTCPeerConnection.instances[MockRTCPeerConnection.instances.length - 1];
    const incomingTabStream = new FakeMediaStream([new FakeMediaStreamTrack('audio', 'Remote Tab')]);

    act(() => {
      listenerPc.ontrack?.({
        streams: [incomingTabStream as unknown as MediaStream],
        track: incomingTabStream.getAudioTracks()[0] as unknown as MediaStreamTrack,
      } as unknown as RTCTrackEvent);
    });

    expect(window.__ngheNhacTabAudioStream).toBe(incomingTabStream);
  });

  it('buffers early ICE candidates on the offerer before SDP answer arrives, handles voice:peer-state & voice:peer-left, and supports toggling auto-duck off', async () => {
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

    renderHarness(mockSocket);

    await act(async () => {
      fireEvent.click(screen.getByTestId('voice-join-btn'));
    });

    await waitFor(() => {
      expect(MockRTCPeerConnection.instances).toHaveLength(1);
    });
    const pc = MockRTCPeerConnection.instances[0];

    // Early ICE candidate arrives from 'socket-peer' BEFORE their SDP answer arrives
    await act(async () => {
      mockSocket.triggerServerEvent('voice:signal', {
        fromSocketId: 'socket-peer',
        fromNickname: 'Lan',
        type: 'ice-candidate',
        candidate: { candidate: 'candidate:before-answer', sdpMid: '0' },
        signal: {
          type: 'ice-candidate',
          candidate: { candidate: 'candidate:before-answer', sdpMid: '0' },
        },
      });
    });
    expect(pc.addIceCandidate).not.toHaveBeenCalled();

    // SDP Answer arrives -> sets remote description AND flushes buffered ICE candidate
    await act(async () => {
      mockSocket.triggerServerEvent('voice:signal', {
        fromSocketId: 'socket-peer',
        fromNickname: 'Lan',
        type: 'answer',
        sdp: { type: 'answer', sdp: 'v=0\r\no=answer\r\n' },
        signal: {
          type: 'answer',
          sdp: { type: 'answer', sdp: 'v=0\r\no=answer\r\n' },
        },
      });
    });

    await waitFor(() => {
      expect(pc.setRemoteDescription).toHaveBeenCalledWith({
        type: 'answer',
        sdp: 'v=0\r\no=answer\r\n',
      });
      expect(pc.addIceCandidate).toHaveBeenCalledWith({
        candidate: 'candidate:before-answer',
        sdpMid: '0',
      });
    });

    // Mark peer ICE connected -> connected count is 1
    act(() => {
      pc.iceConnectionState = 'connected';
      pc.oniceconnectionstatechange?.();
    });
    expect(screen.getByTestId('voice-status-bar')).toHaveAttribute(
      'data-voice-connected-peers',
      '1'
    );

    // Peer toggles mute & deafen -> voice:peer-state updates participants-list immediately
    act(() => {
      mockSocket.triggerServerEvent('voice:peer-state', {
        socketId: 'socket-peer',
        isMuted: true,
        isDeafened: true,
      });
    });
    const peerChip = screen.getByTestId('participant-chip-socket-peer');
    expect(peerChip).toHaveAttribute('data-muted', 'true');
    expect(peerChip).toHaveAttribute('data-deafened', 'true');

    // Toggle auto-duck switch OFF -> aria-checked becomes false
    const autoDuckSwitch = screen.getByTestId('auto-duck-toggle');
    expect(autoDuckSwitch).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(autoDuckSwitch);
    expect(autoDuckSwitch).toHaveAttribute('aria-checked', 'false');

    // Peer leaves voice -> closes RTCPeerConnection and decrements connected count back to 0
    act(() => {
      mockSocket.triggerServerEvent('voice:peer-left', {
        socketId: 'socket-peer',
        userId: 'user-peer',
        nickname: 'Lan',
      });
    });
    expect(pc.close).toHaveBeenCalled();
    expect(screen.getByTestId('voice-status-bar')).toHaveAttribute(
      'data-voice-connected-peers',
      '0'
    );
  });
});
