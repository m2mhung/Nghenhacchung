import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  Bookmark,
  Download,
  FolderPlus,
  History,
  Library,
  ListMusic,
  Loader2,
  Music2,
  Play,
  Plus,
  Repeat,
  Repeat1,
  Shuffle,
  Trash2,
  Trophy,
  Cloud,
  CloudOff,
  Upload,
} from 'lucide-react';
import type { TrackSourceType } from '../../../shared/types.js';
import { importBatchLinksClient } from './batchLinkImporter.js';
import {
  computeTopPlayedTracks,
  formatAddedByBadge,
  formatPlayCountBadge,
  getCanonicalTrackKey,
} from './libraryStorage.js';
import type {
  LibraryPlaybackMode,
  LibraryTrackInput,
  LoopMode,
  SavedLibraryTrack,
  SavedPlaylist,
} from './types.js';
import { useMusicLibrary, type UseMusicLibraryResult } from './useMusicLibrary.js';

import { t } from '../../i18n/index.js';
import { AccountButton } from '../account/AccountButton.js';
import { getLastCloudSyncError } from '../account/useCloudLibrarySync.js';
export type LibraryTabId = 'saved' | 'playlists' | 'stats';

export interface LibraryPanelProps {
  library?: UseMusicLibraryResult;
  currentUserName?: string;
  currentTrack?: LibraryTrackInput | null;
  canControlPlayback?: boolean;
  defaultTab?: LibraryTabId;
  onPlayTrack?: (track: SavedLibraryTrack) => void;
  onQueueTrack?: (track: SavedLibraryTrack) => void;
  onPlayPlaylist?: (
    tracks: SavedLibraryTrack[],
    playlist: SavedPlaylist,
    mode: LibraryPlaybackMode
  ) => void;
  onExportJson?: (json: string) => void;
  fetchFn?: typeof fetch;
}

interface PanelNotice {
  kind: 'info' | 'error';
  text: string;
}

function getSourceLabelVi(sourceType: TrackSourceType): string {
  switch (sourceType) {
    case 'youtube':
      return 'YouTube';
    case 'soundcloud':
      return 'SoundCloud';
    case 'upload':
      return 'Tải lên';
    case 'tab-stream':
      return 'Tab trực tiếp';
    case 'audio':
    default:
      return 'Audio';
  }
}

function formatDurationShort(durationSec?: number): string | null {
  if (!durationSec || !Number.isFinite(durationSec) || durationSec <= 0) return null;
  const total = Math.round(durationSec);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function getLoopModeLabelVi(loopMode: LoopMode): string {
  switch (loopMode) {
    case 'all':
      return 'Lặp danh sách';
    case 'one':
      return 'Lặp 1 bài';
    case 'off':
    default:
      return 'Lặp: Tắt';
  }
}

async function readUploadedJsonFile(file: File): Promise<string> {
  if (typeof file.text === 'function') {
    return file.text();
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('Không thể đọc tệp sao lưu JSON.'));
    reader.readAsText(file);
  });
}

function buildOrderedPlaylistTracks(
  tracks: SavedLibraryTrack[],
  mode: LibraryPlaybackMode,
  pickFirst: (
    items: readonly SavedLibraryTrack[],
    currentUrl: string | null,
    m: LibraryPlaybackMode
  ) => SavedLibraryTrack | null
): SavedLibraryTrack[] {
  if (!mode.shuffle || tracks.length <= 1) {
    return [...tracks];
  }
  const first = pickFirst(tracks, null, mode) ?? tracks[0];
  const rest = tracks.filter((t) => t.trackKey !== first.trackKey);
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = rest[i];
    rest[i] = rest[j];
    rest[j] = tmp;
  }
  return [first, ...rest];
}

interface LibraryPanelViewProps extends Omit<LibraryPanelProps, 'library'> {
  library: UseMusicLibraryResult;
}

