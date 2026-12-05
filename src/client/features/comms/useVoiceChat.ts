import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type React from 'react';
import { useRoom } from '../../context/RoomContext.js';
import {
  applyInlineAudioAttributes,
  unlockPlatformAudio,
} from '../../lib/platformAudio.js';
import type {
  VoiceJoinAck,
  VoicePeerEventPayload,
  VoiceSignalReceivePayload,
  WebRTCSignalData,
} from '../../../shared/types.js';

export type VoicePeerConnectionStatus = 'connecting' | 'connected' | 'failed';

export interface VoicePeerStateOverride {
  isMuted: boolean;
  isDeafened: boolean;
}

export const DEFAULT_VOICE_RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    {
      urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'],
    },
  ],
};

export const VOICE_DUCKED_FACTOR = 0.28;
export const VOICE_DUCK_RELEASE_MS = 600;
export const VOICE_SPEECH_RMS_THRESHOLD = 0.02;
export const VOICE_VAD_INTERVAL_MS = 100;

const VOICE_VOLUME_STORAGE_KEY = 'nnc_voice_volume';
const AUTO_DUCK_STORAGE_KEY = 'nnc_auto_duck';

interface InternalPeerEntry {
  socketId: string;
  pc: RTCPeerConnection;
  hasRemoteDescription: boolean;
  pendingCandidates: RTCIceCandidateInit[];
  remoteStream: MediaStream | null;
  audioEl: HTMLAudioElement | null;
  status: VoicePeerConnectionStatus;
}

interface StreamAnalyserEntry {
  key: string;
  source: MediaStreamAudioSourceNode;
  analyser: AnalyserNode;
  floatBuffer: Float32Array<ArrayBuffer>;
  byteBuffer: Uint8Array<ArrayBuffer>;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(0, Math.min(1, value));
}

function readStoredVoiceVolume(): number {
  try {
    const raw = window.localStorage.getItem(VOICE_VOLUME_STORAGE_KEY);
    if (raw === null) return 1;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? clamp01(parsed) : 1;
  } catch {
    return 1;
  }
}

function persistVoiceVolume(volume: number): void {
  try {
    window.localStorage.setItem(VOICE_VOLUME_STORAGE_KEY, String(clamp01(volume)));
  } catch {
    // ignore storage failures
  }
}

function readStoredAutoDuck(): boolean {
  try {
    const raw = window.localStorage.getItem(AUTO_DUCK_STORAGE_KEY);
    if (raw === null) return true;
    return raw !== 'false';
  } catch {
    return true;
  }
}

function persistAutoDuck(enabled: boolean): void {
  try {
    window.localStorage.setItem(AUTO_DUCK_STORAGE_KEY, String(enabled));
  } catch {
    // ignore storage failures
  }
}

function isJsdomEnv(): boolean {
  return typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent || '');
}

export function safePlayAudioElement(el: HTMLAudioElement): void {
  if (typeof el.play !== 'function') return;
  if (isJsdomEnv() && !('mock' in el.play)) return;
  try {
    const maybePromise = el.play();
    if (maybePromise && typeof maybePromise.catch === 'function') {
      maybePromise.catch(() => {});
    }
  } catch {
    // ignore autoplay restriction errors
  }
}

export function safePauseAudioElement(el: HTMLAudioElement): void {
  if (typeof el.pause !== 'function') return;
  if (isJsdomEnv() && !('mock' in el.pause)) return;
  try {
    el.pause();
  } catch {
    // ignore pause errors
  }
}

function toPlainSdp(desc: RTCSessionDescriptionInit | RTCSessionDescription): RTCSessionDescriptionInit {
  return {
    type: desc.type,
    sdp: desc.sdp ?? '',
  };
}

