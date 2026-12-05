import { describe, expect, it } from 'vitest';
import type { PlaybackState, RoomSnapshot, TrackItem } from '../../../src/shared/types.js';
import {
  buildAudioProxyUrl,
  canUserControlRoom,
  computeEffectiveVolume,
  computeFilteredClockSync,
  computeTargetPositionSec,
  evaluateDriftCorrection,
  extractYouTubeVideoIdClient,
  formatChosenByBadge,
  formatDurationMmSs,
  getControlModeLabelVi,
  getParticipantRoleLabelVi,
  getSourceBadgeLabel,
  isAutoplayBlockedError,
  resolveEffectiveParticipantRole,
  shouldSeekOnTransition,
} from '../../../src/client/features/player/syncMath.js';

const sampleTrack: TrackItem = {
  id: 'track-1',
  url: 'https://example.com/song.mp3',
  title: 'Đêm Mưa Sài Gòn',
  artist: 'Acoustic Trio',
  sourceType: 'audio',
  durationSec: 180,
  addedBy: 'Minh',
  addedAt: 1_700_000_000_000,
};

describe('syncMath — NTP target time, drift thresholds & volume ducking', () => {
  it('computes target playback position when playing with positive clockOffsetMs', () => {
    const playback: PlaybackState = {
      currentTrack: sampleTrack,
      isPlaying: true,
      positionSec: 12.5,
      updatedAtServerMs: 1_700_000_010_000,
      playbackRate: 1,
    };

    // Client local clock is 1500ms behind server -> clockOffsetMs = +1500ms
    // Local Date.now() = 1_700_000_013_500 -> estimatedServerNowMs = 1_700_000_015_000 (5.0s elapsed)
    const target = computeTargetPositionSec(playback, 1500, 1_700_000_013_500);
    expect(target).toBeCloseTo(17.5, 4);
  });

  it('computes target playback position when playing with negative clockOffsetMs', () => {
    const playback: PlaybackState = {
      currentTrack: sampleTrack,
      isPlaying: true,
      positionSec: 20,
      updatedAtServerMs: 1_700_000_050_000,
      playbackRate: 1,
    };

    // Client local clock is 2000ms ahead of server -> clockOffsetMs = -2000ms
    // Local Date.now() = 1_700_000_055_000 -> estimatedServerNowMs = 1_700_000_053_000 (3.0s elapsed)
    const target = computeTargetPositionSec(playback, -2000, 1_700_000_055_000);
    expect(target).toBeCloseTo(23.0, 4);
  });

  it('returns exact paused positionSec regardless of positive or negative clockOffsetMs', () => {
    const pausedPlayback: PlaybackState = {
      currentTrack: sampleTrack,
      isPlaying: false,
      positionSec: 42.8,
      updatedAtServerMs: 1_700_000_010_000,
      playbackRate: 1,
    };

    expect(computeTargetPositionSec(pausedPlayback, 2500, 1_700_000_099_000)).toBe(42.8);
    expect(computeTargetPositionSec(pausedPlayback, -2500, 1_700_000_099_000)).toBe(42.8);
  });

  it('clamps negative elapsed time to 0 when estimatedServerNowMs is slightly before updatedAtServerMs', () => {
    const playback: PlaybackState = {
      currentTrack: sampleTrack,
      isPlaying: true,
      positionSec: 8,
      updatedAtServerMs: 1_700_000_020_000,
      playbackRate: 1,
    };

    const target = computeTargetPositionSec(playback, -500, 1_700_000_020_100);
    expect(target).toBe(8);
  });

  it('evaluates 3-tier smooth drift controller (<80ms hold 1.0x, 80-600ms rate [0.97, 1.03], >600ms seekTo + 1.0x)', () => {
    // Tier 1 (< 80ms): perfect lock, hold playbackRate = 1.0, no seek
    const holdZero = evaluateDriftCorrection(10.0, 10.0);
    expect(holdZero.tier).toBe('hold');
    expect(holdZero.shouldSeek).toBe(false);
    expect(holdZero.playbackRate).toBe(1);

    const hold50ms = evaluateDriftCorrection(10.05, 10.0);
    expect(hold50ms.tier).toBe('hold');
    expect(hold50ms.shouldSeek).toBe(false);
    expect(hold50ms.playbackRate).toBe(1);

    const hold79msBehind = evaluateDriftCorrection(9.921, 10.0);
    expect(hold79msBehind.tier).toBe('hold');
    expect(hold79msBehind.shouldSeek).toBe(false);
    expect(hold79msBehind.playbackRate).toBe(1);

    // Tier 2 (80ms <= |drift| <= 600ms): smooth proportional playbackRate in [0.97, 1.03], NO seek!
    const behind300ms = evaluateDriftCorrection(9.7, 10.0);
    expect(behind300ms.tier).toBe('rate');
    expect(behind300ms.shouldSeek).toBe(false);
    expect(behind300ms.playbackRate).toBeGreaterThanOrEqual(1.02);
    expect(behind300ms.playbackRate).toBeLessThanOrEqual(1.03);

    const ahead300ms = evaluateDriftCorrection(10.3, 10.0);
    expect(ahead300ms.tier).toBe('rate');
    expect(ahead300ms.shouldSeek).toBe(false);
    expect(ahead300ms.playbackRate).toBeGreaterThanOrEqual(0.97);
    expect(ahead300ms.playbackRate).toBeLessThanOrEqual(0.98);

    // Clamped strictly to [0.97, 1.03] at upper/lower ends of Tier 2 (e.g. 600ms)
    const behind600ms = evaluateDriftCorrection(9.4, 10.0);
    expect(behind600ms.tier).toBe('rate');
    expect(behind600ms.shouldSeek).toBe(false);
    expect(behind600ms.playbackRate).toBe(1.03);

    const ahead600ms = evaluateDriftCorrection(10.6, 10.0);
    expect(ahead600ms.tier).toBe('rate');
    expect(ahead600ms.shouldSeek).toBe(false);
    expect(ahead600ms.playbackRate).toBe(0.97);

    // Hysteresis: while actively rate-correcting (1.024x), keeps converging at 60ms and restores 1.0x once < 50ms
    const converging60ms = evaluateDriftCorrection(9.94, 10.0, 0.6, 1.024);
    expect(converging60ms.tier).toBe('rate');
    expect(converging60ms.playbackRate).toBeGreaterThan(1);

    const converged40ms = evaluateDriftCorrection(9.96, 10.0, 0.6, 1.024);
    expect(converged40ms.tier).toBe('hold');
    expect(converged40ms.shouldSeek).toBe(false);
    expect(converged40ms.playbackRate).toBe(1);

    // Tier 3 (> 600ms): immediate seekTo(targetSec) + reset playbackRate = 1.0
    const positiveDrift = evaluateDriftCorrection(10.65, 10.0);
    expect(positiveDrift.tier).toBe('seek');
    expect(positiveDrift.shouldSeek).toBe(true);
    expect(positiveDrift.seekTargetSec).toBe(10.0);
    expect(positiveDrift.playbackRate).toBe(1);

    const laggingBehind = evaluateDriftCorrection(14.1, 15.25);
    expect(laggingBehind.tier).toBe('seek');
    expect(laggingBehind.shouldSeek).toBe(true);
    expect(laggingBehind.seekTargetSec).toBe(15.25);
    expect(laggingBehind.playbackRate).toBe(1);

    // State transition threshold (> 0.35s)
    expect(shouldSeekOnTransition(5.2, 5.0)).toBe(false);
    expect(shouldSeekOnTransition(5.5, 5.0)).toBe(true);
  });

  it('filters high-RTT NTP outliers and resolves room roles, controlMode permissions, and Chọn bởi badges', () => {
    const sync = computeFilteredClockSync([
      { offsetMs: 120, rttMs: 18 },
      { offsetMs: 124, rttMs: 22 },
      { offsetMs: 118, rttMs: 20 },
      { offsetMs: 122, rttMs: 24 },
      { offsetMs: 950, rttMs: 620 }, // network spike outlier -> discarded
    ]);
    expect(sync.rttMs).toBeLessThanOrEqual(24);
    expect(sync.clockOffsetMs).toBeGreaterThanOrEqual(118);
    expect(sync.clockOffsetMs).toBeLessThanOrEqual(124);

    // Supports anchorPositionSec / anchorTimestampMs aliases
    const aliasPb = {
      currentTrack: sampleTrack,
      isPlaying: true,
      positionSec: Number.NaN,
      updatedAtServerMs: Number.NaN,
      anchorPositionSec: 5,
      anchorTimestampMs: 1_700_000_000_000,
      playbackRate: 1,
    } as PlaybackState;
    expect(computeTargetPositionSec(aliasPb, 0, 1_700_000_003_000)).toBeCloseTo(8, 4);

    const roomLocked: Pick<RoomSnapshot, 'controlMode' | 'hostSocketId' | 'participants'> = {
      controlMode: 'host-dj-only',
      hostSocketId: 's-host',
      participants: [
        {
          socketId: 's-host',
          userId: 'u-minh',
          nickname: 'Minh',
          joinedAt: 1,
          role: 'host',
          inVoice: false,
          isMuted: false,
          isDeafened: false,
          isSharingTabAudio: false,
        },
        {
          socketId: 's-dj',
          userId: 'u-lan',
          nickname: 'Lan',
          joinedAt: 2,
          role: 'dj',
          inVoice: false,
          isMuted: false,
          isDeafened: false,
          isSharingTabAudio: false,
        },
        {
          socketId: 's-mem',
          userId: 'u-hung',
          nickname: 'Hùng',
          joinedAt: 3,
          role: 'member',
          inVoice: false,
          isMuted: false,
          isDeafened: false,
          isSharingTabAudio: false,
        },
      ],
    };

    expect(resolveEffectiveParticipantRole(roomLocked, roomLocked.participants[0])).toBe('host');
    expect(resolveEffectiveParticipantRole(roomLocked, roomLocked.participants[1])).toBe('dj');
    expect(resolveEffectiveParticipantRole(roomLocked, roomLocked.participants[2])).toBe('member');

    expect(canUserControlRoom(roomLocked, 'u-minh', 's-host')).toBe(true);
    expect(canUserControlRoom(roomLocked, 'u-lan', 's-dj')).toBe(true);
    expect(canUserControlRoom(roomLocked, 'u-hung', 's-mem')).toBe(false);
    expect(
      canUserControlRoom({ ...roomLocked, controlMode: 'open' }, 'u-hung', 's-mem')
    ).toBe(true);

    expect(getParticipantRoleLabelVi('host')).toBe('Chủ phòng');
    expect(getParticipantRoleLabelVi('dj')).toBe('DJ');
    expect(getParticipantRoleLabelVi('member')).toBe('Thành viên');
    expect(getControlModeLabelVi('open')).toBe('Mọi thành viên được chọn bài');
    expect(getControlModeLabelVi('host-dj-only')).toBe('Chỉ Chủ phòng & DJ điều khiển');
    expect(formatChosenByBadge('Minh')).toBe('Chọn bởi: Minh');
    expect(formatChosenByBadge('Chọn bởi: Lan')).toBe('Chọn bởi: Lan');
  });

  it('computes effective volume with Voice Chat audioDuckingFactor and mute state', () => {
    expect(computeEffectiveVolume(0.8, 0.3)).toBe(0.24);
    expect(computeEffectiveVolume(0.8, 1.0)).toBe(0.8);
    expect(computeEffectiveVolume(0.8, 0.3, true)).toBe(0);
    expect(computeEffectiveVolume(1.4, 0.28)).toBe(0.28);
  });

  it('formats mm:ss, maps source badges, extracts YouTube IDs, and builds proxy URLs safely', () => {
    expect(formatDurationMmSs(0)).toBe('00:00');
    expect(formatDurationMmSs(75.9)).toBe('01:15');
    expect(formatDurationMmSs(605)).toBe('10:05');

    expect(getSourceBadgeLabel('youtube')).toBe('YouTube');
    expect(getSourceBadgeLabel('soundcloud')).toBe('SoundCloud');
    expect(getSourceBadgeLabel('audio')).toBe('Audio');
    expect(getSourceBadgeLabel('upload')).toBe('File tải lên');
    expect(getSourceBadgeLabel('tab-stream')).toBe('Tab trực tiếp');

    expect(
      extractYouTubeVideoIdClient({ url: 'https://youtu.be/jfKfPfyJRdk' })
    ).toBe('jfKfPfyJRdk');
    expect(
      extractYouTubeVideoIdClient({ url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' })
    ).toBe('dQw4w9WgXcQ');

    expect(
      buildAudioProxyUrl('https://cdn.example.com/audio/chill.mp3', 'http://localhost:3000')
    ).toBe('/api/proxy-audio?url=https%3A%2F%2Fcdn.example.com%2Faudio%2Fchill.mp3');

    // Never double-proxy or proxy local routes
    expect(
      buildAudioProxyUrl('/api/proxy-audio?url=https%3A%2F%2Fcdn.example.com%2Fa.mp3')
    ).toBeNull();
    expect(buildAudioProxyUrl('/demo-tracks/dem-mua-sai-gon.wav')).toBeNull();
    expect(
      buildAudioProxyUrl(
        'http://localhost:3000/demo-tracks/dem-mua-sai-gon.wav',
        'http://localhost:3000'
      )
    ).toBeNull();

    const blockedErr = new DOMException('play() failed because the user did not interact', 'NotAllowedError');
    expect(isAutoplayBlockedError(blockedErr)).toBe(true);
    expect(isAutoplayBlockedError(new DOMException('Interrupted', 'AbortError'))).toBe(false);
  });
});
