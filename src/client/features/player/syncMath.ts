import type {
  Participant,
  ParticipantRole,
  PlaybackState,
  RoomControlMode,
  RoomSnapshot,
  TrackSourceType,
} from '../../../shared/types.js';

export const TRANSITION_SEEK_THRESHOLD_SEC = 0.35;
export const HOLD_DRIFT_THRESHOLD_SEC = 0.08;
export const RESTORE_RATE_DRIFT_THRESHOLD_SEC = 0.05;
export const NO_RATE_IFRAME_DRIFT_THRESHOLD_SEC = 2.0;
export const PERIODIC_DRIFT_THRESHOLD_SEC = 0.6;
export const MIN_SYNC_PLAYBACK_RATE = 0.97;
export const MAX_SYNC_PLAYBACK_RATE = 1.03;
export const PROPORTIONAL_RATE_GAIN = 0.08;
export const DRIFT_CHECK_INTERVAL_MS = 1000;
export const DEFAULT_USER_VOLUME = 0.85;

export interface ClockSample {
  offsetMs: number;
  rttMs: number;
}

function medianSorted(sorted: readonly number[]): number {
  if (sorted.length === 0) return 0;
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Multi-round NTP clock offset & RTT estimator with high-RTT outlier filtering.
 */
export function computeFilteredClockSync(samples: readonly ClockSample[]): {
  clockOffsetMs: number;
  rttMs: number;
} {
  const valid = samples.filter(
    (s) => Number.isFinite(s.offsetMs) && Number.isFinite(s.rttMs) && s.rttMs >= 0
  );
  if (valid.length === 0) {
    return { clockOffsetMs: 0, rttMs: 0 };
  }

  const byRtt = [...valid].sort((a, b) => a.rttMs - b.rttMs);
  let filtered = byRtt;

  if (byRtt.length >= 3) {
    const minRtt = byRtt[0].rttMs;
    const medianRtt = medianSorted(byRtt.map((s) => s.rttMs));
    const maxAllowedRtt = Math.max(medianRtt * 1.8, minRtt + 60);
    const minKeepCount = Math.max(2, Math.ceil(byRtt.length * 0.6));
    const withinGate = byRtt.filter((s) => s.rttMs <= maxAllowedRtt);
    filtered = withinGate.length >= minKeepCount ? withinGate : byRtt.slice(0, minKeepCount);
  }

  const sortedOffsets = filtered.map((s) => s.offsetMs).sort((a, b) => a - b);
  const sortedRtts = filtered.map((s) => s.rttMs).sort((a, b) => a - b);

  return {
    clockOffsetMs: Math.round(medianSorted(sortedOffsets)) || 0,
    rttMs: Math.max(0, Math.round(medianSorted(sortedRtts)) || 0),
  };
}

export function clamp01(value: number, fallback = 0): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(1, value));
}

/**
 * Computes the authoritative target playback position (in seconds) using
 * RoomContext's NTP-style server clock offset (`clockOffsetMs`).
 */
export function computeTargetPositionSec(
  playback: PlaybackState | null | undefined,
  clockOffsetMs: number,
  nowMs = Date.now()
): number {
  return computeRoomClockSec(playback, clockOffsetMs, nowMs, 0);
}

/** Same clock, but below the start position while the room still waits for the track to start. */
export function computeRoomClockSec(
  playback: PlaybackState | null | undefined,
  clockOffsetMs: number,
  nowMs = Date.now(),
  minElapsedSec = -Infinity
): number {
  if (!playback || !playback.currentTrack) {
    return 0;
  }

  const rawPos = Number.isFinite(playback.positionSec)
    ? playback.positionSec
    : Number.isFinite(playback.anchorPositionSec)
      ? playback.anchorPositionSec!
      : 0;
  const basePositionSec = Math.max(0, rawPos);

  if (!playback.isPlaying) {
    return basePositionSec;
  }

  const anchorTimestampMs = Number.isFinite(playback.updatedAtServerMs)
    ? playback.updatedAtServerMs
    : Number.isFinite(playback.anchorTimestampMs)
      ? playback.anchorTimestampMs!
      : nowMs;

  const safeOffsetMs = Number.isFinite(clockOffsetMs) ? clockOffsetMs : 0;
  const safeRate =
    Number.isFinite(playback.playbackRate) && playback.playbackRate > 0
      ? playback.playbackRate
      : 1;

  const estimatedServerNowMs = nowMs + safeOffsetMs;
  const elapsedSec =
    Math.max(minElapsedSec, (estimatedServerNowMs - anchorTimestampMs) / 1000) * safeRate;

  return basePositionSec + elapsedSec;
}

export type DriftCorrectionTier = 'hold' | 'rate' | 'seek';

