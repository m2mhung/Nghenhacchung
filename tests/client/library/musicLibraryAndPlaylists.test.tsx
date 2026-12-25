import { resetLangForTests } from '../../../src/client/i18n/i18n.js';
import '@testing-library/jest-dom/vitest';
import React from 'react';
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const cloudMocks = vi.hoisted(() => ({
  readCloudLibraryImpl: null as (() => Promise<unknown>) | null,
}));

vi.mock('../../../src/client/features/account/cloudLibrary.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/client/features/account/cloudLibrary.js')>();
  return {
    ...actual,
    readCloudLibrary: vi.fn(async (uid: string) => {
      if (cloudMocks.readCloudLibraryImpl) {
        return cloudMocks.readCloudLibraryImpl() as ReturnType<typeof actual.readCloudLibrary>;
      }
      return actual.readCloudLibrary(uid);
    }),
  };
});

import { resetAccountForTests } from '../../../src/client/features/account/accountStore.js';
import { getLastCloudSyncError } from '../../../src/client/features/account/useCloudLibrarySync.js';
import {
  getNextPlaylistTrack,
  LIBRARY_DB_NAME,
  LIBRARY_DB_STORE,
  LIBRARY_STORAGE_KEY,
  LibraryPanel,
  useMusicLibrary,
  type SavedLibraryTrack,
  type SavedPlaylist,
} from '../../../src/client/features/library/index.js';

/**
 * Lightweight in-memory IndexedDB shim for jsdom to verify real dual-persistence
 * (nghenhacchung_db / object store 'kv') even when localStorage is wiped.
 */
function createMockIndexedDB() {
  const databases = new Map<string, Map<string, Map<string, unknown>>>();

  const getOrCreateDb = (name: string) => {
    let dbMap = databases.get(name);
    if (!dbMap) {
      dbMap = new Map<string, Map<string, unknown>>();
      databases.set(name, dbMap);
    }
    return dbMap;
  };

  const factory = {
    open(dbName: string, _version?: number) {
      const dbStores = getOrCreateDb(dbName);
      const req: Record<string, unknown> = {
        result: null,
        error: null,
        onsuccess: null,
        onerror: null,
        onupgradeneeded: null,
        onblocked: null,
      };

      const fakeDb = {
        objectStoreNames: {
          contains: (storeName: string) => dbStores.has(storeName),
        },
        createObjectStore: (storeName: string) => {
          if (!dbStores.has(storeName)) {
            dbStores.set(storeName, new Map<string, unknown>());
          }
          return {};
        },
        transaction: (storeName: string, _mode?: string) => {
          const storeData = dbStores.get(storeName) ?? new Map<string, unknown>();
          dbStores.set(storeName, storeData);

          const tx: Record<string, unknown> = {
            oncomplete: null,
            onerror: null,
            onabort: null,
            objectStore: () => ({
              get(key: string) {
                const getReq: Record<string, unknown> = {
                  result: undefined,
                  onsuccess: null,
                  onerror: null,
                };
                queueMicrotask(() => {
                  const val = storeData.get(key);
                  getReq.result = val !== undefined ? structuredClone(val) : undefined;
                  if (typeof getReq.onsuccess === 'function') {
                    (getReq.onsuccess as () => void)();
                  }
                });
                return getReq;
              },
              put(value: unknown, key: string) {
                const putReq: Record<string, unknown> = {
                  onsuccess: null,
                  onerror: null,
                };
                queueMicrotask(() => {
                  storeData.set(key, structuredClone(value));
                  if (typeof putReq.onsuccess === 'function') {
                    (putReq.onsuccess as () => void)();
                  }
                  if (typeof tx.oncomplete === 'function') {
                    (tx.oncomplete as () => void)();
                  }
                });
                return putReq;
              },
            }),
          };
          return tx;
        },
        close: vi.fn(),
      };

      queueMicrotask(() => {
        req.result = fakeDb;
        if (!dbStores.has(LIBRARY_DB_STORE) && typeof req.onupgradeneeded === 'function') {
          (req.onupgradeneeded as () => void)();
        }
        if (typeof req.onsuccess === 'function') {
          (req.onsuccess as () => void)();
        }
      });

      return req;
    },
    _databases: databases,
  };

  return factory;
}

