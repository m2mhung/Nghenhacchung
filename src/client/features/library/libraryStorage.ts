import type { TrackSourceType } from '../../../shared/types.js';
import { mergeDuplicateTracks, unionMergedPlays } from './duplicateTracks.js';
import type {
  LibraryExportEnvelope,
  LibraryImportSummary,
  LibraryPlaybackMode,
  LibraryTrackInput,
  LoopMode,
  MusicLibraryState,
  RecentHistoryEntry,
  RoomLibrarySyncPayload,
  RoomSyncMergeSummary,
  SavedLibraryTrack,
  SavedPlaylist,
} from './types.js';

export const LIBRARY_DB_NAME = 'nghenhacchung_db';
export const LIBRARY_DB_VERSION = 1;
export const LIBRARY_DB_STORE = 'kv';
export const LIBRARY_STORAGE_KEY = 'nnc_music_library_v1';
export const MAX_RECENT_HISTORY = 50;

const VALID_SOURCE_TYPES = new Set<TrackSourceType>([
  'audio',
  'youtube',
  'soundcloud',
  'upload',
  'tab-stream',
]);

const VALID_LOOP_MODES = new Set<LoopMode>(['off', 'all', 'one']);

const YOUTUBE_HOST_SET = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
]);

export function createEmptyLibraryState(): MusicLibraryState {
  return {
    savedTracks: {},
    playlists: [],
    recentHistory: [],
    playbackMode: {
      shuffle: false,
      loopMode: 'off',
    },
    updatedAt: 0,
  };
}

export function normalizeAddedBy(rawAddedBy?: string): string {
  if (typeof rawAddedBy !== 'string') return 'Bạn';
  const stripped = rawAddedBy.replace(/^Chọn\s*bởi\s*:\s*/i, '').trim();
  return stripped || 'Bạn';
}

export function formatAddedByBadge(rawAddedBy?: string): string {
  return `Chọn bởi: ${normalizeAddedBy(rawAddedBy)}`;
}

export function formatPlayCountBadge(playCount: number): string {
  const safeCount = Number.isFinite(playCount) && playCount > 0 ? Math.floor(playCount) : 0;
  return `Đã nghe ${safeCount} lần`;
}

export function extractYouTubeIdFromUrlClient(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (host === 'youtu.be' || host === 'www.youtu.be') {
      const id = parsed.pathname.split('/').filter(Boolean)[0] ?? '';
      return /^[A-Za-z0-9_-]{6,20}$/.test(id) ? id : null;
    }
    if (!YOUTUBE_HOST_SET.has(host)) return null;
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (parsed.pathname === '/watch' || segments[0] === 'watch') {
      const v = parsed.searchParams.get('v') ?? '';
      return /^[A-Za-z0-9_-]{6,20}$/.test(v) ? v : null;
    }
    if (
      (segments[0] === 'shorts' ||
        segments[0] === 'embed' ||
        segments[0] === 'live' ||
        segments[0] === 'v') &&
      segments[1]
    ) {
      return /^[A-Za-z0-9_-]{6,20}$/.test(segments[1]) ? segments[1] : null;
    }
    return null;
  } catch {
    return null;
  }
}

export function inferSourceTypeFromUrl(rawUrl: string): TrackSourceType {
  const trimmed = rawUrl.trim();
  if (trimmed.startsWith('/uploads/')) return 'upload';
  if (trimmed.startsWith('tab-stream://')) return 'tab-stream';
  if (trimmed.startsWith('/demo-tracks/')) return 'audio';
  if (extractYouTubeIdFromUrlClient(trimmed)) return 'youtube';
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    if (host.endsWith('soundcloud.com')) return 'soundcloud';
    if (parsed.pathname.startsWith('/uploads/')) return 'upload';
  } catch {
    // ignore URL parse error
  }
  return 'audio';
}

