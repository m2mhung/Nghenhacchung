import { useCallback, useEffect, useRef, useState } from 'react';
import type React from 'react';
import { useRoom } from '../../context/RoomContext.js';
import {
  applyInlineAudioAttributes,
  detectPlatformCapabilities,
  unlockPlatformAudio,
} from '../../lib/platformAudio.js';
import type {
  TabAudioPeerJoinedPayload,
  TabAudioStartAck,
  TabAudioStartedPayload,
  TabAudioStoppedPayload,
  VoiceSignalReceivePayload,
  WebRTCSignalData,
} from '../../../shared/types.js';
import {
  DEFAULT_VOICE_RTC_CONFIG,
  safePauseAudioElement,
  safePlayAudioElement,
} from './useVoiceChat.js';

declare global {
  interface Window {
    __ngheNhacTabAudioStream?: MediaStream | null;
  }
}

export const MISSING_TAB_AUDIO_HINT =
  "Hãy tích chọn 'Chia sẻ âm thanh tab' (Share tab audio) khi chọn cửa sổ!";

interface TabPeerEntry {
  socketId: string;
  role: 'streamer' | 'listener';
  pc: RTCPeerConnection;
  hasRemoteDescription: boolean;
  pendingCandidates: RTCIceCandidateInit[];
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(0, Math.min(1, value));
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

function setGlobalTabAudioStream(stream: MediaStream | null): void {
  if (typeof window === 'undefined') return;
  window.__ngheNhacTabAudioStream = stream;
  try {
    window.dispatchEvent(
      new CustomEvent('nghenhac:tab-audio-stream', { detail: { stream } })
    );
  } catch {
    // ignore in minimal environments
  }
}

export interface UseTabAudioShareReturn {
  isSharingLocalTab: boolean;
  isStartingShare: boolean;
  isReceivingRemoteTab: boolean;
  activeStreamerName: string | null;
  activeStreamTitle: string | null;
  tabHintMessage: string | null;
  clearTabHint: () => void;
  remoteTabAudioRef: React.RefObject<HTMLAudioElement | null>;
  startTabShare: () => Promise<void>;
  stopTabShare: () => void;
}

export function useTabAudioShare(
  rtcConfig: RTCConfiguration = DEFAULT_VOICE_RTC_CONFIG
): UseTabAudioShareReturn {
  const { socket, room, roomId, nickname, audioDuckingFactor } = useRoom();

  const [isSharingLocalTab, setIsSharingLocalTab] = useState<boolean>(false);
  const [isStartingShare, setIsStartingShare] = useState<boolean>(false);
  const [isReceivingRemoteTab, setIsReceivingRemoteTab] = useState<boolean>(false);
  const [activeStreamerName, setActiveStreamerName] = useState<string | null>(null);
  const [activeStreamTitle, setActiveStreamTitle] = useState<string | null>(null);
  const [tabHintMessage, setTabHintMessage] = useState<string | null>(null);

  const remoteTabAudioRef = useRef<HTMLAudioElement | null>(null);
  const isSharingLocalRef = useRef<boolean>(false);
  const isStartingShareRef = useRef<boolean>(false);
  const localAudioStreamRef = useRef<MediaStream | null>(null);
  const peersRef = useRef<Map<string, TabPeerEntry>>(new Map());
  const signalQueueRef = useRef<Map<string, Promise<void>>>(new Map());

  const socketRef = useRef(socket);
  socketRef.current = socket;

  const audioDuckingFactorRef = useRef(audioDuckingFactor);
  audioDuckingFactorRef.current = audioDuckingFactor;

  const closePeerEntry = useCallback((peerSocketId: string) => {
    signalQueueRef.current.delete(peerSocketId);
    const entry = peersRef.current.get(peerSocketId);
    if (!entry) return;
    peersRef.current.delete(peerSocketId);
    entry.pc.onicecandidate = null;
    entry.pc.ontrack = null;
    try {
      entry.pc.close();
    } catch {
      // ignore
    }
  }, []);

  const clearRemoteTabPlayback = useCallback(() => {
    setIsReceivingRemoteTab(false);
    setGlobalTabAudioStream(null);
    const el = remoteTabAudioRef.current;
    if (el) {
      safePauseAudioElement(el);
      try {
        el.srcObject = null;
      } catch {
        // ignore
      }
    }
  }, []);

  const cleanupLocalShareState = useCallback(
    (emitStopEvent: boolean) => {
      const wasSharing = isSharingLocalRef.current;
      isSharingLocalRef.current = false;
      isStartingShareRef.current = false;
      setIsSharingLocalTab(false);
      setIsStartingShare(false);

      for (const [peerId, entry] of Array.from(peersRef.current.entries())) {
        if (entry.role === 'streamer') {
          closePeerEntry(peerId);
        }
      }

      if (localAudioStreamRef.current) {
        for (const track of localAudioStreamRef.current.getTracks()) {
          track.onended = null;
          try {
            track.stop();
          } catch {
            // ignore
          }
        }
        localAudioStreamRef.current = null;
      }

      if (emitStopEvent && wasSharing && socketRef.current) {
        socketRef.current.emit('tab-audio:stop');
      }
    },
    [closePeerEntry]
  );

  const cleanupAllTabAudio = useCallback(() => {
    cleanupLocalShareState(false);
    for (const peerId of Array.from(peersRef.current.keys())) {
      closePeerEntry(peerId);
    }
    peersRef.current.clear();
    signalQueueRef.current.clear();
    clearRemoteTabPlayback();
    setActiveStreamerName(null);
    setActiveStreamTitle(null);
  }, [cleanupLocalShareState, clearRemoteTabPlayback, closePeerEntry]);

  const flushPendingCandidates = useCallback(async (entry: TabPeerEntry) => {
    if (!entry.hasRemoteDescription || entry.pendingCandidates.length === 0) return;
    const queued = entry.pendingCandidates.splice(0, entry.pendingCandidates.length);
    for (const cand of queued) {
      try {
        await entry.pc.addIceCandidate(cand);
      } catch {
        // ignore stale candidate errors
      }
    }
  }, []);

  const enqueueTabTask = useCallback((peerSocketId: string, task: () => Promise<void>) => {
    const prev = signalQueueRef.current.get(peerSocketId) ?? Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(() => task())
      .catch(() => {});
    signalQueueRef.current.set(peerSocketId, next);
    return next;
  }, []);

  const createTabPeerConnection = useCallback(
    (peerSocketId: string, role: 'streamer' | 'listener'): TabPeerEntry => {
      closePeerEntry(peerSocketId);
      const pc = new RTCPeerConnection(rtcConfig);
      const entry: TabPeerEntry = {
        socketId: peerSocketId,
        role,
        pc,
        hasRemoteDescription: false,
        pendingCandidates: [],
      };
      peersRef.current.set(peerSocketId, entry);

      if (role === 'streamer' && localAudioStreamRef.current) {
        for (const track of localAudioStreamRef.current.getAudioTracks()) {
          pc.addTrack(track, localAudioStreamRef.current);
        }
      }

      pc.onicecandidate = (event: RTCPeerConnectionIceEvent) => {
        if (!event.candidate) return;
        const plainCand = toPlainCandidate(event.candidate);
        socketRef.current?.emit('tab-audio:signal', {
          targetSocketId: peerSocketId,
          signal: {
            type: 'ice-candidate',
            candidate: plainCand,
          },
          type: 'ice-candidate',
          candidate: plainCand,
        });
      };

      if (role === 'listener') {
        pc.ontrack = (event: RTCTrackEvent) => {
          const remoteStream =
            (event.streams && event.streams[0]) ||
            (typeof MediaStream !== 'undefined' ? new MediaStream([event.track]) : null);
          if (!remoteStream) return;

          setGlobalTabAudioStream(remoteStream);
          setIsReceivingRemoteTab(true);

          const audioEl = remoteTabAudioRef.current;
          if (audioEl) {
            applyInlineAudioAttributes(audioEl);
            audioEl.volume = clamp01(audioDuckingFactorRef.current);
            try {
              audioEl.srcObject = remoteStream;
            } catch {
              // ignore in synthetic DOM
            }
            safePlayAudioElement(audioEl);
          }
        };
      }

      return entry;
    },
    [closePeerEntry, rtcConfig]
  );

  const sendTabOfferToListener = useCallback(
    (listenerSocketId: string) => {
      if (!listenerSocketId || listenerSocketId === socketRef.current?.id) return;
      if (!isSharingLocalRef.current || !localAudioStreamRef.current) return;

      void enqueueTabTask(listenerSocketId, async () => {
        if (!isSharingLocalRef.current || !localAudioStreamRef.current) return;
        const entry = createTabPeerConnection(listenerSocketId, 'streamer');
        const offer = await entry.pc.createOffer();
        await entry.pc.setLocalDescription(offer);
        const sdp = toPlainSdp(entry.pc.localDescription ?? offer);
        socketRef.current?.emit('tab-audio:signal', {
          targetSocketId: listenerSocketId,
          signal: {
            type: 'offer',
            sdp,
          },
          type: 'offer',
          sdp,
        });
      });
    },
    [createTabPeerConnection, enqueueTabTask]
  );

  const stopTabShare = useCallback(() => {
    cleanupLocalShareState(true);
  }, [cleanupLocalShareState]);

  const startTabShare = useCallback(async () => {
    void unlockPlatformAudio();
    if (isSharingLocalRef.current || isStartingShareRef.current) return;
    setTabHintMessage(null);

    if (!socketRef.current) {
      setTabHintMessage('Chưa kết nối tới máy chủ phòng nghe nhạc.');
      return;
    }

    const platformCaps = detectPlatformCapabilities();
    if (
      !platformCaps.canCaptureTabAudio ||
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getDisplayMedia
    ) {
      setTabHintMessage(
        'Trình duyệt hiện tại không hỗ trợ phát trực tiếp âm thanh Tab. Trên điện thoại, bạn vẫn nghe trực tiếp âm thanh Tab phát từ máy tính.'
      );
      return;
    }

    if (typeof RTCPeerConnection === 'undefined') {
      setTabHintMessage('Trình duyệt hiện tại không hỗ trợ WebRTC.');
      return;
    }

    isStartingShareRef.current = true;
    setIsStartingShare(true);

    let capturedStream: MediaStream;
    try {
      capturedStream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
    } catch (err) {
      isStartingShareRef.current = false;
      setIsStartingShare(false);
      const name = err instanceof Error ? err.name : '';
      if (name !== 'AbortError' && name !== 'NotAllowedError') {
        setTabHintMessage('Không thể bắt đầu chia sẻ âm thanh Tab. Vui lòng thử lại.');
      }
      return;
    }

    const audioTracks = capturedStream.getAudioTracks();
    // Always stop unused video tracks immediately so only high-quality stereo audio is streamed
    for (const videoTrack of capturedStream.getVideoTracks()) {
      try {
        videoTrack.stop();
        capturedStream.removeTrack?.(videoTrack);
      } catch {
        // ignore
      }
    }

    if (audioTracks.length === 0) {
      for (const track of capturedStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      isStartingShareRef.current = false;
      setIsStartingShare(false);
      const osTip = platformCaps.isMacOS
        ? " Trên macOS, hãy chọn thẻ 'Tab trình duyệt' (Chrome/Safari Tab) thay vì chia sẻ toàn màn hình."
        : platformCaps.isWindows
          ? " Trên Windows Chrome/Edge, hãy bật tuỳ chọn 'Share tab audio' hoặc 'Share system audio' ở góc dưới."
          : '';
      setTabHintMessage(`${MISSING_TAB_AUDIO_HINT}${osTip}`);
      return;
    }

    const audioOnlyStream =
      typeof MediaStream !== 'undefined' ? new MediaStream(audioTracks) : capturedStream;

    const primaryAudioTrack = audioTracks[0];
    primaryAudioTrack.onended = () => {
      cleanupLocalShareState(true);
    };

    const rawLabel = primaryAudioTrack.label?.trim();
    const displayName = nickname?.trim() || 'Bạn nghe nhạc';
    const streamTitle =
      rawLabel && !/^default|system|tab$/i.test(rawLabel)
        ? `Tab trực tiếp: ${rawLabel.slice(0, 80)}`
        : `Âm thanh Tab trực tiếp từ ${displayName}`;

    clearRemoteTabPlayback();
    localAudioStreamRef.current = audioOnlyStream;
    isStartingShareRef.current = false;
    isSharingLocalRef.current = true;
    setIsStartingShare(false);
    setIsSharingLocalTab(true);
    setActiveStreamerName(displayName);
    setActiveStreamTitle(streamTitle);

    socketRef.current.emit('tab-audio:start', { title: streamTitle }, (ack: TabAudioStartAck) => {
      if (!isSharingLocalRef.current) return;
      if (!ack?.ok) {
        cleanupLocalShareState(false);
        setTabHintMessage(ack?.error ?? 'Không thể kích hoạt phát trực tiếp âm thanh Tab.');
        return;
      }
      const peerIds = Array.isArray(ack.peerSocketIds) ? ack.peerSocketIds : [];
      for (const peerId of peerIds) {
        sendTabOfferToListener(peerId);
      }
    });
  }, [cleanupLocalShareState, clearRemoteTabPlayback, nickname, sendTabOfferToListener]);

  const clearTabHint = useCallback(() => {
    setTabHintMessage(null);
  }, []);

  // Sync Auto-Ducking volume & inline playback attributes onto remote Tab Audio <audio> element
  useEffect(() => {
    if (remoteTabAudioRef.current) {
      applyInlineAudioAttributes(remoteTabAudioRef.current);
      remoteTabAudioRef.current.volume = clamp01(audioDuckingFactor);
    }
  }, [audioDuckingFactor]);

  // Reflect initial / room snapshot activeTabStreamerSocketId metadata
  useEffect(() => {
    if (!room) return;
    if (!room.activeTabStreamerSocketId) {
      if (!isSharingLocalRef.current) {
        setActiveStreamerName(null);
        setActiveStreamTitle(null);
      }
      return;
    }
    const streamer = room.participants.find((p) => p.socketId === room.activeTabStreamerSocketId);
    if (streamer) {
      setActiveStreamerName(streamer.nickname);
    }
    if (room.playback.currentTrack?.sourceType === 'tab-stream') {
      setActiveStreamTitle(room.playback.currentTrack.title);
    }
  }, [room]);

  // Socket.IO Tab Audio Signaling Listeners
  useEffect(() => {
    if (!socket) return;

    const handleTabStarted = (payload: TabAudioStartedPayload) => {
      setActiveStreamerName(payload.streamerName);
      setActiveStreamTitle(payload.title);
      if (payload.streamerSocketId !== socket.id && isSharingLocalRef.current) {
        // Another participant took over tab audio streaming
        cleanupLocalShareState(false);
      }
    };

    const handleTabStopped = (payload: TabAudioStoppedPayload) => {
      if (payload?.streamerSocketId === socket.id && isSharingLocalRef.current) {
        cleanupLocalShareState(false);
      }
      for (const [peerId, entry] of Array.from(peersRef.current.entries())) {
        if (entry.role === 'listener' && (!payload?.streamerSocketId || peerId === payload.streamerSocketId)) {
          closePeerEntry(peerId);
        }
      }
      clearRemoteTabPlayback();
      setActiveStreamerName(null);
      setActiveStreamTitle(null);
    };

    const handleTabPeerJoined = (payload: TabAudioPeerJoinedPayload) => {
      if (!isSharingLocalRef.current || !payload?.listenerSocketId) return;
      sendTabOfferToListener(payload.listenerSocketId);
    };

    const handleTabSignal = (payload: VoiceSignalReceivePayload) => {
      const fromSocketId = payload?.fromSocketId;
      if (!fromSocketId || fromSocketId === socket.id) return;

      const sig = extractSignalData(payload);
      if (!sig) return;

      if (sig.type === 'ice-candidate') {
        if (!sig.candidate) return;
        let entry = peersRef.current.get(fromSocketId);
        if (!entry) {
          entry = createTabPeerConnection(
            fromSocketId,
            isSharingLocalRef.current ? 'streamer' : 'listener'
          );
        }
        if (!entry.hasRemoteDescription) {
          entry.pendingCandidates.push(sig.candidate);
          return;
        }
        void enqueueTabTask(fromSocketId, async () => {
          const current = peersRef.current.get(fromSocketId);
          if (!current) return;
          if (!current.hasRemoteDescription) {
            current.pendingCandidates.push(sig.candidate!);
            return;
          }
          try {
            await current.pc.addIceCandidate(sig.candidate!);
          } catch {
            // ignore
          }
        });
        return;
      }

      if (sig.type === 'offer' && sig.sdp) {
        const offerSdp = sig.sdp;
        const existing = peersRef.current.get(fromSocketId);
        const entry =
          existing && existing.role === 'listener'
            ? existing
            : createTabPeerConnection(fromSocketId, 'listener');
        entry.hasRemoteDescription = false;

        void enqueueTabTask(fromSocketId, async () => {
          const current = peersRef.current.get(fromSocketId);
          if (!current) return;
          current.hasRemoteDescription = false;
          await current.pc.setRemoteDescription(offerSdp);
          current.hasRemoteDescription = true;
          await flushPendingCandidates(current);

          const answer = await current.pc.createAnswer();
          await current.pc.setLocalDescription(answer);
          const answerSdp = toPlainSdp(current.pc.localDescription ?? answer);

          socket.emit('tab-audio:signal', {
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
        void enqueueTabTask(fromSocketId, async () => {
          const current = peersRef.current.get(fromSocketId);
          if (!current) return;
          await current.pc.setRemoteDescription(answerSdp);
          current.hasRemoteDescription = true;
          await flushPendingCandidates(current);
        });
      }
    };

    socket.on('tab-audio:started', handleTabStarted);
    socket.on('tab-audio:stopped', handleTabStopped);
    socket.on('tab-audio:peer-joined', handleTabPeerJoined);
    socket.on('tab-audio:signal', handleTabSignal);

    return () => {
      socket.off('tab-audio:started', handleTabStarted);
      socket.off('tab-audio:stopped', handleTabStopped);
      socket.off('tab-audio:peer-joined', handleTabPeerJoined);
      socket.off('tab-audio:signal', handleTabSignal);
    };
  }, [
    cleanupLocalShareState,
    clearRemoteTabPlayback,
    closePeerEntry,
    createTabPeerConnection,
    enqueueTabTask,
    flushPendingCandidates,
    sendTabOfferToListener,
    socket,
  ]);

  // Clean up on room change
  const prevRoomIdRef = useRef<string | null>(roomId);
  useEffect(() => {
    if (prevRoomIdRef.current && prevRoomIdRef.current !== roomId) {
      cleanupAllTabAudio();
    }
    prevRoomIdRef.current = roomId;
  }, [cleanupAllTabAudio, roomId]);

  // Clean up on unmount
  useEffect(() => {
    return () => {
      cleanupAllTabAudio();
    };
  }, [cleanupAllTabAudio]);

  return {
    isSharingLocalTab,
    isStartingShare,
    isReceivingRemoteTab,
    activeStreamerName,
    activeStreamTitle,
    tabHintMessage,
    clearTabHint,
    remoteTabAudioRef,
    startTabShare,
    stopTabShare,
  };
}
