import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  applyRoomSyncPayload,
  buildRoomSyncPayload,
  computeTopPlayedTracks,
  createEmptyLibraryState,
  extractYouTubeIdFromUrlClient,
  getCanonicalTrackKey,
  getNextPlaylistTrack as computeNextPlaylistTrack,
  inferSourceTypeFromUrl,
  isSafeTrackUrl,
  MAX_RECENT_HISTORY,
  mergeLibraryStates,
  normalizeAddedBy,
  parseAndMergeLibraryJson,
  persistLibraryStateDual,
  readLibraryFromIndexedDB,
  readLibraryFromLocalStorage,
  serializeLibraryJson,
  writeLibraryToLocalStorage,
} from './libraryStorage.js';
import { mergeDuplicateTracks, resolveTrackKey } from './duplicateTracks.js';
import type {
  LibraryImportSummary,
  LibraryPlaybackMode,
  LibraryTrackInput,
  LoopMode,
  MusicLibraryState,
  RecentHistoryEntry,
  RecordPlayOptions,
  RoomLibrarySyncPayload,
  RoomSyncMergeSummary,
  SavedLibraryTrack,
  SavedPlaylist,
} from './types.js';
import { useCloudLibrarySync, type CloudSyncStatus } from '../account/useCloudLibrarySync.js';

function generatePlaylistId(): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `pl-${Date.now().toString(36)}-${rand}`;
}

function buildSavedTrackRecord(
  given: LibraryTrackInput,
  existing: SavedLibraryTrack | undefined,
  now: number,
  incrementPlay: boolean,
  defaultAddedBy?: string
): SavedLibraryTrack | null {
  // A link that was merged into another copy of the song counts for that copy, which knows the song better.
  const input: LibraryTrackInput =
    existing?.mergedPlays && getCanonicalTrackKey(given) in existing.mergedPlays
      ? { url: existing.url, title: existing.title, addedBy: given.addedBy }
      : given;
  const url = (input.url ?? '').trim();
  if (!isSafeTrackUrl(url)) return null;

  const sourceType = input.sourceType ?? existing?.sourceType ?? inferSourceTypeFromUrl(url);
  if (sourceType === 'tab-stream') return null;

  const externalId =
    input.externalId ??
    existing?.externalId ??
    (sourceType === 'youtube' ? extractYouTubeIdFromUrlClient(url) ?? undefined : undefined);

  const trackKey = getCanonicalTrackKey({ url, sourceType, externalId });
  const title = (input.title ?? '').trim() || existing?.title || 'Bản nhạc không tên';
  const artist = (input.artist ?? '').trim() || existing?.artist;
  const thumbnailUrl =
    input.thumbnailUrl && isSafeTrackUrl(input.thumbnailUrl)
      ? input.thumbnailUrl.trim()
      : existing?.thumbnailUrl;
  const durationSec =
    typeof input.durationSec === 'number' && Number.isFinite(input.durationSec) && input.durationSec > 0
      ? Math.round(input.durationSec)
      : existing?.durationSec;
  const addedBy = normalizeAddedBy(
    incrementPlay
      ? input.addedBy ?? existing?.addedBy ?? defaultAddedBy
      : existing?.addedBy ?? input.addedBy ?? defaultAddedBy
  );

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
    savedAt: existing?.savedAt ?? now,
    playCount: (existing?.playCount ?? 0) + (incrementPlay ? 1 : 0),
    lastPlayedAt: incrementPlay ? now : (existing?.lastPlayedAt ?? null),
    ...(existing?.mergedPlays ? { mergedPlays: existing.mergedPlays } : {}),
  };
}