function LibraryPanelView({
  library,
  currentUserName = 'Bạn',
  currentTrack = null,
  canControlPlayback = true,
  defaultTab = 'saved',
  onPlayTrack,
  onQueueTrack,
  onPlayPlaylist,
  onExportJson,
  fetchFn,
}: LibraryPanelViewProps): React.ReactElement {
  const [activeTab, setActiveTab] = useState<LibraryTabId>(defaultTab);
  const [selectedPlaylistId, setSelectedPlaylistId] = useState<string | null>(
    () => library.playlists[0]?.id ?? null
  );
  const [newPlaylistName, setNewPlaylistName] = useState<string>('');
  const [batchLinksInput, setBatchLinksInput] = useState<string>('');
  const [isImportingBatch, setIsImportingBatch] = useState<boolean>(false);
  const [openAddMenuTrackKey, setOpenAddMenuTrackKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<PanelNotice | null>(null);

  const showNotice = useCallback((kind: 'info' | 'error', text: string) => {
    setNotice({ kind, text });
  }, []);

  // Keep selectedPlaylistId valid when playlists are created or deleted
  useEffect(() => {
    if (library.playlists.length === 0) {
      if (selectedPlaylistId !== null) {
        setSelectedPlaylistId(null);
      }
      return;
    }
    const exists = library.playlists.some((pl) => pl.id === selectedPlaylistId);
    if (!exists) {
      setSelectedPlaylistId(library.playlists[0].id);
    }
  }, [library.playlists, selectedPlaylistId]);

  const activePlaylist = useMemo(() => {
    if (!selectedPlaylistId) return library.playlists[0] ?? null;
    return (
      library.playlists.find((pl) => pl.id === selectedPlaylistId) ??
      library.playlists[0] ??
      null
    );
  }, [library.playlists, selectedPlaylistId]);

  const activePlaylistTracks = useMemo(() => {
    if (!activePlaylist) return [];
    const items: SavedLibraryTrack[] = [];
    for (const key of activePlaylist.trackKeys) {
      const found = library.savedTracksByKey[key];
      if (found) items.push(found);
    }
    return items;
  }, [activePlaylist, library.savedTracksByKey]);

  const topPlayedTracks = useMemo(
    () => computeTopPlayedTracks(library.savedTracksByKey, 10),
    [library.savedTracksByKey]
  );

  const isCurrentTrackSaved = useMemo(() => {
    if (!currentTrack || currentTrack.sourceType === 'tab-stream') return false;
    const key = getCanonicalTrackKey(currentTrack);
    return Boolean(library.savedTracksByKey[key]);
  }, [currentTrack, library.savedTracksByKey]);

  const handleSaveCurrentTrack = useCallback(() => {
    if (!currentTrack) return;
    const saved = library.saveTrack({
      ...currentTrack,
      addedBy: currentTrack.addedBy ?? currentUserName,
    });
    if (saved) {
      showNotice('info', `Đã lưu "${saved.title}" vào thư viện nhạc.`);
    }
  }, [currentTrack, currentUserName, library, showNotice]);

  const handleCreatePlaylist = useCallback(
    (e?: React.FormEvent) => {
      e?.preventDefault();
      const trimmed = newPlaylistName.trim();
      if (!trimmed) {
        showNotice('error', 'Vui lòng nhập tên Playlist mới.');
        return;
      }
      const created = library.createPlaylist(trimmed, currentUserName);
      if (created) {
        setNewPlaylistName('');
        setSelectedPlaylistId(created.id);
        showNotice('info', `Đã tạo playlist "${created.name}".`);
      }
    },
    [currentUserName, library, newPlaylistName, showNotice]
  );

  const handleAddTrackToTargetPlaylist = useCallback(
    (playlist: SavedPlaylist, track: SavedLibraryTrack) => {
      const ok = library.addTrackToPlaylist(playlist.id, track);
      setOpenAddMenuTrackKey(null);
      if (ok) {
        showNotice('info', `Đã thêm "${track.title}" vào playlist "${playlist.name}".`);
      }
    },
    [library, showNotice]
  );

  const handleQuickAddToPlaylistClick = useCallback(
    (track: SavedLibraryTrack) => {
      if (library.playlists.length === 0) {
        const autoPl = library.createPlaylist('Yêu thích', currentUserName);
        if (autoPl) {
          library.addTrackToPlaylist(autoPl.id, track);
          setSelectedPlaylistId(autoPl.id);
          showNotice('info', `Đã tạo playlist "${autoPl.name}" và thêm "${track.title}".`);
        }
        return;
      }
      if (library.playlists.length === 1) {
        handleAddTrackToTargetPlaylist(library.playlists[0], track);
        return;
      }
      setOpenAddMenuTrackKey((prev) => (prev === track.trackKey ? null : track.trackKey));
    },
    [currentUserName, handleAddTrackToTargetPlaylist, library, showNotice]
  );

  const handleBatchImport = useCallback(
    async (e?: React.FormEvent) => {
      e?.preventDefault();
      const trimmed = batchLinksInput.trim();
      if (!trimmed) {
        showNotice(
          'error',
          'Hãy dán link YouTube Playlist (?list=...), SoundCloud Set hoặc danh sách nhiều link nhạc.'
        );
        return;
      }

      setIsImportingBatch(true);
      setNotice(null);
      try {
        const res = await importBatchLinksClient(trimmed, { fetchFn });
        if (!res.ok || res.tracks.length === 0) {
          showNotice('error', res.error ?? 'Không thể nhập danh sách đường dẫn nhạc.');
          return;
        }

        const tracksWithAddedBy = res.tracks.map((t) => ({
          ...t,
          addedBy: currentUserName,
        }));

        let targetPl: SavedPlaylist | null = activePlaylist;
        if (!targetPl) {
          const fallbackTitle = res.playlistTitle || 'Playlist mới nhập';
          targetPl = library.createPlaylist(fallbackTitle, currentUserName);
          if (targetPl) {
            setSelectedPlaylistId(targetPl.id);
          }
        }

        if (targetPl) {
          library.addTracksToPlaylist(targetPl.id, tracksWithAddedBy, currentUserName);
          setBatchLinksInput('');
          showNotice(
            'info',
            `Đã nhập ${res.tracks.length} bài vào thư viện & playlist "${targetPl.name}".`
          );
        } else {
          library.saveTracksBatch(tracksWithAddedBy, currentUserName);
          setBatchLinksInput('');
          showNotice('info', `Đã nhập ${res.tracks.length} bài vào thư viện đã lưu.`);
        }
      } finally {
        setIsImportingBatch(false);
      }
    },
    [activePlaylist, batchLinksInput, currentUserName, fetchFn, library, showNotice]
  );

  const handlePlayAllPlaylist = useCallback(() => {
    if (!activePlaylist || activePlaylistTracks.length === 0) {
      showNotice('error', 'Playlist này hiện chưa có bài hát nào để phát.');
      return;
    }

    const ordered = buildOrderedPlaylistTracks(
      activePlaylistTracks,
      library.playbackMode,
      library.getNextPlaylistTrack
    );

    if (onPlayPlaylist) {
      onPlayPlaylist(ordered, activePlaylist, library.playbackMode);
    } else {
      const [first, ...rest] = ordered;
      if (first) onPlayTrack?.(first);
      for (const item of rest) {
        onQueueTrack?.(item);
      }
    }

    const modeDesc = library.playbackMode.shuffle ? 'Trộn bài' : 'Tuần tự';
    const loopDesc = getLoopModeLabelVi(library.playbackMode.loopMode);
    showNotice(
      'info',
      `Đang phát "${activePlaylist.name}" (${ordered.length} bài • ${modeDesc} • ${loopDesc}).`
    );
  }, [
    activePlaylist,
    activePlaylistTracks,
    library.getNextPlaylistTrack,
    library.playbackMode,
    onPlayPlaylist,
    onPlayTrack,
    onQueueTrack,
    showNotice,
  ]);

  const handleExportJson = useCallback(() => {
    const json = library.exportLibraryJson();
    onExportJson?.(json);

    try {
      const isJsdom =
        typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent ?? '');
      if (
        !isJsdom &&
        typeof URL !== 'undefined' &&
        typeof URL.createObjectURL === 'function'
      ) {
        const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
        const objectUrl = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = objectUrl;
        anchor.download = `nghenhacchung-library-${new Date().toISOString().slice(0, 10)}.json`;
        anchor.style.display = 'none';
        document.body.appendChild(anchor);
        anchor.click();
        document.body.removeChild(anchor);
        URL.revokeObjectURL(objectUrl);
      }
    } catch {
      // Ignore blob download errors in headless/jsdom test environments
    }

    showNotice('info', 'Đã xuất bản sao lưu JSON thư viện nhạc thành công.');
  }, [library, onExportJson, showNotice]);

  const handleImportJsonChange = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;

      try {
        const rawText = await readUploadedJsonFile(file);
        const summary = library.importLibraryJson(rawText);
        if (!summary.ok) {
          showNotice('error', summary.error ?? 'Không thể nhập tệp JSON này.');
        } else {
          showNotice(
            'info',
            `Đã khôi phục ${summary.importedTracks} bài hát & ${summary.importedPlaylists} playlist từ tệp JSON.`
          );
        }
      } catch {
        showNotice('error', 'Không thể đọc tệp JSON đã chọn.');
      } finally {
        e.target.value = '';
      }
    },
    [library, showNotice]
  );

  const lastCloudErr = library.cloudSync === 'error' && getLastCloudSyncError();
  const fullCloudStatusText = library.cloudSync === 'synced'
    ? t('Đã đồng bộ với tài khoản Google')
    : library.cloudSync === 'syncing'
      ? t('Đang đồng bộ…')
      : t('Chưa đồng bộ được, sẽ thử lại khi có thay đổi');

  const LoopIcon =
    library.playbackMode.loopMode === 'one' ? Repeat1 : Repeat;

  return (
    <section
      data-testid="library-panel"
      aria-label={t('Thư viện nhạc, Playlist và Thống kê lượt nghe')}
      className="min-w-0 rounded-2xl border border-slate-800/90 bg-gradient-to-br from-slate-950 via-slate-900/95 to-indigo-950/25 px-2.5 py-3.5 shadow-xl sm:p-5"
    >
      {/* Header + Quick Save Current Track */}
      <div data-testid="library-panel-header" className="flex flex-nowrap items-center justify-between gap-2 border-b border-slate-800/80 pb-2.5 sm:gap-2.5 sm:pb-[11px]">
        <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-indigo-500/30 bg-indigo-500/15 text-indigo-300">
            <Library className="h-3.5 w-3.5" />
          </div>
          <h3
            data-testid="library-panel-title"
            title={t('Thư viện cá nhân & Playlist')}
            className="min-w-0 truncate whitespace-nowrap text-xs font-bold tracking-tight text-white sm:text-sm"
          >
            {t('Thư viện cá nhân & Playlist')}
          </h3>
        </div>
        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          {library.cloudSync === 'off' ? (
            <div className="hidden shrink-0 sm:inline-flex"><AccountButton variant="chip" /></div>
          ) : (
            <span
              data-testid="library-cloud-status"
              data-status={library.cloudSync}
              title={
                library.cloudSync === 'error' && lastCloudErr
                  ? `${fullCloudStatusText} (${lastCloudErr})`
                  : fullCloudStatusText
              }
              aria-label={fullCloudStatusText}
              className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border px-2 py-1 text-[11px] font-medium leading-none sm:text-xs ${
                library.cloudSync === 'error'
                  ? 'border-rose-500/35 bg-rose-500/10 text-rose-300'
                  : library.cloudSync === 'synced'
                    ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300'
                    : 'border-slate-700/80 bg-slate-800/70 text-slate-300'
              }`}
            >
              {library.cloudSync === 'error' ? (
                <CloudOff className="h-3 w-3 shrink-0" />
              ) : (
                <Cloud className={`h-3 w-3 shrink-0 ${library.cloudSync === 'syncing' ? 'animate-pulse' : ''}`} />
              )}
              <span className="hidden sm:inline">
                {library.cloudSync === 'synced'
                  ? t('Đã đồng bộ Google')
                  : library.cloudSync === 'syncing'
                    ? t('Đang đồng bộ…')
                    : t('Lỗi đồng bộ')}
              </span>
              {library.cloudSync === 'error' && lastCloudErr && (
                <span
                  data-testid="library-cloud-error-code"
                  className="max-w-[15vw] truncate font-mono opacity-80 sm:max-w-[7.5rem] xl:max-w-[10rem]"
                >
                  ({lastCloudErr})
                </span>
              )}
            </span>
          )}
          {currentTrack && currentTrack.sourceType !== 'tab-stream' && (
            <button
              type="button"
              data-testid="save-current-track-btn"
              title={isCurrentTrackSaved ? t('Đã lưu bài đang phát') : t('Lưu bài đang phát')}
              aria-label={isCurrentTrackSaved ? t('Đã lưu bài đang phát') : t('Lưu bài đang phát')}
              onClick={handleSaveCurrentTrack}
              disabled={isCurrentTrackSaved}
              className={`inline-flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-lg border px-2 py-1 text-[11px] font-semibold leading-tight transition sm:gap-1.5 sm:px-2.5 sm:py-1.5 sm:text-xs ${
                isCurrentTrackSaved
                  ? 'cursor-default border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                  : 'border-amber-500/40 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
              }`}
            >
              <Bookmark className="h-3.5 w-3.5 shrink-0" />
              <span>{isCurrentTrackSaved ? t('Đã lưu bài đang phát') : t('Lưu bài đang phát')}</span>
            </button>
          )}
        </div>
      </div>

      {/* Tab Navigation — 1-row 3-column segmented control */}
      <div
        role="tablist"
        aria-label={t('Chế độ xem thư viện')}
        className="mt-2.5 sm:mt-3 grid grid-cols-3 gap-1 rounded-xl border border-slate-800/90 bg-slate-950/80 p-1"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'saved'}
          data-testid="lib-tab-saved"
          title={t('Thư viện đã lưu')}
          onClick={() => {
            setActiveTab('saved');
            setNotice(null);
          }}
          className={`flex min-w-0 cursor-pointer items-center justify-center gap-1 overflow-hidden rounded-lg border px-1 py-1.5 text-[10.5px] font-semibold tracking-tight transition sm:gap-2 sm:px-3 sm:py-2 sm:text-xs sm:tracking-normal ${
            activeTab === 'saved'
              ? 'border-indigo-500/60 bg-indigo-500/20 text-white shadow-sm'
              : 'border-transparent bg-transparent text-slate-400 hover:bg-slate-900/70 hover:text-slate-200'
          }`}
        >
          <Music2 className="hidden h-3.5 w-3.5 shrink-0 sm:inline-block" />
          <span className="min-w-0 truncate" title={t('Thư viện đã lưu')}>
            {t('Thư viện đã lưu')}
          </span>
          <span className="shrink-0 rounded-full bg-slate-800/90 px-1 py-0.5 text-[9.5px] leading-none text-slate-300 sm:px-1.5 sm:text-[10px]">
            {library.savedTracks.length}
          </span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'playlists'}
          data-testid="lib-tab-playlists"
          title={t('Danh sách phát (Playlist)')}
          onClick={() => {
            setActiveTab('playlists');
            setNotice(null);
          }}
          className={`flex min-w-0 cursor-pointer items-center justify-center gap-1 overflow-hidden rounded-lg border px-1 py-1.5 text-[10.5px] font-semibold tracking-tight transition sm:gap-2 sm:px-3 sm:py-2 sm:text-xs sm:tracking-normal ${
            activeTab === 'playlists'
              ? 'border-indigo-500/60 bg-indigo-500/20 text-white shadow-sm'
              : 'border-transparent bg-transparent text-slate-400 hover:bg-slate-900/70 hover:text-slate-200'
          }`}
        >
          <ListMusic className="hidden h-3.5 w-3.5 shrink-0 sm:inline-block" />
          <span className="min-w-0 truncate" title={t('Danh sách phát (Playlist)')}>
            {t('Danh sách phát')}
          </span>
          <span className="shrink-0 rounded-full bg-slate-800/90 px-1 py-0.5 text-[9.5px] leading-none text-slate-300 sm:px-1.5 sm:text-[10px]">
            {library.playlists.length}
          </span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'stats'}
          data-testid="lib-tab-stats"
          title={t('Top nghe nhiều & Lịch sử')}
          onClick={() => {
            setActiveTab('stats');
            setNotice(null);
          }}
          className={`flex min-w-0 cursor-pointer items-center justify-center gap-1 overflow-hidden rounded-lg border px-1 py-1.5 text-[10.5px] font-semibold tracking-tight transition sm:gap-2 sm:px-3 sm:py-2 sm:text-xs sm:tracking-normal ${
            activeTab === 'stats'
              ? 'border-indigo-500/60 bg-indigo-500/20 text-white shadow-sm'
              : 'border-transparent bg-transparent text-slate-400 hover:bg-slate-900/70 hover:text-slate-200'
          }`}
        >
          <BarChart3 className="hidden h-3.5 w-3.5 shrink-0 sm:inline-block" />
          <span className="min-w-0 truncate" title={t('Top nghe nhiều & Lịch sử')}>
            {t('Top nghe nhiều & Lịch sử')}
          </span>
        </button>
      </div>

      {/* Status Notice Banner */}
      {notice && (
        <div
          role="status"
          data-testid="library-notice"
          className={`mt-3 rounded-xl border px-3.5 py-2 text-xs font-medium ${
            notice.kind === 'error'
              ? 'border-rose-500/40 bg-rose-500/15 text-rose-200'
              : 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
          }`}
        >
          {t(notice.text)}
        </div>
      )}

      {/* TAB 1: THƯ VIỆN ĐÃ LƯU */}
      {activeTab === 'saved' && (
        <div className="mt-4 space-y-2.5" data-testid="saved-tracks-view">
          {library.savedTracks.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-800 bg-slate-900/40 px-4 py-8 text-center">
              <Music2 className="mx-auto h-7 w-7 text-slate-600" />
              <p className="mt-2 text-sm font-medium text-slate-300">{t('Thư viện của bạn chưa có bài hát nào')}</p>
              <p className="mt-1 text-xs text-slate-500">{t('Mọi bài nhạc đã phát trong phòng sẽ tự động lưu lại kèm số lần nghe để mở lại bất cứ lúc nào.')}</p>
            </div>
          ) : (
            <ul className="max-h-80 space-y-2 overflow-y-auto sm:pr-1">
              {library.savedTracks.map((track) => {
                const dur = formatDurationShort(track.durationSec);
                const isMenuOpen = openAddMenuTrackKey === track.trackKey;

                return (
                  <li
                    key={track.trackKey}
                    data-testid="saved-track-row"
                    className="min-w-0 rounded-xl border border-slate-800/90 bg-slate-900/75 p-2.5 transition hover:border-slate-700 sm:p-3"
                  >
                    <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded-full border border-indigo-500/30 bg-indigo-500/15 px-2 py-0.5 text-[10px] font-semibold text-indigo-200">
                            {t(getSourceLabelVi(track.sourceType))}
                          </span>
                          <span
                            data-testid="play-count-badge"
                            className="rounded-full border border-amber-500/35 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-200"
                          >
                            {formatPlayCountBadge(track.playCount)}
                          </span>
                          <span className="rounded-full border border-slate-700/80 bg-slate-800/80 px-2 py-0.5 text-[10px] text-slate-300">
                            {formatAddedByBadge(track.addedBy)}
                          </span>
                          {dur && (
                            <span className="text-[10px] text-slate-400">{dur}</span>
                          )}
                        </div>

                        <p
                          className="mt-1.5 truncate text-sm font-semibold text-white"
                          title={track.title}
                        >
                          {track.title}
                        </p>
                        {track.artist && (
                          <p className="truncate text-xs text-slate-400">{track.artist}</p>
                        )}
                      </div>

                      <div
                        data-testid="saved-track-actions"
                        className="flex min-w-0 shrink-0 flex-nowrap items-center gap-1 sm:gap-1.5"
                      >
                        <button
                          type="button"
                          data-testid="saved-track-play-btn"
                          disabled={!canControlPlayback}
                          onClick={() => onPlayTrack?.(track)}
                          className="inline-flex grow cursor-pointer items-center justify-center gap-1 whitespace-nowrap rounded-lg bg-indigo-600 px-1.5 py-1.5 text-[10.5px] font-semibold tracking-tight text-white transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50 min-[420px]:px-2 min-[420px]:text-[11px] min-[420px]:tracking-normal sm:grow-0 sm:px-2.5 sm:text-xs"
                        >{t('▶ Phát ngay')}</button>
                        <button
                          type="button"
                          data-testid="saved-track-queue-btn"
                          disabled={!canControlPlayback}
                          onClick={() => onQueueTrack?.(track)}
                          className="inline-flex grow cursor-pointer items-center justify-center gap-1 whitespace-nowrap rounded-lg border border-slate-700 bg-slate-800/90 px-1.5 py-1.5 text-[10.5px] font-medium tracking-tight text-slate-200 transition hover:border-indigo-500/50 hover:text-white disabled:cursor-not-allowed disabled:opacity-50 min-[420px]:px-2 min-[420px]:text-[11px] min-[420px]:tracking-normal sm:grow-0 sm:px-2.5 sm:text-xs"
                        >{t('+ Hàng chờ')}</button>
                        <button
                          type="button"
                          data-testid="saved-track-playlist-btn"
                          onClick={() => handleQuickAddToPlaylistClick(track)}
                          className="inline-flex grow cursor-pointer items-center justify-center gap-1 whitespace-nowrap rounded-lg border border-slate-700 bg-slate-800/90 px-1.5 py-1.5 text-[10.5px] font-medium tracking-tight text-amber-200 transition hover:border-amber-500/50 hover:bg-slate-800 min-[420px]:px-2 min-[420px]:text-[11px] min-[420px]:tracking-normal sm:grow-0 sm:px-2.5 sm:text-xs"
                        >{t('+ Vào Playlist')}</button>
                        <button
                          type="button"
                          data-testid="saved-track-delete-btn"
                          aria-label={t(`Xoá ${track.title} khỏi thư viện`)}
                          onClick={() => library.removeSavedTrack(track.trackKey)}
                          className="inline-flex shrink-0 cursor-pointer items-center justify-center rounded-lg border border-slate-800 bg-slate-900 p-1.5 text-slate-400 transition hover:border-rose-500/40 hover:text-rose-300"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    {isMenuOpen && library.playlists.length > 1 && (
                      <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-slate-800 pt-2">
                        <span className="text-[11px] text-slate-400">{t('Chọn playlist:')}</span>
                        {library.playlists.map((pl) => (
                          <button
                            key={pl.id}
                            type="button"
                            onClick={() => handleAddTrackToTargetPlaylist(pl, track)}
                            className="cursor-pointer rounded-lg border border-indigo-500/35 bg-indigo-500/15 px-2.5 py-1 text-xs font-medium text-indigo-200 hover:bg-indigo-500/25"
                          >
                            {pl.name}
                          </button>
                        ))}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      {/* TAB 2: DANH SÁCH PHÁT (PLAYLIST) */}
      {activeTab === 'playlists' && (
        <div className="mt-4 space-y-4" data-testid="playlists-view">
          {/* Create Playlist Form + Playback Mode Controls */}
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
            <form
              onSubmit={handleCreatePlaylist}
              className="flex gap-2 lg:col-span-7"
            >
              <input
                type="text"
                data-testid="create-playlist-input"
                value={newPlaylistName}
                onChange={(e) => setNewPlaylistName(e.target.value)}
                placeholder={t('Tên playlist mới (VD: Lofi Đêm Mưa)...')}
                className="min-w-0 flex-1 rounded-xl border border-slate-700/90 bg-slate-900/90 px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
              />
              <button
                type="submit"
                data-testid="create-playlist-btn"
                className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-indigo-500"
              >
                <FolderPlus className="h-3.5 w-3.5" />{t('Tạo Playlist')}</button>
            </form>

            {/* Shuffle & Loop Mode Controls */}
            <div className="flex flex-wrap items-center justify-start gap-2 lg:col-span-5 lg:justify-end">
              <button
                type="button"
                data-testid="playlist-shuffle-btn"
                aria-pressed={library.playbackMode.shuffle}
                onClick={() => library.toggleShuffle()}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                  library.playbackMode.shuffle
                    ? 'border-amber-500/50 bg-amber-500/20 text-amber-200'
                    : 'border-slate-700 bg-slate-900/80 text-slate-300 hover:border-slate-600'
                }`}
              >
                <Shuffle className="h-3.5 w-3.5" />
                {library.playbackMode.shuffle ? t('Trộn bài') : t('Tuần tự')}
              </button>

              <button
                type="button"
                data-testid="playlist-loop-btn"
                data-loop-mode={library.playbackMode.loopMode}
                onClick={() => library.cycleLoopMode()}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                  library.playbackMode.loopMode !== 'off'
                    ? 'border-emerald-500/50 bg-emerald-500/20 text-emerald-200'
                    : 'border-slate-700 bg-slate-900/80 text-slate-300 hover:border-slate-600'
                }`}
              >
                <LoopIcon className="h-3.5 w-3.5" />
                {t(getLoopModeLabelVi(library.playbackMode.loopMode))}
              </button>
            </div>
          </div>

          {/* Playlist Selector Pills + Active Playlist Details */}
          {library.playlists.length > 0 ? (
            <div className="rounded-xl border border-slate-800/90 bg-slate-900/65 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  {library.playlists.map((pl) => {
                    const isSelected = activePlaylist?.id === pl.id;
                    return (
                      <button
                        key={pl.id}
                        type="button"
                        onClick={() => setSelectedPlaylistId(pl.id)}
                        className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold transition ${
                          isSelected
                            ? 'border-indigo-500/60 bg-indigo-500/25 text-white'
                            : 'border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        <span>{pl.name}</span>
                        <span className="rounded-full bg-slate-950/80 px-1.5 text-[10px] text-slate-300">
                          {pl.trackKeys.length}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {activePlaylist && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      data-testid="play-all-playlist-btn"
                      disabled={!canControlPlayback || activePlaylistTracks.length === 0}
                      onClick={handlePlayAllPlaylist}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Play className="h-3.5 w-3.5" />{t('Phát cả Playlist')}</button>
                    <button
                      type="button"
                      aria-label={t(`Xoá playlist ${activePlaylist.name}`)}
                      onClick={() => library.deletePlaylist(activePlaylist.id)}
                      className="inline-flex cursor-pointer items-center justify-center rounded-lg border border-slate-800 bg-slate-950 p-1.5 text-slate-400 transition hover:border-rose-500/40 hover:text-rose-300"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
              </div>

              {activePlaylistTracks.length === 0 ? (
                <p className="py-5 text-center text-xs text-slate-400">
                  {t('Playlist “{name}” chưa có bài hát. Hãy thêm từ Thư viện hoặc dán danh sách link bên dưới!', { name: activePlaylist?.name ?? '' })}</p>
              ) : (
                <ul className="mt-3 max-h-56 space-y-1.5 overflow-y-auto pr-1">
                  {activePlaylistTracks.map((track, idx) => (
                    <li
                      key={track.trackKey}
                      data-testid="playlist-track-row"
                      className="flex items-center justify-between gap-2 rounded-lg border border-slate-800/80 bg-slate-950/70 px-3 py-2"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2.5">
                        <span className="w-5 shrink-0 text-center text-xs font-bold text-slate-500">
                          {idx + 1}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-xs font-semibold text-white">
                            {track.title}
                          </p>
                          <p className="truncate text-[11px] text-slate-400">
                            {track.artist ?? t(getSourceLabelVi(track.sourceType))} •{' '}
                            {formatPlayCountBadge(track.playCount)}
                          </p>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          disabled={!canControlPlayback}
                          onClick={() => onPlayTrack?.(track)}
                          className="cursor-pointer rounded-md bg-indigo-600/90 px-2 py-1 text-[11px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                        >{t('▶ Phát')}</button>
                        {activePlaylist && (
                          <button
                            type="button"
                            aria-label={t(`Gỡ ${track.title} khỏi playlist`)}
                            onClick={() =>
                              library.removeTrackFromPlaylist(
                                activePlaylist.id,
                                track.trackKey
                              )
                            }
                            className="cursor-pointer rounded-md p-1 text-slate-400 hover:text-rose-300"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-dashed border-slate-800 bg-slate-900/40 px-4 py-4">
              <p className="text-xs text-slate-400">{t('Tạo một Playlist mới hoặc dán thẳng link YouTube Playlist bên dưới để nạp hàng loạt bài hát.')}</p>
              <button
                type="button"
                data-testid="play-all-playlist-btn"
                disabled
                className="inline-flex shrink-0 cursor-not-allowed items-center gap-1.5 rounded-xl bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-500 opacity-60"
              >
                <Play className="h-3.5 w-3.5" />{t('Phát cả Playlist')}</button>
            </div>
          )}

          {/* Batch / YouTube Playlist / SoundCloud Set Link Importer */}
          <form
            onSubmit={handleBatchImport}
            className="rounded-xl border border-slate-800/90 bg-slate-950/75 p-3.5"
          >
            <label
              htmlFor="nnc-batch-links-textarea"
              className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-slate-200"
            >
              <Plus className="h-3.5 w-3.5 text-indigo-400" />{t('Nhập hàng loạt link nhạc / YouTube Playlist (?list=...) / SoundCloud Set')}</label>
            <textarea
              id="nnc-batch-links-textarea"
              rows={3}
              data-testid="batch-links-input"
              value={batchLinksInput}
              onChange={(e) => setBatchLinksInput(e.target.value)}
              placeholder={
                t('Dán link YouTube Playlist (https://www.youtube.com/playlist?list=PL...) hoặc nhiều link bài hát (mỗi dòng 1 link, tối đa 50 bài)...')
              }
              className="w-full rounded-xl border border-slate-800 bg-slate-900/90 p-2.5 text-xs text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
            />
            <div className="mt-2 flex items-center justify-between gap-2">
              <span className="text-[11px] text-slate-400">
                {activePlaylist
                  ? t(`Sẽ lưu vào thư viện & thêm vào playlist "${activePlaylist.name}"`)
                  : t('Tự động tạo playlist mới từ tiêu đề danh sách phát')}
              </span>
              <button
                type="submit"
                data-testid="batch-import-btn"
                disabled={isImportingBatch}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isImportingBatch ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />{t('Đang giải mã...')}</>
                ) : (
                  <>
                    <Plus className="h-3.5 w-3.5" />{t('Nhập danh sách nhạc')}</>
                )}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* TAB 3: TOP NGHE NHIỀU & LỊCH SỬ + SAO LƯU JSON */}
      {activeTab === 'stats' && (
        <div className="mt-4 space-y-4" data-testid="stats-history-view">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Ranked Leaderboard: Top Most-Played Songs */}
            <div className="rounded-xl border border-slate-800/90 bg-slate-900/70 p-3.5">
              <div className="mb-2.5 flex items-center gap-2">
                <Trophy className="h-4 w-4 text-amber-400" />
                <h4 className="text-xs font-bold uppercase tracking-wider text-slate-200">{t('Bảng xếp hạng nghe nhiều nhất')}</h4>
              </div>

              {topPlayedTracks.length === 0 ? (
                <p className="py-6 text-center text-xs text-slate-500">{t('Chưa có thống kê lượt nghe. Hãy phát một bài nhạc để bắt đầu đếm!')}</p>
              ) : (
                <ol className="max-h-60 space-y-2 overflow-y-auto pr-1">
                  {topPlayedTracks.map((track, idx) => {
                    const rank = idx + 1;
                    const rankBadgeClass =
                      rank === 1
                        ? 'border-amber-400/50 bg-amber-500/25 text-amber-200'
                        : rank === 2
                          ? 'border-slate-400/50 bg-slate-500/25 text-slate-200'
                          : rank === 3
                            ? 'border-orange-400/50 bg-orange-500/20 text-orange-200'
                            : 'border-slate-700 bg-slate-800 text-slate-400';

                    return (
                      <li
                        key={track.trackKey}
                        data-testid="top-track-item"
                        className="flex items-center justify-between gap-2.5 rounded-lg border border-slate-800/80 bg-slate-950/75 px-3 py-2"
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2.5">
                          <span
                            className={`inline-flex h-6 min-w-[2rem] shrink-0 items-center justify-center rounded-md border px-1.5 text-xs font-extrabold ${rankBadgeClass}`}
                          >
                            #{rank}
                          </span>
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-xs font-semibold text-white">
                              {track.title}
                            </p>
                            <p className="truncate text-[11px] text-slate-400">
                              {track.artist ?? t(getSourceLabelVi(track.sourceType))}
                            </p>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          <span
                            data-testid="play-count-badge"
                            className="rounded-full border border-amber-500/35 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-200"
                          >
                            {formatPlayCountBadge(track.playCount)}
                          </span>
                          <button
                            type="button"
                            disabled={!canControlPlayback}
                            onClick={() => onPlayTrack?.(track)}
                            className="cursor-pointer rounded-md bg-indigo-600/90 px-2 py-1 text-[11px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                          >
                            ▶
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ol>
              )}
            </div>

            {/* Recent Room History */}
            <div className="rounded-xl border border-slate-800/90 bg-slate-900/70 p-3.5">
              <div className="mb-2.5 flex items-center gap-2">
                <History className="h-4 w-4 text-indigo-400" />
                <h4 className="text-xs font-bold uppercase tracking-wider text-slate-200">{t('Lịch sử phát gần đây (')}{library.recentHistory.length})
                </h4>
              </div>

              {library.recentHistory.length === 0 ? (
                <p className="py-6 text-center text-xs text-slate-500">{t('Lịch sử phòng nghe sẽ hiển thị tại đây kèm tên người chọn bài.')}</p>
              ) : (
                <ul className="max-h-60 space-y-2 overflow-y-auto pr-1">
                  {library.recentHistory.map((item, idx) => (
                    <li
                      key={`${item.trackKey}-${item.playedAt}-${idx}`}
                      data-testid="history-track-item"
                      className="flex items-center justify-between gap-2 rounded-lg border border-slate-800/80 bg-slate-950/75 px-3 py-2"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs font-semibold text-white">
                          {item.title}
                        </p>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                          <span>{formatAddedByBadge(item.addedBy)}</span>
                          {item.artist && <span>• {item.artist}</span>}
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={!canControlPlayback}
                        onClick={() => {
                          const saved = library.savedTracksByKey[item.trackKey];
                          if (saved) {
                            onPlayTrack?.(saved);
                          }
                        }}
                        className="shrink-0 cursor-pointer rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-200 hover:border-indigo-500/50 hover:text-white disabled:opacity-50"
                      >{t('▶ Phát lại')}</button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          {/* JSON Backup Export / Import Footer */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800/90 bg-slate-950/80 px-4 py-3">
            <div>
              <p className="text-xs font-semibold text-slate-200">{t('Sao lưu & Khôi phục thư viện (JSON)')}</p>
              <p className="text-[11px] text-slate-400">{t('Mang toàn bộ bài hát đã lưu, playlist và thống kê lượt nghe sang thiết bị khác.')}</p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="export-library-btn"
                onClick={handleExportJson}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-indigo-500/40 bg-indigo-500/15 px-3 py-1.5 text-xs font-semibold text-indigo-200 transition hover:bg-indigo-500/25"
              >
                <Download className="h-3.5 w-3.5" />{t('Xuất JSON')}</button>

              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/25">
                <Upload className="h-3.5 w-3.5" />
                <span>{t('Nhập JSON')}</span>
                <input
                  type="file"
                  accept=".json,application/json"
                  data-testid="import-library-input"
                  onChange={handleImportJsonChange}
                  className="sr-only"
                />
              </label>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function StandaloneLibraryPanel(
  props: Omit<LibraryPanelProps, 'library'>
): React.ReactElement {
  const internalLibrary = useMusicLibrary();
  return <LibraryPanelView {...props} library={internalLibrary} />;
}

export function LibraryPanel(props: LibraryPanelProps = {}): React.ReactElement {
  const { library, ...rest } = props;
  if (library) {
    return <LibraryPanelView {...rest} library={library} />;
  }
  return <StandaloneLibraryPanel {...rest} />;
}