function toPlainCandidate(cand: RTCIceCandidate | RTCIceCandidateInit): RTCIceCandidateInit {
  if (typeof (cand as RTCIceCandidate).toJSON === 'function') {
    return (cand as RTCIceCandidate).toJSON();
  }
  return {
    candidate: cand.candidate ?? '',
    sdpMid: cand.sdpMid ?? null,
    sdpMLineIndex: cand.sdpMLineIndex ?? null,
    usernameFragment: cand.usernameFragment ?? null,
  };
}

function extractSignalData(payload: VoiceSignalReceivePayload): WebRTCSignalData | null {
  const src = payload?.signal ?? payload;
  if (!src || typeof src !== 'object') return null;
  if (src.type !== 'offer' && src.type !== 'answer' && src.type !== 'ice-candidate') {
    return null;
  }
  return {
    type: src.type,
    sdp: src.sdp,
    candidate: src.candidate,
  };
}

function computePeerConnectionStatus(pc: RTCPeerConnection): VoicePeerConnectionStatus {
  const cs = pc.connectionState;
  const ics = pc.iceConnectionState;
  if (cs === 'connected' || ics === 'connected' || ics === 'completed') {
    return 'connected';
  }
  if (cs === 'failed' || cs === 'closed' || ics === 'failed' || ics === 'closed') {
    return 'failed';
  }
  return 'connecting';
}

function formatMicErrorMessage(err: unknown): string {
  const name = err instanceof Error ? err.name : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return 'Không thể truy cập micro: Bạn đã từ chối quyền micro. Hãy cấp quyền trên trình duyệt để tham gia Voice Chat.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'Không tìm thấy thiết bị micro nào trên máy của bạn.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Micro đang bận hoặc bị ứng dụng khác chiếm quyền sử dụng.';
  }
  return 'Không thể kích hoạt micro. Vui lòng kiểm tra quyền truy cập âm thanh của trình duyệt.';
}

function getAudioContextConstructor(): (typeof AudioContext) | null {
  if (typeof window === 'undefined') return null;
  const win = window as Window &
    typeof globalThis & {
      webkitAudioContext?: typeof AudioContext;
    };
  return win.AudioContext ?? win.webkitAudioContext ?? null;
}

export interface UseVoiceChatReturn {
  inVoice: boolean;
  isJoining: boolean;
  isMuted: boolean;
  isDeafened: boolean;
  voiceVolume: number;
  autoDuckEnabled: boolean;
  isDuckingActive: boolean;
  errorMessage: string | null;
  clearError: () => void;
  peerStatuses: Record<string, VoicePeerConnectionStatus>;
  connectedCount: number;
  peerStateOverrides: Record<string, VoicePeerStateOverride>;
  speakingSocketIds: Set<string>;
  audioContainerRef: React.RefObject<HTMLDivElement | null>;
  joinVoice: () => Promise<void>;
  leaveVoice: () => void;
  toggleMute: () => void;
  toggleDeafen: () => void;
  setVoiceVolume: (volume: number) => void;
  toggleAutoDuck: () => void;
}

