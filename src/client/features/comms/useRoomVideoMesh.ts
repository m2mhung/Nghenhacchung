import { useEffect, useRef, useState } from 'react';
import { useRoom, type TypedClientSocket } from '../../context/RoomContext.js';
import { registerPlatformSleepCleanup } from '../../lib/platformAudio.js';
import { parseConfiguredIceServers } from '../../transport/p2pSocketAdapter.js';
import { emptyVideoState, type CameraFacingMode, type RoomSnapshot, type RoomVideoState, type VideoResult,
  type ScreenReplacement, type ScreenShareContentMode, type VideoSignalReceivePayload,
  type WebRTCSignalData } from '../../../shared/types.js';
import { applyVideoTrackAndSenderProfile, computeCameraEncodingProfile,
  computeScreenEncodingProfile } from './videoBitrateLadder.js';

type Source = 'camera' | 'screen';
type RemoteScreen = { socketId: string; presenterName: string; mode: ScreenShareContentMode; stream: MediaStream };
const stopTracks = (stream?: MediaStream | null) => stream?.getTracks().forEach(track => track.stop());

class VideoPeer {
  readonly pc = new RTCPeerConnection({ bundlePolicy: 'max-bundle', iceServers: parseConfiguredIceServers() });
  private queue = Promise.resolve();
  private makingOffer = false;
  private ignoringOffer = false;
  private pending: RTCIceCandidateInit[] = [];
  private restart?: ReturnType<typeof setTimeout>;
  private reception?: ReturnType<typeof setTimeout>;
  private requesting = false;
  private closed = false;
  private senders = new Map<Source, RTCRtpSender[]>();
  private ids: Record<Source, string | null> = { camera: null, screen: null };
  remote: Partial<Record<Source, MediaStream>> = {};

  constructor(readonly id: string, private mesh: VideoMesh) {
    const pc = this.pc;
    pc.onicecandidate = ({ candidate }) => {
      if (candidate) this.send({ type: 'ice-candidate', candidate: candidate.toJSON() });
    };
    pc.onnegotiationneeded = () => this.enqueue(() => this.offer());
    pc.oniceconnectionstatechange = () => {
      if (!['disconnected', 'failed'].includes(pc.iceConnectionState)) {
        clearTimeout(this.restart);
        this.restart = undefined;
      } else if (!this.restart) {
        this.restart = setTimeout(() => {
          this.restart = undefined;
          if (this.closed || !mesh.members.has(id)) return;
          if (pc.restartIce) pc.restartIce();
          else this.enqueue(() => this.offer(true));
        }, 2000);
      }
    };
    pc.ontrack = ({ streams, track }) => {
      if (track.kind !== 'video') return;
      const stream = streams[0] ?? new MediaStream([track]);
      const screenOnly = mesh.state.screenShare?.presenterSocketId === id && !mesh.state.cameras[id];
      const source = stream.id === this.ids.screen ? 'screen' :
        stream.id === this.ids.camera ? 'camera' : screenOnly ? 'screen' : 'camera';
      this.remote[source] = stream;
      track.onended = () => {
        if (this.remote[source] === stream && !stream.getVideoTracks().some(t => t.readyState === 'live')) {
          delete this.remote[source];
          mesh.refresh();
        }
      };
      mesh.refresh();
    };
  }

  requestMissingOffer() {
    if (this.reception || this.pc.remoteDescription) return;
    // A join acknowledgement can mount the viewer after the first offer.
    this.reception = setTimeout(() => {
      if (this.closed || this.pc.remoteDescription || this.senders.size) return;
      const { cameras, screenShare } = this.mesh.state;
      const sources = [cameras[this.id], screenShare?.presenterSocketId === this.id];
      this.requesting = true;
      for (const active of sources) {
        if (active) this.pc.addTransceiver('video', { direction: 'recvonly' });
      }
    }, 120);
  }

  private enqueue(task: () => Promise<void>) {
    this.queue = this.queue.then(() => this.closed ? undefined : task()).catch(() => {
      if (!this.closed) this.mesh.fail('Không thể kết nối video với người tham gia.');
    });
  }

  private send(signal: WebRTCSignalData) {
    if (!this.closed) this.mesh.socket.emit('video:signal', { targetSocketId: this.id, signal,
      cameraStreamId: this.mesh.camera?.id ?? null, screenStreamId: this.mesh.screen?.id ?? null });
  }