export function isSafeTrackUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  if (
    trimmed.startsWith('/demo-tracks/') ||
    trimmed.startsWith('/uploads/') ||
    trimmed.startsWith('p2p-audio://') ||
    trimmed.startsWith('blob:')
  ) {
    return !trimmed.includes('..');
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function getCanonicalTrackKey(track: {
  url: string;
  sourceType?: TrackSourceType;
  externalId?: string;
}): string {
  const trimmedUrl = (track.url ?? '').trim();

  if (track.sourceType === 'youtube' && track.externalId && /^[A-Za-z0-9_-]{6,20}$/.test(track.externalId)) {
    return `youtube:${track.externalId}`;
  }

  const ytId = extractYouTubeIdFromUrlClient(trimmedUrl);
  if (ytId) {
    return `youtube:${ytId}`;
  }

  if (trimmedUrl.startsWith('/demo-tracks/')) {
    return trimmedUrl.split('?')[0].split('#')[0];
  }

  try {
    const parsed = new URL(trimmedUrl);
    if (parsed.pathname.startsWith('/demo-tracks/')) {
      return parsed.pathname;
    }
    const host = parsed.hostname.toLowerCase();
    if (host.endsWith('soundcloud.com')) {
      const cleanPath = parsed.pathname.replace(/\/+$/, '').toLowerCase();
      return `soundcloud:${cleanPath}`;
    }
    parsed.hash = '';
    return `url:${parsed.toString()}`;
  } catch {
    return `url:${trimmedUrl}`;
  }
}

export function sanitizeSavedTrack(
  raw: unknown,
  fallbackKey?: string
): SavedLibraryTrack | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const url = typeof obj.url === 'string' ? obj.url.trim() : '';
  if (!isSafeTrackUrl(url)) return null;

  const sourceTypeRaw = obj.sourceType;
  const sourceType: TrackSourceType =
    typeof sourceTypeRaw === 'string' && VALID_SOURCE_TYPES.has(sourceTypeRaw as TrackSourceType)
      ? (sourceTypeRaw as TrackSourceType)
      : inferSourceTypeFromUrl(url);

  if (sourceType === 'tab-stream') return null;

  const externalId =
    typeof obj.externalId === 'string' && obj.externalId.trim()
      ? obj.externalId.trim()
      : sourceType === 'youtube'
        ? extractYouTubeIdFromUrlClient(url) ?? undefined
        : undefined;

  const trackKey =
    typeof obj.trackKey === 'string' && obj.trackKey.trim()
      ? obj.trackKey.trim()
      : fallbackKey || getCanonicalTrackKey({ url, sourceType, externalId });

  const title =
    typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : 'Bản nhạc không tên';
  const artist =
    typeof obj.artist === 'string' && obj.artist.trim() ? obj.artist.trim() : undefined;
  const thumbnailUrl =
    typeof obj.thumbnailUrl === 'string' && isSafeTrackUrl(obj.thumbnailUrl)
      ? obj.thumbnailUrl.trim()
      : undefined;
  const durationSec =
    typeof obj.durationSec === 'number' && Number.isFinite(obj.durationSec) && obj.durationSec > 0
      ? Math.round(obj.durationSec)
      : undefined;
  const addedBy = normalizeAddedBy(typeof obj.addedBy === 'string' ? obj.addedBy : undefined);
  const savedAt =
    typeof obj.savedAt === 'number' && Number.isFinite(obj.savedAt) && obj.savedAt > 0
      ? obj.savedAt
      : Date.now();
  const playCount =
    typeof obj.playCount === 'number' && Number.isFinite(obj.playCount) && obj.playCount >= 0
      ? Math.floor(obj.playCount)
      : 0;
  const lastPlayedAt =
    typeof obj.lastPlayedAt === 'number' && Number.isFinite(obj.lastPlayedAt) && obj.lastPlayedAt > 0
      ? obj.lastPlayedAt
      : null;
  const mergedPlays =
    obj.mergedPlays && typeof obj.mergedPlays === 'object' && !Array.isArray(obj.mergedPlays)
      ? Object.fromEntries(
          Object.entries(obj.mergedPlays as Record<string, unknown>)
            .filter((pair): pair is [string, number] => typeof pair[1] === 'number' && Number.isFinite(pair[1]) && pair[1] >= 0)
        )
      : {};

  return {
    trackKey,
    title,
    ...(artist ? { artist } : {}),
    url,
    sourceType,
    ...(externalId ? { externalId } : {}),
    ...(thumbnailUrl ? { thumbnailUrl } : {}),
    ...(durationSec ? { durationSec } : {}),
    addedBy,
    savedAt,
    playCount,
    lastPlayedAt,
    ...(Object.keys(mergedPlays).length > 0 ? { mergedPlays } : {}),
  };
}