export interface UseMusicLibraryResult {
  state: MusicLibraryState;
  savedTracks: SavedLibraryTrack[];
  savedTracksByKey: Record<string, SavedLibraryTrack>;
  playlists: SavedPlaylist[];
  recentHistory: RecentHistoryEntry[];
  playbackMode: LibraryPlaybackMode;
  isHydrated: boolean;
  /** Google account sync of this library ('off' when signed out). */
  cloudSync: CloudSyncStatus;
  recordTrackPlay: (track: LibraryTrackInput, options?: RecordPlayOptions) => SavedLibraryTrack | null;
  saveTrack: (track: LibraryTrackInput) => SavedLibraryTrack | null;
  saveTracksBatch: (
    tracks: readonly LibraryTrackInput[],
    defaultAddedBy?: string
  ) => SavedLibraryTrack[];
  removeSavedTrack: (trackKey: string) => void;
  createPlaylist: (name: string, createdBy?: string) => SavedPlaylist | null;
  /** Save an imported set; importing the same one again refreshes it instead of adding a copy. */
  importPlaylist: (
    name: string,
    tracks: readonly LibraryTrackInput[],
    createdBy?: string
  ) => SavedPlaylist | null;
  deletePlaylist: (id: string) => void;
  addTrackToPlaylist: (playlistId: string, track: LibraryTrackInput | string) => boolean;
  addTracksToPlaylist: (
    playlistId: string,
    tracks: readonly LibraryTrackInput[],
    defaultAddedBy?: string
  ) => number;
  removeTrackFromPlaylist: (playlistId: string, trackKey: string) => void;
  getPlaylistTracks: (playlistId: string) => SavedLibraryTrack[];
  setShuffle: (shuffle: boolean) => void;
  toggleShuffle: () => boolean;
  setLoopMode: (loopMode: LoopMode) => void;
  cycleLoopMode: () => LoopMode;
  getNextPlaylistTrack: <T extends LibraryTrackInput>(
    tracks: readonly T[],
    currentUrl: string | null | undefined,
    modeOverride?: LibraryPlaybackMode,
    rng?: () => number
  ) => T | null;
  getTopPlayedTracks: (limit?: number) => SavedLibraryTrack[];
  exportLibraryJson: () => string;
  importLibraryJson: (
    rawJson: string,
    playCountStrategy?: 'max' | 'sum'
  ) => LibraryImportSummary;
  createRoomSyncPayload: (senderName?: string) => RoomLibrarySyncPayload;
  mergeRoomSyncPayload: (payload: unknown) => RoomSyncMergeSummary;
}