describe('Persistent Music Library, Playlists (Shuffle/Loop), Batch Importer & Play-Count Stats', () => {
  let mockIdb: ReturnType<typeof createMockIndexedDB>;

  beforeEach(() => {
    window.localStorage.clear();
    mockIdb = createMockIndexedDB();
    vi.stubGlobal('indexedDB', mockIdb);
  });

  afterEach(() => {
    cloudMocks.readCloudLibraryImpl = null;
    resetAccountForTests();
    vi.unstubAllGlobals();
  });

  it('persists saved tracks, playlists, and playCount across remounts via both localStorage and IndexedDB recovery', async () => {
    const { result, unmount } = renderHook(() => useMusicLibrary());

    await act(async () => {
      result.current.recordTrackPlay(
        {
          url: 'https://www.youtube.com/watch?v=jfKfPfyJRdk',
          title: 'Lofi Hip Hop Radio',
          artist: 'Lofi Girl',
          sourceType: 'youtube',
          externalId: 'jfKfPfyJRdk',
          addedBy: 'Minh',
        },
        { sessionKey: 'session-1', playedAt: 1700000001000 }
      );
      // Duplicate call with the SAME continuous play sessionKey should NOT double-increment
      result.current.recordTrackPlay(
        {
          url: 'https://youtu.be/jfKfPfyJRdk',
          title: 'Lofi Hip Hop Radio',
          artist: 'Lofi Girl',
          addedBy: 'Minh',
        },
        { sessionKey: 'session-1', playedAt: 1700000002000 }
      );
      // Second play session of canonical YouTube video increments playCount to 2
      result.current.recordTrackPlay(
        {
          url: 'https://youtu.be/jfKfPfyJRdk?si=share',
          title: 'Lofi Hip Hop Radio',
          artist: 'Lofi Girl',
          addedBy: 'Lan',
        },
        { sessionKey: 'session-2', playedAt: 1700000005000 }
      );

      const pl = result.current.createPlaylist('Nhạc Đêm Khuya', 'Minh');
      expect(pl).not.toBeNull();
      result.current.addTrackToPlaylist(pl!.id, 'youtube:jfKfPfyJRdk');
    });

    // Flush microtasks so IndexedDB write completes
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(window.localStorage.getItem(LIBRARY_STORAGE_KEY)).toBeTruthy();
    expect(
      mockIdb._databases.get(LIBRARY_DB_NAME)?.get(LIBRARY_DB_STORE)?.get(LIBRARY_STORAGE_KEY)
    ).toBeTruthy();

    unmount();

    // 1. Remount with localStorage intact -> loads synchronously on first render
    const remount1 = renderHook(() => useMusicLibrary());
    expect(remount1.result.current.savedTracks).toHaveLength(1);
    expect(remount1.result.current.savedTracks[0].playCount).toBe(2);
    expect(remount1.result.current.playlists).toHaveLength(1);
    expect(remount1.result.current.playlists[0].name).toBe('Nhạc Đêm Khuya');
    remount1.unmount();

    // 2. Wipe localStorage completely to simulate iOS/WebKit storage eviction -> recovers from IndexedDB!
    window.localStorage.removeItem(LIBRARY_STORAGE_KEY);
    const remount2 = renderHook(() => useMusicLibrary());
    await waitFor(() => {
      expect(remount2.result.current.isHydrated).toBe(true);
      expect(remount2.result.current.savedTracks).toHaveLength(1);
    });
    expect(remount2.result.current.savedTracks[0].playCount).toBe(2);
    expect(remount2.result.current.playlists[0].name).toBe('Nhạc Đêm Khuya');
    expect(remount2.result.current.recentHistory[0].addedBy).toBe('Lan');
    remount2.unmount();
  });

  it('orders Top Most-Played tracks by playCount descending then lastPlayedAt, and supports Sequential, Shuffle (no immediate repeat), and Loop (off/all/one)', async () => {
    const { result, unmount } = renderHook(() => useMusicLibrary());
    await waitFor(() => expect(result.current.isHydrated).toBe(true));

    const songA = {
      url: '/demo-tracks/dem-mua-sai-gon.wav',
      title: 'Đêm Mưa Sài Gòn',
      artist: 'Studio',
      addedBy: 'Minh',
    };
    const songB = {
      url: '/demo-tracks/lofi-chieu-cuoi-tuan.wav',
      title: 'Lofi Chiều Cuối Tuần',
      artist: 'Studio',
      addedBy: 'Lan',
    };
    const songC = {
      url: '/demo-tracks/song-bien-hoang-hon.wav',
      title: 'Sóng Biển Hoàng Hôn',
      artist: 'Studio',
      addedBy: 'Hùng',
    };

    act(() => {
      // songB: 3 plays
      result.current.recordTrackPlay(songB, { playedAt: 1000 });
      result.current.recordTrackPlay(songB, { playedAt: 2000 });
      result.current.recordTrackPlay(songB, { playedAt: 3000 });

      // songC: 2 plays (more recent at 5000)
      result.current.recordTrackPlay(songC, { playedAt: 2500 });
      result.current.recordTrackPlay(songC, { playedAt: 5000 });

      // songA: 2 plays (older at 4000)
      result.current.recordTrackPlay(songA, { playedAt: 1500 });
      result.current.recordTrackPlay(songA, { playedAt: 4000 });
    });

    const top = result.current.getTopPlayedTracks(10);
    expect(top.map((t) => [t.title, t.playCount])).toEqual([
      ['Lofi Chiều Cuối Tuần', 3],
      ['Sóng Biển Hoàng Hôn', 2],
      ['Đêm Mưa Sài Gòn', 2],
    ]);

    const playlist = [songA, songB, songC];

    // Sequential + loop off: A -> B -> C -> null
    expect(
      getNextPlaylistTrack(playlist, songA.url, { shuffle: false, loopMode: 'off' })?.url
    ).toBe(songB.url);
    expect(
      getNextPlaylistTrack(playlist, songC.url, { shuffle: false, loopMode: 'off' })
    ).toBeNull();

    // Sequential + loop all: C -> A
    expect(
      getNextPlaylistTrack(playlist, songC.url, { shuffle: false, loopMode: 'all' })?.url
    ).toBe(songA.url);

    // Loop one: always repeats current track
    expect(
      getNextPlaylistTrack(playlist, songB.url, { shuffle: false, loopMode: 'one' })?.url
    ).toBe(songB.url);
    expect(
      getNextPlaylistTrack(playlist, songB.url, { shuffle: true, loopMode: 'one' })?.url
    ).toBe(songB.url);

    // Shuffle with length > 1 NEVER immediately repeats currentUrl
    for (let i = 0; i < 40; i++) {
      const nextFromB = getNextPlaylistTrack(playlist, songB.url, {
        shuffle: true,
        loopMode: 'all',
      });
      expect(nextFromB).not.toBeNull();
      expect(nextFromB!.url).not.toBe(songB.url);
    }

    unmount();
  });

  it('renders Vietnamese LibraryPanel tabs, "Đã nghe X lần" badges, "Chọn bởi: <Tên>", Playlist Shuffle/Loop/Play-All, and Batch Link Importer', async () => {
    const onPlayTrack = vi.fn<(track: SavedLibraryTrack) => void>();
    const onQueueTrack = vi.fn<(track: SavedLibraryTrack) => void>();
    const onPlayPlaylist = vi.fn<
      (tracks: SavedLibraryTrack[], pl: SavedPlaylist, mode: { shuffle: boolean; loopMode: string }) => void
    >();

    const mockBatchFetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          ok: true,
          playlistTitle: 'Tuyển Tập Acoustic Đêm',
          tracks: [
            {
              url: 'https://www.youtube.com/watch?v=ytBatch0001',
              title: 'Tháng Tư Là Lời Nói Dối',
              artist: 'Hà Anh Tuấn',
              sourceType: 'youtube',
              externalId: 'ytBatch0001',
              durationSec: 310,
            },
            {
              url: 'https://www.youtube.com/watch?v=ytBatch0002',
              title: 'Xuân Thì (Live Studio)',
              artist: 'Hà Anh Tuấn',
              sourceType: 'youtube',
              externalId: 'ytBatch0002',
              durationSec: 295,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as unknown as typeof fetch;

    // Seed initial played history before mounting panel
    const seedHook = renderHook(() => useMusicLibrary());
    act(() => {
      seedHook.result.current.recordTrackPlay({
        url: '/demo-tracks/dem-mua-sai-gon.wav',
        title: 'Đêm Mưa Sài Gòn',
        artist: 'NgheNhacChung Studio',
        addedBy: 'Minh',
      });
      seedHook.result.current.recordTrackPlay({
        url: '/demo-tracks/dem-mua-sai-gon.wav',
        title: 'Đêm Mưa Sài Gòn',
        artist: 'NgheNhacChung Studio',
        addedBy: 'Minh',
      });
    });
    seedHook.unmount();

    render(
      <LibraryPanel
        currentUserName="Lan"
        onPlayTrack={onPlayTrack}
        onQueueTrack={onQueueTrack}
        onPlayPlaylist={onPlayPlaylist}
        fetchFn={mockBatchFetch}
      />
    );

    expect(screen.getByTestId('library-panel')).toBeInTheDocument();

    // Tab 1: Thư viện đã lưu
    expect(screen.getByTestId('play-count-badge')).toHaveTextContent('Đã nghe 2 lần');
    expect(screen.getByText('Chọn bởi: Minh')).toBeInTheDocument();

    fireEvent.click(screen.getByText('▶ Phát ngay'));
    expect(onPlayTrack).toHaveBeenCalledTimes(1);
    expect(onPlayTrack.mock.calls[0][0].title).toBe('Đêm Mưa Sài Gòn');

    fireEvent.click(screen.getByText('+ Hàng chờ'));
    expect(onQueueTrack).toHaveBeenCalledTimes(1);

    // Switch to Tab 2: Danh sách phát (Playlist)
    fireEvent.click(screen.getByTestId('lib-tab-playlists'));

    // Create a custom playlist
    fireEvent.change(screen.getByTestId('create-playlist-input'), {
      target: { value: 'Playlist Cuối Tuần' },
    });
    fireEvent.click(screen.getByTestId('create-playlist-btn'));
    expect(screen.getByText('Playlist Cuối Tuần')).toBeInTheDocument();

    // Toggle Shuffle & Loop (off <-> all); repeating one song is the player's own button
    const shuffleBtn = screen.getByTestId('playlist-shuffle-btn');
    expect(shuffleBtn).toHaveTextContent('Tuần tự');
    fireEvent.click(shuffleBtn);
    expect(shuffleBtn).toHaveTextContent('Trộn bài');

    const loopBtn = screen.getByTestId('playlist-loop-btn');
    expect(loopBtn).toHaveTextContent('Lặp: Tắt');
    fireEvent.click(loopBtn);
    expect(loopBtn).toHaveTextContent('Lặp danh sách');
    fireEvent.click(loopBtn);
    expect(loopBtn).toHaveTextContent('Lặp: Tắt');
    fireEvent.click(loopBtn);

    // Batch import YouTube Playlist into active playlist
    fireEvent.change(screen.getByTestId('batch-links-input'), {
      target: { value: 'https://www.youtube.com/playlist?list=PL_ACOUSTIC_NIGHT' },
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('batch-import-btn'));
    });

    await waitFor(() => {
      expect(screen.getByText('Tháng Tư Là Lời Nói Dối')).toBeInTheDocument();
      expect(screen.getByText('Xuân Thì (Live Studio)')).toBeInTheDocument();
    });

    // Play All Playlist with Shuffle + Loop active
    fireEvent.click(screen.getByTestId('play-all-playlist-btn'));
    expect(onPlayPlaylist).toHaveBeenCalledTimes(1);
    const [playedTracks, playedPl, playedMode] = onPlayPlaylist.mock.calls[0];
    expect(playedTracks).toHaveLength(2);
    expect(playedPl.name).toBe('Playlist Cuối Tuần');
    expect(playedMode).toEqual({ shuffle: true, loopMode: 'all' });

    // Switch to Tab 3: Top nghe nhiều & Lịch sử
    fireEvent.click(screen.getByTestId('lib-tab-stats'));
    expect(screen.getByTestId('top-track-item')).toHaveTextContent('#1');
    expect(screen.getByTestId('top-track-item')).toHaveTextContent('Đã nghe 2 lần');
    expect(screen.getAllByTestId('history-track-item')[0]).toHaveTextContent('Chọn bởi: Minh');
  });

  it('supports JSON Export/Import round-trip with schema validation and P2P/Room sync payload merging', async () => {
    let exportedJson = '';

    // 1. Populate library & export JSON via UI button
    const firstHook = renderHook(() => useMusicLibrary());
    act(() => {
      firstHook.result.current.recordTrackPlay({
        url: 'https://soundcloud.com/indie-viet/chieu-hoang-hon',
        title: 'Chiều Hoàng Hôn',
        artist: 'Indie Việt',
        sourceType: 'soundcloud',
        addedBy: 'Minh',
      });
      firstHook.result.current.recordTrackPlay({
        url: 'https://soundcloud.com/indie-viet/chieu-hoang-hon',
        title: 'Chiều Hoàng Hôn',
        artist: 'Indie Việt',
        sourceType: 'soundcloud',
        addedBy: 'Minh',
      });
      const pl = firstHook.result.current.createPlaylist('Indie Chọn Lọc', 'Minh');
      firstHook.result.current.addTrackToPlaylist(pl!.id, {
        url: 'https://soundcloud.com/indie-viet/chieu-hoang-hon',
        title: 'Chiều Hoàng Hôn',
      });
    });

    const p2pPayload = firstHook.result.current.createRoomSyncPayload('Minh');
    expect(p2pPayload.playlists).toHaveLength(1);
    expect(p2pPayload.tracks[0].playCount).toBe(2);
    firstHook.unmount();

    const { unmount: unmountUi1 } = render(
      <LibraryPanel
        defaultTab="stats"
        onExportJson={(json) => {
          exportedJson = json;
        }}
      />
    );

    fireEvent.click(screen.getByTestId('export-library-btn'));
    expect(exportedJson).toContain('nghenhacchung.library.v1');
    expect(exportedJson).toContain('Indie Chọn Lọc');
    unmountUi1();

    // 2. Wipe storage completely, mount fresh panel, and import the JSON backup via import-library-input
    window.localStorage.clear();
    mockIdb._databases.clear();

    render(<LibraryPanel defaultTab="stats" />);
    expect(screen.queryByTestId('top-track-item')).not.toBeInTheDocument();

    const fileInput = screen.getByTestId('import-library-input');
    const backupFile = new File([exportedJson], 'backup.json', {
      type: 'application/json',
    });

    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [backupFile] } });
    });

    await waitFor(() => {
      expect(screen.getByTestId('top-track-item')).toHaveTextContent('Chiều Hoàng Hôn');
      expect(screen.getByTestId('top-track-item')).toHaveTextContent('Đã nghe 2 lần');
    });

    // Verify playlist also restored on Tab 2
    fireEvent.click(screen.getByTestId('lib-tab-playlists'));
    expect(screen.getByText('Indie Chọn Lọc')).toBeInTheDocument();

    // 3. Verify Room/P2P Sync payload merge and XSS URL rejection on fresh peer hook
    window.localStorage.clear();
    mockIdb._databases.clear();
    const peerHook = renderHook(() => useMusicLibrary());
    await waitFor(() => expect(peerHook.result.current.isHydrated).toBe(true));
    act(() => {
      const syncRes = peerHook.result.current.mergeRoomSyncPayload(p2pPayload);
      expect(syncRes.ok).toBe(true);
      expect(syncRes.mergedPlaylists).toBe(1);
    });
    expect(peerHook.result.current.playlists[0].name).toBe('Indie Chọn Lọc');
    expect(peerHook.result.current.getTopPlayedTracks()[0].playCount).toBe(2);

    // Malicious javascript: URLs inside JSON are stripped safely
    act(() => {
      const badImport = peerHook.result.current.importLibraryJson(
        JSON.stringify({
          savedTracks: {
            xss: {
              trackKey: 'xss',
              title: 'XSS',
              url: 'javascript:alert(1)',
              playCount: 99,
            },
          },
          playlists: [],
        })
      );
      expect(badImport.ok).toBe(true);
      expect(badImport.importedTracks).toBe(0);
    });
  });

  it.each(['vi', 'en'] as const)('keeps sync and save inline in %s', (lang) => {
    resetLangForTests(lang);
    try {
      const { result } = renderHook(() => useMusicLibrary());
      const track = { url: '/demo-tracks/dem-mua-sai-gon.wav', title: 'Demo', addedBy: 'Minh' };
      const panel = (cloudSync: 'off' | 'syncing' | 'synced' | 'error') => (
        <LibraryPanel library={{ ...result.current, cloudSync }} currentTrack={track} />
      );
      const { rerender } = render(panel('off'));
      const header = screen.getByTestId('library-panel-header');
      expect(header).toHaveClass('flex-nowrap');
      expect(header).not.toHaveClass('flex-wrap');
      expect(header).not.toHaveTextContent('bài đã lưu •');
      expect(header).toContainElement(screen.getByTestId('library-panel-title'));
      expect(header).toContainElement(screen.getByTestId('save-current-track-btn'));
      expect(screen.queryByTestId('library-cloud-status')).toBeNull();
      for (const [state, viLabel, enLabel] of [
        ['syncing', 'Đang đồng bộ…', 'Syncing…'],
        ['synced', 'Đã đồng bộ Google', 'Google synced'],
        ['error', 'Lỗi đồng bộ', 'Sync error'],
      ] as const) {
        rerender(panel(state));
        const status = screen.getByTestId('library-cloud-status');
        expect(header).toContainElement(status);
        expect(status).toHaveAttribute('data-status', state);
        expect(status).toHaveTextContent(lang === 'en' ? enLabel : viLabel);
        expect(status).toHaveAttribute('aria-label');
      }
    } finally {
      resetLangForTests();
    }
  });

  it('T-23: renders 1-row 3-column segmented tabs, single-row high-contrast saved-track actions, and cloud sync error code badge', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    cloudMocks.readCloudLibraryImpl = () =>
      Promise.reject(
        Object.assign(new Error('Missing or insufficient permissions.'), {
          code: 'firestore/permission-denied',
        })
      );
    resetAccountForTests({
      configured: true,
      ready: true,
      user: {
        uid: 'u-cloud-err-1',
        displayName: 'Minh',
        email: 'minh@example.com',
        photoURL: null,
      },
    });

    // Seed a saved track before rendering LibraryPanel
    const seed = renderHook(() => useMusicLibrary());
    act(() => {
      seed.result.current.saveTrack({
        url: '/demo-tracks/dem-mua-sai-gon.wav',
        title: 'Đêm Mưa Sài Gòn',
        artist: 'Acoustic Studio',
        addedBy: 'Minh',
      });
    });
    seed.unmount();

    const onPlayTrack = vi.fn();
    const onQueueTrack = vi.fn();

    render(
      <LibraryPanel
        currentUserName="Minh"
        onPlayTrack={onPlayTrack}
        onQueueTrack={onQueueTrack}
      />
    );

    // 1. Segmented 1-row 3-column tab bar (never grid-cols-1)
    const tablist = screen.getByRole('tablist', { name: 'Chế độ xem thư viện' });
    expect(tablist.className).toContain('grid');
    expect(tablist.className).toContain('grid-cols-3');
    expect(tablist.className).not.toContain('grid-cols-1');

    const tabSaved = screen.getByTestId('lib-tab-saved');
    const tabPlaylists = screen.getByTestId('lib-tab-playlists');
    const tabStats = screen.getByTestId('lib-tab-stats');

    expect(tabSaved).toHaveAttribute('role', 'tab');
    expect(tabSaved).toHaveAttribute('aria-selected', 'true');
    expect(tabSaved).toHaveAttribute('title', 'Thư viện đã lưu');
    expect(tabSaved).toHaveTextContent('1');

    expect(tabPlaylists).toHaveAttribute('role', 'tab');
    expect(tabPlaylists).toHaveAttribute('aria-selected', 'false');
    expect(tabPlaylists).toHaveAttribute('title', 'Danh sách phát (Playlist)');
    expect(tabPlaylists).toHaveTextContent('0');

    expect(tabStats).toHaveAttribute('role', 'tab');
    expect(tabStats).toHaveAttribute('aria-selected', 'false');
    expect(tabStats).toHaveAttribute('title', 'Top nghe nhiều & Lịch sử');

    // 2. Saved track card action row uses single-row flex-nowrap (never flex-wrap) and high-contrast primary button
    const row = screen.getByTestId('saved-track-row');
    const actionsRow = within(row).getByTestId('saved-track-actions');
    expect(actionsRow.className).toContain('flex-nowrap');
    expect(actionsRow.className).not.toContain('flex-wrap');

    const playBtn = within(row).getByTestId('saved-track-play-btn');
    const queueBtn = within(row).getByTestId('saved-track-queue-btn');
    const playlistBtn = within(row).getByTestId('saved-track-playlist-btn');
    const deleteBtn = within(row).getByTestId('saved-track-delete-btn');

    expect(playBtn).toHaveTextContent('▶ Phát ngay');
    expect(playBtn.className).toContain('bg-indigo-600');
    expect(playBtn.className).toContain('text-white');
    expect(playBtn.className).toContain('font-semibold');
    expect(playBtn.className).toContain('hover:bg-indigo-500');
    expect(playBtn.className).toContain('whitespace-nowrap');

    expect(queueBtn).toHaveTextContent('+ Hàng chờ');
    expect(playlistBtn).toHaveTextContent('+ Vào Playlist');
    expect(deleteBtn).toHaveAttribute('aria-label', 'Xoá Đêm Mưa Sài Gòn khỏi thư viện');

    // 3. Owner's library-cloud-error-code renders when cloudSync === 'error' and an error code was recorded
    await waitFor(() => {
      expect(screen.getByTestId('library-cloud-status')).toHaveAttribute('data-status', 'error');
      expect(screen.getByTestId('library-cloud-error-code')).toHaveTextContent('(permission-denied)');
    });
    expect(screen.getByTestId('library-panel-header')).toContainElement(
      screen.getByTestId('library-cloud-error-code')
    );
    expect(getLastCloudSyncError()).toBe('permission-denied');

    warnSpy.mockRestore();
  });
});

