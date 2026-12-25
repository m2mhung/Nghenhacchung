import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Disc3,
  Eye,
  EyeOff,
  ListMusic,
  Loader2,
  Lock,
  Pause,
  Play,
  Plus,
  Repeat1,
  SkipForward,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useRoom } from '../../context/RoomContext.js';
import { detectPlatformCapabilities, isStandaloneDisplayMode, unlockPlatformAudio } from '../../lib/platformAudio.js';
import type {
  QueueAddAck,
  ResolvedTrack,
  TrackItem,
  UploadAudioResponse,
} from '../../../shared/types.js';
import {
  importBatchLinksClient,
  isPlaylistOrMultiLinkInput,
  LibraryPanel,
  type LibraryPlaybackMode,
  type SavedLibraryTrack,
  type SavedPlaylist,
  useMusicLibrary,
} from '../library/index.js';
import type { AdapterFactory } from './adapters/index.js';
import {
  canUserControlRoom,
  formatChosenByBadge,
  formatDurationMmSs,
  getSourceBadgeLabel,
  resolveEffectiveParticipantRole,
} from './syncMath.js';
import { QueueList } from './QueueList.js';
import { QueueSuggestions } from './QueueSuggestions.js';
import { SeekBar } from './SeekBar.js';
import { useSleepTimer } from '../sleep-timer/index.js';
import { useQueueBesideVideo } from './useQueueBesideVideo.js';
import { useSyncedPlayback } from './useSyncedPlayback.js';
import { usePublishToLivingRoom } from '../living-room/feed.js';

import { t } from '../../i18n/index.js';
export interface PlayerWorkspaceProps {
  adapterFactory?: AdapterFactory;
}

/** With fewer songs than this, the queue beside the video also offers some to add. */
const SUGGEST_BELOW = 5;

interface FeedbackNotice {
  kind: 'info' | 'error';
  text: string;
}

/** "Lan is playing "Song"" right under the title "Song" only needs its first half. */
function withoutTitle(note: string, title: string): string {
  return note.replace(`: "${title}"`, '').replace(` "${title}"`, '');
}

