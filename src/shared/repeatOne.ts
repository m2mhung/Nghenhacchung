import { trackStartsAtMs } from './playbackStart.js';
import type { PlaybackState } from './types.js';

/**
 * The next round of a song on repeat, or null when it should not play again.
 *
 * Every round gets a new track id: each listener reports the end of the song by id, so a
 * slower listener's report about the last round cannot restart the new one.
 */
export function repeatCurrentTrack(
  playback: PlaybackState,
  endedAtSec: number,
  nowMs: number,
  newTrackId: string
): PlaybackState | null {
  const track = playback.currentTrack;
  // A broken file that "ends" at once would otherwise restart without pause, forever.
  if (!track || track.sourceType === 'tab-stream' || endedAtSec < 1) return null;
  return {
    currentTrack: { ...track, id: newTrackId },
    isPlaying: true,
    positionSec: 0,
    updatedAtServerMs: trackStartsAtMs(track, nowMs, track),
    playbackRate: 1,
    controllerName: 'Hệ thống',
    lastAction: `Đang lặp lại bài này: "${track.title}"`,
  };
}