describe('SoundCloud batch import failures', () => {
  it.each([400, 403, 404, 409, 422])('preserves server validation messages for HTTP %i', async (status) => {
    const { importBatchLinksClient } = await import('../../../src/client/features/library/batchLinkImporter.js');
    const result = await importBatchLinksClient('https://soundcloud.com/forss/sets/soulhack', {
      fetchFn: vi.fn(async () => Response.json({ error: 'SoundCloud unavailable' }, { status })),
    });
    expect(result).toEqual({ ok: false, tracks: [], error: 'SoundCloud unavailable' });
  });

  it('rejects personalized links while offline and keeps public set fallback', async () => {
    const { importBatchLinksClient } = await import('../../../src/client/features/library/batchLinkImporter.js');
    const fetchFn = vi.fn(async () => { throw new TypeError('Offline'); });
    const invalid = await importBatchLinksClient('https://soundcloud.com/discover/sets/personalized-tracks::123', { fetchFn });
    expect(invalid).toMatchObject({ ok: false, tracks: [] });
    expect(invalid.error).toContain('danh sách cá nhân hoá');
    await expect(importBatchLinksClient('https://soundcloud.com/forss/sets/soulhack', { fetchFn }))
      .resolves.toMatchObject({ ok: true, tracks: [{ title: 'Soulhack (Set)' }] });
  });
});

