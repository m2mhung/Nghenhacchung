import React, { useMemo } from 'react';
import { Plus } from 'lucide-react';
import type { TrackItem } from '../../../shared/types.js';
import { t } from '../../i18n/index.js';
import { formatPlayCountBadge, getCanonicalTrackKey, type SavedLibraryTrack } from '../library/index.js';

const MAX_SUGGESTIONS = 10;

/** The songs this listener plays most, without the one playing now and those already queued. */
export function pickQueueSuggestions(
  savedTracks: readonly SavedLibraryTrack[],
  playingOrQueued: readonly TrackItem[]
): SavedLibraryTrack[] {
  const keys = new Set(playingOrQueued.map((track) => getCanonicalTrackKey(track)));
  // The same song may be saved from two links: once is enough here.
  const titles = new Set(playingOrQueued.map((track) => track.title.trim().toLowerCase()));
  return [...savedTracks]
    .sort((a, b) => b.playCount - a.playCount || (b.lastPlayedAt ?? 0) - (a.lastPlayedAt ?? 0))
    .filter((track) => {
      const title = track.title.trim().toLowerCase();
      if (keys.has(track.trackKey) || titles.has(title)) return false;
      titles.add(title);
      return true;
    })
    .slice(0, MAX_SUGGESTIONS);
}

interface QueueSuggestionsProps {
  savedTracks: readonly SavedLibraryTrack[];
  currentTrack: TrackItem | null;
  queue: readonly TrackItem[];
  onAdd: (track: SavedLibraryTrack) => void;
}

/** Fills the free space under a short queue with songs that are one click away. */
export function QueueSuggestions({ savedTracks, currentTrack, queue, onAdd }: QueueSuggestionsProps): React.ReactElement | null {
  const songs = useMemo(
    () => pickQueueSuggestions(savedTracks, currentTrack ? [currentTrack, ...queue] : queue),
    [savedTracks, currentTrack, queue]
  );
  if (songs.length === 0) return null;

  return (
    <div data-testid="queue-suggestions" className="@container">
      <p className="px-1 pb-1 text-xs font-medium text-slate-300">{t('Thêm nhanh bài bạn hay nghe')}</p>
      <ul className="grid grid-cols-1 gap-1 @min-[600px]:grid-cols-2">
        {songs.map((track) => (
          <li key={track.trackKey} className="min-w-0">
            <button
              type="button"
              data-testid="queue-suggestion-add"
              onClick={() => onAdd(track)}
              title={`${t('Thêm vào hàng chờ')}: ${track.title}`}
              className="group flex min-h-[40px] w-full cursor-pointer touch-manipulation items-center gap-2 rounded-lg px-2 py-1 text-left transition hover:bg-slate-800 focus-visible:bg-slate-800"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium text-slate-200">{track.title}</span>
                <span className="block truncate text-[11px] text-slate-400">
                  {[track.artist, t(formatPlayCountBadge(track.playCount))].filter(Boolean).join(' · ')}
                </span>
              </span>
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-slate-700 text-slate-300 transition group-hover:border-indigo-500 group-hover:bg-indigo-600 group-hover:text-white">
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
