import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Disc3,
  Eye,
  EyeOff,
  ListMusic,
  Loader2,
  Music2,
  Pause,
  Play,
  Plus,
  Radio,
  RefreshCw,
  SkipForward,
  Sparkles,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useRoom } from '../../context/RoomContext.js';
import { unlockPlatformAudio } from '../../lib/platformAudio.js';
import type {
  DemoTrack,
  DemoTracksResponse,
  QueueAddAck,
  TrackItem,
  UploadAudioResponse,
} from '../../../shared/types.js';
import type { AdapterFactory } from './adapters/index.js';
import { formatDurationMmSs, getSourceBadgeLabel } from './syncMath.js';
import { useSyncedPlayback } from './useSyncedPlayback.js';

export interface PlayerWorkspaceProps {
  adapterFactory?: AdapterFactory;
}

interface FeedbackNotice {
  kind: 'info' | 'error';
  text: string;
}

export function PlayerWorkspace({ adapterFactory }: PlayerWorkspaceProps = {}): React.ReactElement {
  const { socket, room, roomId, rttMs, clockOffsetMs, audioDuckingFactor } = useRoom();

  const stageContainerRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const feedbackTimerRef = useRef<number | null>(null);

  const playback = room?.playback ?? null;
  const currentTrack = playback?.currentTrack ?? null;
  const queue: TrackItem[] = room?.queue ?? [];
  const isPlaying = playback?.isPlaying ?? false;
  const isTabStream = currentTrack?.sourceType === 'tab-stream';
  const isYouTube = currentTrack?.sourceType === 'youtube';

  const {
    localPositionSec,
    durationSec,
    userVolume,
    isMuted,
    autoplayBlocked,
    resyncFlash,
    adapterError,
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
  });

  const [urlInput, setUrlInput] = useState<string>('');
  const [demoTracks, setDemoTracks] = useState<DemoTrack[]>([]);
  const [uploadingFile, setUploadingFile] = useState<boolean>(false);
  const [showYouTubeVideo, setShowYouTubeVideo] = useState<boolean>(true);
  const [thumbFailedTrackId, setThumbFailedTrackId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<FeedbackNotice | null>(null);

  const showNotice = useCallback((kind: 'info' | 'error', text: string) => {
    setFeedback({ kind, text });
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current);
    }
    feedbackTimerRef.current = window.setTimeout(() => {
      setFeedback(null);
      feedbackTimerRef.current = null;
    }, 4000);
  }, []);

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current);
      }
    };
  }, []);

  // Load 1-click demo tracks on mount
  useEffect(() => {
    if (typeof fetch !== 'function') return;
    let cancelled = false;
    const controller = new AbortController();

    void (async () => {
      try {
        const res = await fetch('/api/demo-tracks', { signal: controller.signal });
        if (!res || !res.ok) return;
        const data = (await res.json()) as Partial<DemoTracksResponse>;
        if (!cancelled && data.ok && Array.isArray(data.tracks)) {
          setDemoTracks(data.tracks);
        }
      } catch {
        // gracefully ignore when offline or unmocked in unit tests
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, []);

  const submitMusicUrl = useCallback(
    (rawUrl: string, playNow: boolean, meta?: Partial<DemoTrack>) => {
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

      setFeedback(null);
      const clearInput = trimmed === urlInput.trim();
      if (clearInput) {
        setUrlInput('');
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
    [socket, urlInput, currentTrack, showNotice]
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

  const handleSeekSliderChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const nextSec = Number(e.target.value);
    if (!Number.isFinite(nextSec)) return;
    seekToPosition(nextSec);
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

  const displayedPositionSec =
    effectiveDurationSec > 0
      ? Math.min(Math.max(0, localPositionSec), effectiveDurationSec)
      : Math.max(0, localPositionSec);

  const volumePercent = isMuted ? 0 : Math.round(userVolume * 100);
  const isDucked = audioDuckingFactor < 0.99;
  const showThumbnail =
    Boolean(currentTrack?.thumbnailUrl) && thumbFailedTrackId !== currentTrack?.id;

  return (
    <section
      aria-label="Không gian phát nhạc đồng bộ"
      className="flex flex-col gap-5 rounded-2xl border border-slate-800/80 bg-slate-900/75 p-5 shadow-xl backdrop-blur sm:p-6"
    >
      {/* Header & Live Sync Pill */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/90 pb-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500/25 to-violet-500/20 text-indigo-300 ring-1 ring-indigo-500/30">
            <Disc3 className={`h-5 w-5 ${isPlaying ? 'animate-spin-vinyl' : ''}`} />
          </div>
          <div>
            <h2 className="text-base font-semibold text-slate-100">Trình phát nhạc đồng bộ</h2>
            <p className="text-xs text-slate-400">
              Hỗ trợ YouTube, SoundCloud, MP3/WAV trực tiếp & tải tệp lên
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {resyncFlash && (
            <span
              data-testid="resync-indicator"
              className="inline-flex items-center gap-1 rounded-full border border-indigo-400/40 bg-indigo-500/15 px-2.5 py-1 text-[11px] font-medium text-indigo-200"
            >
              <RefreshCw className="h-3 w-3 animate-spin" />
              Đã đồng bộ lại
            </span>
          )}
          <span
            data-testid="sync-status-badge"
            className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-300"
          >
            <Radio className="h-3.5 w-3.5" />
            Đồng bộ trực tiếp · RTT {rttMs}ms
          </span>
        </div>
      </div>

      {/* Browser Autoplay Blocked Unlock Banner */}
      {autoplayBlocked && (
        <div
          role="alert"
          className="flex flex-col items-center justify-between gap-3 rounded-2xl border border-amber-400/40 bg-gradient-to-r from-amber-500/20 via-indigo-500/20 to-violet-500/20 p-4 shadow-lg sm:flex-row"
        >
          <div className="text-center sm:text-left">
            <p className="text-sm font-semibold text-amber-200">
              Trình duyệt đang tạm khóa tự động phát âm thanh
            </p>
            <p className="mt-0.5 text-xs text-slate-300">
              Nhấn nút bên dưới để mở khóa loa và nhảy tới đúng giây nhạc cả phòng đang nghe.
            </p>
          </div>
          <button
            type="button"
            data-testid="unlock-audio-btn"
            onClick={() => void unlockAudio()}
            className="min-h-[44px] w-full shrink-0 cursor-pointer touch-manipulation rounded-xl bg-amber-400 px-4 py-2.5 text-xs font-bold text-slate-950 shadow-md transition hover:bg-amber-300 sm:w-auto"
          >
            🔊 Nhấn để bật âm thanh &amp; đồng bộ ngay
          </button>
        </div>
      )}

      {/* Add Music Bar */}
      <div className="space-y-3 rounded-2xl border border-slate-800/80 bg-slate-950/60 p-4">
        <form onSubmit={handleUrlFormSubmit} className="flex flex-col gap-2.5">
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              type="text"
              data-testid="music-url-input"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder="Dán link nhạc YouTube, SoundCloud hoặc link MP3/WAV trực tiếp..."
              aria-label="Đường dẫn bài nhạc"
              className="min-h-[44px] min-w-0 flex-1 rounded-xl border border-slate-700/80 bg-slate-900/90 px-3.5 py-2.5 text-base text-white placeholder-slate-500 outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/25 sm:text-sm"
            />

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="play-now-btn"
                onClick={() => submitMusicUrl(urlInput, true)}
                className="inline-flex min-h-[44px] flex-1 cursor-pointer touch-manipulation items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-indigo-500 to-violet-600 px-4 py-2.5 text-xs font-semibold text-white shadow-md shadow-indigo-500/20 transition hover:from-indigo-400 hover:to-violet-500 sm:flex-none"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                Phát ngay
              </button>

              <button
                type="button"
                data-testid="add-queue-btn"
                onClick={() => submitMusicUrl(urlInput, false)}
                className="inline-flex min-h-[44px] flex-1 cursor-pointer touch-manipulation items-center justify-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800/90 px-3.5 py-2.5 text-xs font-semibold text-slate-100 transition hover:border-slate-600 hover:bg-slate-700 sm:flex-none"
              >
                <Plus className="h-3.5 w-3.5" />
                Thêm vào hàng chờ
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
                disabled={uploadingFile}
                onClick={() => {
                  void unlockPlatformAudio();
                  fileInputRef.current?.click();
                }}
                className="inline-flex min-h-[44px] cursor-pointer touch-manipulation items-center justify-center gap-1.5 rounded-xl border border-slate-700/90 bg-slate-900 px-3.5 py-2.5 text-xs font-medium text-slate-200 transition hover:border-indigo-500/50 hover:text-white disabled:opacity-60"
              >
                {uploadingFile ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-400" />
                ) : (
                  <Upload className="h-3.5 w-3.5 text-indigo-400" />
                )}
                {uploadingFile ? 'Đang tải...' : 'Tải file nhạc'}
              </button>
            </div>
          </div>
        </form>

        {/* Demo Tracks Quick-Pick */}
        {demoTracks.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-400">
              <Sparkles className="h-3 w-3 text-indigo-400" />
              Thử nhanh nhạc mẫu:
            </span>
            {demoTracks.map((demo, idx) => (
              <button
                key={demo.url}
                type="button"
                data-testid={`demo-track-chip-${idx}`}
                onClick={() => submitMusicUrl(demo.url, true, demo)}
                className="cursor-pointer rounded-full border border-slate-700/80 bg-slate-900/90 px-2.5 py-1 text-[11px] font-medium text-slate-300 transition hover:border-indigo-500/60 hover:bg-indigo-500/15 hover:text-indigo-200"
              >
                🎵 {demo.title}
              </button>
            ))}
          </div>
        )}

        {(feedback || adapterError) && (
          <div
            role={feedback?.kind === 'error' || adapterError ? 'alert' : 'status'}
            className={`rounded-xl border px-3 py-2 text-xs ${
              feedback?.kind === 'error' || (!feedback && adapterError)
                ? 'border-rose-500/30 bg-rose-500/10 text-rose-200'
                : 'border-indigo-500/30 bg-indigo-500/10 text-indigo-200'
            }`}
          >
            {feedback ? feedback.text : adapterError}
          </div>
        )}
      </div>

      {/* Now Playing Stage Card */}
      <div className="relative overflow-hidden rounded-2xl border border-slate-800/90 bg-gradient-to-br from-slate-950 via-slate-900/95 to-indigo-950/30 p-5">
        {currentTrack ? (
          <div className="space-y-4">
            <div className="flex flex-col items-center gap-5 sm:flex-row sm:items-center">
              {/* Vinyl / Album Artwork */}
              <div className="relative flex h-28 w-28 shrink-0 items-center justify-center rounded-full border-4 border-slate-800 bg-gradient-to-tr from-slate-950 via-slate-800 to-slate-900 shadow-2xl">
                <div
                  data-testid="vinyl-artwork"
                  className={`relative flex h-full w-full items-center justify-center overflow-hidden rounded-full ${
                    isPlaying ? 'animate-spin-vinyl' : ''
                  }`}
                >
                  {showThumbnail ? (
                    <img
                      src={currentTrack.thumbnailUrl}
                      alt={currentTrack.title}
                      onError={() => setThumbFailedTrackId(currentTrack.id)}
                      className="h-full w-full object-cover opacity-90"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center bg-[radial-gradient(circle,_rgba(99,102,241,0.28)_0%,_rgba(15,23,42,0.95)_70%)]">
                      <Music2 className="h-8 w-8 text-indigo-300" />
                    </div>
                  )}
                  <div className="pointer-events-none absolute h-6 w-6 rounded-full border-2 border-slate-700 bg-slate-950 shadow-inner" />
                </div>
              </div>

              {/* Track Metadata & Badges */}
              <div className="min-w-0 flex-1 text-center sm:text-left">
                <div className="mb-2 flex flex-wrap items-center justify-center gap-2 sm:justify-start">
                  <span
                    data-testid="source-badge"
                    className="inline-flex items-center rounded-full border border-indigo-500/35 bg-indigo-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-200"
                  >
                    {getSourceBadgeLabel(currentTrack.sourceType)}
                  </span>
                  <span className="inline-flex items-center rounded-full border border-slate-700/80 bg-slate-900/80 px-2.5 py-0.5 text-[11px] text-slate-300">
                    Thêm bởi {currentTrack.addedBy}
                  </span>
                  {isYouTube && (
                    <button
                      type="button"
                      data-testid="toggle-youtube-video-btn"
                      onClick={() => setShowYouTubeVideo((prev) => !prev)}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-slate-700 bg-slate-800/90 px-2.5 py-0.5 text-[11px] font-medium text-slate-200 transition hover:border-indigo-500/50 hover:text-white"
                    >
                      {showYouTubeVideo ? (
                        <>
                          <EyeOff className="h-3 w-3" />
                          Ẩn video
                        </>
                      ) : (
                        <>
                          <Eye className="h-3 w-3" />
                          Hiện video
                        </>
                      )}
                    </button>
                  )}
                </div>

                <h3
                  data-testid="now-playing-title"
                  className="truncate text-lg font-bold tracking-tight text-white sm:text-xl"
                  title={currentTrack.title}
                >
                  {currentTrack.title}
                </h3>
                <p className="mt-0.5 truncate text-sm text-slate-400">
                  {currentTrack.artist ?? getSourceBadgeLabel(currentTrack.sourceType)}
                </p>

                {playback?.lastAction && (
                  <p
                    data-testid="last-action-note"
                    className="mt-2 inline-block rounded-lg bg-slate-900/90 px-2.5 py-1 text-xs text-slate-300 ring-1 ring-slate-800"
                  >
                    {playback.lastAction}
                  </p>
                )}
              </div>
            </div>

            {/* Live Tab Stream Equalizer Status */}
            {isTabStream && (
              <div
                data-testid="tab-stream-status"
                className="flex items-center justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-200"
              >
                <div className="flex items-center gap-2.5">
                  <div className="flex h-4 items-end gap-0.5" aria-hidden="true">
                    <span className="h-2 w-1 animate-pulse rounded-full bg-emerald-400" />
                    <span className="h-4 w-1 animate-bounce rounded-full bg-emerald-300" />
                    <span className="h-3 w-1 animate-pulse rounded-full bg-emerald-400" />
                    <span className="h-4 w-1 animate-bounce rounded-full bg-emerald-300" />
                  </div>
                  <span className="font-medium">
                    Đang nghe phát trực tiếp âm thanh Tab từ {currentTrack.addedBy}
                  </span>
                </div>
                <span className="rounded-md bg-emerald-500/20 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-emerald-300">
                  LIVE
                </span>
              </div>
            )}
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center py-8 text-center">
            <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl border border-slate-800 bg-slate-900/90 text-slate-400">
              <Disc3 className="h-7 w-7" />
            </div>
            <p className="text-sm font-medium text-slate-200">
              Chưa có bài nhạc nào đang phát trong phòng
            </p>
            <p className="mt-1 max-w-md text-xs text-slate-400">
              Dán link YouTube, SoundCloud, MP3/WAV, tải tệp nhạc lên hoặc bấm nhạc mẫu phía trên để
              cả phòng cùng nghe đồng bộ ngay lập tức.
            </p>
          </div>
        )}

        {/* Persistent Adapter Mount Stage (keeps <audio>, YT.Player & SC.Widget mounted cleanly) */}
        <div
          ref={stageContainerRef}
          data-testid="player-adapter-stage"
          className={
            isYouTube && showYouTubeVideo && currentTrack
              ? 'mt-4 aspect-video w-full overflow-hidden rounded-xl border border-slate-800 bg-black shadow-inner'
              : 'pointer-events-none h-0 w-0 overflow-hidden opacity-0'
          }
        />

        {/* Transport, Seek Bar & Local Volume Controls */}
        <div className="mt-5 space-y-3 border-t border-slate-800/80 pt-4">
          <div className="flex items-center gap-3">
            <input
              type="range"
              data-testid="seek-slider"
              aria-label="Thanh tua thời gian bài hát"
              min={0}
              max={sliderMaxSec}
              step={0.1}
              value={displayedPositionSec}
              disabled={!currentTrack || isTabStream}
              onChange={handleSeekSliderChange}
              className="nnc-touch-range h-2 flex-1 cursor-pointer touch-manipulation accent-indigo-500 disabled:cursor-not-allowed disabled:opacity-40"
            />
            <span
              data-testid="playback-time"
              className="shrink-0 font-mono text-xs text-slate-300"
            >
              {formatDurationMmSs(displayedPositionSec)} / {formatDurationMmSs(effectiveDurationSec)}
            </span>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                data-testid="play-pause-btn"
                disabled={(!currentTrack && queue.length === 0) || isTabStream}
                onClick={handlePlayPauseToggle}
                aria-label={isPlaying ? 'Tạm dừng' : 'Phát nhạc'}
                className="inline-flex min-h-[44px] cursor-pointer touch-manipulation items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white shadow-md transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-45"
              >
                {isPlaying ? (
                  <>
                    <Pause className="h-4 w-4 fill-current" />
                    <span>Tạm dừng</span>
                  </>
                ) : (
                  <>
                    <Play className="h-4 w-4 fill-current" />
                    <span>Phát</span>
                  </>
                )}
              </button>

              <button
                type="button"
                data-testid="skip-next-btn"
                disabled={!currentTrack && queue.length === 0}
                onClick={handleSkipNext}
                aria-label="Chuyển bài tiếp theo"
                className="inline-flex min-h-[44px] cursor-pointer touch-manipulation items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800/90 px-3.5 py-2.5 text-xs font-medium text-slate-200 transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-45"
              >
                <SkipForward className="h-4 w-4" />
                <span>Bài tiếp</span>
              </button>
            </div>

            {/* Local Music Volume & Voice Ducking Status */}
            <div className="flex items-center gap-2.5">
              {isDucked && (
                <span
                  data-testid="ducking-active-badge"
                  className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] text-emerald-300"
                >
                  Tự giảm nhạc khi nói
                </span>
              )}

              <button
                type="button"
                data-testid="music-mute-btn"
                onClick={toggleMute}
                aria-label={isMuted || volumePercent === 0 ? 'Bật tiếng nhạc' : 'Tắt tiếng nhạc'}
                className="inline-flex min-h-[44px] min-w-[44px] cursor-pointer touch-manipulation items-center justify-center rounded-lg border border-slate-800 bg-slate-900 p-2 text-slate-300 transition hover:border-slate-700 hover:text-white"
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
                aria-label="Âm lượng nhạc cục bộ"
                min={0}
                max={100}
                step={1}
                value={volumePercent}
                onChange={handleVolumeSliderChange}
                className="nnc-touch-range h-1.5 w-24 cursor-pointer touch-manipulation accent-indigo-500 sm:w-28"
              />
              <span className="w-9 text-right font-mono text-xs text-slate-400">
                {volumePercent}%
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Up Next Queue */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="inline-flex items-center gap-2 text-sm font-semibold text-slate-200">
            <ListMusic className="h-4 w-4 text-indigo-400" />
            Hàng chờ tiếp theo ({queue.length} bài)
          </h3>
        </div>

        <div
          data-testid="track-queue-list"
          className="flex flex-col gap-2 rounded-2xl border border-slate-800/80 bg-slate-950/50 p-3"
        >
          {queue.length === 0 ? (
            <p className="py-4 text-center text-xs text-slate-500">
              Hàng chờ đang trống. Hãy dán thêm link nhạc để tự động phát nối tiếp!
            </p>
          ) : (
            queue.map((item, idx) => (
              <div
                key={item.id}
                data-testid={`queue-item-${item.id}`}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800/80 bg-slate-900/80 px-3.5 py-2.5 transition hover:border-slate-700"
              >
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-slate-800 font-mono text-xs text-slate-400">
                    {idx + 1}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-slate-100" title={item.title}>
                      {item.title}
                    </p>
                    <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                      <span className="rounded border border-slate-700/80 bg-slate-950/70 px-1.5 py-0.2 text-[10px] font-medium text-indigo-300">
                        {getSourceBadgeLabel(item.sourceType)}
                      </span>
                      {item.artist && <span>{item.artist}</span>}
                      <span>· Thêm bởi {item.addedBy}</span>
                      {typeof item.durationSec === 'number' && item.durationSec > 0 && (
                        <span>· {formatDurationMmSs(item.durationSec)}</span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    data-testid={`queue-play-${item.id}`}
                    onClick={() => handlePlayQueuedTrack(item.id)}
                    className="inline-flex min-h-[44px] cursor-pointer touch-manipulation items-center gap-1 rounded-lg bg-indigo-600/20 px-3 py-1.5 text-xs font-medium text-indigo-200 ring-1 ring-indigo-500/30 transition hover:bg-indigo-600 hover:text-white sm:min-h-[36px]"
                  >
                    <Play className="h-3 w-3 fill-current" />
                    Phát bài này
                  </button>
                  <button
                    type="button"
                    data-testid={`queue-remove-${item.id}`}
                    onClick={() => handleRemoveQueuedTrack(item.id)}
                    className="inline-flex min-h-[44px] cursor-pointer touch-manipulation items-center gap-1 rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-1.5 text-xs text-slate-400 transition hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-300 sm:min-h-[36px]"
                  >
                    <Trash2 className="h-3 w-3" />
                    Xoá
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </section>
  );
}

export default PlayerWorkspace;
