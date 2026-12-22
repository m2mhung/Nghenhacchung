import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { computeCameraEncodingProfile as camera, computeScreenEncodingProfile as screen,
  applyVideoTrackAndSenderProfile as apply } from '../../../src/client/features/comms/videoBitrateLadder.js';
import { useRoomVideoMesh } from '../../../src/client/features/comms/useRoomVideoMesh.js';
import { teardownPlatformAudioForSleep } from '../../../src/client/lib/platformAudio.js';
import { emptyVideoState, updateRoomVideo, type Participant, type VideoCommand } from '../../../src/shared/types.js';

const context = vi.hoisted(() => ({ current: {} }));
vi.mock('../../../src/client/context/RoomContext.js', () => ({ useRoom: () => context.current }));

it('adapts at every camera and screen threshold and boosts pinned video', () => {
  for (const [count, rate, scale, fps] of [[1,500,1,24],[2,500,1,24],[3,280,1.35,20],
    [4,280,1.35,20],[5,150,2,15],[6,150,2,15]]) {
    expect(camera(count)).toMatchObject({ maxBitrate: rate * 1000, scaleResolutionDownBy: scale,
      maxFramerate: fps, priority: 'low', networkPriority: 'low' });
  }
  expect(camera(6, true)).toEqual(camera(1));
  expect(screen('detail', 6)).toMatchObject({ maxFramerate: 15, maxBitrate: 1050000 });
  expect(screen('detail', 7).maxBitrate).toBe(800000);
  expect(screen('motion', 6)).toMatchObject({ maxFramerate: 30, maxBitrate: 1500000 });
  expect(screen('motion', 7).maxBitrate).toBe(1100000);
});

it('retries rejected priority fields with fresh sender parameters', async () => {
  const track = { contentHint: '' };
  const sender = { getParameters: () => ({ encodings: [] }), setParameters: vi.fn().mockRejectedValueOnce(Error()) };
  await apply(track as MediaStreamTrack, sender as unknown as RTCRtpSender, screen('detail', 1));
  expect(track.contentHint).toBe('detail');
  expect(sender.setParameters.mock.calls[0][0].encodings[0].priority).toBe('low');
  expect(sender.setParameters.mock.calls[1][0].encodings).toEqual([{ maxBitrate: 1050000, maxFramerate: 15, scaleResolutionDownBy: 1 }]);
});

function media(id: string) {
  const track = { kind: 'video', stop: vi.fn(), contentHint: '', onended: () => {} };
  const tracks = [track];
  return { id, track, getVideoTracks: () => tracks, getAudioTracks: () => [], getTracks: () => tracks,
    addTrack: (t: typeof track) => tracks.push(t), removeTrack: () => tracks.pop() };
}

const pcs: PC[] = [];
class PC {
  signalingState = 'stable';
  iceConnectionState = 'connected';
  remoteDescription?: RTCSessionDescriptionInit;
  localDescription?: RTCSessionDescriptionInit;
  constructor() { pcs.push(this); }
  onnegotiationneeded = () => {};
  oniceconnectionstatechange = () => {};
  ontrack = (_event: object) => {};
  restartIce = vi.fn();
  close = vi.fn();
  removeTrack = vi.fn();
  addTransceiver = vi.fn();
  addIceCandidate = vi.fn();
  createOffer = async () => ({ type: 'offer' });
  createAnswer = async () => ({ type: 'answer' });
  setLocalDescription = vi.fn(async (d: RTCSessionDescriptionInit) => {
    this.localDescription = d;
    this.signalingState = d.type === 'offer' ? 'have-local-offer' : 'stable';
  });
  setRemoteDescription = vi.fn(async (d: RTCSessionDescriptionInit) => { this.remoteDescription = d; });
  addTrack = vi.fn((track: MediaStreamTrack) => ({ track, replaceTrack: vi.fn(),
    getParameters: () => ({}), setParameters: vi.fn() }));
}