function sanitizePlaylist(raw: unknown): SavedPlaylist | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : '';
  const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : '';
  if (!id || !name) return null;

  const trackKeysRaw = Array.isArray(obj.trackKeys) ? obj.trackKeys : [];
  const seen = new Set<string>();
  const trackKeys: string[] = [];
  for (const k of trackKeysRaw) {
    if (typeof k !== 'string' || !k.trim()) continue;
    const trimmed = k.trim();
    if (seen.has(trimmed)) continue;
    seen.add(trimmed);
    trackKeys.push(trimmed);
  }

  const createdAt =
    typeof obj.createdAt === 'number' && Number.isFinite(obj.createdAt) ? obj.createdAt : Date.now();
  const updatedAt =
    typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) ? obj.updatedAt : createdAt;
  const createdBy = normalizeAddedBy(typeof obj.createdBy === 'string' ? obj.createdBy : undefined);

  return {
    id,
    name: name.slice(0, 80),
    trackKeys,
    createdAt,
    updatedAt,
    createdBy,
  };
}

function sanitizeHistoryEntry(raw: unknown): RecentHistoryEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const url = typeof obj.url === 'string' ? obj.url.trim() : '';
  if (!isSafeTrackUrl(url)) return null;

  const sourceTypeRaw = obj.sourceType;
  const sourceType: TrackSourceType =
    typeof sourceTypeRaw === 'string' && VALID_SOURCE_TYPES.has(sourceTypeRaw as TrackSourceType)
      ? (sourceTypeRaw as TrackSourceType)
      : inferSourceTypeFromUrl(url);

  if (sourceType === 'tab-stream') return null;

  const trackKey =
    typeof obj.trackKey === 'string' && obj.trackKey.trim()
      ? obj.trackKey.trim()
      : getCanonicalTrackKey({ url, sourceType });
  const title =
    typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : 'Bản nhạc không tên';
  const artist =
    typeof obj.artist === 'string' && obj.artist.trim() ? obj.artist.trim() : undefined;
  const addedBy = normalizeAddedBy(typeof obj.addedBy === 'string' ? obj.addedBy : undefined);
  const playedAt =
    typeof obj.playedAt === 'number' && Number.isFinite(obj.playedAt) ? obj.playedAt : Date.now();

  return {
    trackKey,
    title,
    ...(artist ? { artist } : {}),
    url,
    sourceType,
    addedBy,
    playedAt,
  };
}

function sanitizePlaybackMode(raw: unknown): LibraryPlaybackMode {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { shuffle: false, loopMode: 'off' };
  }
  const obj = raw as Record<string, unknown>;
  const shuffle = Boolean(obj.shuffle);
  const loopMode: LoopMode =
    typeof obj.loopMode === 'string' && VALID_LOOP_MODES.has(obj.loopMode as LoopMode)
      ? (obj.loopMode as LoopMode)
      : 'off';
  return { shuffle, loopMode };
}

