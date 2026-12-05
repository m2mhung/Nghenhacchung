import type { PlaybackState, TrackSourceType } from '../../../shared/types.js';

export const TRANSITION_SEEK_THRESHOLD_SEC = 0.35;
export const PERIODIC_DRIFT_THRESHOLD_SEC = 0.65;
export const DRIFT_CHECK_INTERVAL_MS = 1000;
export const DEFAULT_USER_VOLUME = 0.85;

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
  if (!playback || !playback.currentTrack) {
    return 0;
  }

  const basePositionSec = Number.isFinite(playback.positionSec)
    ? Math.max(0, playback.positionSec)
    : 0;

  if (!playback.isPlaying) {
    return basePositionSec;
  }

  const safeOffsetMs = Number.isFinite(clockOffsetMs) ? clockOffsetMs : 0;
  const safeRate =
    Number.isFinite(playback.playbackRate) && playback.playbackRate > 0
      ? playback.playbackRate
      : 1;

  const estimatedServerNowMs = nowMs + safeOffsetMs;
  const elapsedSec =
    Math.max(0, (estimatedServerNowMs - playback.updatedAtServerMs) / 1000) * safeRate;

  return basePositionSec + elapsedSec;
}

export interface DriftEvaluation {
  driftSec: number;
  absDriftSec: number;
  shouldSeek: boolean;
  seekTargetSec: number;
}

/**
 * Evaluates whether periodic drift between the local player and server target
 * exceeds the tolerance threshold (default 0.65s).
 */
export function evaluateDriftCorrection(
  localSec: number,
  targetSec: number,
  thresholdSec = PERIODIC_DRIFT_THRESHOLD_SEC
): DriftEvaluation {
  const safeLocal = Number.isFinite(localSec) ? localSec : 0;
  const safeTarget = Number.isFinite(targetSec) ? Math.max(0, targetSec) : 0;
  const driftSec = Math.round((safeLocal - safeTarget) * 1_000_000) / 1_000_000;
  const absDriftSec = Math.abs(driftSec);
  const shouldSeek =
    Number.isFinite(localSec) && Number.isFinite(targetSec) && absDriftSec > thresholdSec;

  return {
    driftSec,
    absDriftSec,
    shouldSeek,
    seekTargetSec: safeTarget,
  };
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