export interface DriftEvaluation {
  tier: DriftCorrectionTier;
  driftSec: number;
  absDriftSec: number;
  shouldSeek: boolean;
  seekTargetSec: number;
  playbackRate: number;
}

/**
 * 3-Tier Smooth NTP Drift Controller:
 * - Tier 1 (`|drift| < 0.08s`, or `< 0.05s` restoring from active rate correction):
 *   hold `playbackRate = 1.0`, `shouldSeek = false`.
 * - Tier 2 (`0.08s <= |drift| <= 0.60s`):
 *   proportional `playbackRate` adjustment clamped to `[0.97, 1.03]` without seeking.
 * - Tier 3 (`|drift| > 0.60s`):
 *   immediate `seekTo(targetSec)` + reset `playbackRate = 1.0`.
 */
export function evaluateDriftCorrection(
  localSec: number,
  targetSec: number,
  thresholdSec = PERIODIC_DRIFT_THRESHOLD_SEC,
  currentPlaybackRate = 1,
  basePlaybackRate = 1
): DriftEvaluation {
  const safeLocal = Number.isFinite(localSec) ? localSec : 0;
  const safeTarget = Number.isFinite(targetSec) ? Math.max(0, targetSec) : 0;
  const safeBaseRate =
    Number.isFinite(basePlaybackRate) && basePlaybackRate > 0 ? basePlaybackRate : 1;

  if (!Number.isFinite(localSec) || !Number.isFinite(targetSec)) {
    return {
      tier: 'hold',
      driftSec: 0,
      absDriftSec: 0,
      shouldSeek: false,
      seekTargetSec: safeTarget,
      playbackRate: safeBaseRate,
    };
  }

  const driftSec = Math.round((safeLocal - safeTarget) * 1_000_000) / 1_000_000 || 0;
  const absDriftSec = Math.abs(driftSec);

  if (absDriftSec > thresholdSec) {
    return {
      tier: 'seek',
      driftSec,
      absDriftSec,
      shouldSeek: true,
      seekTargetSec: safeTarget,
      playbackRate: safeBaseRate,
    };
  }

  const isCurrentlyAdjusting =
    Number.isFinite(currentPlaybackRate) &&
    Math.abs(currentPlaybackRate - safeBaseRate) > 0.0005;
  const deadbandSec = isCurrentlyAdjusting
    ? RESTORE_RATE_DRIFT_THRESHOLD_SEC
    : HOLD_DRIFT_THRESHOLD_SEC;

  if (absDriftSec < deadbandSec) {
    return {
      tier: 'hold',
      driftSec,
      absDriftSec,
      shouldSeek: false,
      seekTargetSec: safeTarget,
      playbackRate: safeBaseRate,
    };
  }

  // Lag > 0 means local player is behind target -> speed up (> 1.0x, up to 1.03x)
  // Lag < 0 means local player is ahead of target -> slow down (< 1.0x, down to 0.97x)
  const lagSec = -driftSec;
  const rawRate = safeBaseRate + lagSec * PROPORTIONAL_RATE_GAIN;
  const minRate = Math.round(safeBaseRate * MIN_SYNC_PLAYBACK_RATE * 10000) / 10000;
  const maxRate = Math.round(safeBaseRate * MAX_SYNC_PLAYBACK_RATE * 10000) / 10000;
  const clampedRate =
    Math.round(Math.max(minRate, Math.min(maxRate, rawRate)) * 10000) / 10000;

  return {
    tier: 'rate',
    driftSec,
    absDriftSec,
    shouldSeek: false,
    seekTargetSec: safeTarget,
    playbackRate: clampedRate,
  };
}

export function resolveEffectiveParticipantRole(
  room: Pick<RoomSnapshot, 'participants' | 'hostSocketId'> | null | undefined,
  participant: Pick<Participant, 'socketId' | 'role'> | null | undefined
): ParticipantRole {
  if (!participant) return 'member';
  if (participant.role === 'host' || participant.role === 'dj' || participant.role === 'member') {
    return participant.role;
  }
  if (room?.hostSocketId && room.hostSocketId === participant.socketId) {
    return 'host';
  }
  if (room?.participants?.[0]?.socketId === participant.socketId) {
    return 'host';
  }
  return 'member';
}

export function canUserControlRoom(
  room: Pick<RoomSnapshot, 'controlMode' | 'participants' | 'hostSocketId'> | null | undefined,
  userId?: string | null,
  socketId?: string | null
): boolean {
  if (!room) return true;
  const mode: RoomControlMode = room.controlMode ?? 'open';
  if (mode === 'open') return true;
  const self = room.participants.find(
    (p) => (socketId && p.socketId === socketId) || (userId && p.userId === userId)
  );
  if (!self) return false;
  const role = resolveEffectiveParticipantRole(room, self);
  return role === 'host' || role === 'dj';
}