export function sanitizeLibraryState(raw: unknown): MusicLibraryState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;

  const hasSavedTracksField =
    obj.savedTracks !== undefined &&
    typeof obj.savedTracks === 'object' &&
    obj.savedTracks !== null &&
    !Array.isArray(obj.savedTracks);
  const hasPlaylistsField = Array.isArray(obj.playlists);

  if (!hasSavedTracksField && !hasPlaylistsField) {
    return null;
  }

  const savedTracks: Record<string, SavedLibraryTrack> = {};
  if (hasSavedTracksField) {
    const rawTracks = obj.savedTracks as Record<string, unknown>;
    for (const [k, v] of Object.entries(rawTracks)) {
      const clean = sanitizeSavedTrack(v, k);
      if (clean) {
        savedTracks[clean.trackKey] = clean;
      }
    }
  }

  const playlists: SavedPlaylist[] = [];
  const seenPlaylistIds = new Set<string>();
  if (hasPlaylistsField) {
    for (const item of obj.playlists as unknown[]) {
      const cleanPl = sanitizePlaylist(item);
      if (cleanPl && !seenPlaylistIds.has(cleanPl.id)) {
        seenPlaylistIds.add(cleanPl.id);
        playlists.push(cleanPl);
      }
    }
  }

  const recentHistory: RecentHistoryEntry[] = [];
  if (Array.isArray(obj.recentHistory)) {
    for (const item of obj.recentHistory) {
      const cleanHist = sanitizeHistoryEntry(item);
      if (cleanHist) {
        recentHistory.push(cleanHist);
      }
      if (recentHistory.length >= MAX_RECENT_HISTORY) break;
    }
  }

  const playbackMode = sanitizePlaybackMode(obj.playbackMode);
  const updatedAt =
    typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) ? obj.updatedAt : 0;

  return {
    savedTracks,
    playlists: dedupePlaylists(playlists),
    recentHistory,
    playbackMode,
    updatedAt,
  };
}

/**
 * The same playlist saved twice (same name, and one holds everything the other does) becomes one.
 * Names with "::" carry a SoundCloud mix id, so an equal name is enough there. No track is lost.
 */
export function dedupePlaylists(playlists: readonly SavedPlaylist[]): SavedPlaylist[] {
  const result: SavedPlaylist[] = [];
  for (const pl of playlists) {
    const name = pl.name.trim().toLowerCase();
    const at = result.findIndex((other) => {
      if (other.name.trim().toLowerCase() !== name) return false;
      const [small, large] = pl.trackKeys.length < other.trackKeys.length ? [pl, other] : [other, pl];
      return name.includes('::') || small.trackKeys.every((key) => large.trackKeys.includes(key));
    });
    if (at < 0) {
      result.push(pl);
      continue;
    }
    const other = result[at];
    // Every device must keep the same copy, whatever order it met them in.
    const [keep, drop] = pl.createdAt < other.createdAt || (pl.createdAt === other.createdAt && pl.id < other.id)
      ? [pl, other] : [other, pl];
    result[at] = {
      ...keep,
      trackKeys: [...new Set([...keep.trackKeys, ...drop.trackKeys])],
      updatedAt: Math.max(keep.updatedAt, drop.updatedAt),
    };
  }
  return result;
}

export function mergeLibraryStates(
  base: MusicLibraryState,
  incoming: MusicLibraryState,
  playCountStrategy: 'max' | 'sum' = 'max'
): MusicLibraryState {
  const mergedTracks: Record<string, SavedLibraryTrack> = { ...base.savedTracks };

  for (const [key, incTrack] of Object.entries(incoming.savedTracks)) {
    const existing = mergedTracks[key];
    if (!existing) {
      mergedTracks[key] = { ...incTrack };
      continue;
    }

    const mergedPlayCount =
      playCountStrategy === 'sum'
        ? existing.playCount + incTrack.playCount
        : Math.max(existing.playCount, incTrack.playCount);
    const mergedLastPlayedAt =
      existing.lastPlayedAt === null
        ? incTrack.lastPlayedAt
        : incTrack.lastPlayedAt === null
          ? existing.lastPlayedAt
          : Math.max(existing.lastPlayedAt, incTrack.lastPlayedAt);

    mergedTracks[key] = {
      ...existing,
      ...incTrack,
      title: incTrack.title || existing.title,
      artist: incTrack.artist ?? existing.artist,
      thumbnailUrl: incTrack.thumbnailUrl ?? existing.thumbnailUrl,
      durationSec: incTrack.durationSec ?? existing.durationSec,
      savedAt: Math.min(existing.savedAt, incTrack.savedAt),
      playCount: mergedPlayCount,
      lastPlayedAt: mergedLastPlayedAt,
      ...unionMergedPlays(existing.mergedPlays, incTrack.mergedPlays),
    };
  }

  const playlistMap = new Map<string, SavedPlaylist>();
  for (const pl of base.playlists) {
    playlistMap.set(pl.id, { ...pl, trackKeys: [...pl.trackKeys] });
  }
  for (const incPl of incoming.playlists) {
    const existingPl = playlistMap.get(incPl.id);
    if (!existingPl) {
      playlistMap.set(incPl.id, { ...incPl, trackKeys: [...incPl.trackKeys] });
    } else {
      const unionKeys = [...existingPl.trackKeys];
      const keySet = new Set(unionKeys);
      for (const tk of incPl.trackKeys) {
        if (!keySet.has(tk)) {
          keySet.add(tk);
          unionKeys.push(tk);
        }
      }
      playlistMap.set(incPl.id, {
        ...existingPl,
        name: incPl.updatedAt >= existingPl.updatedAt ? incPl.name : existingPl.name,
        trackKeys: unionKeys,
        updatedAt: Math.max(existingPl.updatedAt, incPl.updatedAt),
      });
    }
  }

  const historyDedup = new Map<string, RecentHistoryEntry>();
  for (const entry of [...incoming.recentHistory, ...base.recentHistory]) {
    const hKey = `${entry.trackKey}:${entry.playedAt}`;
    if (!historyDedup.has(hKey)) {
      historyDedup.set(hKey, entry);
    }
  }
  const mergedHistory = Array.from(historyDedup.values())
    .sort((a, b) => b.playedAt - a.playedAt)
    .slice(0, MAX_RECENT_HISTORY);

  const newerPlaybackMode =
    incoming.updatedAt > base.updatedAt ? incoming.playbackMode : base.playbackMode;

  return mergeDuplicateTracks({
    savedTracks: mergedTracks,
    playlists: dedupePlaylists(Array.from(playlistMap.values())),
    recentHistory: mergedHistory,
    playbackMode: newerPlaybackMode,
    updatedAt: Math.max(base.updatedAt, incoming.updatedAt, Date.now()),
  });
}

