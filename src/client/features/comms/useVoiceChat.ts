import { createVoiceDspMicPipeline, type VoiceDspMicPipeline, type VoiceDspTelemetry } from './voiceDspPipeline.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type React from 'react';
import { useRoom } from '../../context/RoomContext.js';
import {
  applyInlineAudioAttributes,
  cancelVoiceExitAudioRecovery,
  recoverPlatformAudioAfterVoiceExit,
  setPlatformAudioSessionType,
  unlockPlatformAudio,
} from '../../lib/platformAudio.js';
import { parseConfiguredIceServers } from '../../transport/p2pSocketAdapter.js';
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

export function buildDefaultVoiceRtcConfig(envJson?: string): RTCConfiguration {
  return {
    iceServers: parseConfiguredIceServers(envJson),
  };
}

export const DEFAULT_VOICE_RTC_CONFIG: RTCConfiguration = buildDefaultVoiceRtcConfig();

export const VOICE_DUCKED_FACTOR = 0.28;
export const VOICE_DUCK_HOLD_MS = 3000;
export const VOICE_DUCK_FADE_IN_MS = 1200;
export const VOICE_DUCK_FADE_STEP_MS = 50;
/** @deprecated Kept for backwards compatibility; use VOICE_DUCK_HOLD_MS + VOICE_DUCK_FADE_IN_MS. */
export const VOICE_DUCK_RELEASE_MS = VOICE_DUCK_HOLD_MS;
export const VOICE_SPEECH_RMS_THRESHOLD = 0.055;

export function isVoiceSpeech(rms: number, localDsp?: Pick<VoiceDspTelemetry, 'mode' | 'speechProb'> | null) {
  return rms > VOICE_SPEECH_RMS_THRESHOLD &&
    !(localDsp?.mode === 'wasm-worklet' && (localDsp.speechProb ?? 1) < 0.35 && rms < 0.09);
}
export const VOICE_VAD_INTERVAL_MS = 100;

export const DEFAULT_VOICE_DISCONNECTED_GRACE_MS = 1100;
export const DEFAULT_VOICE_ICE_RESTART_TIMEOUT_MS = 1600;
export const DEFAULT_VOICE_RECREATE_TIMEOUT_MS = 1600;
export const DEFAULT_VOICE_RETRY_BACKOFF_BASE_MS = 150;
export const DEFAULT_VOICE_MAX_AUTO_RETRIES = 3;
export const DEFAULT_VOICE_STABLE_RESET_MS = 3000;
export const DEFAULT_VOICE_MESH_RECONCILE_GRACE_MS = 1600;
export const DEFAULT_VOICE_MIC_RETRY_ATTEMPTS = 2;
export const DEFAULT_VOICE_MIC_RETRY_DELAY_MS = 300;
const VAD_SUSPENDED_RESUME_THROTTLE_MS = 2000;

const VOICE_VOLUME_STORAGE_KEY = 'nnc_voice_volume';
const AUTO_DUCK_STORAGE_KEY = 'nnc_auto_duck';

export interface UseVoiceChatOptions {
  disconnectedGraceMs?: number;
  iceRestartTimeoutMs?: number;
  recreateTimeoutMs?: number;
  retryBackoffBaseMs?: number;
  maxAutoRecoveryAttempts?: number;
  stableResetMs?: number;
  meshReconcileGraceMs?: number;
  micRetryMaxAttempts?: number;
  micRetryDelayMs?: number;
  duckHoldMs?: number;
  duckFadeInMs?: number;
  duckFadeStepMs?: number;
}

interface ResolvedVoiceRecoveryOptions {
  disconnectedGraceMs: number;
  iceRestartTimeoutMs: number;
  recreateTimeoutMs: number;
  retryBackoffBaseMs: number;
  maxAutoRecoveryAttempts: number;
  stableResetMs: number;
  meshReconcileGraceMs: number;
  micRetryMaxAttempts: number;
  micRetryDelayMs: number;
  duckHoldMs: number;
  duckFadeInMs: number;
  duckFadeStepMs: number;
}

interface InternalPeerEntry {
  socketId: string;
  pc: RTCPeerConnection;
  createdAt: number;
  everConnected: boolean;
  hasRemoteDescription: boolean;
  pendingCandidates: RTCIceCandidateInit[];
  remoteStream: MediaStream | null;
  audioEl: HTMLAudioElement | null;
  cleanupAudioListeners: (() => void) | null;
  audioSender: RTCRtpSender | null;
  makingOffer: boolean;
  ignoreOffer: boolean;
  isSettingRemoteAnswerPending: boolean;
  remoteSdpSessionId: string | null;
  disposing: boolean;
  status: VoicePeerConnectionStatus;
}

