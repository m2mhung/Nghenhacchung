import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Headphones,
  LogOut,
  Music2,
  Radio,
  Sparkles,
  Users,
  WifiOff,
} from 'lucide-react';
import { useRoom } from './context/RoomContext.js';
import { PlayerWorkspace } from './features/player/PlayerWorkspace.js';
import { CommsPanel } from './features/comms/CommsPanel.js';

function extractRoomCodeFromInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      const parsed = new URL(trimmed);
      const fromQuery = parsed.searchParams.get('room');
      if (fromQuery) return fromQuery.trim();
      const lastSeg = parsed.pathname.split('/').filter(Boolean).pop();
      return lastSeg ?? '';
    }
  } catch {
    // treat as plain room code
  }
  return trimmed;
}

export function App(): React.ReactElement {
  const {
    connected,
    reconnecting,
    roomId,
    nickname,
    room,
    joinRoom,
    createRoom,
    leaveRoom,
    updateNickname,
  } = useRoom();

  const [inviteRoomParam, setInviteRoomParam] = useState<string>(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      return params.get('room')?.trim() ?? '';
    } catch {
      return '';
    }
  });

  const [nicknameInput, setNicknameInput] = useState<string>(() => nickname || '');
  const [roomCodeInput, setRoomCodeInput] = useState<string>(() => inviteRoomParam);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedToast, setCopiedToast] = useState<boolean>(false);
  const [editingName, setEditingName] = useState<boolean>(false);
  const [editNameValue, setEditNameValue] = useState<string>('');
  const [mobileTab, setMobileTab] = useState<'player' | 'comms'>('player');

  useEffect(() => {
    if (!nicknameInput && nickname) {
      setNicknameInput(nickname);
    }
  }, [nickname, nicknameInput]);

  const handleCreateRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    const display = nicknameInput.trim() || 'Bạn nghe nhạc';
    setSubmitting(true);
    const result = await createRoom(display);
    setSubmitting(false);
    if (!result.ok) {
      setErrorMsg(result.error ?? 'Không thể tạo phòng nghe nhạc mới.');
    }
  };

  const handleJoinRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    const targetCode = extractRoomCodeFromInput(inviteRoomParam || roomCodeInput);
    if (!targetCode) {
      setErrorMsg('Vui lòng nhập mã phòng hoặc dán link mời.');
      return;
    }
    const display = nicknameInput.trim() || 'Bạn nghe nhạc';
    setSubmitting(true);
    const result = await joinRoom(targetCode, display);
    setSubmitting(false);
    if (!result.ok) {
      setErrorMsg(result.error ?? 'Không thể tham gia phòng nghe nhạc.');
    }
  };

  const handleCopyInviteLink = async () => {
    if (!roomId) return;
    const inviteUrl = `${window.location.origin}/?room=${encodeURIComponent(roomId)}`;
    try {
      await navigator.clipboard.writeText(inviteUrl);
    } catch {
      // ignore clipboard errors in non-HTTPS contexts
    }
    setCopiedToast(true);
    window.setTimeout(() => setCopiedToast(false), 2400);
  };

  const handleSaveNickname = (e: React.FormEvent) => {
    e.preventDefault();
    if (editNameValue.trim()) {
      updateNickname(editNameValue.trim());
    }
    setEditingName(false);
  };

  // Landing / Onboarding Screen
  if (!room || !roomId) {
    return (
      <div className="relative flex min-h-screen flex-col items-center justify-center overflow-hidden bg-slate-950 px-4 py-12 text-slate-100">
        <div className="pointer-events-none absolute -top-40 left-1/2 h-96 w-96 -translate-x-1/2 rounded-full bg-indigo-600/20 blur-3xl" />
        <div className="pointer-events-none absolute bottom-0 right-10 h-72 w-72 rounded-full bg-emerald-500/10 blur-3xl" />

        <div className="relative z-10 w-full max-w-md rounded-3xl border border-slate-800/90 bg-slate-900/85 p-8 shadow-2xl backdrop-blur-xl">
          <div className="mb-6 flex flex-col items-center text-center">
            <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-500 to-violet-600 text-white shadow-lg shadow-indigo-500/30">
              <Headphones className="h-7 w-7" />
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-white">NgheNhacChung</h1>
            <p className="mt-1.5 text-sm text-slate-400">
              Phòng nghe nhạc đồng bộ thời gian thực, trò chuyện & Voice Chat trực tiếp cùng bạn bè
            </p>
          </div>

          <div className="space-y-5">
            <div>
              <label
                htmlFor="nickname-input"
                className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-slate-400"
              >
                Biệt danh của bạn
              </label>
              <input
                id="nickname-input"
                data-testid="nickname-input"
                type="text"
                maxLength={32}
                value={nicknameInput}
                onChange={(e) => setNicknameInput(e.target.value)}
                placeholder="Ví dụ: Minh, Lan..."
                className="w-full rounded-xl border border-slate-700/80 bg-slate-950/80 px-4 py-3 text-sm text-white placeholder-slate-500 outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/30"
              />
            </div>

            {inviteRoomParam ? (
              <form onSubmit={handleJoinRoom} className="space-y-3">
                <div className="rounded-xl border border-indigo-500/30 bg-indigo-500/10 px-4 py-3 text-xs text-indigo-200">
                  Bạn được mời vào phòng <strong className="font-semibold">#{inviteRoomParam}</strong>
                </div>
                <button
                  type="submit"
                  data-testid="join-room-submit"
                  disabled={submitting}
                  className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-indigo-500 to-violet-600 px-5 py-3.5 text-sm font-semibold text-white shadow-lg shadow-indigo-500/25 transition hover:from-indigo-400 hover:to-violet-500 disabled:opacity-60"
                >
                  <Music2 className="h-4 w-4" />
                  {submitting
                    ? 'Đang kết nối...'
                    : `Vào phòng ${inviteRoomParam} & Bật âm thanh`}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setInviteRoomParam('');
                    setRoomCodeInput('');
                  }}
                  className="w-full text-center text-xs text-slate-400 underline-offset-2 hover:text-slate-200 hover:underline"
                >
                  Hoặc tạo một phòng nghe nhạc mới
                </button>
              </form>
            ) : (
              <>
                <button
                  type="button"
                  data-testid="create-room-btn"
                  disabled={submitting}
                  onClick={handleCreateRoom}
                  className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-indigo-500 to-violet-600 px-5 py-3.5 text-sm font-semibold text-white shadow-lg shadow-indigo-500/25 transition hover:from-indigo-400 hover:to-violet-500 disabled:opacity-60"
                >
                  <Sparkles className="h-4 w-4" />
                  {submitting ? 'Đang khởi tạo...' : 'Tạo phòng nghe nhạc mới'}
                </button>

                <div className="relative flex items-center py-1">
                  <div className="flex-grow border-t border-slate-800" />
                  <span className="mx-3 flex-shrink text-xs text-slate-500">
                    hoặc vào phòng có sẵn
                  </span>
                  <div className="flex-grow border-t border-slate-800" />
                </div>

                <form onSubmit={handleJoinRoom} className="flex gap-2">
                  <input
                    data-testid="room-code-input"
                    type="text"
                    value={roomCodeInput}
                    onChange={(e) => setRoomCodeInput(e.target.value)}
                    placeholder="Nhập mã phòng hoặc link mời..."
                    className="min-w-0 flex-1 rounded-xl border border-slate-700/80 bg-slate-950/80 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 outline-none transition focus:border-indigo-500"
                  />
                  <button
                    type="submit"
                    data-testid="join-room-submit"
                    disabled={submitting}
                    className="cursor-pointer rounded-xl border border-slate-700 bg-slate-800 px-4 py-2.5 text-sm font-semibold text-slate-100 transition hover:bg-slate-700 disabled:opacity-60"
                  >
                    Vào phòng
                  </button>
                </form>
              </>
            )}

            {errorMsg && (
              <p
                role="alert"
                className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300"
              >
                {errorMsg}
              </p>
            )}

            <div className="flex items-center justify-center gap-2 pt-1 text-xs text-slate-500">
              <span
                className={`h-2 w-2 rounded-full ${
                  connected ? 'bg-emerald-400' : 'bg-amber-400 animate-pulse'
                }`}
              />
              <span>
                {connected ? 'Máy chủ đồng bộ sẵn sàng' : 'Đang kết nối máy chủ đồng bộ...'}
              </span>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Active Listening Lounge Shell
  return (
    <div className="flex min-h-screen flex-col bg-slate-950 text-slate-100">
      {reconnecting && (
        <div
          role="status"
          className="flex items-center justify-center gap-2 bg-amber-500/20 px-4 py-2 text-xs font-medium text-amber-200"
        >
          <WifiOff className="h-3.5 w-3.5" />
          Đang kết nối lại phòng nghe nhạc và đồng bộ vị trí bài hát...
        </div>
      )}

      {/* Room Header */}
      <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-slate-950/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 text-white">
              <Headphones className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-bold tracking-tight text-white">NgheNhacChung</span>
                <span className="rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 font-mono text-xs text-indigo-300">
                  #{roomId}
                </span>
              </div>
              <p className="text-xs text-slate-400">{room.name}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div
              title="Số người đang trực tuyến trong phòng"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200"
            >
              <Users className="h-3.5 w-3.5 text-emerald-400" />
              <span data-testid="online-count">{room.participants.length}</span>
              <span className="hidden sm:inline text-slate-400">đang nghe</span>
            </div>

            {editingName ? (
              <form onSubmit={handleSaveNickname} className="flex items-center gap-1.5">
                <input
                  type="text"
                  maxLength={32}
                  value={editNameValue}
                  onChange={(e) => setEditNameValue(e.target.value)}
                  className="w-28 rounded-lg border border-indigo-500 bg-slate-900 px-2.5 py-1 text-xs text-white outline-none"
                  autoFocus
                />
                <button
                  type="submit"
                  className="rounded-lg bg-indigo-600 px-2.5 py-1 text-xs font-medium text-white"
                >
                  Lưu
                </button>
              </form>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setEditNameValue(nickname);
                  setEditingName(true);
                }}
                className="cursor-pointer rounded-xl border border-slate-800 bg-slate-900 px-3 py-1.5 text-xs text-slate-300 transition hover:border-slate-700 hover:text-white"
              >
                Bạn: <strong className="font-semibold text-white">{nickname}</strong>
              </button>
            )}

            <button
              type="button"
              data-testid="copy-invite-btn"
              onClick={handleCopyInviteLink}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:bg-indigo-500"
            >
              {copiedToast ? (
                <>
                  <Check className="h-3.5 w-3.5" />
                  <span>Đã sao chép link phòng!</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  <span>Sao chép link mời</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={leaveRoom}
              className="inline-flex cursor-pointer items-center gap-1 rounded-xl border border-slate-800 bg-slate-900 px-3 py-1.5 text-xs text-slate-400 transition hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-300"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Rời phòng</span>
            </button>
          </div>
        </div>

        {/* Mobile View Switcher (keeps both trees mounted to preserve audio & WebRTC) */}
        <div className="flex border-t border-slate-800/80 lg:hidden">
          <button
            type="button"
            onClick={() => setMobileTab('player')}
            className={`flex flex-1 items-center justify-center gap-1.5 py-2.5 text-xs font-semibold transition ${
              mobileTab === 'player'
                ? 'border-b-2 border-indigo-500 text-indigo-300'
                : 'text-slate-400'
            }`}
          >
            <Radio className="h-3.5 w-3.5" />
            Phát nhạc ({room.queue.length})
          </button>
          <button
            type="button"
            onClick={() => setMobileTab('comms')}
            className={`flex flex-1 items-center justify-center gap-1.5 py-2.5 text-xs font-semibold transition ${
              mobileTab === 'comms'
                ? 'border-b-2 border-indigo-500 text-indigo-300'
                : 'text-slate-400'
            }`}
          >
            <Users className="h-3.5 w-3.5" />
            Voice & Chat ({room.messages.length})
          </button>
        </div>
      </header>

      {/* Main Responsive 2-Column Vinyl Lounge Layout (NEVER unmounts PlayerWorkspace or CommsPanel) */}
      <main className="mx-auto grid w-full max-w-7xl flex-1 grid-cols-1 gap-6 px-4 py-6 sm:px-6 lg:grid-cols-12">
        <div
          className={`lg:col-span-7 xl:col-span-8 ${
            mobileTab === 'player' ? 'block' : 'hidden lg:block'
          }`}
        >
          <PlayerWorkspace />
        </div>
        <div
          className={`lg:col-span-5 xl:col-span-4 ${
            mobileTab === 'comms' ? 'block' : 'hidden lg:block'
          }`}
        >
          <CommsPanel />
        </div>
      </main>
    </div>
  );
}

export default App;
