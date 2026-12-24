import type { MusicLibraryState, SavedLibraryTrack } from './types.js';

type TrackMap = Record<string, SavedLibraryTrack>;

/**
 * SoundCloud share links (on.soundcloud.com/Ab12) do not say which song they lead to, and every
 * share makes a new one. Playing one saves the song again under its full link.
 */
function isShareLink(track: SavedLibraryTrack): boolean {
  return /^https?:\/\/on\.soundcloud\.com\//i.test(track.url);
}

/** Title and artist, or null when they are too vague to tell a song by. */
function songName(track: SavedLibraryTrack): string | null {
  const artist = (track.artist ?? '').trim().toLowerCase();
  const title = track.title.trim().toLowerCase();
  if (!artist || !title || artist === 'soundcloud') return null;
  // Older versions saved "Song by Artist" as the title.
  const suffix = ` by ${artist}`;
  return `${title.endsWith(suffix) ? title.slice(0, -suffix.length).trim() : title}\n${artist}`;
}

/** True when `a` is the copy to keep; the same answer on every device. */
function isBetter(a: SavedLibraryTrack, b: SavedLibraryTrack): boolean {
  if (isShareLink(a) !== isShareLink(b)) return isShareLink(b);
  return a.savedAt !== b.savedAt ? a.savedAt < b.savedAt : a.trackKey < b.trackKey;
}

export function unionMergedPlays(
  a: SavedLibraryTrack['mergedPlays'],
  b: SavedLibraryTrack['mergedPlays']
): Pick<SavedLibraryTrack, 'mergedPlays'> {
  if (!a && !b) return {};
  const union = { ...a };
  for (const [key, plays] of Object.entries(b ?? {})) union[key] = Math.max(union[key] ?? 0, plays);
  return { mergedPlays: union };
}

/** The key a song is saved under, also when `key` belongs to a copy that was merged into it. */
export function resolveTrackKey(savedTracks: TrackMap, key: string): string {
  if (savedTracks[key]) return key;
  const owner = Object.values(savedTracks).find((track) => track.mergedPlays && key in track.mergedPlays);
  return owner?.trackKey ?? key;
}

/** Adds the plays of `copy`, but never the same ones twice: an older device may send the copy again. */
function absorb(keep: SavedLibraryTrack, copy: SavedLibraryTrack): SavedLibraryTrack {
  const mergedPlays = { ...keep.mergedPlays };
  const inherited = Object.values(copy.mergedPlays ?? {}).reduce((sum, plays) => sum + plays, 0);
  const incoming = { ...copy.mergedPlays, [copy.trackKey]: Math.max(0, copy.playCount - inherited) };
  let playCount = keep.playCount;
  for (const [key, plays] of Object.entries(incoming)) {
    if (key === keep.trackKey) continue;
    const known = mergedPlays[key] ?? 0;
    playCount += Math.max(0, plays - known);
    mergedPlays[key] = Math.max(known, plays);
  }
  const lastPlayedAt = Math.max(keep.lastPlayedAt ?? 0, copy.lastPlayedAt ?? 0) || null;
  return {
    ...copy,
    ...keep,
    savedAt: Math.min(keep.savedAt, copy.savedAt),
    playCount,
    lastPlayedAt,
    mergedPlays,
  };
}

/**
 * Folds a song saved from a share link into the same song saved from its full link: one row, all
 * plays, and the playlists and history follow. Other songs that merely share a name stay apart.
 */
export function mergeDuplicateTracks(state: MusicLibraryState): MusicLibraryState {
  const tracks = Object.values(state.savedTracks);
  if (!tracks.some((track) => track.mergedPlays || isShareLink(track))) return state;

  const redirect = new Map<string, string>();
  for (const track of tracks) {
    for (const key of Object.keys(track.mergedPlays ?? {})) {
      const present = state.savedTracks[key];
      if (key !== track.trackKey && (!present || (isShareLink(present) && isBetter(track, present)))) redirect.set(key, track.trackKey);
    }
  }
  const sameName = new Map<string, SavedLibraryTrack[]>();
  for (const track of tracks) {
    const name = track.sourceType === 'soundcloud' ? songName(track) : null;
    if (name) sameName.set(name, [...(sameName.get(name) ?? []), track]);
  }
  for (const group of sameName.values()) {
    // With two full links of one name nobody can tell which one a share link meant.
    if (group.length < 2 || group.filter((track) => !isShareLink(track)).length > 1) continue;
    const keep = group.reduce((best, track) => (isBetter(track, best) ? track : best));
    for (const track of group) if (track !== keep && !redirect.has(track.trackKey)) redirect.set(track.trackKey, keep.trackKey);
  }
  const moves = (key: string) => redirect.has(key);
  if (
    !Object.keys(state.savedTracks).some(moves) &&
    !state.playlists.some((playlist) => playlist.trackKeys.some(moves)) &&
    !state.recentHistory.some((entry) => moves(entry.trackKey))
  ) return state;

  // Every step leads to a better copy, so this ends.
  const target = (key: string): string => {
    let at = key;
    for (let step = 0; step < redirect.size && redirect.has(at); step++) at = redirect.get(at)!;
    return at;
  };
  const savedTracks: TrackMap = {};
  for (const [key, track] of Object.entries(state.savedTracks)) if (!moves(key)) savedTracks[key] = track;
  for (const [key, track] of Object.entries(state.savedTracks)) {
    const keep = savedTracks[target(key)];
    if (moves(key) && keep) savedTracks[keep.trackKey] = absorb(keep, track);
  }

  const seen = new Set<string>();
  return {
    ...state,
    savedTracks,
    playlists: state.playlists.map((playlist) =>
      playlist.trackKeys.some(moves)
        ? { ...playlist, trackKeys: [...new Set(playlist.trackKeys.map(target))] }
        : playlist
    ),
    recentHistory: state.recentHistory
      .map((entry) => (moves(entry.trackKey) ? { ...entry, trackKey: target(entry.trackKey) } : entry))
      .filter((entry) => {
        const id = `${entry.trackKey}:${entry.playedAt}`;
        return !seen.has(id) && seen.add(id);
      }),
  };
}