  private async offer(iceRestart = false) {
    const pc = this.pc;
    if (this.makingOffer || pc.signalingState !== 'stable') return;
    this.makingOffer = true;
    try {
      await pc.setLocalDescription(await pc.createOffer({ iceRestart }));
      this.send({ type: 'offer', sdp: pc.localDescription! });
    } finally { this.makingOffer = false; }
  }

  receive(message: VideoSignalReceivePayload) {
    this.enqueue(async () => {
      const { signal, cameraStreamId, screenStreamId } = message;
      const pc = this.pc;
      if (signal.type === 'ice-candidate') {
        if (this.ignoringOffer || !signal.candidate) return;
        if (!pc.remoteDescription) this.pending.push(signal.candidate);
        else await pc.addIceCandidate(signal.candidate);
        return;
      }
      if (!signal.sdp) return;
      const offer = signal.type === 'offer';
      const collision = offer && (this.makingOffer || pc.signalingState !== 'stable');
      // Yield to a passive viewer's recovery offer even if our original
      // offer was lost. Two publishers still break ties by socket ID.
      const passiveOffer = !cameraStreamId && !screenStreamId && this.senders.size > 0;
      const polite = !this.requesting && (passiveOffer || this.mesh.me < this.id);
      this.ignoringOffer = collision && !polite;
      if (this.ignoringOffer) return;
      if (collision) await pc.setLocalDescription({ type: 'rollback' });
      if (!offer && pc.signalingState !== 'have-local-offer') return;
      this.ids = { camera: cameraStreamId ?? null, screen: screenStreamId ?? null };
      await pc.setRemoteDescription(signal.sdp);
      this.requesting = false;
      for (const candidate of this.pending.splice(0)) {
        try { await pc.addIceCandidate(candidate); } catch { /* stale ICE generation */ }
      }
      if (offer) {
        await pc.setLocalDescription(await pc.createAnswer());
        this.send({ type: 'answer', sdp: pc.localDescription! });
      }
      this.tune();
    });
  }

  sync(source: Source, stream: MediaStream | null) {
    const current = this.senders.get(source);
    if (stream && !current) {
      this.senders.set(source, stream.getTracks().map(track => this.pc.addTrack(track, stream)));
    } else if (!stream && current) {
      for (const sender of current) this.pc.removeTrack(sender);
      this.senders.delete(source);
    }
  }

  async replaceCamera(track: MediaStreamTrack) {
    await this.senders.get('camera')?.[0]?.replaceTrack(track);
  }

  tune() {
    for (const [source, senders] of this.senders) {
      const sender = senders.find(s => s.track?.kind === 'video');
      if (sender) void applyVideoTrackAndSenderProfile(sender.track, sender, this.mesh.profile(source, this.id));
    }
  }

  close() {
    this.closed = true;
    clearTimeout(this.reception);
    clearTimeout(this.restart);
    this.pc.onnegotiationneeded = this.pc.onicecandidate = this.pc.ontrack = this.pc.oniceconnectionstatechange = null;
    this.pc.close();
  }
}

class VideoMesh {
  private peers = new Map<string, VideoPeer>();
  private generation = { camera: 0, screen: 0 };
  members = new Set<string>();
  camera: MediaStream | null = null;
  screen: MediaStream | null = null;
  facingMode: CameraFacingMode = 'user';
  screenMode: ScreenShareContentMode = 'detail';
  error: string | null = null;
  pinned: string | null = null;
  state: RoomVideoState;
  constructor(readonly socket: TypedClientSocket, readonly me: string, room: RoomSnapshot,
    readonly refresh: () => void) {
    this.state = room.videoState ?? emptyVideoState();
    socket.on('video:signal', this.signal);
    socket.on('video:state-updated', this.update);
    socket.on('video:screen-replaced', this.replaced);
    socket.on('room:state', this.snapshot);
    socket.on('room:participants', this.roster);
    socket.on('disconnect', this.reset);
  }

  fail(message: string) { this.error = message; this.refresh(); }

  private publishing(id: string) {
    return Boolean(this.state.cameras[id]) || this.state.screenShare?.presenterSocketId === id;
  }