/**
 * Only for this device's own copy. A library from elsewhere is joined with ours first, because ours
 * knows which plays were counted already.
 */
function readOwnState(raw: unknown): MusicLibraryState | null {
  const state = sanitizeLibraryState(raw);
  return state && mergeDuplicateTracks(state);
}

export function readLibraryFromLocalStorage(): MusicLibraryState | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(LIBRARY_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    return readOwnState(parsed);
  } catch {
    return null;
  }
}

export function writeLibraryToLocalStorage(state: MusicLibraryState): boolean {
  if (typeof window === 'undefined' || !window.localStorage) return false;
  try {
    window.localStorage.setItem(LIBRARY_STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

function openLibraryIndexedDB(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined' || indexedDB === null) {
    return Promise.resolve(null);
  }

  return new Promise<IDBDatabase | null>((resolve) => {
    try {
      const request = indexedDB.open(LIBRARY_DB_NAME, LIBRARY_DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(LIBRARY_DB_STORE)) {
          db.createObjectStore(LIBRARY_DB_STORE);
        }
      };
      request.onsuccess = () => {
        resolve(request.result);
      };
      request.onerror = () => {
        resolve(null);
      };
      request.onblocked = () => {
        resolve(null);
      };
    } catch {
      resolve(null);
    }
  });
}

export async function readLibraryFromIndexedDB(): Promise<MusicLibraryState | null> {
  const db = await openLibraryIndexedDB();
  if (!db) return null;

  return new Promise<MusicLibraryState | null>((resolve) => {
    try {
      const tx = db.transaction(LIBRARY_DB_STORE, 'readonly');
      const store = tx.objectStore(LIBRARY_DB_STORE);
      const getReq = store.get(LIBRARY_STORAGE_KEY);

      getReq.onsuccess = () => {
        const sanitized = readOwnState(getReq.result);
        try {
          db.close();
        } catch {
          // ignore close errors
        }
        resolve(sanitized);
      };
      getReq.onerror = () => {
        try {
          db.close();
        } catch {
          // ignore
        }
        resolve(null);
      };
    } catch {
      try {
        db.close();
      } catch {
        // ignore
      }
      resolve(null);
    }
  });
}

export async function writeLibraryToIndexedDB(state: MusicLibraryState): Promise<boolean> {
  const db = await openLibraryIndexedDB();
  if (!db) return false;

  return new Promise<boolean>((resolve) => {
    try {
      const tx = db.transaction(LIBRARY_DB_STORE, 'readwrite');
      const store = tx.objectStore(LIBRARY_DB_STORE);
      const putReq = store.put(state, LIBRARY_STORAGE_KEY);

      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        try {
          db.close();
        } catch {
          // ignore
        }
        resolve(ok);
      };

      tx.oncomplete = () => finish(true);
      tx.onerror = () => finish(false);
      tx.onabort = () => finish(false);
      putReq.onerror = () => finish(false);
    } catch {
      try {
        db.close();
      } catch {
        // ignore
      }
      resolve(false);
    }
  });
}