interface PeerRecoveryState {
  attempts: number;
  exhausted: boolean;
  isRecovering: boolean;
  everConnected: boolean;
  disconnectedTimer: number | null;
  backoffTimer: number | null;
  attemptTimeoutTimer: number | null;
  stableResetTimer: number | null;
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

function parseSdpOriginSessionId(sdp?: string): string | null {
  if (!sdp || typeof sdp !== 'string') return null;
  const match = /^o=\S+\s+(\S+)\s+/m.exec(sdp);
  return match?.[1] ?? null;
}

export function isPoliteVoicePeer(mySocketId: string | undefined, peerSocketId: string): boolean {
  if (!mySocketId) return true;
  return String(mySocketId) < String(peerSocketId);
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

function isPcRawConnected(pc: RTCPeerConnection): boolean {
  const cs = pc.connectionState;
  const ics = pc.iceConnectionState;
  return cs === 'connected' || ics === 'connected' || ics === 'completed';
}

function isPcRawFailedOrClosed(pc: RTCPeerConnection): boolean {
  if (isPcRawConnected(pc)) return false;
  const cs = pc.connectionState;
  const ics = pc.iceConnectionState;
  return cs === 'failed' || cs === 'closed' || ics === 'failed' || ics === 'closed';
}

function isPcRawDisconnected(pc: RTCPeerConnection): boolean {
  if (isPcRawConnected(pc) || isPcRawFailedOrClosed(pc)) return false;
  return pc.connectionState === 'disconnected' || pc.iceConnectionState === 'disconnected';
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

function isAudioContextSuspendedLike(ctx: AudioContext | null): boolean {
  if (!ctx) return false;
  const state = String(ctx.state ?? '');
  return state === 'suspended' || state === 'interrupted';
}

function hasLiveAudioTracks(stream: MediaStream | null): boolean {
  if (!stream || typeof stream.getAudioTracks !== 'function') return false;
  const tracks = stream.getAudioTracks();
  if (tracks.length === 0) return false;
  return tracks.some((t) => t.readyState !== 'ended');
}

function resolveRecoveryOptions(options?: UseVoiceChatOptions): ResolvedVoiceRecoveryOptions {
  return {
    disconnectedGraceMs: Math.max(20, options?.disconnectedGraceMs ?? DEFAULT_VOICE_DISCONNECTED_GRACE_MS),
    iceRestartTimeoutMs: Math.max(40, options?.iceRestartTimeoutMs ?? DEFAULT_VOICE_ICE_RESTART_TIMEOUT_MS),
    recreateTimeoutMs: Math.max(40, options?.recreateTimeoutMs ?? DEFAULT_VOICE_RECREATE_TIMEOUT_MS),
    retryBackoffBaseMs: Math.max(10, options?.retryBackoffBaseMs ?? DEFAULT_VOICE_RETRY_BACKOFF_BASE_MS),
    maxAutoRecoveryAttempts: Math.max(0, options?.maxAutoRecoveryAttempts ?? DEFAULT_VOICE_MAX_AUTO_RETRIES),
    stableResetMs: Math.max(50, options?.stableResetMs ?? DEFAULT_VOICE_STABLE_RESET_MS),
    meshReconcileGraceMs: Math.max(50, options?.meshReconcileGraceMs ?? DEFAULT_VOICE_MESH_RECONCILE_GRACE_MS),
    micRetryMaxAttempts: Math.max(1, options?.micRetryMaxAttempts ?? DEFAULT_VOICE_MIC_RETRY_ATTEMPTS),
    micRetryDelayMs: Math.max(10, options?.micRetryDelayMs ?? DEFAULT_VOICE_MIC_RETRY_DELAY_MS),
    duckHoldMs: Math.max(0, options?.duckHoldMs ?? VOICE_DUCK_HOLD_MS),
    duckFadeInMs: Math.max(0, options?.duckFadeInMs ?? VOICE_DUCK_FADE_IN_MS),
    duckFadeStepMs: Math.max(10, options?.duckFadeStepMs ?? VOICE_DUCK_FADE_STEP_MS),
  };
}

export interface UseVoiceChatReturn {
  voiceDspEnabled: boolean;
  voiceDspMode: 'idle' | VoiceDspTelemetry['mode'];
  voiceDspTelemetry: VoiceDspTelemetry | null;
  toggleVoiceDsp: () => void;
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
  isRecoveringVoice: boolean;
  reconnectingPeerIds: string[];
  recoveryFailed: boolean;
  joinVoice: () => Promise<void>;
  leaveVoice: () => void;
  reconnectVoice: () => Promise<void>;
  toggleMute: () => void;
  toggleDeafen: () => void;
  setVoiceVolume: (volume: number) => void;
  /** One person's voice on this device only, 0 to 1, on top of the volume of all voices. */
  peerVolumes: Readonly<Record<string, number>>;
  setPeerVolume: (socketId: string, volume: number) => void;
  toggleAutoDuck: () => void;
}

export function useVoiceChat(
  rtcConfig: RTCConfiguration = DEFAULT_VOICE_RTC_CONFIG,
  options?: UseVoiceChatOptions
): UseVoiceChatReturn {
  const { socket, roomId, room, userId, setAudioDuckingFactor } = useRoom();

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
  const [reconnectingPeerIds, setReconnectingPeerIds] = useState<string[]>([]);
  const [isRecoveringVoice, setIsRecoveringVoice] = useState<boolean>(false);
  const [recoveryFailed, setRecoveryFailed] = useState<boolean>(false);

  const audioContainerRef = useRef<HTMLDivElement | null>(null);
  const inVoiceRef = useRef<boolean>(false);
  const isJoiningRef = useRef<boolean>(false);
  const isMutedRef = useRef<boolean>(false);
  const isDeafenedRef = useRef<boolean>(false);
  const voiceVolumeRef = useRef<number>(voiceVolume);
  const [peerVolumes, setPeerVolumes] = useState<Record<string, number>>({});
  const peerVolumesRef = useRef(peerVolumes);
  const autoDuckEnabledRef = useRef<boolean>(autoDuckEnabled);
  const isDuckedRef = useRef<boolean>(false);
  const currentDuckFactorRef = useRef<number>(1.0);

  const optionsRef = useRef<ResolvedVoiceRecoveryOptions>(resolveRecoveryOptions(options));
  optionsRef.current = resolveRecoveryOptions(options);

  const [voiceDspEnabled, setVoiceDspEnabled] = useState(() => {
    try { return localStorage.getItem('nnc_voice_dsp_enabled') !== 'false'; }
    catch { return true; }
  });
  const enabledRef = useRef(voiceDspEnabled);
  const [voiceDspMode, setVoiceDspMode] = useState<UseVoiceChatReturn['voiceDspMode']>('idle');
  const [voiceDspTelemetry, updateTelemetry] = useState<VoiceDspTelemetry | null>(null);
  const latestTelemetry = useRef<VoiceDspTelemetry | null>(null);
  const setVoiceDspTelemetry = useCallback((data: VoiceDspTelemetry | null) => {
    latestTelemetry.current = data;
    updateTelemetry(data);
  }, []);
  const dspRef = useRef<VoiceDspMicPipeline | null>(null);
  const micGeneration = useRef(0);
  const pendingDsp = useRef(new Map<AbortController, Promise<VoiceDspMicPipeline>>());
  const toggleVoiceDsp = useCallback(() => {
    const next = !enabledRef.current;
    enabledRef.current = next;
    setVoiceDspEnabled(next);
    setVoiceDspTelemetry(null);
    dspRef.current?.setEnabled(next);
    try { localStorage.setItem('nnc_voice_dsp_enabled', String(next)); } catch { /* private mode */ }
  }, []);
  const installDsp = useCallback((pipeline: VoiceDspMicPipeline) => {
    dspRef.current = pipeline;
    pipeline.setEnabled(enabledRef.current);
    pipeline.setMuted(isMutedRef.current);
    setVoiceDspMode(pipeline.mode);
    setVoiceDspTelemetry(null);
  }, []);

  // Keep the hardware stream for track-ended monitoring and recovery.
  const localStreamRef = useRef<MediaStream | null>(null);
  const localTrackCleanupsRef = useRef<Array<() => void>>([]);
  const micRecoveringRef = useRef<boolean>(false);
  const micRecoveryFailedRef = useRef<boolean>(false);
  const manualReconnectingRef = useRef<boolean>(false);

  const peersRef = useRef<Map<string, InternalPeerEntry>>(new Map());
  const peerRecoveryRef = useRef<Map<string, PeerRecoveryState>>(new Map());
  const signalQueueRef = useRef<Map<string, Promise<void>>>(new Map());

  const hasJoinedVoiceOnServerRef = useRef<boolean>(false);
  const sawSelfInVoiceInRoomRef = useRef<boolean>(false);
  const rejoinVoiceTimerRef = useRef<number | null>(null);
  const meshReconcileTimersRef = useRef<Map<string, number>>(new Map());
  const seenInRoomParticipantsRef = useRef<Set<string>>(new Set());

  const audioCtxRef = useRef<AudioContext | null>(null);
  const lastVadResumeAttemptMsRef = useRef<number>(0);
  const analysersRef = useRef<Map<string, StreamAnalyserEntry>>(new Map());
  const vadTimerRef = useRef<number | null>(null);
  const duckHoldTimerRef = useRef<number | null>(null);
  const duckFadeTimerRef = useRef<number | null>(null);
  const roomParticipantsRef = useRef(room?.participants ?? []);
  roomParticipantsRef.current = room?.participants ?? [];

  const socketRef = useRef(socket);
  socketRef.current = socket;

  const userIdRef = useRef(userId);
  userIdRef.current = userId;

  const setAudioDuckingFactorRef = useRef(setAudioDuckingFactor);
  setAudioDuckingFactorRef.current = setAudioDuckingFactor;

  const syncPeerStatusesState = useCallback(() => {
    const next: Record<string, VoicePeerConnectionStatus> = {};
    for (const [peerId, entry] of peersRef.current.entries()) {
      next[peerId] = entry.status;
    }
    setPeerStatuses(next);
  }, []);

  const syncRecoveryUiState = useCallback(() => {
    if (!inVoiceRef.current) {
      setReconnectingPeerIds((prev) => (prev.length === 0 ? prev : []));
      setIsRecoveringVoice(false);
      setRecoveryFailed(false);
      return;
    }

    const activeReconnecting: string[] = [];
    let anyFailed = micRecoveryFailedRef.current;

    for (const [peerId, rec] of peerRecoveryRef.current.entries()) {
      if (!peersRef.current.has(peerId)) continue;
      if (rec.isRecovering && !rec.exhausted) {
        activeReconnecting.push(peerId);
      }
      if (rec.exhausted) {
        anyFailed = true;
      }
    }

    for (const entry of peersRef.current.values()) {
      if (entry.status === 'failed') {
        anyFailed = true;
      }
    }

    setReconnectingPeerIds((prev) => {
      if (
        prev.length === activeReconnecting.length &&
        prev.every((id, idx) => id === activeReconnecting[idx])
      ) {
        return prev;
      }
      return activeReconnecting;
    });
    setIsRecoveringVoice(
      activeReconnecting.length > 0 || micRecoveringRef.current || manualReconnectingRef.current
    );
    setRecoveryFailed(anyFailed);
  }, []);

  const clearPeerRecoveryTimers = useCallback((rec: PeerRecoveryState) => {
    if (rec.disconnectedTimer !== null) {
      window.clearTimeout(rec.disconnectedTimer);
      rec.disconnectedTimer = null;
    }
    if (rec.backoffTimer !== null) {
      window.clearTimeout(rec.backoffTimer);
      rec.backoffTimer = null;
    }
    if (rec.attemptTimeoutTimer !== null) {
      window.clearTimeout(rec.attemptTimeoutTimer);
      rec.attemptTimeoutTimer = null;
    }
    if (rec.stableResetTimer !== null) {
      window.clearTimeout(rec.stableResetTimer);
      rec.stableResetTimer = null;
    }
  }, []);

  const deletePeerRecoveryState = useCallback(
    (peerSocketId: string) => {
      const rec = peerRecoveryRef.current.get(peerSocketId);
      if (!rec) return;
      clearPeerRecoveryTimers(rec);
      peerRecoveryRef.current.delete(peerSocketId);
    },
    [clearPeerRecoveryTimers]
  );

  const getOrCreatePeerRecovery = useCallback((peerSocketId: string): PeerRecoveryState => {
    let rec = peerRecoveryRef.current.get(peerSocketId);
    if (!rec) {
      rec = {
        attempts: 0,
        exhausted: false,
        isRecovering: false,
        everConnected: false,
        disconnectedTimer: null,
        backoffTimer: null,
        attemptTimeoutTimer: null,
        stableResetTimer: null,
      };
      peerRecoveryRef.current.set(peerSocketId, rec);
    }
    return rec;
  }, []);

  const clearMeshReconcileTimers = useCallback(() => {
    for (const timerId of meshReconcileTimersRef.current.values()) {
      window.clearTimeout(timerId);
    }
    meshReconcileTimersRef.current.clear();
  }, []);

  const clearRejoinVoiceTimer = useCallback(() => {
    if (rejoinVoiceTimerRef.current !== null) {
      window.clearTimeout(rejoinVoiceTimerRef.current);
      rejoinVoiceTimerRef.current = null;
    }
  }, []);

  const clearDuckTimers = useCallback(() => {
    if (duckHoldTimerRef.current !== null) {
      window.clearTimeout(duckHoldTimerRef.current);
      duckHoldTimerRef.current = null;
    }
    if (duckFadeTimerRef.current !== null) {
      window.clearInterval(duckFadeTimerRef.current);
      duckFadeTimerRef.current = null;
    }
  }, []);

  const resetDuckingImmediate = useCallback(() => {
    clearDuckTimers();
    isDuckedRef.current = false;
    currentDuckFactorRef.current = 1.0;
    setIsDuckingActive(false);
    setAudioDuckingFactorRef.current(1.0);
  }, [clearDuckTimers]);

  const engageDuckingImmediate = useCallback(() => {
    clearDuckTimers();
    if (!isDuckedRef.current) {
      isDuckedRef.current = true;
      setIsDuckingActive(true);
    }
    if (currentDuckFactorRef.current !== VOICE_DUCKED_FACTOR) {
      currentDuckFactorRef.current = VOICE_DUCKED_FACTOR;
      setAudioDuckingFactorRef.current(VOICE_DUCKED_FACTOR);
    }
  }, [clearDuckTimers]);

  const detachLocalTrackListeners = useCallback(() => {
    const cleanups = localTrackCleanupsRef.current.splice(0, localTrackCleanupsRef.current.length);
    for (const fn of cleanups) {
      try {
        fn();
      } catch {
        // ignore
      }
    }
  }, []);

  const stopAndReleaseLocalStream = useCallback(() => {
    detachLocalTrackListeners();
    const closing = dspRef.current?.dispose();
    dspRef.current = null;
    if (localStreamRef.current) {
      for (const track of localStreamRef.current.getTracks()) {
        try {
          track.onended = null;
        } catch {
          // ignore
        }
        try {
          track.enabled = false;
        } catch {
          // ignore read-only synthetic track mocks
        }
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      localStreamRef.current = null;
    }
    return closing;
  }, [detachLocalTrackListeners]);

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
        if (isAudioContextSuspendedLike(ctx) && typeof ctx.resume === 'function') {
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

  const applyPeerOutput = useCallback((entry: InternalPeerEntry) => {
    if (!entry.audioEl) return;
    const own = peerVolumesRef.current[entry.socketId] ?? 1;
    // iPhones ignore the volume of a sound on a page, but they do follow muted.
    entry.audioEl.muted = isDeafenedRef.current || own === 0;
    entry.audioEl.volume = clamp01(voiceVolumeRef.current * own);
  }, []);

  const resumeVoiceAudioOutputsSync = useCallback(() => {
    const ctx = audioCtxRef.current;
    if (isAudioContextSuspendedLike(ctx) && typeof ctx?.resume === 'function') {
      try {
        const maybePromise = ctx.resume();
        if (maybePromise && typeof maybePromise.catch === 'function') {
          void maybePromise.catch(() => {});
        }
      } catch {
        // ignore resume errors before user gesture
      }
    }

    for (const entry of peersRef.current.values()) {
      if (!entry.audioEl || entry.disposing) continue;
      applyPeerOutput(entry);
      if (!isDeafenedRef.current && entry.audioEl.paused) {
        safePlayAudioElement(entry.audioEl);
      }
    }
  }, []);

  const sampleActiveSpeakers = useCallback((attemptSuspendedResume: boolean): Set<string> => {
    const activeSpeakers = new Set<string>();
    const mySocketId = socketRef.current?.id ?? 'local';
    const ctx = audioCtxRef.current;
    const ctxSuspended = isAudioContextSuspendedLike(ctx);

    if (ctxSuspended) {
      if (attemptSuspendedResume) {
        const now = Date.now();
        if (
          now - lastVadResumeAttemptMsRef.current >= VAD_SUSPENDED_RESUME_THROTTLE_MS &&
          typeof ctx?.resume === 'function'
        ) {
          lastVadResumeAttemptMsRef.current = now;
          try {
            void ctx.resume().catch(() => {});
          } catch {
            // ignore
          }
        }
      }
    } else {
      for (const [key, item] of analysersRef.current.entries()) {
        const isLocal = key === 'local';
        if (isLocal) {
          if (isMutedRef.current || !hasLiveAudioTracks(localStreamRef.current)) {
            continue;
          }
        } else {
          if (isDeafenedRef.current) {
            continue;
          }
          const peerEntry = peersRef.current.get(key);
          if (!peerEntry || peerEntry.status !== 'connected') {
            continue;
          }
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

        if (isVoiceSpeech(rms, key === 'local' && enabledRef.current ? latestTelemetry.current : null)) {
          activeSpeakers.add(isLocal ? mySocketId : key);
        }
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

    return activeSpeakers;
  }, []);

  const startDuckFadeInRamp = useCallback(() => {
    if (!inVoiceRef.current || !isDuckedRef.current || !autoDuckEnabledRef.current) {
      resetDuckingImmediate();
      return;
    }

    const fadeInMs = optionsRef.current.duckFadeInMs;
    const stepMs = optionsRef.current.duckFadeStepMs;
    const startFactor = clamp01(currentDuckFactorRef.current);

    if (fadeInMs <= 0 || startFactor >= 1.0) {
      resetDuckingImmediate();
      return;
    }

    if (duckFadeTimerRef.current !== null) {
      window.clearInterval(duckFadeTimerRef.current);
      duckFadeTimerRef.current = null;
    }

    const startedAtMs = Date.now();
    let stepCount = 0;

    duckFadeTimerRef.current = window.setInterval(() => {
      if (!inVoiceRef.current || !isDuckedRef.current || !autoDuckEnabledRef.current) {
        resetDuckingImmediate();
        return;
      }

      const midFadeSpeakers = sampleActiveSpeakers(false);
      if (midFadeSpeakers.size > 0) {
        engageDuckingImmediate();
        return;
      }

      stepCount += 1;
      const elapsedMs = Math.max(Date.now() - startedAtMs, stepCount * stepMs);
      const progress = clamp01(elapsedMs / fadeInMs);

      if (progress >= 1) {
        clearDuckTimers();
        isDuckedRef.current = false;
        currentDuckFactorRef.current = 1.0;
        setIsDuckingActive(false);
        setAudioDuckingFactorRef.current(1.0);
        return;
      }

      const nextFactor =
        Math.round((startFactor + (1 - startFactor) * progress) * 10000) / 10000;
      if (nextFactor > currentDuckFactorRef.current) {
        currentDuckFactorRef.current = nextFactor;
        setAudioDuckingFactorRef.current(nextFactor);
      }
    }, stepMs);
  }, [clearDuckTimers, engageDuckingImmediate, resetDuckingImmediate, sampleActiveSpeakers]);

  const scheduleDuckHoldAndFadeIn = useCallback(() => {
    if (duckHoldTimerRef.current !== null || duckFadeTimerRef.current !== null) {
      return;
    }

    const holdMs = optionsRef.current.duckHoldMs;
    if (holdMs <= 0) {
      startDuckFadeInRamp();
      return;
    }

    duckHoldTimerRef.current = window.setTimeout(() => {
      duckHoldTimerRef.current = null;
      if (!inVoiceRef.current || !isDuckedRef.current || !autoDuckEnabledRef.current) {
        resetDuckingImmediate();
        return;
      }

      const speakersAtHoldEnd = sampleActiveSpeakers(false);
      if (speakersAtHoldEnd.size > 0) {
        engageDuckingImmediate();
        return;
      }

      startDuckFadeInRamp();
    }, holdMs);
  }, [engageDuckingImmediate, resetDuckingImmediate, sampleActiveSpeakers, startDuckFadeInRamp]);

  const startVadLoop = useCallback(() => {
    if (vadTimerRef.current !== null) return;

    vadTimerRef.current = window.setInterval(() => {
      if (!inVoiceRef.current) return;

      const activeSpeakers = sampleActiveSpeakers(true);
      const someoneSpeaking = activeSpeakers.size > 0;

      if (someoneSpeaking && autoDuckEnabledRef.current) {
        engageDuckingImmediate();
      } else if (!someoneSpeaking && isDuckedRef.current) {
        scheduleDuckHoldAndFadeIn();
      }
    }, VOICE_VAD_INTERVAL_MS);
  }, [engageDuckingImmediate, sampleActiveSpeakers, scheduleDuckHoldAndFadeIn]);

  const stopVadAndCloseAudioContext = useCallback((): Promise<void> => {
    if (vadTimerRef.current !== null) {
      window.clearInterval(vadTimerRef.current);
      vadTimerRef.current = null;
    }
    for (const key of Array.from(analysersRef.current.keys())) {
      detachAnalyser(key);
    }
    analysersRef.current.clear();

    let closePromise: Promise<void> = Promise.resolve();
    if (audioCtxRef.current) {
      const ctx = audioCtxRef.current;
      audioCtxRef.current = null;
      if (ctx.state !== 'closed' && typeof ctx.close === 'function') {
        try {
          const maybePromise = ctx.close();
          if (maybePromise && typeof maybePromise.then === 'function') {
            closePromise = maybePromise.then(
              () => undefined,
              () => undefined
            );
          }
        } catch {
          closePromise = Promise.resolve();
        }
      }
    }
    setSpeakingSocketIds((prev) => (prev.size === 0 ? prev : new Set()));
    return closePromise;
  }, [detachAnalyser]);

  const disposePeerEntryOnly = useCallback(
    (peerSocketId: string): RTCIceCandidateInit[] => {
      detachAnalyser(peerSocketId);
      const entry = peersRef.current.get(peerSocketId);
      if (!entry) return [];

      entry.disposing = true;
      const carryCandidates = !entry.hasRemoteDescription ? [...entry.pendingCandidates] : [];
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

      if (entry.cleanupAudioListeners) {
        try {
          entry.cleanupAudioListeners();
        } catch {
          // ignore
        }
        entry.cleanupAudioListeners = null;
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

      return carryCandidates;
    },
    [detachAnalyser]
  );

  const removePeerConnection = useCallback(
    (peerSocketId: string) => {
      signalQueueRef.current.delete(peerSocketId);
      const meshTimer = meshReconcileTimersRef.current.get(peerSocketId);
      if (meshTimer !== undefined) {
        window.clearTimeout(meshTimer);
        meshReconcileTimersRef.current.delete(peerSocketId);
      }
      deletePeerRecoveryState(peerSocketId);
      disposePeerEntryOnly(peerSocketId);
      syncPeerStatusesState();
      syncRecoveryUiState();
    },
    [deletePeerRecoveryState, disposePeerEntryOnly, syncPeerStatusesState, syncRecoveryUiState]
  );

  const cleanupAllVoiceResources = useCallback(
    (cleanupOptions?: { recoverPlaybackAudio?: boolean }) => {
      inVoiceRef.current = false;
      isJoiningRef.current = false;
      hasJoinedVoiceOnServerRef.current = false;
      sawSelfInVoiceInRoomRef.current = false;
      micRecoveringRef.current = false;
      micRecoveryFailedRef.current = false;
      manualReconnectingRef.current = false;

      clearRejoinVoiceTimer();
      clearMeshReconcileTimers();

      for (const peerId of Array.from(peersRef.current.keys())) {
        removePeerConnection(peerId);
      }
      for (const peerId of Array.from(peerRecoveryRef.current.keys())) {
        deletePeerRecoveryState(peerId);
      }
      peersRef.current.clear();
      peerRecoveryRef.current.clear();
      signalQueueRef.current.clear();

      micGeneration.current++;
      const pending = Array.from(pendingDsp.current, ([controller, task]) => {
        controller.abort();
        return task.then(pipeline => pipeline.dispose());
      });
      const closing = stopAndReleaseLocalStream();
      setVoiceDspMode('idle');
      setVoiceDspTelemetry(null);
      const vadClosePromise = stopVadAndCloseAudioContext();
      resetDuckingImmediate();
      setPeerStatuses({});
      setReconnectingPeerIds([]);
      setIsRecoveringVoice(false);
      setRecoveryFailed(false);

      if (cleanupOptions?.recoverPlaybackAudio) {
        void recoverPlatformAudioAfterVoiceExit({
          waitBeforeSettle: closing || pending.length ? Promise.allSettled([closing, vadClosePromise, ...pending]) : vadClosePromise,
          isStillInVoice: () => inVoiceRef.current || isJoiningRef.current,
        });
      }
    },
    [
      clearMeshReconcileTimers,
      clearRejoinVoiceTimer,
      deletePeerRecoveryState,
      removePeerConnection,
      resetDuckingImmediate,
      stopAndReleaseLocalStream,
      stopVadAndCloseAudioContext,
    ]
  );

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

  const triggerPeerRecoveryAttemptRef = useRef<
    (peerSocketId: string, reason: 'disconnected' | 'failed' | 'timeout') => void
  >(() => {});

  const ensurePeerConnection = useCallback(
    (peerSocketId: string): InternalPeerEntry => {
      const existing = peersRef.current.get(peerSocketId);
      if (existing) return existing;

      const pc = new RTCPeerConnection(rtcConfig);
      const entry: InternalPeerEntry = {
        socketId: peerSocketId,
        pc,
        createdAt: Date.now(),
        everConnected: false,
        hasRemoteDescription: false,
        pendingCandidates: [],
        remoteStream: null,
        audioEl: null,
        cleanupAudioListeners: null,
        audioSender: null,
        makingOffer: false,
        ignoreOffer: false,
        isSettingRemoteAnswerPending: false,
        remoteSdpSessionId: null,
        disposing: false,
        status: 'connecting',
      };

      peersRef.current.set(peerSocketId, entry);

      const localStream = dspRef.current?.outboundStream ?? localStreamRef.current;
      if (localStream) {
        for (const track of localStream.getAudioTracks()) {
          if (track.readyState !== 'ended') {
            const sender = pc.addTrack(track, localStream);
            if (!entry.audioSender && sender) {
              entry.audioSender = sender;
            }
          }
        }
      }

      pc.onicecandidate = (event: RTCPeerConnectionIceEvent) => {
        if (!event.candidate || !inVoiceRef.current || entry.disposing) return;
        if (peersRef.current.get(peerSocketId) !== entry) return;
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
        if (entry.disposing || peersRef.current.get(peerSocketId) !== entry) return;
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

        if (entry.cleanupAudioListeners) {
          entry.cleanupAudioListeners();
          entry.cleanupAudioListeners = null;
        }

        if (entry.audioEl && remoteStream) {
          const audioEl = entry.audioEl;
          applyPeerOutput(entry);
          try {
            audioEl.srcObject = remoteStream;
          } catch {
            // ignore in synthetic test DOM
          }
          safePlayAudioElement(audioEl);

          let replayTimer: number | null = null;
          const scheduleAutoReplay = () => {
            if (entry.disposing || !inVoiceRef.current || isDeafenedRef.current) return;
            if (peersRef.current.get(peerSocketId) !== entry) return;
            if (replayTimer !== null) return;
            replayTimer = window.setTimeout(() => {
              replayTimer = null;
              if (entry.disposing || !inVoiceRef.current || isDeafenedRef.current) return;
              if (peersRef.current.get(peerSocketId) !== entry) return;
              if (audioEl.paused) {
                safePlayAudioElement(audioEl);
              }
            }, 60);
          };

          const handleTrackUnmute = () => {
            if (entry.disposing || !inVoiceRef.current) return;
            if (!isDeafenedRef.current && audioEl.paused) {
              safePlayAudioElement(audioEl);
            }
            if (isAudioContextSuspendedLike(audioCtxRef.current)) {
              void audioCtxRef.current?.resume?.().catch(() => {});
            }
          };

          audioEl.addEventListener?.('pause', scheduleAutoReplay);
          audioEl.addEventListener?.('stalled', scheduleAutoReplay);
          audioEl.addEventListener?.('error', scheduleAutoReplay);

          const incomingTrack = event.track;
          if (incomingTrack) {
            if (typeof incomingTrack.addEventListener === 'function') {
              incomingTrack.addEventListener('unmute', handleTrackUnmute);
            } else if ('onunmute' in incomingTrack) {
              incomingTrack.onunmute = handleTrackUnmute;
            }
          }

          entry.cleanupAudioListeners = () => {
            if (replayTimer !== null) {
              window.clearTimeout(replayTimer);
              replayTimer = null;
            }
            audioEl.removeEventListener?.('pause', scheduleAutoReplay);
            audioEl.removeEventListener?.('stalled', scheduleAutoReplay);
            audioEl.removeEventListener?.('error', scheduleAutoReplay);
            if (incomingTrack) {
              if (typeof incomingTrack.removeEventListener === 'function') {
                incomingTrack.removeEventListener('unmute', handleTrackUnmute);
              }
              if ('onunmute' in incomingTrack && incomingTrack.onunmute === handleTrackUnmute) {
                incomingTrack.onunmute = null;
              }
            }
          };
        }

        if (remoteStream) {
          attachStreamToVad(peerSocketId, remoteStream);
        }
      };

      const handleStateUpdate = () => {
        if (!inVoiceRef.current || entry.disposing) return;
        if (peersRef.current.get(peerSocketId) !== entry) return;

        const rec = getOrCreatePeerRecovery(peerSocketId);
        const maxAttempts = optionsRef.current.maxAutoRecoveryAttempts;

        if (isPcRawConnected(pc)) {
          clearPeerRecoveryTimers(rec);
          entry.everConnected = true;
          rec.everConnected = true;
          rec.exhausted = false;
          rec.isRecovering = false;

          if (rec.attempts > 0) {
            rec.stableResetTimer = window.setTimeout(() => {
              rec.stableResetTimer = null;
              if (peersRef.current.get(peerSocketId) === entry && isPcRawConnected(entry.pc)) {
                rec.attempts = 0;
              }
            }, optionsRef.current.stableResetMs);
          }

          if (entry.status !== 'connected') {
            entry.status = 'connected';
            syncPeerStatusesState();
          }
          syncRecoveryUiState();
          resumeVoiceAudioOutputsSync();
          return;
        }

        if (isPcRawDisconnected(pc)) {
          if (rec.stableResetTimer !== null) {
            window.clearTimeout(rec.stableResetTimer);
            rec.stableResetTimer = null;
          }

          if (rec.exhausted || maxAttempts === 0) {
            rec.exhausted = true;
            rec.isRecovering = false;
            if (entry.status !== 'failed') {
              entry.status = 'failed';
              syncPeerStatusesState();
            }
            syncRecoveryUiState();
            return;
          }

          rec.isRecovering = true;
          if (entry.status !== 'connecting') {
            entry.status = 'connecting';
            syncPeerStatusesState();
          }
          syncRecoveryUiState();

          if (
            rec.disconnectedTimer === null &&
            rec.backoffTimer === null &&
            rec.attemptTimeoutTimer === null
          ) {
            rec.disconnectedTimer = window.setTimeout(() => {
              rec.disconnectedTimer = null;
              triggerPeerRecoveryAttemptRef.current(peerSocketId, 'disconnected');
            }, optionsRef.current.disconnectedGraceMs);
          }
          return;
        }

        if (isPcRawFailedOrClosed(pc)) {
          if (rec.disconnectedTimer !== null) {
            window.clearTimeout(rec.disconnectedTimer);
            rec.disconnectedTimer = null;
          }
          if (rec.stableResetTimer !== null) {
            window.clearTimeout(rec.stableResetTimer);
            rec.stableResetTimer = null;
          }
          if (rec.attemptTimeoutTimer !== null) {
            window.clearTimeout(rec.attemptTimeoutTimer);
            rec.attemptTimeoutTimer = null;
          }

          if (rec.exhausted || rec.attempts >= maxAttempts) {
            if (rec.backoffTimer !== null) {
              window.clearTimeout(rec.backoffTimer);
              rec.backoffTimer = null;
            }
            rec.exhausted = true;
            rec.isRecovering = false;
            if (entry.status !== 'failed') {
              entry.status = 'failed';
              syncPeerStatusesState();
            }
            syncRecoveryUiState();
            return;
          }

          rec.isRecovering = true;
          if (entry.status !== 'connecting') {
            entry.status = 'connecting';
            syncPeerStatusesState();
          }
          syncRecoveryUiState();

          if (rec.backoffTimer === null) {
            const delay = optionsRef.current.retryBackoffBaseMs * Math.pow(2, rec.attempts);
            rec.backoffTimer = window.setTimeout(() => {
              rec.backoffTimer = null;
              triggerPeerRecoveryAttemptRef.current(peerSocketId, 'failed');
            }, delay);
          }
          return;
        }

        // 'new' | 'connecting' | 'checking'
        if (entry.status !== 'connecting') {
          entry.status = 'connecting';
          syncPeerStatusesState();
        }
      };

      pc.onconnectionstatechange = handleStateUpdate;
      pc.oniceconnectionstatechange = handleStateUpdate;

      syncPeerStatusesState();
      return entry;
    },
    [
      attachStreamToVad,
      clearPeerRecoveryTimers,
      getOrCreatePeerRecovery,
      resumeVoiceAudioOutputsSync,
      rtcConfig,
      syncPeerStatusesState,
      syncRecoveryUiState,
    ]
  );

  const recreatePeerEntry = useCallback(
    (peerSocketId: string, preserveEarlyCandidates = false): InternalPeerEntry => {
      const carried = disposePeerEntryOnly(peerSocketId);
      signalQueueRef.current.delete(peerSocketId);
      const fresh = ensurePeerConnection(peerSocketId);
      if (preserveEarlyCandidates && carried.length > 0) {
        fresh.pendingCandidates.push(...carried);
      }
      return fresh;
    },
    [disposePeerEntryOnly, ensurePeerConnection]
  );

  const initiateOfferToPeer = useCallback(
    (peerSocketId: string, offerOptions?: RTCOfferOptions) => {
      if (!peerSocketId || peerSocketId === socketRef.current?.id) return;
      void enqueuePeerTask(peerSocketId, async () => {
        const entry = ensurePeerConnection(peerSocketId);
        if (entry.disposing || peersRef.current.get(peerSocketId) !== entry) return;

        entry.makingOffer = true;
        try {
          const offer = offerOptions
            ? await entry.pc.createOffer(offerOptions)
            : await entry.pc.createOffer();
          if (entry.disposing || peersRef.current.get(peerSocketId) !== entry) return;
          const sigState = entry.pc.signalingState;
          if (sigState && sigState !== 'stable') {
            return;
          }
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
        } finally {
          entry.makingOffer = false;
        }
      });
    },
    [enqueuePeerTask, ensurePeerConnection]
  );

  const triggerPeerRecoveryAttempt = useCallback(
    (peerSocketId: string, reason: 'disconnected' | 'failed' | 'timeout') => {
      if (!inVoiceRef.current) return;
      if (!peerSocketId || peerSocketId === socketRef.current?.id) return;

      const current = peersRef.current.get(peerSocketId);
      const rec = getOrCreatePeerRecovery(peerSocketId);

      if (current && isPcRawConnected(current.pc)) {
        clearPeerRecoveryTimers(rec);
        rec.exhausted = false;
        rec.isRecovering = false;
        current.status = 'connected';
        syncPeerStatusesState();
        syncRecoveryUiState();
        return;
      }

      const maxAttempts = optionsRef.current.maxAutoRecoveryAttempts;
      if (rec.attempts >= maxAttempts) {
        clearPeerRecoveryTimers(rec);
        rec.exhausted = true;
        rec.isRecovering = false;
        if (current) {
          current.status = 'failed';
        }
        syncPeerStatusesState();
        syncRecoveryUiState();
        return;
      }

      rec.attempts += 1;
      rec.exhausted = false;
      rec.isRecovering = true;

      const useIceRestart =
        reason === 'disconnected' &&
        rec.attempts === 1 &&
        Boolean(current && !isPcRawFailedOrClosed(current.pc));

      if (useIceRestart && current) {
        current.status = 'connecting';
        syncPeerStatusesState();
        syncRecoveryUiState();

        try {
          current.pc.restartIce?.();
        } catch {
          // ignore if browser/mock does not implement restartIce()
        }
        initiateOfferToPeer(peerSocketId, { iceRestart: true });

        rec.attemptTimeoutTimer = window.setTimeout(() => {
          rec.attemptTimeoutTimer = null;
          triggerPeerRecoveryAttemptRef.current(peerSocketId, 'timeout');
        }, optionsRef.current.iceRestartTimeoutMs);
        return;
      }

      // Step 2: Full Peer Recreation
      const fresh = recreatePeerEntry(peerSocketId, false);
      fresh.status = 'connecting';
      syncPeerStatusesState();
      syncRecoveryUiState();

      initiateOfferToPeer(peerSocketId);

      rec.attemptTimeoutTimer = window.setTimeout(() => {
        rec.attemptTimeoutTimer = null;
        triggerPeerRecoveryAttemptRef.current(peerSocketId, 'timeout');
      }, optionsRef.current.recreateTimeoutMs);
    },
    [
      clearPeerRecoveryTimers,
      getOrCreatePeerRecovery,
      initiateOfferToPeer,
      recreatePeerEntry,
      syncPeerStatusesState,
      syncRecoveryUiState,
    ]
  );

  triggerPeerRecoveryAttemptRef.current = triggerPeerRecoveryAttempt;

  const recoverLocalMicrophoneRef = useRef<() => Promise<boolean>>(async () => false);

  const attachLocalStreamTrackMonitors = useCallback(
    (stream: MediaStream) => {
      detachLocalTrackListeners();
      const cleanups: Array<() => void> = [];

      for (const track of stream.getAudioTracks()) {
        track.enabled = !isMutedRef.current;
        let endedHandled = false;
        const onEnded = () => {
          if (endedHandled) return;
          endedHandled = true;
          if (!inVoiceRef.current) return;
          if (localStreamRef.current !== stream) return;
          void recoverLocalMicrophoneRef.current();
        };

        track.onended = onEnded;
        if (typeof track.addEventListener === 'function') {
          track.addEventListener('ended', onEnded);
        }

        cleanups.push(() => {
          if (track.onended === onEnded) {
            track.onended = null;
          }
          if (typeof track.removeEventListener === 'function') {
            track.removeEventListener('ended', onEnded);
          }
        });
      }

      localTrackCleanupsRef.current = cleanups;
    },
    [detachLocalTrackListeners]
  );

  const acquireUserMicStream = useCallback(async (): Promise<VoiceDspMicPipeline> => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      throw new Error('getUserMedia unavailable');
    }
    const generation = micGeneration.current;
    const raw = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });
    if (generation !== micGeneration.current) {
      raw.getTracks().forEach(track => track.stop());
      throw new DOMException('Microphone released', 'AbortError');
    }
    for (const track of raw.getAudioTracks()) track.enabled = !isMutedRef.current;
    const controller = new AbortController();
    controller.signal.onabort = () => raw.getTracks().forEach(track => track.stop());
    const task = createVoiceDspMicPipeline(raw, {
      enabled: enabledRef.current,
      signal: controller.signal,
      onTelemetry: data => {
        if (dspRef.current?.rawStream !== raw) return;
        setVoiceDspMode(data.mode);
        if (data.enabled === enabledRef.current) setVoiceDspTelemetry(data);
      },
    });
    pendingDsp.current.set(controller, task);
    try {
      const pipeline = await task;
      if (controller.signal.aborted) throw new DOMException('Microphone released', 'AbortError');
      return pipeline;
    } finally {
      pendingDsp.current.delete(controller);
    }
  }, []);

  const recoverLocalMicrophone = useCallback(async (): Promise<boolean> => {
    if (!inVoiceRef.current || micRecoveringRef.current) return false;
    micRecoveringRef.current = true;
    syncRecoveryUiState();

    const maxTries = optionsRef.current.micRetryMaxAttempts;
    const retryDelay = optionsRef.current.micRetryDelayMs;
    let lastErr: unknown = null;

    try {
      for (let attempt = 1; attempt <= maxTries; attempt++) {
        if (!inVoiceRef.current) return false;
        try {
          const pipeline = await acquireUserMicStream();
          const newStream = pipeline.rawStream;
          if (!inVoiceRef.current) {
            void pipeline.dispose();
            for (const t of newStream.getTracks()) {
              try {
                t.stop();
              } catch {
                // ignore
              }
            }
            return false;
          }

          stopAndReleaseLocalStream();
          installDsp(pipeline);
          localStreamRef.current = newStream;
          setPlatformAudioSessionType('play-and-record');
          attachLocalStreamTrackMonitors(newStream);
          attachStreamToVad('local', pipeline.outboundStream);

          const primaryTrack = pipeline.outboundStream.getAudioTracks()[0] ?? null;
          if (primaryTrack) {
            for (const [peerId, entry] of peersRef.current.entries()) {
              if (entry.disposing) continue;
              const senders =
                typeof entry.pc.getSenders === 'function' ? entry.pc.getSenders() : [];
              const targetSender =
                senders.find((s) => !s.track || s.track.kind === 'audio') ?? entry.audioSender;

              if (targetSender && typeof targetSender.replaceTrack === 'function') {
                try {
                  await targetSender.replaceTrack(primaryTrack);
                  entry.audioSender = targetSender;
                } catch {
                  entry.audioSender = entry.pc.addTrack(primaryTrack, pipeline.outboundStream);
                  initiateOfferToPeer(peerId);
                }
              } else {
                entry.audioSender = entry.pc.addTrack(primaryTrack, pipeline.outboundStream);
                initiateOfferToPeer(peerId);
              }
            }
          }

          micRecoveryFailedRef.current = false;
          setErrorMessage(null);
          return true;
        } catch (err) {
          lastErr = err;
          if (attempt < maxTries) {
            await new Promise((r) => window.setTimeout(r, retryDelay));
          }
        }
      }

      if (inVoiceRef.current) {
        micRecoveryFailedRef.current = true;
        setErrorMessage(
          `Micro vừa bị ngắt kết nối (${formatMicErrorMessage(lastErr)}). Bấm "Kết nối lại Voice" để thử lại.`
        );
      }
      return false;
    } finally {
      micRecoveringRef.current = false;
      syncRecoveryUiState();
    }
  }, [
    installDsp,
    acquireUserMicStream,
    attachLocalStreamTrackMonitors,
    attachStreamToVad,
    initiateOfferToPeer,
    stopAndReleaseLocalStream,
    syncRecoveryUiState,
  ]);

  recoverLocalMicrophoneRef.current = recoverLocalMicrophone;

  const announceVoiceJoinAndConnectPeers = useCallback(
    (isReconnectAttempt: boolean, retryCount = 0) => {
      const sock = socketRef.current;
      if (!sock || !inVoiceRef.current) return;

      clearRejoinVoiceTimer();

      const handleAck = (ack: VoiceJoinAck) => {
        if (!inVoiceRef.current) return;
        if (!ack?.ok) {
          if (isReconnectAttempt) {
            if (retryCount < 4) {
              rejoinVoiceTimerRef.current = window.setTimeout(() => {
                rejoinVoiceTimerRef.current = null;
                announceVoiceJoinAndConnectPeers(true, retryCount + 1);
              }, 350 * (retryCount + 1));
            }
            return;
          }

          cleanupAllVoiceResources();
          setInVoice(false);
          setErrorMessage(ack?.error ?? 'Không thể tham gia kênh Voice Chat.');
          return;
        }

        hasJoinedVoiceOnServerRef.current = true;

        if (isMutedRef.current || isDeafenedRef.current) {
          socketRef.current?.emit('voice:state', {
            isMuted: isMutedRef.current,
            isDeafened: isDeafenedRef.current,
          });
        }

        const peerIds = Array.isArray(ack.peerSocketIds) ? ack.peerSocketIds : [];
        for (const peerId of peerIds) {
          if (peerId && peerId !== socketRef.current?.id) {
            initiateOfferToPeer(peerId);
          }
        }
      };

      if (isReconnectAttempt) {
        sock.emit(
          'voice:join',
          {
            isMuted: isMutedRef.current,
            isDeafened: isDeafenedRef.current,
          },
          handleAck
        );
      } else {
        sock.emit('voice:join', handleAck);
      }
    },
    [cleanupAllVoiceResources, clearRejoinVoiceTimer, initiateOfferToPeer]
  );

  const joinVoice = useCallback(async () => {
    cancelVoiceExitAudioRecovery();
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
    micRecoveryFailedRef.current = false;
    isJoiningRef.current = true;
    setIsJoining(true);

    let pipeline: VoiceDspMicPipeline;
    let stream: MediaStream;
    try {
      pipeline = await acquireUserMicStream();
      stream = pipeline.rawStream;
    } catch (err) {
      if (err instanceof DOMException && err.message === 'Microphone released') return;
      isJoiningRef.current = false;
      setIsJoining(false);
      setErrorMessage(formatMicErrorMessage(err));
      return;
    }

    if (!isJoiningRef.current) {
      void pipeline.dispose();
      for (const t of stream.getTracks()) {
        try {
          t.enabled = false;
        } catch {
          // ignore
        }
        try {
          t.stop();
        } catch {
          // ignore
        }
      }
      return;
    }

    installDsp(pipeline);
    localStreamRef.current = stream;
    attachLocalStreamTrackMonitors(stream);
    inVoiceRef.current = true;
    isJoiningRef.current = false;
    setPlatformAudioSessionType('play-and-record');
    setIsJoining(false);
    setInVoice(true);
    syncRecoveryUiState();

    attachStreamToVad('local', pipeline.outboundStream);
    startVadLoop();

    announceVoiceJoinAndConnectPeers(false);
  }, [
    installDsp,
    acquireUserMicStream,
    announceVoiceJoinAndConnectPeers,
    attachLocalStreamTrackMonitors,
    attachStreamToVad,
    startVadLoop,
    syncRecoveryUiState,
  ]);

  const reconnectVoice = useCallback(async () => {
    // 1. Cancel pending post-leave settle timers and synchronously unlock platform audio on user gesture
    cancelVoiceExitAudioRecovery();
    void unlockPlatformAudio();
    resumeVoiceAudioOutputsSync();

    if (!inVoiceRef.current) {
      if (!isJoiningRef.current) {
        await joinVoice();
      }
      return;
    }

    if (manualReconnectingRef.current) return;
    if (!socketRef.current) {
      setErrorMessage('Chưa kết nối tới máy chủ phòng nghe nhạc.');
      return;
    }

    manualReconnectingRef.current = true;
    setErrorMessage(null);
    micRecoveryFailedRef.current = false;
    syncRecoveryUiState();

    try {
      // 2. Refresh dead or missing microphone stream while preserving mute/deafen/volume settings
      if (!hasLiveAudioTracks(localStreamRef.current)) {
        try {
          const pipeline = await acquireUserMicStream();
          const freshStream = pipeline.rawStream;
          if (!inVoiceRef.current) {
            void pipeline.dispose();
            for (const t of freshStream.getTracks()) {
              try {
                t.enabled = false;
              } catch {
                // ignore
              }
              try {
                t.stop();
              } catch {
                // ignore
              }
            }
            return;
          }
          stopAndReleaseLocalStream();
          installDsp(pipeline);
          localStreamRef.current = freshStream;
          setPlatformAudioSessionType('play-and-record');
          attachLocalStreamTrackMonitors(freshStream);
          attachStreamToVad('local', pipeline.outboundStream);
        } catch (err) {
          micRecoveryFailedRef.current = true;
          setErrorMessage(formatMicErrorMessage(err));
          return;
        }
      } else if (localStreamRef.current) {
        setPlatformAudioSessionType('play-and-record');
        for (const track of localStreamRef.current.getAudioTracks()) {
          track.enabled = !isMutedRef.current;
        }
        attachStreamToVad('local', dspRef.current?.outboundStream ?? localStreamRef.current);
      }

      // 3. Reset all peer recovery incidents, close stale peer connections, and reset stuck ducking
      clearMeshReconcileTimers();
      for (const peerId of Array.from(peersRef.current.keys())) {
        removePeerConnection(peerId);
      }
      for (const peerId of Array.from(peerRecoveryRef.current.keys())) {
        deletePeerRecoveryState(peerId);
      }
      resetDuckingImmediate();
      startVadLoop();

      if (!socketRef.current.connected && typeof socketRef.current.connect === 'function') {
        socketRef.current.connect();
      }

      // 4. Re-announce voice:join with current mute/deafen state and rebuild clean WebRTC mesh
      announceVoiceJoinAndConnectPeers(true);
    } finally {
      manualReconnectingRef.current = false;
      syncRecoveryUiState();
    }
  }, [
    installDsp,
    acquireUserMicStream,
    announceVoiceJoinAndConnectPeers,
    attachLocalStreamTrackMonitors,
    attachStreamToVad,
    clearMeshReconcileTimers,
    deletePeerRecoveryState,
    joinVoice,
    removePeerConnection,
    resetDuckingImmediate,
    resumeVoiceAudioOutputsSync,
    startVadLoop,
    stopAndReleaseLocalStream,
    syncRecoveryUiState,
  ]);

  const leaveVoice = useCallback(() => {
    const wasActive = inVoiceRef.current || isJoiningRef.current;
    cleanupAllVoiceResources({ recoverPlaybackAudio: wasActive });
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

    dspRef.current?.setMuted(nextMuted);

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
        applyPeerOutput(entry);
        if (!nextDeafened && entry.audioEl.paused) {
          safePlayAudioElement(entry.audioEl);
        }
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

    for (const entry of peersRef.current.values()) applyPeerOutput(entry);
  }, [applyPeerOutput]);

  const setPeerVolume = useCallback((socketId: string, volume: number) => {
    const next = { ...peerVolumesRef.current, [socketId]: clamp01(volume) };
    peerVolumesRef.current = next;
    setPeerVolumes(next);
    const entry = peersRef.current.get(socketId);
    if (entry) applyPeerOutput(entry);
  }, [applyPeerOutput]);

  const toggleAutoDuck = useCallback(() => {
    const next = !autoDuckEnabledRef.current;
    autoDuckEnabledRef.current = next;
    setAutoDuckEnabled(next);
    persistAutoDuck(next);
    if (!next) {
      resetDuckingImmediate();
    }
  }, [resetDuckingImmediate]);

  const clearError = useCallback(() => {
    setErrorMessage(null);
  }, []);

  // Foreground / Focus / Network Online / User Gesture & Hardware Device Change Self-Healing
  useEffect(() => {
    if (!inVoice) return;

    const handleEnvironmentWake = () => {
      if (!inVoiceRef.current) return;
      if (
        typeof document !== 'undefined' &&
        document.visibilityState &&
        document.visibilityState !== 'visible'
      ) {
        return;
      }

      resumeVoiceAudioOutputsSync();

      if (!hasLiveAudioTracks(localStreamRef.current)) {
        void recoverLocalMicrophoneRef.current();
      }

      // Trigger immediate ICE health check on any disconnected/failed peer that isn't already mid-attempt
      for (const [peerId, entry] of Array.from(peersRef.current.entries())) {
        const rec = peerRecoveryRef.current.get(peerId);
        if (rec?.exhausted || rec?.attemptTimeoutTimer !== null) continue;
        if (isPcRawDisconnected(entry.pc) || isPcRawFailedOrClosed(entry.pc)) {
          if (rec) {
            if (rec.disconnectedTimer !== null) {
              window.clearTimeout(rec.disconnectedTimer);
              rec.disconnectedTimer = null;
            }
            if (rec.backoffTimer !== null) {
              window.clearTimeout(rec.backoffTimer);
              rec.backoffTimer = null;
            }
          }
          triggerPeerRecoveryAttemptRef.current(
            peerId,
            isPcRawFailedOrClosed(entry.pc) ? 'failed' : 'disconnected'
          );
        }
      }
    };

    const handleUserGestureResume = () => {
      if (!inVoiceRef.current) return;
      resumeVoiceAudioOutputsSync();
    };

    const handleDeviceChange = () => {
      if (!inVoiceRef.current) return;
      resumeVoiceAudioOutputsSync();
      if (!hasLiveAudioTracks(localStreamRef.current)) {
        void recoverLocalMicrophoneRef.current();
      }
    };

    document.addEventListener?.('visibilitychange', handleEnvironmentWake);
    window.addEventListener?.('focus', handleEnvironmentWake);
    window.addEventListener?.('online', handleEnvironmentWake);
    window.addEventListener?.('pointerdown', handleUserGestureResume, { passive: true });
    window.addEventListener?.('keydown', handleUserGestureResume, { passive: true });
    const mediaDevices = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
    mediaDevices?.addEventListener?.('devicechange', handleDeviceChange);

    return () => {
      document.removeEventListener?.('visibilitychange', handleEnvironmentWake);
      window.removeEventListener?.('focus', handleEnvironmentWake);
      window.removeEventListener?.('online', handleEnvironmentWake);
      window.removeEventListener?.('pointerdown', handleUserGestureResume);
      window.removeEventListener?.('keydown', handleUserGestureResume);
      mediaDevices?.removeEventListener?.('devicechange', handleDeviceChange);
    };
  }, [inVoice, resumeVoiceAudioOutputsSync]);

  // Socket.IO / P2P Voice Mesh Signaling & Transport Reconnect Listeners
  useEffect(() => {
    if (!socket) return;

    const handleSocketReconnect = () => {
      if (!inVoiceRef.current) return;

      // Transport reconnected (potentially with a new socket.id): prune old peer connections,
      // ensure local mic is live, and re-announce voice:join automatically.
      clearMeshReconcileTimers();
      for (const peerId of Array.from(peersRef.current.keys())) {
        removePeerConnection(peerId);
      }
      for (const peerId of Array.from(peerRecoveryRef.current.keys())) {
        deletePeerRecoveryState(peerId);
      }
      resetDuckingImmediate();

      if (!hasLiveAudioTracks(localStreamRef.current)) {
        void recoverLocalMicrophoneRef.current();
      }

      announceVoiceJoinAndConnectPeers(true);
    };

    const handlePeerJoined = (peer: VoicePeerEventPayload) => {
      if (!inVoiceRef.current) return;
      if (!peer?.socketId || peer.socketId === socket.id) return;

      // If this peer already had a negotiated/failed RTCPeerConnection, they just re-joined voice
      // (e.g. 1-tap reconnect): reset their recovery counters and prepare a clean RTCPeerConnection.
      const existing = peersRef.current.get(peer.socketId);
      if (
        existing &&
        (existing.hasRemoteDescription || existing.everConnected || existing.status === 'failed')
      ) {
        deletePeerRecoveryState(peer.socketId);
        recreatePeerEntry(peer.socketId, false);
        syncPeerStatusesState();
        syncRecoveryUiState();
        return;
      }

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
          if (!current || current.disposing) return;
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
        const incomingSessionId = parseSdpOriginSessionId(offerSdp.sdp);
        const preEntry = ensurePeerConnection(fromSocketId);
        const preSigState = preEntry.pc.signalingState;
        const preCollision =
          preEntry.makingOffer ||
          Boolean(preSigState && preSigState !== 'stable' && !preEntry.isSettingRemoteAnswerPending);
        if (!preCollision || isPoliteVoicePeer(socket.id, fromSocketId)) {
          preEntry.hasRemoteDescription = false;
        }

        void enqueuePeerTask(fromSocketId, async () => {
          let current = peersRef.current.get(fromSocketId);
          if (!current || current.disposing) return;

          // If existing RTCPeerConnection is dead or remote recreated a brand-new RTCPeerConnection
          // (detected via changed SDP o= session-id), replace our stale RTCPeerConnection cleanly.
          const sessionRecreatedByRemote =
            current.remoteSdpSessionId !== null &&
            incomingSessionId !== null &&
            incomingSessionId !== current.remoteSdpSessionId;

          if (isPcRawFailedOrClosed(current.pc) || sessionRecreatedByRemote) {
            const rec = peerRecoveryRef.current.get(fromSocketId);
            if (rec) {
              clearPeerRecoveryTimers(rec);
              rec.exhausted = false;
              rec.isRecovering = false;
            }
            current = recreatePeerEntry(fromSocketId, !current.hasRemoteDescription);
          }

          const polite = isPoliteVoicePeer(socket.id, fromSocketId);
          const sigState = current.pc.signalingState;
          const readyForOffer =
            !current.makingOffer &&
            (!sigState || sigState === 'stable' || current.isSettingRemoteAnswerPending);
          const offerCollision = !readyForOffer;

          current.ignoreOffer = !polite && offerCollision;
          if (current.ignoreOffer) {
            return;
          }

          current.hasRemoteDescription = false;
          if (offerCollision && sigState === 'have-local-offer') {
            try {
              await current.pc.setLocalDescription({ type: 'rollback' });
            } catch {
              // Some browsers/mocks perform implicit rollback in setRemoteDescription(offer)
            }
          }

          try {
            await current.pc.setRemoteDescription(offerSdp);
          } catch (err) {
            if (current.everConnected || current.remoteSdpSessionId !== null) {
              current = recreatePeerEntry(fromSocketId, false);
              await current.pc.setRemoteDescription(offerSdp);
            } else {
              throw err;
            }
          }

          current.remoteSdpSessionId = incomingSessionId;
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
          if (!current || current.disposing) return;
          const sigState = current.pc.signalingState;
          if (sigState && sigState !== 'have-local-offer') {
            return;
          }
          current.isSettingRemoteAnswerPending = true;
          try {
            await current.pc.setRemoteDescription(answerSdp);
            current.remoteSdpSessionId =
              parseSdpOriginSessionId(answerSdp.sdp) ?? current.remoteSdpSessionId;
            current.hasRemoteDescription = true;
          } finally {
            current.isSettingRemoteAnswerPending = false;
          }
          await flushPendingCandidates(current);
        });
      }
    };

    socket.on('connect', handleSocketReconnect);
    socket.on('voice:peer-joined', handlePeerJoined);
    socket.on('voice:peer-left', handlePeerLeft);
    socket.on('voice:peer-state', handlePeerState);
    socket.on('voice:signal', handleVoiceSignal);

    return () => {
      socket.off('connect', handleSocketReconnect);
      socket.off('voice:peer-joined', handlePeerJoined);
      socket.off('voice:peer-left', handlePeerLeft);
      socket.off('voice:peer-state', handlePeerState);
      socket.off('voice:signal', handleVoiceSignal);
    };
  }, [
    announceVoiceJoinAndConnectPeers,
    clearMeshReconcileTimers,
    clearPeerRecoveryTimers,
    deletePeerRecoveryState,
    enqueuePeerTask,
    ensurePeerConnection,
    flushPendingCandidates,
    recreatePeerEntry,
    removePeerConnection,
    resetDuckingImmediate,
    socket,
    syncPeerStatusesState,
    syncRecoveryUiState,
  ]);

  // Clear stale peerStateOverrides & reconcile active voice mesh against room.participants
  const prevParticipantsListRef = useRef(room?.participants);
  useEffect(() => {
    const participants = room?.participants;
    const participantsChanged = prevParticipantsListRef.current !== participants;
    prevParticipantsListRef.current = participants;

    if (!participants) return;

    for (const p of participants) {
      if (p.socketId) {
        seenInRoomParticipantsRef.current.add(p.socketId);
      }
    }

    setPeerStateOverrides((prev) => {
      if (Object.keys(prev).length === 0) return prev;
      let changed = false;
      const next = { ...prev };
      for (const p of participants) {
        const override = next[p.socketId];
        if (override && override.isMuted === p.isMuted && override.isDeafened === p.isDeafened) {
          delete next[p.socketId];
          changed = true;
        }
      }
      return changed ? next : prev;
    });

    if (!inVoice || !inVoiceRef.current) return;

    const mySocketId = socketRef.current?.id;
    const selfInRoom = participants.find(
      (p) =>
        (Boolean(mySocketId) && p.socketId === mySocketId) ||
        (Boolean(userIdRef.current) && p.userId === userIdRef.current)
    );

    if (selfInRoom?.inVoice) {
      sawSelfInVoiceInRoomRef.current = true;
    } else if (
      participantsChanged &&
      selfInRoom &&
      !selfInRoom.inVoice &&
      hasJoinedVoiceOnServerRef.current &&
      sawSelfInVoiceInRoomRef.current
    ) {
      // Server/P2P room snapshot reset self.inVoice=false (e.g. room:join or failover rejoin) while local voice is still active
      sawSelfInVoiceInRoomRef.current = false;
      announceVoiceJoinAndConnectPeers(true);
      return;
    }

    // 1. Prune orphaned peer connections when authoritative room.participants updates
    if (participantsChanged) {
      const activeById = new Map(participants.map((p) => [p.socketId, p]));
      const now = Date.now();
      for (const [peerId, entry] of Array.from(peersRef.current.entries())) {
        const p = activeById.get(peerId);
        if (!p) {
          if (seenInRoomParticipantsRef.current.has(peerId) || entry.status === 'failed') {
            removePeerConnection(peerId);
          }
        } else if (!p.inVoice && (entry.everConnected || now - entry.createdAt >= 1500)) {
          removePeerConnection(peerId);
        }
      }
    }

    // 2. Schedule deterministic mesh reconciliation for any voice peer missing in peersRef
    const activeVoicePeerIds = new Set<string>();
    for (const p of participants) {
      if (!p.inVoice || !p.socketId) continue;
      if (mySocketId && p.socketId === mySocketId) continue;
      if (selfInRoom && p.socketId === selfInRoom.socketId) continue;
      activeVoicePeerIds.add(p.socketId);

      if (!peersRef.current.has(p.socketId) && !meshReconcileTimersRef.current.has(p.socketId)) {
        const targetPeerId = p.socketId;
        const timerId = window.setTimeout(() => {
          meshReconcileTimersRef.current.delete(targetPeerId);
          if (!inVoiceRef.current) return;
          if (peersRef.current.has(targetPeerId)) return;
          const latestPeer = roomParticipantsRef.current.find((item) => item.socketId === targetPeerId);
          if (!latestPeer?.inVoice) return;

          const currentMySocketId = socketRef.current?.id;
          // Impolite side deterministically initiates missing offer to avoid simultaneous double-offers
          if (!isPoliteVoicePeer(currentMySocketId, targetPeerId)) {
            initiateOfferToPeer(targetPeerId);
          }
        }, optionsRef.current.meshReconcileGraceMs);
        meshReconcileTimersRef.current.set(targetPeerId, timerId);
      }
    }

    for (const [scheduledPeerId, timerId] of Array.from(meshReconcileTimersRef.current.entries())) {
      if (!activeVoicePeerIds.has(scheduledPeerId) || peersRef.current.has(scheduledPeerId)) {
        window.clearTimeout(timerId);
        meshReconcileTimersRef.current.delete(scheduledPeerId);
      }
    }
  }, [
    announceVoiceJoinAndConnectPeers,
    inVoice,
    initiateOfferToPeer,
    removePeerConnection,
    room?.participants,
  ]);

  // Clean up if user leaves the room or switches rooms
  const prevRoomIdRef = useRef<string | null>(roomId);
  useEffect(() => {
    if (prevRoomIdRef.current && prevRoomIdRef.current !== roomId) {
      cleanupAllVoiceResources();
      seenInRoomParticipantsRef.current.clear();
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
    voiceDspEnabled, voiceDspMode, voiceDspTelemetry, toggleVoiceDsp,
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
    isRecoveringVoice,
    reconnectingPeerIds,
    recoveryFailed,
    joinVoice,
    leaveVoice,
    reconnectVoice,
    toggleMute,
    toggleDeafen,
    setVoiceVolume,
    peerVolumes,
    setPeerVolume,
    toggleAutoDuck,
  };
}