  private signal = (message: VideoSignalReceivePayload) => {
    const id = message.fromSocketId;
    if (id === this.me) return;
    let peer = this.peers.get(id);
    if (!peer) {
      this.members.add(id);
      peer = new VideoPeer(id, this);
      this.peers.set(id, peer);
      peer.sync('camera', this.camera);
      peer.sync('screen', this.screen);
    }
    peer.receive(message);
  };
  // Consume membership before the next signaling packet, even during a batched React update.
  private roster = (participants: RoomSnapshot['participants']) => {
    this.members = new Set(participants.map(p => p.socketId));
    this.reconcile();
  };
  private snapshot = (room: RoomSnapshot) => {
    this.members = new Set(room.participants.map(p => p.socketId));
    this.update(room.videoState ?? emptyVideoState());
  };
  private replaced = (event: ScreenReplacement) => {
    if (event.previousPresenterSocketId === this.me) this.stop('screen');
  };
  private update = (next: RoomVideoState) => {
    const lostScreen = this.state.screenShare?.presenterSocketId === this.me &&
      next.screenShare?.presenterSocketId !== this.me;
    this.state = next;
    if (lostScreen && this.screen) this.stop('screen', false);
    if (next.screenShare?.presenterSocketId === this.me) this.screenMode = next.screenShare.mode;
    this.reconcile();
  };

  profile(source: Source, id: string) {
    return source === 'camera'
      ? computeCameraEncodingProfile(Object.keys(this.state.cameras).length, this.pinned === this.me || this.pinned === id)
      : computeScreenEncodingProfile(this.screenMode, this.peers.size);
  }

  reconcile() {
    const wanted = new Set([...this.members].filter(id => id !== this.me && (this.publishing(id) || this.publishing(this.me))));
    for (const [id, peer] of this.peers) {
      if (!wanted.has(id)) { peer.close(); this.peers.delete(id); }
    }
    for (const id of wanted) {
      if (!this.peers.has(id)) {
        const peer = new VideoPeer(id, this);
        this.peers.set(id, peer);
      }
    }
    for (const [id, peer] of this.peers) {
      if (!this.state.cameras[id]) delete peer.remote.camera;
      if (this.state.screenShare?.presenterSocketId !== id) delete peer.remote.screen;
      peer.sync('camera', this.state.cameras[this.me] ? this.camera : null);
      peer.sync('screen', this.state.screenShare?.presenterSocketId === this.me ? this.screen : null);
      if (this.publishing(id) && !this.camera && !this.screen) peer.requestMissingOffer();
      peer.tune();
    }
    this.refresh();
  }

  streams() {
    const remoteCameraStreams: Record<string, MediaStream> = {};
    let remoteScreenStream: RemoteScreen | null = null;
    const share = this.state.screenShare;
    for (const [socketId, peer] of this.peers) {
      if (peer.remote.camera && this.state.cameras[socketId]) remoteCameraStreams[socketId] = peer.remote.camera;
      if (peer.remote.screen && share?.presenterSocketId === socketId)
        remoteScreenStream = { socketId, presenterName: share.presenterName, mode: share.mode, stream: peer.remote.screen };
    }
    return { remoteCameraStreams, remoteScreenStream };
  }

  async start(source: Source, facingMode = this.facingMode, mode = this.screenMode) {
    const previous = this[source];
    if (previous && (source === 'screen' || facingMode === this.facingMode)) return;
    const version = ++this.generation[source];
    this.error = null;
    let stream: MediaStream | undefined;
    try {
      stream = source === 'camera'
        ? await navigator.mediaDevices.getUserMedia({ video: { facingMode, width: { ideal: 640 },
          height: { ideal: 360 }, frameRate: { ideal: 24, max: 24 } }, audio: false })
        : await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      if (version !== this.generation[source]) return stopTracks(stream);
      const track = stream.getVideoTracks()[0];
      if (!track) throw new DOMException('', 'NotFoundError');
      if (previous) {
        // Keep the original MSID so existing receivers still classify this as camera.
        const old = previous.getVideoTracks()[0];
        try {
          await Promise.all([...this.peers.values()].map(peer => peer.replaceCamera(track)));
        } catch (error) {
          await Promise.allSettled([...this.peers.values()].map(peer => peer.replaceCamera(old)));
          throw error;
        }
        if (version !== this.generation[source]) return stopTracks(stream);
        previous.removeTrack(old);
        previous.addTrack(track);
        old.stop();
      } else this[source] = stream;
      track.onended = () => {
        if (this[source]?.getVideoTracks().includes(track)) this.stop(source);
      };
      const ack = (result: VideoResult) => {
        if (version !== this.generation[source]) return;
        if (!result.ok) {
          this.stop(source, false);
          this.fail(result.error ?? 'Không thể phát video trong phòng.');
        } else if (result.videoState) this.update(result.videoState);
      };
      if (source === 'camera') {
        this.facingMode = facingMode;
        this.socket.emit('video:camera-set', { enabled: true, facingMode }, ack);
      } else {
        this.screenMode = mode;
        this.socket.emit('video:screen-start', { mode, hasAudio: stream.getAudioTracks().length > 0 }, ack);
      }
      this.reconcile();
    } catch (error) {
      stopTracks(stream);
      if (version !== this.generation[source]) return;
      const name = (error as Error).name;
      this.fail(name === 'NotAllowedError' ? 'Bạn chưa cho phép sử dụng camera hoặc chia sẻ màn hình.'
        : name === 'NotFoundError' ? 'Không tìm thấy camera hoặc nguồn chia sẻ.'
        : 'Không thể mở camera hoặc chia sẻ màn hình trên thiết bị này.');
    }
  }

