import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decideInitialSync, reconcileLibraries } from '../../../src/client/features/account/useCloudLibrarySync.js';
import {
  LIBRARY_STORAGE_KEY,
  applyRoomSyncPayload,
  buildRoomSyncPayload,
  createEmptyLibraryState,
  mergeDuplicateTracks,
  mergeLibraryStates,
  sanitizeLibraryState,
  useMusicLibrary,
  type MusicLibraryState,
  type SavedLibraryTrack,
} from '../../../src/client/features/library/index.js';

const FULL = 'soundcloud:/longho/cu-di';
const SHARE = 'soundcloud:/ab12';
const song = (trackKey: string, url: string, playCount: number, more: Partial<SavedLibraryTrack> = {}): SavedLibraryTrack => ({
  trackKey, title: 'Cứ Đi (Version Nữ) by Long Họ', artist: 'Long Họ', url, sourceType: 'soundcloud',
  addedBy: 'Hưng', savedAt: 200, playCount, lastPlayedAt: 900, ...more,
});
const full = (plays = 29, more: Partial<SavedLibraryTrack> = {}) => song(FULL, 'https://soundcloud.com/longho/cu-di', plays, more);
const share = (plays = 4, more: Partial<SavedLibraryTrack> = {}) =>
  song(SHARE, 'https://on.soundcloud.com/Ab12', plays, { savedAt: 100, lastPlayedAt: 500, ...more });
const library = (tracks: SavedLibraryTrack[], more: Partial<MusicLibraryState> = {}): MusicLibraryState => ({
  ...createEmptyLibraryState(), savedTracks: Object.fromEntries(tracks.map((track) => [track.trackKey, track])), updatedAt: 1000, ...more,
});
const plays = (state: MusicLibraryState) => Object.fromEntries(Object.values(state.savedTracks).map((track) => [track.trackKey, track.playCount]));

describe('mergeDuplicateTracks', () => {
  it('folds a share link into the full link, with the plays, playlists and history of both', () => {
    const entry = { title: 'Cứ Đi', url: 'https://on.soundcloud.com/Ab12', sourceType: 'soundcloud' as const, addedBy: 'Hưng' };
    const merged = mergeDuplicateTracks(library([share(), full()], {
      playlists: [{ id: 'p', name: 'Nhạc', trackKeys: [SHARE, 'youtube:x', FULL], createdAt: 1, updatedAt: 7, createdBy: 'Hưng' }],
      recentHistory: [{ ...entry, trackKey: FULL, playedAt: 9 }, { ...entry, trackKey: SHARE, playedAt: 9 }, { ...entry, trackKey: SHARE, playedAt: 5 }],
    }));
    expect(plays(merged)).toEqual({ [FULL]: 33 });
    expect(merged.savedTracks[FULL]).toMatchObject({ url: full().url, savedAt: 100, lastPlayedAt: 900 });
    expect(merged.playlists[0]).toMatchObject({ trackKeys: [FULL, 'youtube:x'], updatedAt: 7 });
    expect(merged.recentHistory.map((item) => [item.trackKey, item.playedAt])).toEqual([[FULL, 9], [FULL, 5]]);
  });

  it('gives the same answer again and leaves a library without share links alone', () => {
    const merged = mergeDuplicateTracks(library([full(), share()]));
    expect(mergeDuplicateTracks(merged)).toBe(merged);
    expect(sanitizeLibraryState(JSON.parse(JSON.stringify(merged)))).toEqual(merged);
    const plain = library([full(), full(3, { trackKey: 'soundcloud:/longho/cu-di-2', url: 'https://soundcloud.com/longho/cu-di-2' })]);
    expect(mergeDuplicateTracks(plain)).toBe(plain);
  });

  it('keeps songs apart when it is not sure', () => {
    const apart = (...tracks: SavedLibraryTrack[]) => expect(Object.keys(mergeDuplicateTracks(library(tracks)).savedTracks)).toHaveLength(tracks.length);
    apart(full(), share(4, { artist: 'Người khác' }));
    apart(full(), share(4, { title: 'Bài khác' }));
    apart(full(29, { artist: undefined }), share(4, { artist: undefined }));
    apart(full(29, { artist: 'SoundCloud' }), share(4, { artist: 'SoundCloud' }));
    apart(full(29, { sourceType: 'youtube', trackKey: 'youtube:abc', url: 'https://youtu.be/abcdefghijk' }), share());
    // Two uploads of one name: the share link may mean either.
    apart(full(), full(3, { trackKey: 'soundcloud:/longho/cu-di-2', url: 'https://soundcloud.com/longho/cu-di-2' }), share());
  });

  it('joins several share links, and follows when the full link comes later', () => {
    const second = share(3, { trackKey: 'soundcloud:/cd34', url: 'https://on.soundcloud.com/Cd34', savedAt: 150 });
    const shares = mergeDuplicateTracks(library([second, share()]));
    expect(plays(shares)).toEqual({ [SHARE]: 7 });
    const all = mergeDuplicateTracks({ ...shares, savedTracks: { ...shares.savedTracks, [FULL]: full(1) } });
    expect(plays(all)).toEqual({ [FULL]: 8 });
    expect(all.savedTracks[FULL].mergedPlays).toEqual({ [SHARE]: 4, 'soundcloud:/cd34': 3 });
  });
});

