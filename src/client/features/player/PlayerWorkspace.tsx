import React from 'react';
import { Disc3, ListMusic, Radio } from 'lucide-react';
import { useRoom } from '../../context/RoomContext.js';

export function PlayerWorkspace(): React.ReactElement {
  const { room, rttMs } = useRoom();
  const currentTrack = room?.playback.currentTrack ?? null;
  const queueCount = room?.queue.length ?? 0;

  return (
    <section
      aria-label="Không gian phát nhạc đồng bộ"
      className="flex flex-col gap-5 rounded-2xl border border-slate-800/80 bg-slate-900/70 p-6 shadow-xl backdrop-blur"
    >
      <div className="flex items-center justify-between border-b border-slate-800 pb-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-500/15 text-indigo-400">
            <Disc3 className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-slate-100">Trình phát nhạc đồng bộ</h2>
            <p className="text-xs text-slate-400">
              Hỗ trợ YouTube, SoundCloud, MP3/WAV trực tiếp & tải tệp lên
            </p>
          </div>
        </div>
        <span
          data-testid="sync-status-badge"
          className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-300"
        >
          <Radio className="h-3.5 w-3.5" />
          Đồng bộ trực tiếp · RTT {rttMs}ms
        </span>
      </div>

      <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-800 bg-slate-950/60 px-6 py-12 text-center">
        {currentTrack ? (
          <>
            <p className="text-lg font-semibold text-white">{currentTrack.title}</p>
            <p className="mt-1 text-sm text-slate-400">
              {currentTrack.artist ?? currentTrack.sourceType} · Thêm bởi {currentTrack.addedBy}
            </p>
          </>
        ) : (
          <>
            <p className="text-sm font-medium text-slate-300">
              Chưa có bài nhạc nào đang phát trong phòng
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Dán link nhạc hoặc chọn nhạc mẫu để tất cả thành viên cùng thưởng thức
            </p>
          </>
        )}
      </div>

      <div className="flex items-center justify-between text-xs text-slate-400">
        <span className="inline-flex items-center gap-1.5">
          <ListMusic className="h-4 w-4 text-slate-500" />
          Hàng chờ hiện tại: {queueCount} bài
        </span>
      </div>
    </section>
  );
}

export default PlayerWorkspace;
