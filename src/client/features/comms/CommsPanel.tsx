import React from 'react';
import { MessageSquare, Mic, Users } from 'lucide-react';
import { useRoom } from '../../context/RoomContext.js';

export function CommsPanel(): React.ReactElement {
  const { room } = useRoom();
  const participants = room?.participants ?? [];
  const messages = room?.messages ?? [];

  return (
    <aside
      aria-label="Giao tiếp phòng nghe nhạc"
      className="flex h-full flex-col gap-4 rounded-2xl border border-slate-800/80 bg-slate-900/70 p-5 shadow-xl backdrop-blur"
    >
      <div className="flex items-center justify-between border-b border-slate-800 pb-3">
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
          <Mic className="h-4 w-4 text-emerald-400" />
          <span>Voice Chat & Trò chuyện</span>
        </div>
        <span className="inline-flex items-center gap-1 text-xs text-slate-400">
          <Users className="h-3.5 w-3.5" />
          {participants.length} thành viên
        </span>
      </div>

      <div
        data-testid="participants-list"
        className="flex flex-wrap gap-2 rounded-xl bg-slate-950/50 p-3"
      >
        {participants.map((p) => (
          <span
            key={p.socketId}
            className="inline-flex items-center gap-1.5 rounded-full border border-slate-800 bg-slate-900 px-3 py-1 text-xs text-slate-200"
          >
            <span className="h-2 w-2 rounded-full bg-emerald-400" />
            {p.nickname}
          </span>
        ))}
      </div>

      <div
        data-testid="chat-message-list"
        className="flex flex-1 flex-col gap-2 overflow-y-auto rounded-xl bg-slate-950/50 p-3 text-xs text-slate-300"
      >
        {messages.length === 0 ? (
          <p className="flex items-center gap-1.5 text-slate-500">
            <MessageSquare className="h-3.5 w-3.5" />
            Chưa có tin nhắn nào trong phòng.
          </p>
        ) : (
          messages.map((m) => (
            <div key={m.id} className="text-slate-300">
              <span className="font-semibold text-indigo-300">{m.senderName}: </span>
              <span>{m.text}</span>
            </div>
          ))
        )}
      </div>
    </aside>
  );
}

export default CommsPanel;