export function persistLibraryStateDual(state: MusicLibraryState): Promise<boolean> {
  writeLibraryToLocalStorage(state);
  return writeLibraryToIndexedDB(state);
}

export function computeTopPlayedTracks(
  savedTracks: Record<string, SavedLibraryTrack>,
  limit: number = 10
): SavedLibraryTrack[] {
  const safeLimit = Math.max(1, limit);
  return Object.values(savedTracks)
    .filter((track) => track.playCount > 0)
    .sort((a, b) => {
      if (b.playCount !== a.playCount) {
        return b.playCount - a.playCount;
      }
      const lastA = a.lastPlayedAt ?? 0;
      const lastB = b.lastPlayedAt ?? 0;
      if (lastB !== lastA) {
        return lastB - lastA;
      }
      return a.title.localeCompare(b.title, 'vi');
    })
    .slice(0, safeLimit);
}

export function getNextPlaylistTrack<T extends LibraryTrackInput>(
  tracks: readonly T[],
  currentUrl: string | null | undefined,
  mode: LibraryPlaybackMode,
  rng: () => number = Math.random
): T | null {
  if (!Array.isArray(tracks) || tracks.length === 0) {
    return null;
  }

  const trimmedCurrent = currentUrl?.trim() ?? '';
  const currentCanonicalKey = trimmedCurrent
    ? getCanonicalTrackKey({ url: trimmedCurrent })
    : null;

  const currentIndex = trimmedCurrent
    ? tracks.findIndex(
        (t) =>
          t.url === trimmedCurrent ||
          (currentCanonicalKey !== null && getCanonicalTrackKey(t) === currentCanonicalKey)
      )
    : -1;

  if (mode.loopMode === 'one') {
    if (currentIndex >= 0) {
      return tracks[currentIndex];
    }
    if (mode.shuffle) {
      const idx = Math.min(tracks.length - 1, Math.max(0, Math.floor(rng() * tracks.length)));
      return tracks[idx];
    }
    return tracks[0];
  }

  if (mode.shuffle) {
    if (tracks.length === 1) {
      if (currentIndex === 0 && mode.loopMode === 'off') {
        return null;
      }
      return tracks[0];
    }

    const candidates =
      currentIndex >= 0 ? tracks.filter((_, idx) => idx !== currentIndex) : [...tracks];
    const pickIdx = Math.min(
      candidates.length - 1,
      Math.max(0, Math.floor(rng() * candidates.length))
    );
    return candidates[pickIdx] ?? null;
  }

  // Sequential playback
  if (currentIndex < 0) {
    return tracks[0];
  }
  if (currentIndex < tracks.length - 1) {
    return tracks[currentIndex + 1];
  }
  if (mode.loopMode === 'all') {
    return tracks[0];
  }
  return null;
}

export function serializeLibraryJson(state: MusicLibraryState): string {
  const envelope: LibraryExportEnvelope = {
    schema: 'nghenhacchung.library.v1',
    version: 1,
    exportedAt: Date.now(),
    data: state,
  };
  return JSON.stringify(envelope, null, 2);
}