afterEach(() => {
  pcs.length = 0;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function setup(id = 'a') {
  const local = { socketId: id, nickname: id } as Participant;
  const peer = { socketId: 'm', nickname: 'M' } as Participant;
  const room = { participants: [local, peer], videoState: emptyVideoState() };
  const handlers = new Map<string, (arg: unknown) => void>();
  const fire = (event: string, data: unknown) => handlers.get(event)?.(data);
  const socket = { id, connected: true, on: handlers.set.bind(handlers), off: handlers.delete.bind(handlers),
    emit: vi.fn((event: VideoCommand | 'video:signal', data: unknown, ack?: (value: unknown) => void) => {
      if (event === 'video:signal') return;
      const result = updateRoomVideo(room, local, event, data);
      fire('video:state-updated', room.videoState);
      ack?.(result);
    }) };
  context.current = { roomId: 'test', room, socket };
  const cam = media('cam'), back = media('back'), desk = media('desk');
  const devices = { getUserMedia: vi.fn().mockResolvedValueOnce(cam).mockResolvedValueOnce(back),
    getDisplayMedia: vi.fn().mockResolvedValue(desk) };
  vi.stubGlobal('navigator', { mediaDevices: devices });
  vi.stubGlobal('RTCPeerConnection', PC);
  const hook = renderHook(() => useRoomVideoMesh());
  const publish = (event: VideoCommand, data = {}) => act(() => {
    updateRoomVideo(room, peer, event, data);
    fire('video:state-updated', room.videoState);
  });
  const signal = (type: string) => fire('video:signal', { fromSocketId: 'm', cameraStreamId: 'cam',
    screenStreamId: 'desk', signal: { type, sdp: { type }, candidate: { candidate: 'ice' } } });
  return { ...hook, cam, back, desk, devices, socket, publish, signal, fire };
}

it.each(['a', 'z'])('resolves glare for %s and buffers early ICE', async id => {
  const { publish, signal } = setup(id);
  publish('video:camera-set', { enabled: true });
  const pc = pcs[0];
  await act(async () => { signal('ice-candidate'); pc.onnegotiationneeded(); });
  expect(pc.addIceCandidate).not.toHaveBeenCalled();
  await act(async () => { signal('offer'); });
  if (id === 'a') {
    expect(pc.setLocalDescription).toHaveBeenCalledWith({ type: 'rollback' });
    expect(pc.localDescription?.type).toBe('answer');
  } else {
    expect(pc.setRemoteDescription).not.toHaveBeenCalled();
    await act(async () => { signal('answer'); });
  }
  expect(pc.addIceCandidate).toHaveBeenCalledOnce();
});

it('answers a signal before the roster and ignores self echoes', async () => {
  const { fire, signal, socket } = setup();
  act(() => fire('room:participants', []));
  fire('video:signal', { fromSocketId: 'a' });
  expect(pcs).toHaveLength(0);
  await act(async () => { signal('offer'); });
  expect(socket.emit).toHaveBeenCalledWith('video:signal', expect.objectContaining({
    targetSocketId: 'm', signal: expect.objectContaining({ type: 'answer' }),
  }));
});

it('requests both missed sources and later publishes and removes a camera on the same peer', async () => {
  vi.useFakeTimers();
  const { publish, result, signal } = setup();
  publish('video:camera-set', { enabled: true });
  publish('video:screen-start');
  const pc = pcs[0];
  await act(async () => { await vi.advanceTimersByTimeAsync(120); });
  expect(pc.addTransceiver).toHaveBeenCalledTimes(2);
  expect(pc.addTransceiver).toHaveBeenCalledWith('video', { direction: 'recvonly' });
  await act(async () => { pc.onnegotiationneeded(); });
  expect(pc.localDescription?.type).toBe('offer');
  await act(async () => { signal('answer'); });
  await act(async () => { await result.current.startCamera(); });
  act(() => result.current.stopCamera());
  expect(pc.addTrack).toHaveBeenCalledOnce();
  expect(pc.removeTrack).toHaveBeenCalledOnce();
  expect(pcs).toHaveLength(1);
});

it('passively receives two streams, restarts ICE after 2s and closes when idle', async () => {
  const { publish, result, signal, cam, desk, devices } = setup();
  publish('video:camera-set', { enabled: true });
  publish('video:screen-start');
  const pc = pcs[0];
  await act(async () => { signal('offer'); });
  act(() => {
    for (const stream of [desk, cam]) pc.ontrack({ streams: [stream], track: stream.track });
  });
  expect(result.current.remoteCameraStreams.m).toBe(cam);
  expect(result.current.remoteScreenStream?.stream).toBe(desk);
  expect(devices.getUserMedia).not.toHaveBeenCalled();
  vi.useFakeTimers();
  pc.iceConnectionState = 'failed';
  pc.oniceconnectionstatechange();
  vi.advanceTimersByTime(1999);
  expect(pc.restartIce).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(pc.restartIce).toHaveBeenCalledOnce();
  publish('video:screen-stop');
  expect(result.current.remoteScreenStream).toBeNull();
  publish('video:camera-set', { enabled: false });
  expect(pc.close).toHaveBeenCalledOnce();
});

it('flips in place, handles native stop and replacement, and tears down on sleep', async () => {
  const { result, cam, back, desk, fire, socket } = setup();
  await act(async () => { await result.current.startCamera(); });
  const pc = pcs[0];
  await act(async () => { await result.current.flipCamera(); });
  expect(pc.addTrack.mock.results[0].value.replaceTrack).toHaveBeenCalledWith(back.track);
  expect(cam.track.stop).toHaveBeenCalledOnce();
  expect(pcs).toHaveLength(1);
  await act(async () => { await result.current.startScreenShare(); });
  act(() => desk.track.onended());
  expect(socket.emit).toHaveBeenCalledWith('video:screen-stop', {});
  await act(async () => { await result.current.startScreenShare(); });
  act(() => fire('video:screen-replaced', { previousPresenterSocketId: 'a' }));
  expect(desk.track.stop).toHaveBeenCalledTimes(2);
  act(() => teardownPlatformAudioForSleep());
  expect(pc.close).toHaveBeenCalledOnce();
  expect(back.track.stop).toHaveBeenCalledOnce();
});
