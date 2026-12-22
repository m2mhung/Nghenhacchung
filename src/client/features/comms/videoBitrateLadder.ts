import type { ScreenShareContentMode } from '../../../shared/types.js';

const low = { priority: 'low', networkPriority: 'low' } as const;

export function computeCameraEncodingProfile(activeCameraCount: number, isPinnedOrFeatured = false) {
  const base = { ...low, contentHint: 'motion' };
  if (activeCameraCount <= 2 || isPinnedOrFeatured)
    return { ...base, maxBitrate: 500_000, maxFramerate: 24, scaleResolutionDownBy: 1, tierLabel: '480p · Tự động' };
  if (activeCameraCount <= 4)
    return { ...base, maxBitrate: 280_000, maxFramerate: 20, scaleResolutionDownBy: 1.35, tierLabel: '360p · Cân bằng' };
  return { ...base, maxBitrate: 150_000, maxFramerate: 15, scaleResolutionDownBy: 2, tierLabel: '240p · Tiết kiệm' };
}

export function computeScreenEncodingProfile(mode: ScreenShareContentMode, peerCount: number) {
  const base = { ...low, contentHint: mode, scaleResolutionDownBy: 1 };
  return mode === 'motion'
    ? { ...base, maxFramerate: 30, maxBitrate: peerCount >= 7 ? 1_100_000 : 1_500_000, tierLabel: '720p+ · Mượt (30fps)' }
    : { ...base, maxFramerate: 15, maxBitrate: peerCount >= 7 ? 800_000 : 1_050_000, tierLabel: '1080p · Rõ chữ (15fps)' };
}

export async function applyVideoTrackAndSenderProfile(track: MediaStreamTrack | null,
  sender: RTCRtpSender | null, profile: ReturnType<typeof computeCameraEncodingProfile>) {
  const { contentHint, tierLabel, priority, networkPriority, ...limits } = profile;
  try {
    if (track && 'contentHint' in track) track.contentHint = contentHint;
  } catch { /* Some engines expose a read-only hint. */ }
  if (!sender) return;
  for (const withPriority of [true, false]) {
    try {
      const params = sender.getParameters();
      if (!params.encodings?.length) params.encodings = [{}];
      for (const encoding of params.encodings) {
        Object.assign(encoding, limits);
        if (withPriority) Object.assign(encoding, { priority, networkPriority });
        else {
          delete encoding.priority;
          delete encoding.networkPriority;
        }
      }
      await sender.setParameters(params);
      return;
    } catch { /* Retry with a fresh transaction and only widely supported limits. */ }
  }
}