export function parseAndMergeLibraryJson(
  currentState: MusicLibraryState,
  rawJson: string,
  playCountStrategy: 'max' | 'sum' = 'max'
): LibraryImportSummary {
  if (typeof rawJson !== 'string' || !rawJson.trim()) {
    return {
      ok: false,
      importedTracks: 0,
      importedPlaylists: 0,
      error: 'Nội dung JSON trống.',
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return {
      ok: false,
      importedTracks: 0,
      importedPlaylists: 0,
      error: 'Tệp sao lưu không phải định dạng JSON hợp lệ.',
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      importedTracks: 0,
      importedPlaylists: 0,
      error: 'Cấu trúc tệp JSON thư viện không hợp lệ.',
    };
  }

  const record = parsed as Record<string, unknown>;
  if (
    record.schema !== undefined &&
    record.schema !== 'nghenhacchung.library.v1'
  ) {
    return {
      ok: false,
      importedTracks: 0,
      importedPlaylists: 0,
      error: 'Tệp sao lưu này thuộc phiên bản không tương thích.',
    };
  }

  const candidateData = record.data !== undefined ? record.data : record;
  const incomingState = sanitizeLibraryState(candidateData);
  if (!incomingState) {
    return {
      ok: false,
      importedTracks: 0,
      importedPlaylists: 0,
      error: 'Không tìm thấy dữ liệu bài hát hoặc playlist hợp lệ trong tệp JSON.',
    };
  }

  const merged = mergeLibraryStates(currentState, incomingState, playCountStrategy);
  return {
    ok: true,
    importedTracks: Object.keys(incomingState.savedTracks).length,
    importedPlaylists: incomingState.playlists.length,
    state: merged,
  };
}

export function buildRoomSyncPayload(
  state: MusicLibraryState,
  senderName: string = 'Thành viên'
): RoomLibrarySyncPayload {
  const tracks = Object.values(state.savedTracks)
    .sort((a, b) => (b.lastPlayedAt ?? b.savedAt) - (a.lastPlayedAt ?? a.savedAt))
    .slice(0, 100);
  const playlists = state.playlists.slice(0, 25);

  return {
    schema: 'nghenhacchung.room-library-sync.v1',
    version: 1,
    senderName: normalizeAddedBy(senderName),
    sentAt: Date.now(),
    tracks,
    playlists,
    playbackMode: state.playbackMode,
  };
}

export function applyRoomSyncPayload(
  currentState: MusicLibraryState,
  payload: unknown
): { summary: RoomSyncMergeSummary; state: MusicLibraryState } {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return {
      summary: {
        ok: false,
        mergedTracks: 0,
        mergedPlaylists: 0,
        error: 'Gói đồng bộ thư viện không hợp lệ.',
      },
      state: currentState,
    };
  }

  const obj = payload as Record<string, unknown>;
  if (
    obj.schema !== undefined &&
    obj.schema !== 'nghenhacchung.room-library-sync.v1'
  ) {
    return {
      summary: {
        ok: false,
        mergedTracks: 0,
        mergedPlaylists: 0,
        error: 'Dữ liệu đồng bộ của phòng không đúng phiên bản.',
      },
      state: currentState,
    };
  }

  const savedTracksMap: Record<string, SavedLibraryTrack> = {};
  if (Array.isArray(obj.tracks)) {
    for (const rawTrack of obj.tracks) {
      const clean = sanitizeSavedTrack(rawTrack);
      if (clean) {
        savedTracksMap[clean.trackKey] = clean;
      }
    }
  }

  const incomingAsState = sanitizeLibraryState({
    savedTracks: savedTracksMap,
    playlists: Array.isArray(obj.playlists) ? obj.playlists : [],
    recentHistory: [],
    playbackMode: currentState.playbackMode,
    updatedAt: typeof obj.sentAt === 'number' ? obj.sentAt : Date.now(),
  });

  if (!incomingAsState) {
    return {
      summary: {
        ok: false,
        mergedTracks: 0,
        mergedPlaylists: 0,
        error: 'Không có dữ liệu hợp lệ để đồng bộ.',
      },
      state: currentState,
    };
  }

  const mergedState = mergeLibraryStates(currentState, incomingAsState, 'max');
  // Preserve local user's own playbackMode unless they explicitly toggle it
  mergedState.playbackMode = currentState.playbackMode;

  return {
    summary: {
      ok: true,
      mergedTracks: Object.keys(incomingAsState.savedTracks).length,
      mergedPlaylists: incomingAsState.playlists.length,
    },
    state: mergedState,
  };
}