describe('sync with devices that still have both copies', () => {
  const merged = () => mergeDuplicateTracks(library([full(), share()]));
  const old = (updatedAt: number) => library([full(30), share()], { updatedAt });

  it('does not count the same plays again, however often the copy comes back', () => {
    let state = merged();
    for (let i = 0; i < 3; i++) state = mergeLibraryStates(state, old(2000), 'max');
    expect(plays(state)).toEqual({ [FULL]: 33 });
    for (const updatedAt of [500, 2000]) expect(plays(reconcileLibraries(merged(), old(updatedAt)))).toEqual({ [FULL]: 33 });
  });

  it('remembers the merge when a device with an older version drops that note', () => {
    const { mergedPlays: _note, ...bare } = merged().savedTracks[FULL];
    const state = reconcileLibraries(merged(), library([bare, share()], { updatedAt: 3000 }));
    expect(plays(state)).toEqual({ [FULL]: 33 });
    expect(state.savedTracks[FULL].mergedPlays).toEqual({ [SHARE]: 4 });
  });

  it('does not grow while it goes back and forth with an older version in the room', () => {
    let state = merged();
    for (let i = 0; i < 4; i++) {
      // The older version takes our higher number, forgets the note and still has its own copy.
      const theirs = library([full(state.savedTracks[FULL].playCount), share()], { updatedAt: 2000 + i });
      state = applyRoomSyncPayload(state, JSON.parse(JSON.stringify(buildRoomSyncPayload(theirs, 'Lan')))).state;
    }
    expect(plays(state)).toEqual({ [FULL]: 33 });
  });

  it('cleans the account the first time a new version opens it', () => {
    const remote = { state: old(2000), updatedAt: 2000, deviceId: 'phone' };
    const decision = decideInitialSync(merged(), remote, false);
    expect(plays(decision.push!)).toEqual({ [FULL]: 33 });
    expect(decideInitialSync(decision.push!, { ...remote, state: decision.push! }, false)).toEqual({ apply: null, push: null });
    expect(plays(decideInitialSync(createEmptyLibraryState(), remote, true).apply!)).toEqual({ [FULL]: 34 });
  });
});

describe('useMusicLibrary', () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(cleanup);
  const start = (state: MusicLibraryState) => {
    window.localStorage.setItem(LIBRARY_STORAGE_KEY, JSON.stringify(state));
    return renderHook(() => useMusicLibrary()).result;
  };

  it('does not save the song twice when a share link plays under its full link', () => {
    const result = start(library([share()]));
    act(() => { result.current.recordTrackPlay({ url: full().url, title: 'Cứ Đi (Version Nữ)', artist: 'Long Họ', sourceType: 'soundcloud', addedBy: 'Hưng' }); });
    expect(result.current.savedTracks.map((track) => [track.trackKey, track.playCount])).toEqual([[FULL, 5]]);
  });

  it('counts a play of the share link itself for the merged song', () => {
    const result = start(library([full(), share()]));
    act(() => { result.current.recordTrackPlay({ url: share().url, title: 'Ab12', artist: 'SoundCloud', sourceType: 'soundcloud', externalId: 'Ab12', addedBy: 'Lan' }); });
    expect(result.current.savedTracks).toHaveLength(1);
    expect(result.current.savedTracks[0]).toMatchObject({ trackKey: FULL, url: full().url, title: full().title, artist: 'Long Họ', playCount: 34, addedBy: 'Lan' });
    expect(result.current.recentHistory[0]).toMatchObject({ trackKey: FULL, title: full().title });
    act(() => { result.current.saveTrack({ url: share().url, title: 'Ab12' }); });
    expect(result.current.savedTracks.map((track) => track.playCount)).toEqual([34]);
  });

  it('puts the one song into a playlist, whichever link is added', () => {
    const result = start(library([full(), share()]));
    let id = '';
    act(() => { id = result.current.createPlaylist('Nhạc')!.id; });
    act(() => { result.current.addTracksToPlaylist(id, [{ url: share().url, title: 'Ab12' }, { url: full().url, title: 'Cứ Đi' }]); });
    expect(result.current.getPlaylistTracks(id).map((track) => track.trackKey)).toEqual([FULL]);
  });
});