export function useVoiceChat(rtcConfig: RTCConfiguration = DEFAULT_VOICE_RTC_CONFIG): UseVoiceChatReturn {
  const { socket, roomId, room, setAudioDuckingFactor } = useRoom();

  const [inVoice, setInVoice] = useState<boolean>(false);
  const [isJoining, setIsJoining] = useState<boolean>(false);
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [isDeafened, setIsDeafened] = useState<boolean>(false);
  const [voiceVolume, setVoiceVolumeState] = useState<number>(() => readStoredVoiceVolume());
  const [autoDuckEnabled, setAutoDuckEnabled] = useState<boolean>(() => readStoredAutoDuck());
  const [isDuckingActive, setIsDuckingActive] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [peerStatuses, setPeerStatuses] = useState<Record<string, VoicePeerConnectionStatus>>({});
  const [peerStateOverrides, setPeerStateOverrides] = useState<Record<string, VoicePeerStateOverride>>({});
  const [speakingSocketIds, setSpeakingSocketIds] = useState<Set<string>>(() => new Set());

  const audioContainerRef = useRef<HTMLDivElement | null>(null);
  const inVoiceRef = useRef<boolean>(false);
  const isJoiningRef = useRef<boolean>(false);
  const isMutedRef = useRef<boolean>(false);
  const isDeafenedRef = useRef<boolean>(false);
  const voiceVolumeRef = useRef<number>(voiceVolume);
  const autoDuckEnabledRef = useRef<boolean>(autoDuckEnabled);
  const isDuckedRef = useRef<boolean>(false);

  const localStreamRef = useRef<MediaStream | null>(null);
  const peersRef = useRef<Map<string, InternalPeerEntry>>(new Map());
  const signalQueueRef = useRef<Map<string, Promise<void>>>(new Map());

  const audioCtxRef = useRef<AudioContext | null>(null);
  const analysersRef = useRef<Map<string, StreamAnalyserEntry>>(new Map());
  const vadTimerRef = useRef<number | null>(null);
  const duckReleaseTimerRef = useRef<number | null>(null);
  const roomParticipantsRef = useRef(room?.participants ?? []);
  roomParticipantsRef.current = room?.participants ?? [];

  const socketRef = useRef(socket);
  socketRef.current = socket;

  const setAudioDuckingFactorRef = useRef(setAudioDuckingFactor);
  setAudioDuckingFactorRef.current = setAudioDuckingFactor;

  const syncPeerStatusesState = useCallback(() => {
    const next: Record<string, VoicePeerConnectionStatus> = {};
    for (const [peerId, entry] of peersRef.current.entries()) {
      next[peerId] = entry.status;
    }
    setPeerStatuses(next);
  }, []);

  const clearDuckReleaseTimer = useCallback(() => {
    if (duckReleaseTimerRef.current !== null) {
      window.clearTimeout(duckReleaseTimerRef.current);
      duckReleaseTimerRef.current = null;
    }
  }, []);

  const resetDuckingImmediate = useCallback(() => {
    clearDuckReleaseTimer();
    isDuckedRef.current = false;
    setIsDuckingActive(false);
    setAudioDuckingFactorRef.current(1.0);
  }, [clearDuckReleaseTimer]);

  const detachAnalyser = useCallback((key: string) => {
    const existing = analysersRef.current.get(key);
    if (!existing) return;
    analysersRef.current.delete(key);
    try {
      existing.source.disconnect();
    } catch {
      // ignore disconnect errors
    }
    try {
      existing.analyser.disconnect();
    } catch {
      // ignore disconnect errors
    }
  }, []);

  const attachStreamToVad = useCallback(
    (key: string, stream: MediaStream | null) => {
      detachAnalyser(key);
      if (!stream) return;
      if (typeof stream.getAudioTracks === 'function' && stream.getAudioTracks().length === 0) {
        return;
      }

      const AudioCtx = getAudioContextConstructor();
      if (!AudioCtx) return;

      try {
        if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
          audioCtxRef.current = new AudioCtx();
        }
        const ctx = audioCtxRef.current;
        if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
          void ctx.resume().catch(() => {});
        }

        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.5;
        source.connect(analyser);

        const size = analyser.fftSize || 256;
        analysersRef.current.set(key, {
          key,
          source,
          analyser,
          floatBuffer: new Float32Array(new ArrayBuffer(size * 4)),
          byteBuffer: new Uint8Array(new ArrayBuffer(size)),
        });
      } catch {
        // Gracefully ignore synthetic streams in headless/unit environments
      }
    },
    [detachAnalyser]
  );

  const startVadLoop = useCallback(() => {
    if (vadTimerRef.current !== null) return;

    vadTimerRef.current = window.setInterval(() => {
      if (!inVoiceRef.current) return;

      const activeSpeakers = new Set<string>();
      const mySocketId = socketRef.current?.id ?? 'local';

      for (const [key, item] of analysersRef.current.entries()) {
        const isLocal = key === 'local';
        if (isLocal && isMutedRef.current) {
          continue;
        }
        if (!isLocal && isDeafenedRef.current) {
          continue;
        }
        if (!isLocal) {
          const peerParticipant = roomParticipantsRef.current.find((p) => p.socketId === key);
          if (peerParticipant?.isMuted) {
            continue;
          }
        }

        let rms = 0;
        if (typeof item.analyser.getFloatTimeDomainData === 'function') {
          item.analyser.getFloatTimeDomainData(item.floatBuffer);
          let sumSq = 0;
          for (let i = 0; i < item.floatBuffer.length; i++) {
            const sample = item.floatBuffer[i];
            sumSq += sample * sample;
          }
          rms = item.floatBuffer.length > 0 ? Math.sqrt(sumSq / item.floatBuffer.length) : 0;
        } else if (typeof item.analyser.getByteTimeDomainData === 'function') {
          item.analyser.getByteTimeDomainData(item.byteBuffer);
          let sumSq = 0;
          for (let i = 0; i < item.byteBuffer.length; i++) {
            const norm = (item.byteBuffer[i] - 128) / 128;
            sumSq += norm * norm;
          }
          rms = item.byteBuffer.length > 0 ? Math.sqrt(sumSq / item.byteBuffer.length) : 0;
        }

        if (rms > VOICE_SPEECH_RMS_THRESHOLD) {
          activeSpeakers.add(isLocal ? mySocketId : key);
        }
      }

      setSpeakingSocketIds((prev) => {
        if (prev.size === activeSpeakers.size) {
          let identical = true;
          for (const id of activeSpeakers) {
            if (!prev.has(id)) {
              identical = false;
              break;
            }
          }
          if (identical) return prev;
        }
        return activeSpeakers;
      });

      const someoneSpeaking = activeSpeakers.size > 0;
      if (someoneSpeaking && autoDuckEnabledRef.current) {
        clearDuckReleaseTimer();
        if (!isDuckedRef.current) {
          isDuckedRef.current = true;
          setIsDuckingActive(true);
          setAudioDuckingFactorRef.current(VOICE_DUCKED_FACTOR);
        }
      } else if (!someoneSpeaking && isDuckedRef.current) {
        if (duckReleaseTimerRef.current === null) {
          duckReleaseTimerRef.current = window.setTimeout(() => {
            duckReleaseTimerRef.current = null;
            isDuckedRef.current = false;
            setIsDuckingActive(false);
            setAudioDuckingFactorRef.current(1.0);
          }, VOICE_DUCK_RELEASE_MS);
        }
      }
    }, VOICE_VAD_INTERVAL_MS);
  }, [clearDuckReleaseTimer]);

  const stopVadAndCloseAudioContext = useCallback(() => {
    if (vadTimerRef.current !== null) {
      window.clearInterval(vadTimerRef.current);
      vadTimerRef.current = null;
    }
    for (const key of Array.from(analysersRef.current.keys())) {
      detachAnalyser(key);
    }
    analysersRef.current.clear();

    if (audioCtxRef.current) {
      const ctx = audioCtxRef.current;
      audioCtxRef.current = null;
      if (ctx.state !== 'closed' && typeof ctx.close === 'function') {
        void ctx.close().catch(() => {});
      }
    }
    setSpeakingSocketIds((prev) => (prev.size === 0 ? prev : new Set()));
  }, [detachAnalyser]);

  const removePeerConnection = useCallback(
    (peerSocketId: string) => {
      signalQueueRef.current.delete(peerSocketId);
      detachAnalyser(peerSocketId);

      const entry = peersRef.current.get(peerSocketId);
      if (!entry) return;
      peersRef.current.delete(peerSocketId);

      entry.pc.onicecandidate = null;
      entry.pc.ontrack = null;
      entry.pc.onconnectionstatechange = null;
      entry.pc.oniceconnectionstatechange = null;
      try {
        entry.pc.close();
      } catch {
        // ignore close errors
      }

      if (entry.audioEl) {
        safePauseAudioElement(entry.audioEl);
        try {
          entry.audioEl.srcObject = null;
        } catch {
          // ignore
        }
        entry.audioEl.remove();
        entry.audioEl = null;
      }

      syncPeerStatusesState();
    },
    [detachAnalyser, syncPeerStatusesState]
  );

  const cleanupAllVoiceResources = useCallback(() => {
    inVoiceRef.current = false;
    isJoiningRef.current = false;

    for (const peerId of Array.from(peersRef.current.keys())) {
      removePeerConnection(peerId);
    }
    peersRef.current.clear();
    signalQueueRef.current.clear();

    if (localStreamRef.current) {
      for (const track of localStreamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      localStreamRef.current = null;
    }

    stopVadAndCloseAudioContext();
    resetDuckingImmediate();
    setPeerStatuses({});
  }, [removePeerConnection, resetDuckingImmediate, stopVadAndCloseAudioContext]);

  const flushPendingCandidates = useCallback(async (entry: InternalPeerEntry) => {
    if (!entry.hasRemoteDescription || entry.pendingCandidates.length === 0) return;
    const queued = entry.pendingCandidates.splice(0, entry.pendingCandidates.length);
    for (const candidate of queued) {
      try {
        await entry.pc.addIceCandidate(candidate);
      } catch {
        // ignore stale ICE candidate errors if peer closed mid-flight
      }
    }
  }, []);

  const ensurePeerConnection = useCallback(
    (peerSocketId: string): InternalPeerEntry => {
      const existing = peersRef.current.get(peerSocketId);
      if (existing) return existing;

      const pc = new RTCPeerConnection(rtcConfig);
      const entry: InternalPeerEntry = {
        socketId: peerSocketId,
        pc,
        hasRemoteDescription: false,
        pendingCandidates: [],
        remoteStream: null,
        audioEl: null,
        status: 'connecting',
      };

      peersRef.current.set(peerSocketId, entry);

      const localStream = localStreamRef.current;
      if (localStream) {
        for (const track of localStream.getAudioTracks()) {
          pc.addTrack(track, localStream);
        }
      }

      pc.onicecandidate = (event: RTCPeerConnectionIceEvent) => {
        if (!event.candidate || !inVoiceRef.current) return;
        const plainCand = toPlainCandidate(event.candidate);
        socketRef.current?.emit('voice:signal', {
          targetSocketId: peerSocketId,
          signal: {
            type: 'ice-candidate',
            candidate: plainCand,
          },
          type: 'ice-candidate',
          candidate: plainCand,
        });
      };

      pc.ontrack = (event: RTCTrackEvent) => {
        const remoteStream =
          (event.streams && event.streams[0]) ||
          (typeof MediaStream !== 'undefined' ? new MediaStream([event.track]) : null);

        entry.remoteStream = remoteStream;

        if (!entry.audioEl && typeof document !== 'undefined') {
          const audioEl = document.createElement('audio');
          audioEl.autoplay = true;
          applyInlineAudioAttributes(audioEl);
          audioEl.dataset.testid = `voice-peer-audio-${peerSocketId}`;
          const mountNode = audioContainerRef.current ?? document.body;
          mountNode.appendChild(audioEl);
          entry.audioEl = audioEl;
        }

        if (entry.audioEl && remoteStream) {
          entry.audioEl.muted = isDeafenedRef.current;
          entry.audioEl.volume = clamp01(voiceVolumeRef.current);
          try {
            entry.audioEl.srcObject = remoteStream;
          } catch {
            // ignore in synthetic test DOM
          }
          safePlayAudioElement(entry.audioEl);
        }

        if (remoteStream) {
          attachStreamToVad(peerSocketId, remoteStream);
        }
      };

      const handleStateUpdate = () => {
        if (!peersRef.current.has(peerSocketId)) return;
        const nextStatus = computePeerConnectionStatus(pc);
        if (entry.status !== nextStatus) {
          entry.status = nextStatus;
          syncPeerStatusesState();
        }
      };

      pc.onconnectionstatechange = handleStateUpdate;
      pc.oniceconnectionstatechange = handleStateUpdate;

      syncPeerStatusesState();
      return entry;
    },
    [attachStreamToVad, rtcConfig, syncPeerStatusesState]
  );

  const enqueuePeerTask = useCallback((peerSocketId: string, task: () => Promise<void>) => {
    const previous = signalQueueRef.current.get(peerSocketId) ?? Promise.resolve();
    const next = previous
      .catch(() => {})
      .then(async () => {
        if (!inVoiceRef.current) return;
        await task();
      })
      .catch(() => {});
    signalQueueRef.current.set(peerSocketId, next);
    return next;
  }, []);

  const initiateOfferToPeer = useCallback(
    (peerSocketId: string) => {
      if (!peerSocketId || peerSocketId === socketRef.current?.id) return;
      void enqueuePeerTask(peerSocketId, async () => {
        const entry = ensurePeerConnection(peerSocketId);
        const offer = await entry.pc.createOffer();
        await entry.pc.setLocalDescription(offer);
        const sdp = toPlainSdp(entry.pc.localDescription ?? offer);
        socketRef.current?.emit('voice:signal', {
          targetSocketId: peerSocketId,
          signal: {
            type: 'offer',
            sdp,
          },
          type: 'offer',
          sdp,
        });
      });
    },
    [enqueuePeerTask, ensurePeerConnection]
  );

  const joinVoice = useCallback(async () => {
    void unlockPlatformAudio();
    if (inVoiceRef.current || isJoiningRef.current) return;
    if (!socketRef.current) {
      setErrorMessage('Chưa kết nối tới máy chủ phòng nghe nhạc.');
      return;
    }
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setErrorMessage(
        'Trình duyệt không hỗ trợ truy cập micro trên kết nối hiện tại (cần HTTPS hoặc localhost).'
      );
      return;
    }
    if (typeof RTCPeerConnection === 'undefined') {
      setErrorMessage('Trình duyệt hiện tại không hỗ trợ kết nối WebRTC Voice Chat.');
      return;
    }

    setErrorMessage(null);
    isJoiningRef.current = true;
    setIsJoining(true);

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
    } catch (err) {
      isJoiningRef.current = false;
      setIsJoining(false);
      setErrorMessage(formatMicErrorMessage(err));
      return;
    }

    for (const track of stream.getAudioTracks()) {
      track.enabled = !isMutedRef.current;
    }

    localStreamRef.current = stream;
    inVoiceRef.current = true;
    isJoiningRef.current = false;
    setIsJoining(false);
    setInVoice(true);

    attachStreamToVad('local', stream);
    startVadLoop();

    socketRef.current.emit('voice:join', (ack: VoiceJoinAck) => {
      if (!inVoiceRef.current) return;
      if (!ack?.ok) {
        cleanupAllVoiceResources();
        setInVoice(false);
        setErrorMessage(ack?.error ?? 'Không thể tham gia kênh Voice Chat.');
        return;
      }

      if (isMutedRef.current || isDeafenedRef.current) {
        socketRef.current?.emit('voice:state', {
          isMuted: isMutedRef.current,
          isDeafened: isDeafenedRef.current,
        });
      }

      const peerIds = Array.isArray(ack.peerSocketIds) ? ack.peerSocketIds : [];
      for (const peerId of peerIds) {
        initiateOfferToPeer(peerId);
      }
    });
  }, [attachStreamToVad, cleanupAllVoiceResources, initiateOfferToPeer, startVadLoop]);

  const leaveVoice = useCallback(() => {
    const wasActive = inVoiceRef.current || isJoiningRef.current;
    cleanupAllVoiceResources();
    setInVoice(false);
    setIsJoining(false);
    isMutedRef.current = false;
    isDeafenedRef.current = false;
    setIsMuted(false);
    setIsDeafened(false);

    if (wasActive && socketRef.current) {
      socketRef.current.emit('voice:leave');
    }
  }, [cleanupAllVoiceResources]);

  const toggleMute = useCallback(() => {
    const nextMuted = !isMutedRef.current;
    isMutedRef.current = nextMuted;
    setIsMuted(nextMuted);

    if (localStreamRef.current) {
      for (const track of localStreamRef.current.getAudioTracks()) {
        track.enabled = !nextMuted;
      }
    }

    if (inVoiceRef.current && socketRef.current) {
      socketRef.current.emit('voice:state', {
        isMuted: nextMuted,
        isDeafened: isDeafenedRef.current,
      });
    }
  }, []);

  const toggleDeafen = useCallback(() => {
    const nextDeafened = !isDeafenedRef.current;
    isDeafenedRef.current = nextDeafened;
    setIsDeafened(nextDeafened);

    for (const entry of peersRef.current.values()) {
      if (entry.audioEl) {
        entry.audioEl.muted = nextDeafened;
      }
    }

    if (inVoiceRef.current && socketRef.current) {
      socketRef.current.emit('voice:state', {
        isMuted: isMutedRef.current,
        isDeafened: nextDeafened,
      });
    }
  }, []);

  const setVoiceVolume = useCallback((volume: number) => {
    const clamped = clamp01(volume);
    voiceVolumeRef.current = clamped;
    setVoiceVolumeState(clamped);
    persistVoiceVolume(clamped);

    for (const entry of peersRef.current.values()) {
      if (entry.audioEl) {
        entry.audioEl.volume = clamped;
      }
    }
  }, []);

  const toggleAutoDuck = useCallback(() => {
    setAutoDuckEnabled((prev) => {
      const next = !prev;
      autoDuckEnabledRef.current = next;
      persistAutoDuck(next);
      if (!next) {
        resetDuckingImmediate();
      }
      return next;
    });
  }, [resetDuckingImmediate]);

  const clearError = useCallback(() => {
    setErrorMessage(null);
  }, []);

  // Socket.IO Voice Mesh Signaling Listeners
  useEffect(() => {
    if (!socket) return;

    const handlePeerJoined = (peer: VoicePeerEventPayload) => {
      if (!inVoiceRef.current) return;
      if (!peer?.socketId || peer.socketId === socket.id) return;
      // Existing peers prepare the RTCPeerConnection and wait for the newly joined peer's SDP offer
      ensurePeerConnection(peer.socketId);
    };

    const handlePeerLeft = (peer: VoicePeerEventPayload) => {
      if (!peer?.socketId) return;
      setPeerStateOverrides((prev) => {
        if (!(peer.socketId in prev)) return prev;
        const copy = { ...prev };
        delete copy[peer.socketId];
        return copy;
      });
      removePeerConnection(peer.socketId);
    };

    const handlePeerState = (state: { socketId: string; isMuted: boolean; isDeafened: boolean }) => {
      if (!state?.socketId) return;
      setPeerStateOverrides((prev) => ({
        ...prev,
        [state.socketId]: {
          isMuted: Boolean(state.isMuted),
          isDeafened: Boolean(state.isDeafened),
        },
      }));
    };

    const handleVoiceSignal = (payload: VoiceSignalReceivePayload) => {
      if (!inVoiceRef.current) return;
      const fromSocketId = payload?.fromSocketId;
      if (!fromSocketId || fromSocketId === socket.id) return;

      const sig = extractSignalData(payload);
      if (!sig) return;

      if (sig.type === 'ice-candidate') {
        if (!sig.candidate) return;
        const entry = ensurePeerConnection(fromSocketId);
        // Buffer early ICE candidates immediately if remoteDescription has not yet resolved
        if (!entry.hasRemoteDescription) {
          entry.pendingCandidates.push(sig.candidate);
          return;
        }
        void enqueuePeerTask(fromSocketId, async () => {
          const current = peersRef.current.get(fromSocketId);
          if (!current) return;
          if (!current.hasRemoteDescription) {
            current.pendingCandidates.push(sig.candidate!);
            return;
          }
          try {
            await current.pc.addIceCandidate(sig.candidate!);
          } catch {
            // ignore stale candidate errors
          }
        });
        return;
      }

      if (sig.type === 'offer' && sig.sdp) {
        const offerSdp = sig.sdp;
        const entry = ensurePeerConnection(fromSocketId);
        entry.hasRemoteDescription = false;

        void enqueuePeerTask(fromSocketId, async () => {
          const current = peersRef.current.get(fromSocketId);
          if (!current) return;
          current.hasRemoteDescription = false;
          await current.pc.setRemoteDescription(offerSdp);
          current.hasRemoteDescription = true;
          await flushPendingCandidates(current);

          const answer = await current.pc.createAnswer();
          await current.pc.setLocalDescription(answer);
          const answerSdp = toPlainSdp(current.pc.localDescription ?? answer);

          socket.emit('voice:signal', {
            targetSocketId: fromSocketId,
            signal: {
              type: 'answer',
              sdp: answerSdp,
            },
            type: 'answer',
            sdp: answerSdp,
          });
        });
        return;
      }

      if (sig.type === 'answer' && sig.sdp) {
        const answerSdp = sig.sdp;
        void enqueuePeerTask(fromSocketId, async () => {
          const current = peersRef.current.get(fromSocketId);
          if (!current) return;
          await current.pc.setRemoteDescription(answerSdp);
          current.hasRemoteDescription = true;
          await flushPendingCandidates(current);
        });
      }
    };

    socket.on('voice:peer-joined', handlePeerJoined);
    socket.on('voice:peer-left', handlePeerLeft);
    socket.on('voice:peer-state', handlePeerState);
    socket.on('voice:signal', handleVoiceSignal);

    return () => {
      socket.off('voice:peer-joined', handlePeerJoined);
      socket.off('voice:peer-left', handlePeerLeft);
      socket.off('voice:peer-state', handlePeerState);
      socket.off('voice:signal', handleVoiceSignal);
    };
  }, [enqueuePeerTask, ensurePeerConnection, flushPendingCandidates, removePeerConnection, socket]);

  // Clear stale peerStateOverrides once room.participants reflects the same state
  useEffect(() => {
    if (!room?.participants) return;
    setPeerStateOverrides((prev) => {
      if (Object.keys(prev).length === 0) return prev;
      let changed = false;
      const next = { ...prev };
      for (const p of room.participants) {
        const override = next[p.socketId];
        if (override && override.isMuted === p.isMuted && override.isDeafened === p.isDeafened) {
          delete next[p.socketId];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [room?.participants]);

  // Clean up if user leaves the room or switches rooms
  const prevRoomIdRef = useRef<string | null>(roomId);
  useEffect(() => {
    if (prevRoomIdRef.current && prevRoomIdRef.current !== roomId) {
      cleanupAllVoiceResources();
      setInVoice(false);
      setIsJoining(false);
      isMutedRef.current = false;
      isDeafenedRef.current = false;
      setIsMuted(false);
      setIsDeafened(false);
      setPeerStateOverrides({});
    }
    prevRoomIdRef.current = roomId;
  }, [cleanupAllVoiceResources, roomId]);

  // Guaranteed unmount cleanup (closes mics, peer connections, AudioContext, and resets ducking to 1.0)
  useEffect(() => {
    return () => {
      cleanupAllVoiceResources();
    };
  }, [cleanupAllVoiceResources]);

  const connectedCount = useMemo(() => {
    let count = 0;
    for (const status of Object.values(peerStatuses)) {
      if (status === 'connected') count += 1;
    }
    return count;
  }, [peerStatuses]);

  return {
    inVoice,
    isJoining,
    isMuted,
    isDeafened,
    voiceVolume,
    autoDuckEnabled,
    isDuckingActive,
    errorMessage,
    clearError,
    peerStatuses,
    connectedCount,
    peerStateOverrides,
    speakingSocketIds,
    audioContainerRef,
    joinVoice,
    leaveVoice,
    toggleMute,
    toggleDeafen,
    setVoiceVolume,
    toggleAutoDuck,
  };
}
