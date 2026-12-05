import { describe, expect, it } from 'vitest';
import type { PlaybackState, TrackItem } from '../../../src/shared/types.js';
import {
  buildAudioProxyUrl,
  computeEffectiveVolume,
  computeTargetPositionSec,
  evaluateDriftCorrection,
  extractYouTubeVideoIdClient,
  formatDurationMmSs,
  getSourceBadgeLabel,
  isAutoplayBlockedError,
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

  it('evaluates periodic drift threshold: holds steady when <= 0.65s and seeks when > 0.65s', () => {
    // Minor network/decoder jitter < 0.65s -> must NOT seek
    expect(evaluateDriftCorrection(10.2, 10.0).shouldSeek).toBe(false);
    expect(evaluateDriftCorrection(9.4, 10.0).shouldSeek).toBe(false);
    expect(evaluateDriftCorrection(10.65, 10.0).shouldSeek).toBe(false);

    // Real drift > 0.65s -> MUST seek to targetSec
    const positiveDrift = evaluateDriftCorrection(10.66, 10.0);
    expect(positiveDrift.shouldSeek).toBe(true);
    expect(positiveDrift.seekTargetSec).toBe(10.0);

    const laggingBehind = evaluateDriftCorrection(14.1, 15.25);
    expect(laggingBehind.shouldSeek).toBe(true);
    expect(laggingBehind.seekTargetSec).toBe(15.25);

    // State transition threshold (> 0.35s)
    expect(shouldSeekOnTransition(5.2, 5.0)).toBe(false);
    expect(shouldSeekOnTransition(5.5, 5.0)).toBe(true);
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
