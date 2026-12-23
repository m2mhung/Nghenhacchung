import type { TrackItem } from './types.js';

/**
 * SoundCloud needs six seconds or more from "play" to the first sound. The room clock starts that
 * much later, so everybody hears the opening instead of being thrown into the middle of it.
 */
export const SOUNDCLOUD_LEAD_MS = 7000;
/** After another SoundCloud song the player is already in the browser cache. */
export const SOUNDCLOUD_NEXT_LEAD_MS = 5000;

type Source = Pick<TrackItem, 'sourceType'>;

export function trackStartsAtMs(track: Source, nowMs: number, previous?: Source | null): number {
  if (track.sourceType !== 'soundcloud') return nowMs;
  return nowMs + (previous?.sourceType === 'soundcloud' ? SOUNDCLOUD_NEXT_LEAD_MS : SOUNDCLOUD_LEAD_MS);
}
