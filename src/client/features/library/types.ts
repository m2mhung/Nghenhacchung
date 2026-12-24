import type { ResolvedTrack, TrackSourceType } from '../../../shared/types.js';

export type LoopMode = 'off' | 'all' | 'one';

export interface LibraryPlaybackMode {
  shuffle: boolean;
  loopMode: LoopMode;
}

export interface LibraryTrackInput {
  id?: string;
  url: string;
  title: string;
  artist?: string;
  thumbnailUrl?: string;
  sourceType?: TrackSourceType;
  externalId?: string;
  durationSec?: number;
  addedBy?: string;
}

export interface SavedLibraryTrack {
  trackKey: string;
  title: string;
  artist?: string;
  url: string;
  sourceType: TrackSourceType;
  externalId?: string;
  thumbnailUrl?: string;
  durationSec?: number;
  addedBy: string;
  savedAt: number;
  playCount: number;
  lastPlayedAt: number | null;
  /** Copies of this song that were merged into it: their keys and the plays each one added to `playCount`. */
  mergedPlays?: Record<string, number>;
}

export interface SavedPlaylist {
  id: string;
  name: string;
  trackKeys: string[];
  createdAt: number;
  updatedAt: number;
  createdBy: string;
}

export interface RecentHistoryEntry {
  trackKey: string;
  title: string;
  artist?: string;
  url: string;
  sourceType: TrackSourceType;
  addedBy: string;
  playedAt: number;
}

export interface MusicLibraryState {
  savedTracks: Record<string, SavedLibraryTrack>;
  playlists: SavedPlaylist[];
  recentHistory: RecentHistoryEntry[];
  playbackMode: LibraryPlaybackMode;
  updatedAt: number;
}

export interface LibraryExportEnvelope {
  schema: 'nghenhacchung.library.v1';
  version: 1;
  exportedAt: number;
  data: MusicLibraryState;
}

export interface LibraryImportSummary {
  ok: boolean;
  importedTracks: number;
  importedPlaylists: number;
  state?: MusicLibraryState;
  error?: string;
}

export interface RoomLibrarySyncPayload {
  schema: 'nghenhacchung.room-library-sync.v1';
  version: 1;
  senderName: string;
  sentAt: number;
  tracks: SavedLibraryTrack[];
  playlists: SavedPlaylist[];
  playbackMode: LibraryPlaybackMode;
}

export interface RoomSyncMergeSummary {
  ok: boolean;
  mergedTracks: number;
  mergedPlaylists: number;
  error?: string;
}

export interface RecordPlayOptions {
  sessionKey?: string;
  playedAt?: number;
}

export interface BatchImportResult {
  ok: boolean;
  playlistTitle?: string;
  tracks: ResolvedTrack[];
  skippedCount?: number;
  error?: string;
}