  stop(source: Source, notify = true) {
    ++this.generation[source];
    const stream = this[source];
    this[source] = null;
    if (!stream) return;
    stopTracks(stream);
    if (notify) {
      if (source === 'camera') this.socket.emit('video:camera-set', { enabled: false });
      else this.socket.emit('video:screen-stop', {});
    }
    this.reconcile();
  }

  setMode(mode: ScreenShareContentMode) {
    this.screenMode = mode;
    if (this.screen) this.socket.emit('video:screen-mode', { mode });
    this.reconcile();
  }

  reset = () => {
    this.state = emptyVideoState();
    this.stop('camera', this.socket.connected);
    this.stop('screen', this.socket.connected);
    this.reconcile();
  };

  dispose() {
    this.socket.off('video:signal', this.signal);
    this.socket.off('video:state-updated', this.update);
    this.socket.off('video:screen-replaced', this.replaced);
    this.socket.off('room:state', this.snapshot);
    this.socket.off('room:participants', this.roster);
    this.socket.off('disconnect', this.reset);
    this.reset();
  }
}

export function useRoomVideoMesh(pinnedTarget: string | null = null) {
  const { socket, roomId, room } = useRoom();
  const me = socket?.id;
  const ref = useRef<VideoMesh | null>(null);
  const [, render] = useState(0);
  const joined = Boolean(room);
  useEffect(() => {
    if (!socket || !room || !me || !roomId) return;
    const mesh = new VideoMesh(socket, me, room, () => render(n => n + 1));
    ref.current = mesh;
    const unregister = registerPlatformSleepCleanup(mesh.reset);
    return () => {
      unregister();
      ref.current = null;
      mesh.dispose();
    };
  }, [socket, roomId, me, joined]);

  const roster = room?.participants;
  useEffect(() => {
    const mesh = ref.current;
    if (!mesh) return;
    mesh.members = new Set(roster?.map(p => p.socketId));
    mesh.pinned = pinnedTarget;
    mesh.reconcile();
  }, [roster, pinnedTarget, socket, roomId, me, joined]);

  const mesh = joined && roomId && me ? ref.current : null;
  const videoState = mesh?.state ?? room?.videoState ?? emptyVideoState();
  const activeCameraCount = Object.keys(videoState.cameras).length;
  const devices = typeof navigator === 'undefined' ? undefined : navigator.mediaDevices;
  return {
    videoState, activeCameraCount, hasAnyActiveRoomVideo: activeCameraCount > 0 || !!videoState.screenShare,
    canUseCamera: typeof devices?.getUserMedia === 'function',
    canShareScreen: typeof devices?.getDisplayMedia === 'function',
    localCameraStream: mesh?.camera ?? null, localScreenStream: mesh?.screen ?? null,
    ...(mesh?.streams() ?? { remoteCameraStreams: {}, remoteScreenStream: null }),
    facingMode: mesh?.facingMode ?? 'user', screenMode: mesh?.screenMode ?? 'detail', error: mesh?.error ?? null,
    startCamera: () => ref.current?.start('camera'),
    stopCamera: () => ref.current?.stop('camera'),
    toggleCamera: () => ref.current?.camera ? ref.current.stop('camera') : ref.current?.start('camera'),
    flipCamera: () => ref.current?.start('camera', ref.current.facingMode === 'user' ? 'environment' : 'user'),
    startScreenShare: (mode?: ScreenShareContentMode) => ref.current?.start('screen', undefined, mode),
    stopScreenShare: () => ref.current?.stop('screen'),
    toggleScreenShare: () => ref.current?.screen ? ref.current.stop('screen') : ref.current?.start('screen'),
    setScreenShareMode: (mode: ScreenShareContentMode) => ref.current?.setMode(mode),
  };
}