export function PlayerWorkspace({ adapterFactory }: PlayerWorkspaceProps = {}): React.ReactElement {
  const {
    socket,
    room,
    roomId,
    userId,
    nickname,
    clockOffsetMs,
    audioDuckingFactor,
  } = useRoom();

  const library = useMusicLibrary();
  const sleepTimer = useSleepTimer();

  const stageContainerRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const feedbackTimerRef = useRef<number | null>(null);
  const activePlaylistIdRef = useRef<string | null>(null);
  const lastNonTabTrackRef = useRef<TrackItem | null>(null);
  const autoLoopDispatchedTrackIdRef = useRef<string | null>(null);
  const isApplyingRemoteLibrarySyncRef = useRef<boolean>(false);
  const lastBroadcastPlaylistSigRef = useRef<string>('');

  const playback = room?.playback ?? null;
  const currentTrack = playback?.currentTrack ?? null;
  const queue: TrackItem[] = room?.queue ?? [];
  const isPlaying = playback?.isPlaying ?? false;
  const isTabStream = currentTrack?.sourceType === 'tab-stream';
  const isYouTube = currentTrack?.sourceType === 'youtube';

  const selfParticipant = useMemo(
    () =>
      room?.participants.find(
        (p) => (socket?.id && p.socketId === socket.id) || (userId && p.userId === userId)
      ) ?? null,
    [room, socket, userId]
  );
  const myRole = useMemo(
    () => resolveEffectiveParticipantRole(room, selfParticipant),
    [room, selfParticipant]
  );
  const isHost = Boolean(room && myRole === 'host');
  const canControl = useMemo(
    () => canUserControlRoom(room, userId, socket?.id),
    [room, socket, userId]
  );

  const {
    activePlaybackLayer,
    forceBackgroundAudio,
    toggleForceBackgroundAudio,
    localPositionSec,
    durationSec,
    userVolume,
    isMuted,
    autoplayBlocked,
    adapterError,
    isPreparing,
    retryPlayback,
    setUserVolume,
    toggleMute,
    unlockAudio,
    seekToPosition,
  } = useSyncedPlayback({
    playback,
    clockOffsetMs,
    audioDuckingFactor,
    socket,
    stageContainerRef,
    adapterFactory,
    canControl,
  });

  const isEmbedSource = isYouTube || currentTrack?.sourceType === 'soundcloud';
  const canToggleBackgroundAudio =
    isEmbedSource && !detectPlatformCapabilities().isMobile && !isStandaloneDisplayMode();
  const backgroundLayer = currentTrack && !isEmbedSource ? 'audio' : activePlaybackLayer;
  const backgroundPillClass = `shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ${
    backgroundLayer === 'audio' ? 'bg-emerald-950 text-emerald-200' : 'bg-slate-800 text-slate-200'
  }`;
  const backgroundPillLabel = backgroundLayer === 'audio' ? t('🎧 Chạy nền') : t('🎬 Khung nhúng');

  const [urlInput, setUrlInput] = useState<string>('');
  const [uploadingFile, setUploadingFile] = useState<boolean>(false);
  const [resolvingBatch, setResolvingBatch] = useState<boolean>(false);
  const [showYouTubeVideo, setShowYouTubeVideo] = useState<boolean>(true);
  const isVideoVisible = isYouTube && showYouTubeVideo;
  const nowPlayingCardRef = useRef<HTMLDivElement>(null);
  const queueBesideVideo = useQueueBesideVideo(nowPlayingCardRef, isVideoVisible);
  const [feedback, setFeedback] = useState<FeedbackNotice | null>(null);

  const showNotice = useCallback((kind: 'info' | 'error', text: string) => {
    setFeedback({ kind, text });
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current);
    }
    feedbackTimerRef.current = window.setTimeout(() => {
      setFeedback(null);
      feedbackTimerRef.current = null;
    }, kind === 'error' ? 7000 : 4000);
  }, []);

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current);
      }
    };
  }, []);

  // Automatically record track play in persistent Library ("Đã nghe X lần" + "Chọn bởi: <Tên>")
  const currentTrackId = currentTrack?.id ?? null;
  useEffect(() => {
    if (!currentTrack || currentTrack.sourceType === 'tab-stream') return;
    lastNonTabTrackRef.current = currentTrack;
    if (!isPlaying) return;

    library.recordTrackPlay(
      {
        url: currentTrack.url,
        title: currentTrack.title,
        artist: currentTrack.artist,
        thumbnailUrl: currentTrack.thumbnailUrl,
        durationSec: currentTrack.durationSec,
        sourceType: currentTrack.sourceType,
        externalId: currentTrack.externalId,
        addedBy: currentTrack.addedBy,
      },
      {
        sessionKey: `${currentTrack.id}:${currentTrack.url}`,
      }
    );
  }, [currentTrack, currentTrackId, isPlaying, library]);

  // Honor Playlist Loop ('one' | 'all') & Shuffle when room queue finishes playing
  useEffect(() => {
    if (sleepTimer.mode === 'end-of-track' || sleepTimer.isSleeping) return;
    if (currentTrack || queue.length > 0) return;
    const prevTrack = lastNonTabTrackRef.current;
    if (!prevTrack || !socket || !canControl || !isHost) return;

    const { loopMode, shuffle } = library.playbackMode;
    if (loopMode === 'off') return;
    if (autoLoopDispatchedTrackIdRef.current === prevTrack.id) return;

    if (loopMode === 'one') {
      autoLoopDispatchedTrackIdRef.current = prevTrack.id;
      socket.emit('queue:add', {
        url: prevTrack.url,
        title: prevTrack.title,
        artist: prevTrack.artist,
        thumbnailUrl: prevTrack.thumbnailUrl,
        durationSec: prevTrack.durationSec,
        sourceType: prevTrack.sourceType,
        playNow: true,
      });
      return;
    }

    const candidatePool = activePlaylistIdRef.current
      ? library.getPlaylistTracks(activePlaylistIdRef.current)
      : library.savedTracks;
    if (candidatePool.length === 0) return;

    const nextTrack = library.getNextPlaylistTrack(candidatePool, prevTrack.url, {
      shuffle,
      loopMode,
    });
    if (!nextTrack) return;

    autoLoopDispatchedTrackIdRef.current = prevTrack.id;
    socket.emit('queue:add', {
      url: nextTrack.url,
      title: nextTrack.title,
      artist: nextTrack.artist,
      thumbnailUrl: nextTrack.thumbnailUrl,
      durationSec: nextTrack.durationSec,
      sourceType: nextTrack.sourceType,
      playNow: true,
    });
  }, [
    canControl,
    currentTrack,
    isHost,
    library,
    queue.length,
    sleepTimer.isSleeping,
    sleepTimer.mode,
    socket,
  ]);

  // Subscribe to peer library:sync events and broadcast local playlist updates across the room
  useEffect(() => {
    if (!socket) return;
    const handleLibrarySync = (payload: unknown) => {
      isApplyingRemoteLibrarySyncRef.current = true;
      try {
        library.mergeRoomSyncPayload(payload);
      } finally {
        window.setTimeout(() => {
          isApplyingRemoteLibrarySyncRef.current = false;
        }, 50);
      }
    };
    socket.on('library:sync', handleLibrarySync);
    return () => {
      socket.off('library:sync', handleLibrarySync);
    };
  }, [library, socket]);

  const playlistSyncSignature = useMemo(
    () =>
      library.playlists
        .map((pl) => `${pl.id}:${pl.name}:${pl.trackKeys.join(',')}`)
        .join('|'),
    [library.playlists]
  );

  useEffect(() => {
    if (!socket || !room) return;
    if (!playlistSyncSignature) {
      lastBroadcastPlaylistSigRef.current = '';
      return;
    }
    if (lastBroadcastPlaylistSigRef.current === '') {
      lastBroadcastPlaylistSigRef.current = playlistSyncSignature;
      return;
    }
    if (playlistSyncSignature === lastBroadcastPlaylistSigRef.current) return;
    lastBroadcastPlaylistSigRef.current = playlistSyncSignature;
    if (isApplyingRemoteLibrarySyncRef.current) return;

    socket.emit(
      'library:sync',
      library.createRoomSyncPayload(nickname?.trim() || 'Thành viên')
    );
  }, [library, nickname, playlistSyncSignature, room, socket]);

  const enqueueTracksSequentially = useCallback(
    async (
      tracks: ReadonlyArray<
        Pick<
          ResolvedTrack,
          'url' | 'title' | 'artist' | 'thumbnailUrl' | 'durationSec' | 'sourceType'
        >
      >,
      playFirstImmediately: boolean
    ): Promise<number> => {
      if (!socket || tracks.length === 0) return 0;
      let addedCount = 0;

      for (let i = 0; i < tracks.length; i++) {
        const item = tracks[i];
        const shouldPlayThis = i === 0 && (playFirstImmediately || !currentTrack);
        const ok = await new Promise<boolean>((resolve) => {
          socket.emit(
            'queue:add',
            {
              url: item.url,
              title: item.title,
              artist: item.artist,
              thumbnailUrl: item.thumbnailUrl,
              durationSec: item.durationSec,
              sourceType: item.sourceType,
              playNow: shouldPlayThis,
            },
            (ack: QueueAddAck) => {
              resolve(Boolean(ack?.ok));
            }
          );
        });
        if (ok) addedCount += 1;
      }

      return addedCount;
    },
    [currentTrack, socket]
  );

  const submitMusicUrl = useCallback(
    (
      rawUrl: string,
      playNow: boolean,
      meta?: Partial<Pick<ResolvedTrack, 'url' | 'title' | 'artist' | 'durationSec'>>
    ) => {
      void unlockPlatformAudio();
      const trimmed = rawUrl.trim();
      if (!trimmed) {
        showNotice('error', 'Vui lòng dán đường dẫn nhạc trước khi thêm vào phòng.');
        return;
      }
      if (!socket) {
        showNotice('error', 'Chưa kết nối tới máy chủ đồng bộ.');
        return;
      }
      if (!canControl) {
        showNotice('error', 'Phòng đang bật chế độ Chỉ Chủ phòng & DJ điều khiển.');
        return;
      }

      setFeedback(null);
      const clearInput = trimmed === urlInput.trim();
      if (clearInput) {
        setUrlInput('');
      }

      // Support YouTube Playlist (?list=...), SoundCloud Set (/sets/...), or multi-line batch links directly!
      if (!meta && isPlaylistOrMultiLinkInput(trimmed)) {
        setResolvingBatch(true);
        void (async () => {
          try {
            const batch = await importBatchLinksClient(trimmed);
            if (!batch.ok || batch.tracks.length === 0) {
              if (clearInput) {
                setUrlInput((curr) => curr || trimmed);
              }
              showNotice('error', batch.error ?? 'Không thể giải mã danh sách đường dẫn nhạc.');
              return;
            }

            const actor = nickname?.trim() || 'Bạn';
            const withAddedBy = batch.tracks.map((t) => ({ ...t, addedBy: actor }));
            if (batch.playlistTitle) {
              const savedPl = library.importPlaylist(batch.playlistTitle, withAddedBy, actor);
              if (savedPl) {
                activePlaylistIdRef.current = savedPl.id;
              } else {
                library.saveTracksBatch(withAddedBy, actor);
              }
            } else {
              library.saveTracksBatch(withAddedBy, actor);
            }

            const addedCount = await enqueueTracksSequentially(batch.tracks, playNow);
            if (addedCount > 0) {
              showNotice(
                'info',
                `Đã nạp ${addedCount} bài${batch.playlistTitle ? ` từ "${batch.playlistTitle}"` : ''} vào phòng nghe!`
              );
            } else {
              showNotice('error', 'Không thể thêm các bài hát trong danh sách vào phòng.');
            }
          } finally {
            setResolvingBatch(false);
          }
        })();
        return;
      }

      socket.emit(
        'queue:add',
        {
          url: trimmed,
          title: meta?.title,
          artist: meta?.artist,
          durationSec: meta?.durationSec,
          playNow,
        },
        (ack: QueueAddAck) => {
          if (!ack.ok) {
            if (clearInput) {
              setUrlInput((curr) => curr || trimmed);
            }
            showNotice('error', ack.error ?? 'Không thể thêm đường dẫn nhạc này.');
            return;
          }
          const trackTitle = ack.track?.title ?? meta?.title ?? 'bài nhạc';
          showNotice(
            'info',
            playNow || !currentTrack
              ? `Đang phát đồng bộ: ${trackTitle}`
              : `Đã thêm "${trackTitle}" vào hàng chờ`
          );
        }
      );
    },
    [
      canControl,
      currentTrack,
      enqueueTracksSequentially,
      library,
      nickname,
      showNotice,
      socket,
      urlInput,
    ]
  );

  const handlePlayLibraryTrack = useCallback(
    (track: SavedLibraryTrack) => {
      submitMusicUrl(track.url, true, {
        url: track.url,
        title: track.title,
        artist: track.artist ?? '',
        durationSec: track.durationSec ?? 0,
      });
    },
    [submitMusicUrl]
  );

  const handleQueueLibraryTrack = useCallback(
    (track: SavedLibraryTrack) => {
      submitMusicUrl(track.url, false, {
        url: track.url,
        title: track.title,
        artist: track.artist ?? '',
        durationSec: track.durationSec ?? 0,
      });
    },
    [submitMusicUrl]
  );

  const handlePlayLibraryPlaylist = useCallback(
    (
      orderedTracks: SavedLibraryTrack[],
      playlist: SavedPlaylist,
      _mode: LibraryPlaybackMode
    ) => {
      activePlaylistIdRef.current = playlist.id;
      void enqueueTracksSequentially(orderedTracks, true);
    },
    [enqueueTracksSequentially]
  );

  const handleUrlFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    submitMusicUrl(urlInput, !currentTrack);
  };

  const handleUploadFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const targetRoomId = roomId ?? room?.roomId;
    if (!targetRoomId || !socket) {
      showNotice('error', 'Bạn cần vào phòng nghe nhạc trước khi tải tệp lên.');
      return;
    }

    setUploadingFile(true);
    setFeedback(null);

    try {
      const formData = new FormData();
      formData.append('file', file);

      const res = await fetch(`/api/rooms/${encodeURIComponent(targetRoomId)}/upload`, {
        method: 'POST',
        body: formData,
      });
      const data = (await res.json()) as UploadAudioResponse;
      if (!res.ok || !data.ok || !data.url) {
        showNotice('error', data.error ?? 'Không thể tải tệp âm thanh lên phòng.');
        return;
      }

      const playImmediately = !currentTrack;
      socket.emit(
        'queue:add',
        {
          url: data.url,
          title: data.title,
          sourceType: 'upload',
          playNow: playImmediately,
        },
        (ack: QueueAddAck) => {
          if (!ack.ok) {
            showNotice('error', ack.error ?? 'Không thể thêm tệp âm thanh vào phòng.');
            return;
          }
          showNotice(
            'info',
            playImmediately
              ? `Đang phát tệp tải lên: ${data.title ?? file.name}`
              : `Đã thêm tệp "${data.title ?? file.name}" vào hàng chờ`
          );
        }
      );
    } catch {
      showNotice('error', 'Lỗi kết nối khi tải tệp nhạc lên máy chủ.');
    } finally {
      setUploadingFile(false);
    }
  };

  const handlePlayPauseToggle = () => {
    void unlockPlatformAudio();
    if (autoplayBlocked && isPlaying) {
      void unlockAudio();
      return;
    }
    if (!socket) return;
    if (isPlaying) {
      socket.emit('playback:pause');
    } else {
      socket.emit('playback:play');
    }
  };

  const handleSkipNext = () => {
    void unlockPlatformAudio();
    if (!socket) return;
    socket.emit('playback:next');
  };

  const repeatOne = room?.repeatOne === true;
  const handleRepeatToggle = () => {
    if (!socket) return;
    const next = !repeatOne;
    const settle = (ok: boolean, error?: string) => {
      window.clearTimeout(timer);
      if (ok) {
        showNotice('info', next
          ? 'Đã bật lặp lại: cả phòng sẽ nghe đi nghe lại bài đang phát.'
          : 'Đã tắt lặp lại.');
      } else {
        // A room kept by an older version of the app does not know this request.
        showNotice('error', error ?? 'Chưa đổi được chế độ lặp lại. Chủ phòng cần tải lại trang để dùng bản mới.');
      }
    };
    const timer = window.setTimeout(() => settle(false), 5000);
    socket.emit('playback:set-repeat', { repeatOne: next }, (res) => settle(res.ok, res.error));
  };

  const handleVolumeSliderChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const pct = Number(e.target.value);
    if (!Number.isFinite(pct)) return;
    setUserVolume(pct / 100);
  };

  const handlePlayQueuedTrack = (trackId: string) => {
    void unlockPlatformAudio();
    socket?.emit('queue:play-track', { trackId });
  };

  const handleRemoveQueuedTrack = (trackId: string) => {
    socket?.emit('queue:remove', { trackId });
  };

  const handleMoveQueuedTrack = (trackId: string, toIndex: number) => new Promise<boolean>((resolve) => {
    const settle = (ok: boolean, error?: string) => {
      window.clearTimeout(timer);
      // A room kept by an older version of the app does not know this request.
      if (!ok) showNotice('error', error ?? 'Chưa đổi được thứ tự. Chủ phòng cần tải lại trang để dùng bản mới.');
      resolve(ok);
    };
    const timer = window.setTimeout(() => settle(false), 5000);
    if (!socket) settle(false);
    else socket.emit('queue:move', { trackId, toIndex }, (res) => settle(res.ok, res.error));
  });

  const effectiveDurationSec =
    durationSec > 0
      ? durationSec
      : typeof currentTrack?.durationSec === 'number' && currentTrack.durationSec > 0
        ? currentTrack.durationSec
        : 0;

  const sliderMaxSec =
    effectiveDurationSec > 0
      ? effectiveDurationSec
      : Math.max(100, Math.ceil(localPositionSec + 15));

  const displayedPositionSec = adapterError ? 0 :
    effectiveDurationSec > 0
      ? Math.min(Math.max(0, localPositionSec), effectiveDurationSec)
      : Math.max(0, localPositionSec);

  const volumePercent = isMuted ? 0 : Math.round(userVolume * 100);
  const isDucked = audioDuckingFactor < 0.99;

  usePublishToLivingRoom('player', () => ({
    track: currentTrack,
    queueLength: queue.length,
    isPlaying,
    hasVideo: isYouTube && activePlaybackLayer !== 'audio',
    isPreparing: isPreparing && !adapterError,
    positionSec: displayedPositionSec,
    durationSec: effectiveDurationSec,
    maxSec: sliderMaxSec,
    volumePercent,
    repeatOne,
    canControl,
    needsTap: autoplayBlocked,
    error: adapterError,
    notice: feedback,
    soundOnly: canToggleBackgroundAudio ? { on: forceBackgroundAudio, toggle: toggleForceBackgroundAudio } : null,
    playPause: handlePlayPauseToggle,
    next: handleSkipNext,
    toggleRepeat: handleRepeatToggle,
    seek: seekToPosition,
    setVolume: (percent) => setUserVolume(percent / 100),
    unlock: () => void unlockAudio(),
    retry: retryPlayback,
  }));

  const queueList = queue.length === 0 ? (
    <div data-testid="track-queue-list" className={queueBesideVideo ? 'px-1 pt-1' : 'min-w-0 flex-1 basis-60'}>
      <p className="text-xs text-slate-400">{t('Hàng chờ đang trống. Hãy dán thêm link nhạc để tự động phát nối tiếp!')}</p>
    </div>
  ) : (
    <QueueList
      queue={queue}
      canControl={canControl}
      bare={queueBesideVideo}
      onPlay={handlePlayQueuedTrack}
      onRemove={handleRemoveQueuedTrack}
      onMove={handleMoveQueuedTrack}
    />
  );

  const renderQueue = () => (
    <section
      data-testid="queue-section"
      aria-label={t('Hàng chờ')}
      className={
        queueBesideVideo
          ? 'absolute inset-0 flex flex-col gap-1.5'
          : queue.length === 0
            ? 'flex flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl border border-slate-800/80 bg-slate-950/50 px-3 py-2'
            : 'space-y-2'
      }
    >
      <h3 className="inline-flex shrink-0 items-center gap-2 text-sm font-semibold text-slate-200">
        <ListMusic className="h-4 w-4 text-indigo-400" />{t('Hàng chờ tiếp theo (')}{queue.length}{' '}{t('bài)')}</h3>

      {queueBesideVideo ? (
        <div
          data-testid="queue-scroll"
          className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto overscroll-contain rounded-xl border border-slate-800/80 bg-slate-950/50 p-1.5 [scrollbar-width:thin]"
        >
          {queueList}
          {canControl && queue.length < SUGGEST_BELOW && (
            <QueueSuggestions
              savedTracks={library.savedTracks}
              currentTrack={currentTrack}
              queue={queue}
              onAdd={handleQueueLibraryTrack}
            />
          )}
        </div>
      ) : queueList}
    </section>
  );

  return (
    <section
      aria-label={t('Không gian phát nhạc đồng bộ')}
      className="flex min-h-0 flex-col rounded-2xl border border-slate-800/80 bg-slate-900/75 px-2 pt-2 pb-2.5 shadow-xl backdrop-blur max-sm:rounded-none max-sm:border-0 max-sm:bg-transparent max-sm:px-0 max-sm:pt-0 max-sm:shadow-none max-sm:backdrop-blur-none sm:px-2.5 sm:pt-2.5 sm:pb-4 [@media(min-height:560px)]:h-full [@media(min-height:560px)]:pb-0 sm:[@media(min-height:560px)]:pb-0"
    >
      {/* Top Pinned Main Player Zone (remains stationary while lower pane scrolls underneath) */}
      <div data-testid="player-pinned-main" className="@container shrink-0 space-y-2">
        {/* Browser Autoplay Blocked Unlock Banner */}
        {autoplayBlocked && (
          <div
            role="alert"
            className="flex flex-col items-center justify-between gap-2.5 rounded-2xl border border-amber-400/40 bg-gradient-to-r from-amber-500/20 via-indigo-500/20 to-violet-500/20 p-3 shadow-lg sm:flex-row sm:p-3.5"
          >
            <div className="text-center sm:text-left">
              <p className="text-sm font-semibold text-amber-200">{t('Trình duyệt đang tạm khóa tự động phát âm thanh')}</p>
              <p className="mt-0.5 text-xs text-slate-300">{t('Nhấn nút bên dưới để mở khóa loa và nhảy tới đúng giây nhạc cả phòng đang nghe.')}</p>
            </div>
            <button
              type="button"
              data-testid="unlock-audio-btn"
              onClick={() => void unlockAudio()}
              className="min-h-[44px] w-full shrink-0 cursor-pointer touch-manipulation rounded-xl bg-amber-400 px-4 py-2.5 text-xs font-bold text-slate-950 shadow-md transition hover:bg-amber-300 sm:w-auto"
            >{t('🔊 Nhấn để bật âm thanh & đồng bộ ngay')}</button>
          </div>
        )}

        {/* Now Playing Stage Card (spinning vinyl circle removed; top header displays NowPlayingEmblem) */}
        <div
          ref={nowPlayingCardRef}
          data-testid="now-playing-card"
          data-video={isVideoVisible}
          data-queue-beside={queueBesideVideo || undefined}
          className="relative overflow-hidden rounded-2xl border border-slate-800/90 bg-gradient-to-br from-slate-950 via-slate-900/95 to-indigo-950/30 p-2.5"
        >
          {adapterError && (
            <div
              data-testid="player-error-banner"
              role="alert"
              className="mb-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-sm text-rose-200"
            >
              <p>{t(adapterError)}</p>
              <div className="mt-1 flex flex-wrap gap-2">
                <button type="button" data-testid="retry-playback-btn" onClick={retryPlayback}
                  className="rounded-lg bg-rose-950 px-3 py-2 text-xs font-semibold">
                  {t('Thử tải lại')}
                </button>
                {canControl && queue.length > 0 && (
                  <button type="button" data-testid="skip-errored-track-btn" onClick={handleSkipNext}
                    className="rounded-lg bg-rose-950 px-3 py-2 text-xs font-semibold">
                    {t('Qua bài tiếp')}
                  </button>
                )}
              </div>
            </div>
          )}
          {currentTrack ? (
            <div className="nnc-np-info space-y-2 sm:space-y-2.5">
              {/* Full-Width Track Metadata & Badges */}
              <div
                data-testid="now-playing-metadata"
                className="w-full max-w-full min-w-0 text-left"
              >
                <div className="mb-1 flex flex-wrap items-center gap-1.5 max-sm:flex-nowrap max-sm:overflow-hidden sm:gap-2">
                  <span
                    data-testid="source-badge"
                    className="inline-flex items-center rounded-full border border-indigo-500/35 bg-indigo-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-200"
                  >
                    {getSourceBadgeLabel(currentTrack.sourceType)}
                  </span>
                  <span
                    data-testid="now-playing-added-by"
                    className="min-w-0 shrink truncate rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-0.5 text-[11px] font-medium text-amber-200"
                    title={t(formatChosenByBadge(currentTrack.addedBy))}
                  >
                    {t(formatChosenByBadge(currentTrack.addedBy))}
                  </span>
                  {backgroundLayer !== 'none' && (canToggleBackgroundAudio ? (
                    <button
                      type="button"
                      data-testid="bg-playback-status"
                      data-layer={backgroundLayer}
                      aria-pressed={forceBackgroundAudio}
                      title={forceBackgroundAudio ? t('Chuyển sang khung nhúng') : t('Bật chế độ chạy nền')}
                      className={`${backgroundPillClass} cursor-pointer hover:ring-1 hover:ring-current`}
                      onClick={toggleForceBackgroundAudio}
                    >
                      {backgroundPillLabel}
                    </button>
                  ) : (
                    <span
                      data-testid="bg-playback-status"
                      data-layer={backgroundLayer}
                      title={backgroundLayer === 'iframe' ? t('Đang dùng khung nhúng. Bạn có thể bật Giữ sáng màn hình.') : undefined}
                      className={backgroundPillClass}
                    >
                      {backgroundPillLabel}
                    </span>
                  ))}
                  {isYouTube && (
                    <button
                      type="button"
                      data-testid="toggle-youtube-video-btn"
                      onClick={() => setShowYouTubeVideo((prev) => !prev)}
                      aria-label={showYouTubeVideo ? t('Ẩn video') : t('Hiện video')}
                      className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full border border-slate-700 bg-slate-800/90 px-2.5 py-0.5 text-[11px] font-medium text-slate-200 transition hover:border-indigo-500/50 hover:text-white max-sm:ml-auto"
                    >
                      {showYouTubeVideo ? (
                        <>
                          <EyeOff className="h-3 w-3" /><span className="max-sm:sr-only">{t('Ẩn video')}</span></>
                      ) : (
                        <>
                          <Eye className="h-3 w-3" /><span className="max-sm:sr-only">{t('Hiện video')}</span></>
                      )}
                    </button>
                  )}
                </div>

                <h3
                  data-testid="now-playing-title"
                  className="line-clamp-2 break-words text-[15px] font-bold leading-snug tracking-tight text-white sm:text-base"
                  title={currentTrack.title}
                >
                  {currentTrack.title}
                </h3>
                <div className="nnc-np-byline mt-0.5 flex min-w-0 items-center gap-3">
                  <p className="min-w-0 truncate text-xs text-slate-400 sm:text-sm">
                    {currentTrack.artist ?? getSourceBadgeLabel(currentTrack.sourceType)}
                  </p>

                  {isPreparing && !adapterError ? (
                    <p
                      data-testid="soundcloud-loading-note"
                      role="status"
                      className="ml-auto shrink-0 whitespace-nowrap text-[11px] text-sky-300"
                    >
                      {t('Đang tải bài từ SoundCloud…')}
                    </p>
                  ) : playback?.lastAction && (
                    <p
                      data-testid="last-action-note"
                      title={t(playback.lastAction)}
                      className="ml-auto min-w-0 truncate text-[11px] text-slate-400 max-sm:hidden"
                    >
                      {withoutTitle(t(playback.lastAction), currentTrack.title)}
                    </p>
                  )}
                  {/* On this row it adds no height, so the card does not jump each time someone talks. */}
                  {isDucked && (
                    <span
                      data-testid="ducking-active-badge"
                      className="shrink-0 whitespace-nowrap rounded-md bg-emerald-500/10 px-1.5 text-[11px] leading-4 text-emerald-300 ring-1 ring-emerald-500/30 max-sm:ml-auto"
                    >{t('Tự giảm nhạc khi nói')}</span>
                  )}
                </div>
              </div>

              {/* Live Tab Stream Equalizer Status */}
              {isTabStream && (
                <div
                  data-testid="tab-stream-status"
                  className="flex items-center justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-200"
                >
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-4 items-end gap-0.5" aria-hidden="true">
                      <span className="h-2 w-1 animate-pulse rounded-full bg-emerald-400" />
                      <span className="h-4 w-1 animate-bounce rounded-full bg-emerald-300" />
                      <span className="h-3 w-1 animate-pulse rounded-full bg-emerald-400" />
                      <span className="h-4 w-1 animate-bounce rounded-full bg-emerald-300" />
                    </div>
                    <span className="font-medium">{t('Đang nghe phát trực tiếp âm thanh Tab từ')}{' '}{currentTrack.addedBy}
                    </span>
                  </div>
                  <span className="rounded-md bg-emerald-500/20 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-emerald-300">
                    LIVE
                  </span>
                </div>
              )}
            </div>
          ) : (
            <div
              data-testid="player-empty-state"
              className="flex items-center gap-3 py-2 text-left sm:py-2.5"
            >
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-800 bg-slate-900/90 text-slate-400 sm:h-10 sm:w-10">
                <Disc3 className="h-4 w-4 sm:h-5 sm:w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-slate-200 sm:text-sm">{t('Chưa có bài nhạc nào đang phát trong phòng')}</p>
                <p className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-slate-400 sm:text-xs">{t('Dán link YouTube, SoundCloud, MP3/WAV hoặc tải tệp nhạc lên để cả phòng cùng nghe đồng bộ ngay lập tức.')}</p>
              </div>
            </div>
          )}

          {/* Persistent Adapter Mount Stage (keeps <audio>, YT.Player & SC.Widget mounted cleanly) */}
          <div
            ref={stageContainerRef}
            data-testid="player-adapter-stage"
            className={
              isVideoVisible
                ? 'relative z-0 isolate mx-auto mt-2 aspect-video w-full overflow-hidden rounded-xl border border-slate-800 bg-black shadow-inner [transform:translateZ(0)]'
                : 'pointer-events-none h-0 w-0 overflow-hidden opacity-0'
            }
          />

          {/* Transport, Seek Bar & Local Volume Controls */}
          <div className="nnc-np-controls mt-2 space-y-1.5 border-t border-slate-800/80 pt-2">
            <SeekBar
              positionSec={displayedPositionSec}
              durationSec={effectiveDurationSec}
              maxSec={sliderMaxSec}
              disabled={!currentTrack || isTabStream || !canControl}
              onSeek={seekToPosition}
            />

            <div className="nnc-np-buttons flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
              <div
                data-testid="player-transport-row"
                className="flex w-full items-center gap-2.5 sm:w-auto sm:shrink-0"
              >
                <button
                  type="button"
                  data-testid="play-pause-btn"
                  disabled={
                    !adapterError && ((!currentTrack && queue.length === 0) || isTabStream || !canControl) &&
                    !(autoplayBlocked && isPlaying)
                  }
                  onClick={adapterError ? retryPlayback : handlePlayPauseToggle}
                  aria-label={adapterError ? t('Thử phát lại') : isPlaying ? t('Tạm dừng') : t('Phát nhạc')}
                  className="inline-flex min-h-[44px] flex-1 cursor-pointer touch-manipulation items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-md transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-45 sm:min-h-[38px] sm:flex-none"
                >
                  {isPlaying && !adapterError ? (
                    <>
                      <Pause className="h-4 w-4 shrink-0 fill-current" />
                      <span className="whitespace-nowrap">{t('Tạm dừng')}</span>
                    </>
                  ) : (
                    <>
                      <Play className="h-4 w-4 shrink-0 fill-current" />
                      <span>{t(adapterError ? 'Thử phát lại' : 'Phát')}</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  data-testid="skip-next-btn"
                  disabled={(!currentTrack && queue.length === 0) || !canControl}
                  onClick={handleSkipNext}
                  aria-label={t('Chuyển bài tiếp theo')}
                  className="inline-flex min-h-[44px] flex-1 cursor-pointer touch-manipulation items-center justify-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800/90 px-3.5 py-2 text-xs font-medium text-slate-200 transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-45 sm:min-h-[38px] sm:flex-none"
                >
                  <SkipForward className="h-4 w-4 shrink-0" />
                  <span>{t('Bài tiếp')}</span>
                </button>

                <button
                  type="button"
                  data-testid="repeat-one-btn"
                  disabled={!canControl || isTabStream}
                  onClick={handleRepeatToggle}
                  aria-label={t('Lặp lại bài đang phát')}
                  aria-pressed={repeatOne}
                  title={repeatOne ? t('Đang lặp lại bài này. Bấm để tắt.') : t('Lặp lại bài đang phát')}
                  className={`inline-flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer touch-manipulation items-center justify-center rounded-xl border transition disabled:cursor-not-allowed disabled:opacity-45 sm:min-h-[38px] sm:min-w-[38px] ${
                    repeatOne
                      ? 'border-indigo-500 bg-indigo-600 text-white hover:bg-indigo-500'
                      : 'border-slate-700 bg-slate-800/90 text-slate-200 hover:bg-slate-700'
                  }`}
                >
                  <Repeat1 className="h-4 w-4 shrink-0" />
                </button>
              </div>

              {/* Local Music Volume & Voice Ducking Status */}
              <div className="nnc-np-volume flex w-full min-w-0 flex-col gap-1.5 sm:w-auto sm:flex-row sm:items-center sm:justify-end sm:gap-2.5">
                <div
                  data-testid="player-volume-row"
                  className="flex w-full min-w-0 flex-nowrap items-center gap-2.5 sm:w-auto"
                >
                  <button
                    type="button"
                    data-testid="music-mute-btn"
                    onClick={toggleMute}
                    aria-label={isMuted || volumePercent === 0 ? t('Bật tiếng nhạc') : t('Tắt tiếng nhạc')}
                    className="inline-flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer touch-manipulation items-center justify-center rounded-lg border border-slate-800 bg-slate-900 p-2 text-slate-300 transition hover:border-slate-700 hover:text-white sm:min-h-[38px] sm:min-w-[38px]"
                  >
                    {isMuted || volumePercent === 0 ? (
                      <VolumeX className="h-4 w-4 text-rose-400" />
                    ) : (
                      <Volume2 className="h-4 w-4 text-indigo-300" />
                    )}
                  </button>

                  <input
                    type="range"
                    data-testid="music-volume-slider"
                    aria-label={t('Âm lượng nhạc cục bộ')}
                    min={0}
                    max={100}
                    step={1}
                    value={volumePercent}
                    onChange={handleVolumeSliderChange}
                    className="nnc-touch-range h-2 min-w-0 flex-1 cursor-pointer touch-manipulation accent-indigo-500 sm:w-28 sm:flex-none"
                  />
                  <span
                    data-testid="music-volume-percent"
                    className="w-10 shrink-0 text-right font-mono text-xs leading-none tabular-nums text-slate-400"
                  >
                    {volumePercent}%
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Big screens: the queue fills the space the video leaves beside it */}
          {queueBesideVideo && <div className="nnc-np-queue">{renderQueue()}</div>}
        </div>
      </div>

      {/* Bottom Scrollable Zone (Add Music Bar + Up Next Queue + Persistent LibraryPanel) */}
      <div
        data-testid="player-scrollable-lower"
        className="mt-2 flex min-h-0 flex-1 flex-col gap-2.5 overscroll-contain pb-[calc(1.5rem+env(safe-area-inset-bottom))] [scrollbar-width:thin] [&>*]:shrink-0 sm:pb-5 [@media(min-height:560px)]:overflow-y-auto"
      >
        {/* Add Music Bar */}
        <div
          data-testid="add-music-bar"
          className="@container space-y-2 rounded-2xl border border-slate-800/80 bg-slate-950/60 p-2.5"
        >
          {!canControl && (
            <div
              data-testid="locked-room-notice"
              className="flex items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-200"
            >
              <Lock className="h-3.5 w-3.5 shrink-0 text-amber-300" />
              <span>{t('Phòng đang ở chế độ')}{' '}<strong>{t('Chỉ Chủ phòng & DJ điều khiển')}</strong>{t('. Bạn vẫn nghe nhạc đồng bộ, lưu bài vào thư viện và trò chuyện bình thường!')}</span>
            </div>
          )}

          <form onSubmit={handleUrlFormSubmit} className="flex flex-col gap-2 @min-[620px]:flex-row">
            <textarea
              rows={urlInput.includes('\n') ? 3 : 1}
              data-testid="music-url-input"
              disabled={!canControl || resolvingBatch}
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !urlInput.includes('\n')) {
                  e.preventDefault();
                  submitMusicUrl(urlInput, !currentTrack);
                }
              }}
              placeholder={t('Dán link YouTube, Playlist, MP3…')}
              aria-label={t('Đường dẫn bài nhạc hoặc danh sách phát')}
              className={`w-full min-w-0 rounded-xl border border-slate-700/80 bg-slate-900/90 @min-[620px]:flex-1 px-3 text-base text-white placeholder-slate-500 outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/25 disabled:cursor-not-allowed disabled:opacity-55 sm:px-3.5 sm:text-sm ${
                urlInput.includes('\n')
                  ? 'min-h-[88px] resize-y overflow-y-auto py-2.5 leading-relaxed'
                  : 'h-11 min-h-[44px] resize-none overflow-hidden py-0 leading-[42px]'
              }`}
            />

            <div
              data-testid="add-music-actions-row"
              className="flex w-full shrink-0 flex-nowrap items-center gap-1.5 @min-[620px]:w-auto"
            >
              <button
                type="button"
                data-testid="play-now-btn"
                disabled={!canControl || resolvingBatch}
                onClick={() => submitMusicUrl(urlInput, true)}
                className="inline-flex min-h-[44px] min-w-0 flex-auto cursor-pointer touch-manipulation items-center justify-center gap-1 whitespace-nowrap rounded-xl bg-gradient-to-r from-indigo-500 to-violet-600 px-2 py-2.5 text-[11px] font-semibold text-white shadow-md shadow-indigo-500/20 transition hover:from-indigo-400 hover:to-violet-500 disabled:cursor-not-allowed disabled:opacity-50 sm:gap-1.5 sm:px-3.5 sm:text-xs @min-[620px]:flex-none"
              >
                {resolvingBatch ? (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                ) : (
                  <Play className="h-3.5 w-3.5 shrink-0 fill-current" />
                )}
                <span>{t('Phát ngay')}</span>
              </button>

              <button
                type="button"
                data-testid="add-queue-btn"
                disabled={!canControl || resolvingBatch}
                onClick={() => submitMusicUrl(urlInput, false)}
                title={t('Thêm vào hàng chờ')}
                aria-label={t('Thêm vào hàng chờ')}
                className="inline-flex min-h-[44px] min-w-0 flex-auto cursor-pointer touch-manipulation items-center justify-center gap-1 whitespace-nowrap rounded-xl border border-slate-700 bg-slate-800/90 px-2 py-2.5 text-[11px] font-semibold text-slate-100 transition hover:border-slate-600 hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-50 sm:gap-1.5 sm:px-3.5 sm:text-xs @min-[620px]:flex-none"
              >
                <Plus className="h-3.5 w-3.5 shrink-0" />
                <span>{t('Hàng chờ')}</span>
              </button>

              <input
                ref={fileInputRef}
                type="file"
                data-testid="upload-audio-input"
                accept=".mp3,.wav,.m4a,.ogg,.aac,.flac,audio/*"
                onChange={(e) => void handleUploadFileChange(e)}
                className="hidden"
              />
              <button
                type="button"
                data-testid="upload-audio-btn"
                disabled={uploadingFile || !canControl}
                onClick={() => {
                  void unlockPlatformAudio();
                  fileInputRef.current?.click();
                }}
                className="inline-flex min-h-[44px] min-w-0 flex-auto cursor-pointer touch-manipulation items-center justify-center gap-1 whitespace-nowrap rounded-xl border border-slate-700/90 bg-slate-900 px-2 py-2.5 text-[11px] font-medium text-slate-200 transition hover:border-indigo-500/50 hover:text-white disabled:cursor-not-allowed disabled:opacity-55 sm:gap-1.5 sm:px-3.5 sm:text-xs @min-[620px]:flex-none"
              >
                {uploadingFile ? (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-indigo-400" />
                ) : (
                  <Upload className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
                )}
                <span>{uploadingFile ? t('Đang tải...') : t('Tải file nhạc')}</span>
              </button>
            </div>
          </form>

          {feedback && (
            <div
              data-testid="add-music-feedback"
              role={feedback.kind === 'error' ? 'alert' : 'status'}
              className={`rounded-xl border px-3 py-2 text-xs ${
                feedback.kind === 'error'
                  ? 'border-rose-500/30 bg-rose-500/10 text-rose-200'
                  : 'border-indigo-500/30 bg-indigo-500/10 text-indigo-200'
              }`}
            >
              {t(feedback.text)}
            </div>
          )}
        </div>

        {!queueBesideVideo && renderQueue()}

        {/* Persistent Music Library, Custom Playlists (Shuffle/Loop) & Play-Count Stats */}
        <LibraryPanel
          library={library}
          currentUserName={nickname?.trim() || t('Bạn')}
          currentTrack={currentTrack}
          canControlPlayback={canControl}
          onPlayTrack={handlePlayLibraryTrack}
          onQueueTrack={handleQueueLibraryTrack}
          onPlayPlaylist={handlePlayLibraryPlaylist}
        />
      </div>
    </section>
  );
}

export default PlayerWorkspace;