export function getParticipantRoleLabelVi(role: ParticipantRole): string {
  switch (role) {
    case 'host':
      return 'Chủ phòng';
    case 'dj':
      return 'DJ';
    case 'member':
    default:
      return 'Thành viên';
  }
}

export function getControlModeLabelVi(mode: RoomControlMode = 'open'): string {
  return mode === 'host-dj-only'
    ? 'Chỉ Chủ phòng & DJ điều khiển'
    : 'Mọi thành viên được chọn bài';
}

export function formatChosenByBadge(addedBy?: string | null): string {
  const cleaned = (addedBy ?? '').trim().replace(/^Chọn bởi:\s*/i, '');
  return `Chọn bởi: ${cleaned || 'Thành viên'}`;
}

/**
 * Evaluates whether an immediate state transition (play/pause/seek/track update)
 * should seek the local player (default > 0.35s).
 */
export function shouldSeekOnTransition(
  localSec: number,
  targetSec: number,
  thresholdSec = TRANSITION_SEEK_THRESHOLD_SEC
): boolean {
  if (!Number.isFinite(localSec) || !Number.isFinite(targetSec)) {
    return false;
  }
  const absDelta = Math.round(Math.abs(localSec - targetSec) * 1_000_000) / 1_000_000;
  return absDelta > thresholdSec;
}

/**
 * Multiplies local user volume (0..1) with Voice Chat auto-ducking factor (0..1).
 */
export function computeEffectiveVolume(
  userVolume: number,
  audioDuckingFactor: number,
  isMuted = false
): number {
  if (isMuted) return 0;
  const clampedUser = clamp01(userVolume, DEFAULT_USER_VOLUME);
  const clampedDucking = clamp01(audioDuckingFactor, 1);
  return Math.round(clampedUser * clampedDucking * 10000) / 10000;
}

export function formatDurationMmSs(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return '00:00';
  }
  const totalSec = Math.floor(seconds);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function getSourceBadgeLabel(sourceType: TrackSourceType): string {
  switch (sourceType) {
    case 'youtube':
      return 'YouTube';
    case 'soundcloud':
      return 'SoundCloud';
    case 'upload':
      return 'File tải lên';
    case 'tab-stream':
      return 'Tab trực tiếp';
    case 'audio':
    default:
      return 'Audio';
  }
}

export function buildAudioProxyUrl(rawUrl: string, currentOrigin?: string): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith('/') || trimmed.includes('/api/proxy-audio')) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  if (parsed.pathname === '/api/proxy-audio') {
    return null;
  }

  const origin =
    currentOrigin ?? (typeof window !== 'undefined' ? window.location.origin : undefined);
  if (
    origin &&
    parsed.origin === origin &&
    (parsed.pathname.startsWith('/demo-tracks/') ||
      parsed.pathname.startsWith('/uploads/') ||
      parsed.pathname.startsWith('/api/'))
  ) {
    return null;
  }

  return `/api/proxy-audio?url=${encodeURIComponent(trimmed)}`;
}

export function extractYouTubeVideoIdClient(input: {
  url: string;
  externalId?: string;
}): string | null {
  if (input.externalId && /^[A-Za-z0-9_-]{6,20}$/.test(input.externalId.trim())) {
    return input.externalId.trim();
  }
  try {
    const parsed = new URL(input.url);
    const host = parsed.hostname.toLowerCase();
    if (host === 'youtu.be' || host === 'www.youtu.be') {
      const id = parsed.pathname.split('/').filter(Boolean)[0] ?? '';
      return /^[A-Za-z0-9_-]{6,20}$/.test(id) ? id : null;
    }
    const v = parsed.searchParams.get('v');
    if (v && /^[A-Za-z0-9_-]{6,20}$/.test(v)) {
      return v;
    }
    const segs = parsed.pathname.split('/').filter(Boolean);
    if (
      (segs[0] === 'shorts' || segs[0] === 'embed' || segs[0] === 'live' || segs[0] === 'v') &&
      segs[1] &&
      /^[A-Za-z0-9_-]{6,20}$/.test(segs[1])
    ) {
      return segs[1];
    }
  } catch {
    // ignore malformed URL
  }
  return null;
}

export function isAutoplayBlockedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const maybeErr = err as { name?: unknown; message?: unknown };
  const name = typeof maybeErr.name === 'string' ? maybeErr.name : '';
  const message = typeof maybeErr.message === 'string' ? maybeErr.message : '';
  if (name === 'NotAllowedError') return true;
  return /NotAllowedError|not allowed by the user agent|user didn't interact|play\(\) failed because the user/i.test(
    `${name} ${message}`
  );
}

export function isAbortPlaybackError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const maybeErr = err as { name?: unknown };
  return maybeErr.name === 'AbortError';
}