describe('Duplicate playlists', () => {
  const songs = [1, 2, 3].map((n) => ({
    url: `https://soundcloud.com/forss/song-${n}`, title: `Song ${n}`, sourceType: 'soundcloud' as const,
  }));
  const playlist = (id: string, name: string, trackKeys: string[], createdAt: number): SavedPlaylist =>
    ({ id, name, trackKeys, createdAt, updatedAt: createdAt, createdBy: 'Hưng' });

  it('importing the same set twice refreshes one playlist; another set with the same name stays apart', () => {
    window.localStorage.clear();
    const { result } = renderHook(() => useMusicLibrary());
    act(() => { result.current.importPlaylist('Soulhack', songs.slice(0, 2), 'Hưng'); });
    act(() => { result.current.importPlaylist('soulhack ', songs, 'Hưng'); });
    expect(result.current.playlists).toHaveLength(1);
    expect(result.current.playlists[0].trackKeys).toHaveLength(3);
    act(() => {
      result.current.importPlaylist('Soulhack', [{ ...songs[0], url: 'https://soundcloud.com/other/tune' }], 'Hưng');
    });
    expect(result.current.playlists).toHaveLength(2);
  });

  it('folds copies saved by older versions into the oldest one without losing a track', async () => {
    const { dedupePlaylists } = await import('../../../src/client/features/library/libraryStorage.js');
    const mix = 'Personalized tracks::th nh h ng 837478390:2417701245 (Set)';
    const lists = [
      playlist('fav', 'Yêu thích', ['a', 'b'], 1),
      playlist('new', mix, ['x', 'z'], 9),
      playlist('old', mix, ['x', 'y'], 5),
      playlist('fav2', 'Yêu thích', ['b'], 3),
      playlist('fav3', 'Yêu thích', ['c'], 4),
    ];
    const once = dedupePlaylists(lists);
    expect(once.map((pl) => [pl.id, pl.trackKeys])).toEqual([
      ['fav', ['a', 'b']], ['old', ['x', 'y', 'z']], ['fav3', ['c']],
    ]);
    const reversed = dedupePlaylists([...lists].reverse());
    expect(reversed.map((pl) => pl.id).sort()).toEqual(once.map((pl) => pl.id).sort());
  });
});