export function useMusicLibrary(): UseMusicLibraryResult {
  const initialLocalRef = useRef<{ hadLocal: boolean; state: MusicLibraryState } | null>(null);
  if (initialLocalRef.current === null) {
    const fromLs = readLibraryFromLocalStorage();
    initialLocalRef.current = {
      hadLocal: fromLs !== null,
      state: fromLs ?? createEmptyLibraryState(),
    };
  }

  const [state, setState] = useState<MusicLibraryState>(() => initialLocalRef.current!.state);
  const [isHydrated, setIsHydrated] = useState<boolean>(
    () => typeof indexedDB === 'undefined'
  );

  const stateRef = useRef<MusicLibraryState>(state);
  const hadInitialLocalRef = useRef<boolean>(initialLocalRef.current.hadLocal);
  const mutatedBeforeHydrationRef = useRef<boolean>(false);
  const activePlaySessionKeyRef = useRef<string | null>(null);

  const cloudPushRef = useRef<((state: MusicLibraryState) => void) | null>(null);

  const commitState = useCallback((changedState: MusicLibraryState) => {
    const rawNextState = mergeDuplicateTracks(changedState);
    // Every local change carries a fresh timestamp so other signed-in devices know it is newer.
    const nextState =
      rawNextState.updatedAt >= Date.now()
        ? rawNextState
        : { ...rawNextState, updatedAt: Math.max(Date.now(), stateRef.current.updatedAt + 1) };
    stateRef.current = nextState;
    setState(nextState);
    void persistLibraryStateDual(nextState);
    cloudPushRef.current?.(nextState);
  }, []);

  /** Adopt a library that came from the cloud: saved locally, not echoed back. */
  const applyExternalState = useCallback((nextState: MusicLibraryState) => {
    stateRef.current = nextState;
    setState(nextState);
    void persistLibraryStateDual(nextState);
  }, []);

  // Hydrate asynchronously from IndexedDB (surviving Safari/WebKit localStorage eviction)
  useEffect(() => {
    if (typeof indexedDB === 'undefined') {
      return;
    }
    let cancelled = false;

    void (async () => {
      const idbState = await readLibraryFromIndexedDB();
      if (cancelled) return;

      if (idbState) {
        const current = stateRef.current;
        const shouldRecoverFromIdb =
          !hadInitialLocalRef.current || idbState.updatedAt > current.updatedAt;

        if (shouldRecoverFromIdb) {
          const next = mutatedBeforeHydrationRef.current
            ? mergeLibraryStates(idbState, current, 'max')
            : idbState;
          stateRef.current = next;
          setState(next);
          writeLibraryToLocalStorage(next);
        }
      }

      setIsHydrated(true);
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  const cloudSync = useCloudLibrarySync(isHydrated, stateRef, applyExternalState, cloudPushRef);

  const recordTrackPlay = useCallback(
    (track: LibraryTrackInput, options?: RecordPlayOptions): SavedLibraryTrack | null => {
      if (!track || typeof track.url !== 'string') return null;

      if (options?.sessionKey) {
        if (activePlaySessionKeyRef.current === options.sessionKey) {
          const saved = stateRef.current.savedTracks;
          return saved[resolveTrackKey(saved, getCanonicalTrackKey(track))] ?? null;
        }
        activePlaySessionKeyRef.current = options.sessionKey;
      }

      const now = options?.playedAt ?? Date.now();
      const current = stateRef.current;
      const canonicalKey = resolveTrackKey(current.savedTracks, getCanonicalTrackKey(track));
      const existing = current.savedTracks[canonicalKey];
      const updatedTrack = buildSavedTrackRecord(track, existing, now, true);
      if (!updatedTrack) return null;

      const historyEntry: RecentHistoryEntry = {
        trackKey: updatedTrack.trackKey,
        title: updatedTrack.title,
        ...(updatedTrack.artist ? { artist: updatedTrack.artist } : {}),
        url: updatedTrack.url,
        sourceType: updatedTrack.sourceType,
        addedBy: normalizeAddedBy(track.addedBy ?? updatedTrack.addedBy),
        playedAt: now,
      };

      const nextHistory = [historyEntry, ...current.recentHistory].slice(0, MAX_RECENT_HISTORY);
      const nextState: MusicLibraryState = {
        ...current,
        savedTracks: {
          ...current.savedTracks,
          [updatedTrack.trackKey]: updatedTrack,
        },
        recentHistory: nextHistory,
        updatedAt: Math.max(now, current.updatedAt + 1),
      };

      mutatedBeforeHydrationRef.current = true;
      commitState(nextState);
      return updatedTrack;
    },
    [commitState]
  );

  const saveTrack = useCallback(
    (track: LibraryTrackInput): SavedLibraryTrack | null => {
      if (!track || typeof track.url !== 'string') return null;
      const now = Date.now();
      const current = stateRef.current;
      const canonicalKey = resolveTrackKey(current.savedTracks, getCanonicalTrackKey(track));
      const existing = current.savedTracks[canonicalKey];
      const saved = buildSavedTrackRecord(track, existing, now, false);
      if (!saved) return null;

      const nextState: MusicLibraryState = {
        ...current,
        savedTracks: {
          ...current.savedTracks,
          [saved.trackKey]: saved,
        },
        updatedAt: Math.max(now, current.updatedAt + 1),
      };

      mutatedBeforeHydrationRef.current = true;
      commitState(nextState);
      return saved;
    },
    [commitState]
  );

  const saveTracksBatch = useCallback(
    (tracks: readonly LibraryTrackInput[], defaultAddedBy?: string): SavedLibraryTrack[] => {
      if (!Array.isArray(tracks) || tracks.length === 0) return [];
      const now = Date.now();
      const current = stateRef.current;
      const nextSavedMap = { ...current.savedTracks };
      const results: SavedLibraryTrack[] = [];

      tracks.forEach((item, index) => {
        if (!item || typeof item.url !== 'string') return;
        const key = resolveTrackKey(nextSavedMap, getCanonicalTrackKey(item));
        const existing = nextSavedMap[key];
        const record = buildSavedTrackRecord(
          item,
          existing,
          now + index,
          false,
          defaultAddedBy
        );
        if (record) {
          nextSavedMap[record.trackKey] = record;
          results.push(record);
        }
      });

      if (results.length === 0) return [];

      const nextState: MusicLibraryState = {
        ...current,
        savedTracks: nextSavedMap,
        updatedAt: Math.max(now + results.length, current.updatedAt + 1),
      };

      mutatedBeforeHydrationRef.current = true;
      commitState(nextState);
      return results;
    },
    [commitState]
  );

  const removeSavedTrack = useCallback(
    (trackKey: string): void => {
      const current = stateRef.current;
      if (!current.savedTracks[trackKey]) return;

      const nextSaved = { ...current.savedTracks };
      delete nextSaved[trackKey];

      const nextPlaylists = current.playlists.map((pl) =>
        pl.trackKeys.includes(trackKey)
          ? {
              ...pl,
              trackKeys: pl.trackKeys.filter((k) => k !== trackKey),
              updatedAt: Date.now(),
            }
          : pl
      );

      const nextState: MusicLibraryState = {
        ...current,
        savedTracks: nextSaved,
        playlists: nextPlaylists,
        updatedAt: Math.max(Date.now(), current.updatedAt + 1),
      };

      mutatedBeforeHydrationRef.current = true;
      commitState(nextState);
    },
    [commitState]
  );

  const createPlaylist = useCallback(
    (name: string, createdBy: string = 'Bạn'): SavedPlaylist | null => {
      const trimmed = (name ?? '').trim();
      if (!trimmed) return null;

      const now = Date.now();
      const current = stateRef.current;
      const playlist: SavedPlaylist = {
        id: generatePlaylistId(),
        name: trimmed.slice(0, 80),
        trackKeys: [],
        createdAt: now,
        updatedAt: now,
        createdBy: normalizeAddedBy(createdBy),
      };

      const nextState: MusicLibraryState = {
        ...current,
        playlists: [...current.playlists, playlist],
        updatedAt: Math.max(now, current.updatedAt + 1),
      };

      mutatedBeforeHydrationRef.current = true;
      commitState(nextState);
      return playlist;
    },
    [commitState]
  );

  const deletePlaylist = useCallback(
    (id: string): void => {
      const current = stateRef.current;
      const filtered = current.playlists.filter((pl) => pl.id !== id);
      if (filtered.length === current.playlists.length) return;

      const nextState: MusicLibraryState = {
        ...current,
        playlists: filtered,
        updatedAt: Math.max(Date.now(), current.updatedAt + 1),
      };

      mutatedBeforeHydrationRef.current = true;
      commitState(nextState);
    },
    [commitState]
  );

  const addTrackToPlaylist = useCallback(
    (playlistId: string, trackOrKey: LibraryTrackInput | string): boolean => {
      const current = stateRef.current;
      const playlistIdx = current.playlists.findIndex((pl) => pl.id === playlistId);
      if (playlistIdx < 0) return false;

      const now = Date.now();
      const nextSavedTracks = { ...current.savedTracks };
      let targetKey: string;

      if (typeof trackOrKey === 'string') {
        targetKey = trackOrKey.trim();
        if (!targetKey) return false;
      } else {
        const key = resolveTrackKey(nextSavedTracks, getCanonicalTrackKey(trackOrKey));
        const savedRecord = buildSavedTrackRecord(
          trackOrKey,
          nextSavedTracks[key],
          now,
          false
        );
        if (!savedRecord) return false;
        nextSavedTracks[savedRecord.trackKey] = savedRecord;
        targetKey = savedRecord.trackKey;
      }

      const targetPlaylist = current.playlists[playlistIdx];
      const alreadyInPlaylist = targetPlaylist.trackKeys.includes(targetKey);
      const nextPlaylist: SavedPlaylist = alreadyInPlaylist
        ? targetPlaylist
        : {
            ...targetPlaylist,
            trackKeys: [...targetPlaylist.trackKeys, targetKey],
            updatedAt: now,
          };

      const nextPlaylists = [...current.playlists];
      nextPlaylists[playlistIdx] = nextPlaylist;

      const nextState: MusicLibraryState = {
        ...current,
        savedTracks: nextSavedTracks,
        playlists: nextPlaylists,
        updatedAt: Math.max(now, current.updatedAt + 1),
      };

      mutatedBeforeHydrationRef.current = true;
      commitState(nextState);
      return true;
    },
    [commitState]
  );

  const addTracksToPlaylist = useCallback(
    (
      playlistId: string,
      tracks: readonly LibraryTrackInput[],
      defaultAddedBy?: string
    ): number => {
      const current = stateRef.current;
      const playlistIdx = current.playlists.findIndex((pl) => pl.id === playlistId);
      if (playlistIdx < 0 || !Array.isArray(tracks) || tracks.length === 0) return 0;

      const now = Date.now();
      const nextSavedTracks = { ...current.savedTracks };
      const targetPlaylist = current.playlists[playlistIdx];
      const nextTrackKeys = [...targetPlaylist.trackKeys];
      const existingKeySet = new Set(nextTrackKeys);
      let addedCount = 0;

      tracks.forEach((item, idx) => {
        if (!item || typeof item.url !== 'string') return;
        const key = resolveTrackKey(nextSavedTracks, getCanonicalTrackKey(item));
        const savedRecord = buildSavedTrackRecord(
          item,
          nextSavedTracks[key],
          now + idx,
          false,
          defaultAddedBy
        );
        if (!savedRecord) return;
        nextSavedTracks[savedRecord.trackKey] = savedRecord;
        if (!existingKeySet.has(savedRecord.trackKey)) {
          existingKeySet.add(savedRecord.trackKey);
          nextTrackKeys.push(savedRecord.trackKey);
          addedCount++;
        }
      });

      const nextPlaylists = [...current.playlists];
      nextPlaylists[playlistIdx] = {
        ...targetPlaylist,
        trackKeys: nextTrackKeys,
        updatedAt: now,
      };

      const nextState: MusicLibraryState = {
        ...current,
        savedTracks: nextSavedTracks,
        playlists: nextPlaylists,
        updatedAt: Math.max(now + tracks.length, current.updatedAt + 1),
      };

      mutatedBeforeHydrationRef.current = true;
      commitState(nextState);
      return addedCount;
    },
    [commitState]
  );

  const importPlaylist = useCallback(
    (
      name: string,
      tracks: readonly LibraryTrackInput[],
      createdBy: string = 'Bạn'
    ): SavedPlaylist | null => {
      const keys = new Set(tracks.map((track) => getCanonicalTrackKey(track)));
      const wanted = (name ?? '').trim().slice(0, 80).toLowerCase();
      const target = stateRef.current.playlists.find((pl) =>
        pl.name.trim().toLowerCase() === wanted &&
        (pl.trackKeys.length === 0 || pl.trackKeys.some((key) => keys.has(key)))
      ) ?? createPlaylist(name, createdBy);
      if (target) addTracksToPlaylist(target.id, tracks, createdBy);
      return target;
    },
    [addTracksToPlaylist, createPlaylist]
  );

  const removeTrackFromPlaylist = useCallback(
    (playlistId: string, trackKey: string): void => {
      const current = stateRef.current;
      const playlistIdx = current.playlists.findIndex((pl) => pl.id === playlistId);
      if (playlistIdx < 0) return;

      const targetPlaylist = current.playlists[playlistIdx];
      if (!targetPlaylist.trackKeys.includes(trackKey)) return;

      const now = Date.now();
      const nextPlaylists = [...current.playlists];
      nextPlaylists[playlistIdx] = {
        ...targetPlaylist,
        trackKeys: targetPlaylist.trackKeys.filter((k) => k !== trackKey),
        updatedAt: now,
      };

      const nextState: MusicLibraryState = {
        ...current,
        playlists: nextPlaylists,
        updatedAt: Math.max(now, current.updatedAt + 1),
      };

      mutatedBeforeHydrationRef.current = true;
      commitState(nextState);
    },
    [commitState]
  );

  const getPlaylistTracks = useCallback((playlistId: string): SavedLibraryTrack[] => {
    const current = stateRef.current;
    const pl = current.playlists.find((item) => item.id === playlistId);
    if (!pl) return [];
    const resolved: SavedLibraryTrack[] = [];
    for (const key of pl.trackKeys) {
      const track = current.savedTracks[key];
      if (track) resolved.push(track);
    }
    return resolved;
  }, []);

  const setShuffle = useCallback(
    (shuffle: boolean): void => {
      const current = stateRef.current;
      const nextState: MusicLibraryState = {
        ...current,
        playbackMode: {
          ...current.playbackMode,
          shuffle: Boolean(shuffle),
        },
        updatedAt: Math.max(Date.now(), current.updatedAt + 1),
      };
      mutatedBeforeHydrationRef.current = true;
      commitState(nextState);
    },
    [commitState]
  );

  const toggleShuffle = useCallback((): boolean => {
    const nextVal = !stateRef.current.playbackMode.shuffle;
    setShuffle(nextVal);
    return nextVal;
  }, [setShuffle]);

  const setLoopMode = useCallback(
    (loopMode: LoopMode): void => {
      const current = stateRef.current;
      const nextState: MusicLibraryState = {
        ...current,
        playbackMode: {
          ...current.playbackMode,
          loopMode,
        },
        updatedAt: Math.max(Date.now(), current.updatedAt + 1),
      };
      mutatedBeforeHydrationRef.current = true;
      commitState(nextState);
    },
    [commitState]
  );

  const cycleLoopMode = useCallback((): LoopMode => {
    // Repeating one song is the player's own button; a choice saved by an older version still counts.
    const nextLoop: LoopMode = stateRef.current.playbackMode.loopMode === 'off' ? 'all' : 'off';
    setLoopMode(nextLoop);
    return nextLoop;
  }, [setLoopMode]);

  const getNextPlaylistTrack = useCallback(
    <T extends LibraryTrackInput>(
      tracks: readonly T[],
      currentUrl: string | null | undefined,
      modeOverride?: LibraryPlaybackMode,
      rng?: () => number
    ): T | null => {
      const effectiveMode = modeOverride ?? stateRef.current.playbackMode;
      return computeNextPlaylistTrack(tracks, currentUrl, effectiveMode, rng);
    },
    []
  );

  const getTopPlayedTracks = useCallback((limit: number = 10): SavedLibraryTrack[] => {
    return computeTopPlayedTracks(stateRef.current.savedTracks, limit);
  }, []);

  const exportLibraryJson = useCallback((): string => {
    return serializeLibraryJson(stateRef.current);
  }, []);

  const importLibraryJson = useCallback(
    (rawJson: string, playCountStrategy: 'max' | 'sum' = 'max'): LibraryImportSummary => {
      const result = parseAndMergeLibraryJson(stateRef.current, rawJson, playCountStrategy);
      if (result.ok && result.state) {
        mutatedBeforeHydrationRef.current = true;
        commitState(result.state);
      }
      return result;
    },
    [commitState]
  );

  const createRoomSyncPayload = useCallback(
    (senderName: string = 'Thành viên'): RoomLibrarySyncPayload => {
      return buildRoomSyncPayload(stateRef.current, senderName);
    },
    []
  );

  const mergeRoomSyncPayload = useCallback(
    (payload: unknown): RoomSyncMergeSummary => {
      const { summary, state: nextState } = applyRoomSyncPayload(stateRef.current, payload);
      if (summary.ok) {
        mutatedBeforeHydrationRef.current = true;
        commitState(nextState);
      }
      return summary;
    },
    [commitState]
  );

  const savedTracks = useMemo(() => {
    return Object.values(state.savedTracks).sort((a, b) => {
      const recencyA = a.lastPlayedAt ?? a.savedAt;
      const recencyB = b.lastPlayedAt ?? b.savedAt;
      return recencyB - recencyA;
    });
  }, [state.savedTracks]);

  return {
    state,
    savedTracks,
    savedTracksByKey: state.savedTracks,
    playlists: state.playlists,
    recentHistory: state.recentHistory,
    playbackMode: state.playbackMode,
    isHydrated,
    cloudSync,
    recordTrackPlay,
    saveTrack,
    saveTracksBatch,
    removeSavedTrack,
    createPlaylist,
    importPlaylist,
    deletePlaylist,
    addTrackToPlaylist,
    addTracksToPlaylist,
    removeTrackFromPlaylist,
    getPlaylistTracks,
    setShuffle,
    toggleShuffle,
    setLoopMode,
    cycleLoopMode,
    getNextPlaylistTrack,
    getTopPlayedTracks,
    exportLibraryJson,
    importLibraryJson,
    createRoomSyncPayload,
    mergeRoomSyncPayload,
  };
}
