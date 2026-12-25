import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Disc3,
  Headphones,
  LogOut,
  MoreHorizontal,
  Music2,
  Pencil,
  Radio,
  SlidersHorizontal,
  Sparkles,
  Users,
  WifiOff,
  X,
} from 'lucide-react';
import { useRoom } from './context/RoomContext';
import type { ChatMessage, RoomMeetingNotesState } from '../shared/types';
import { RoomSplitter } from './features/layout/RoomSplitter.js';
import { PlayerWorkspace } from './features/player/PlayerWorkspace';
import { NowPlayingEmblem } from './features/player/NowPlayingEmblem';
import {
  getParticipantRoleLabelVi,
  resolveEffectiveParticipantRole,
} from './features/player/syncMath';
import { CommsPanel } from './features/comms/CommsPanel';
import { WhiteboardLaunchButton } from './features/whiteboard/index.js';
import { StandaloneOfflineNotesHost } from './features/meeting-notes/StandaloneOfflineNotesHost.js';
import { OPEN_MEETING_MINUTES_MODAL_EVENT } from './features/meeting-notes';
import { InstallAppControl } from './features/pwa';
import { InviteQrButton, buildInviteUrl } from './features/invite';
import { ThemeFx, ThemePicker, ThemeQuickPick, setLivingRoomOnScreen, useRoomThemeSync } from './features/theme';
import { LivingRoom, PanelBar, useRoomLayout } from './features/living-room/index.js';
import { useShareMyAvatar } from './features/avatar/avatarStore.js';
import { copyText } from './lib/copyText.js';
import { unlockPlatformAudio } from './lib/platformAudio';

import { LanguageSwitch, t, useLang } from './i18n/index.js';
import { AccountButton, useAccount } from './features/account/index.js';
import { WakeLockControl } from './features/wake-lock/index.js';
import { SleepTimerControl, useSleepTimer } from './features/sleep-timer/index.js';
const NICKNAME_STORAGE_KEY = 'nnc_nickname';

const RESERVED_PATH_SEGMENTS = new Set([
  'api',
  'assets',
  'demo-tracks',
  'icons',
  'uploads',
  'socket.io',
  'sw.js',
  'manifest.webmanifest',
  'index.html',
  'favicon.ico',
  'robots.txt',
]);

export function readInviteRoomFromSearch(search: string): string {
  try {
    const params = new URLSearchParams(search);
    return params.get('room')?.trim() ?? '';
  } catch {
    return '';
  }
}

export function readInviteRoomFromPathname(pathname: string): string {
  if (!pathname || typeof pathname !== 'string') return '';
  const match = /^\/([^/]+)\/?$/.exec(pathname.trim());
  if (!match) return '';
  const rawSeg = match[1];
  if (!rawSeg || rawSeg.includes('.') || RESERVED_PATH_SEGMENTS.has(rawSeg.toLowerCase())) {
    return '';
  }
  let decoded = '';
  try {
    decoded = decodeURIComponent(rawSeg).trim();
  } catch {
    return '';
  }
  if (
    !decoded ||
    decoded.includes('/') ||
    decoded.includes('.') ||
    RESERVED_PATH_SEGMENTS.has(decoded.toLowerCase())
  ) {
    return '';
  }
  return /^[a-z0-9][a-z0-9-_]{1,47}$/i.test(decoded) ? decoded : '';
}

export function readInviteRoomFromLocation(
  loc?: { pathname?: string; search?: string }
): string {
  const target = loc ?? (typeof window !== 'undefined' ? window.location : undefined);
  if (!target) return '';
  const fromSearch = readInviteRoomFromSearch(target.search ?? '');
  if (fromSearch) return fromSearch;
  return readInviteRoomFromPathname(target.pathname ?? '');
}

export function extractRoomCodeFromInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';

  if (trimmed.startsWith('?') || trimmed.startsWith('/')) {
    try {
      const parsed = new URL(trimmed, 'http://localhost');
      const fromQuery = parsed.searchParams.get('room');
      if (fromQuery && fromQuery.trim()) {
        return fromQuery.trim();
      }
      const fromPath = readInviteRoomFromPathname(parsed.pathname);
      if (fromPath) {
        return fromPath;
      }
      const lastSeg = parsed.pathname.split('/').filter(Boolean).pop();
      if (lastSeg) {
        const fallbackPath = readInviteRoomFromPathname(`/${lastSeg}`);
        if (fallbackPath) return fallbackPath;
      }
      return '';
    } catch {
      // fall through
    }
  }

  if (
    !/\s/.test(trimmed) &&
    (/^https?:\/\//i.test(trimmed) ||
      trimmed.includes('/') ||
      /[?&]room=/i.test(trimmed))
  ) {
    try {
      const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
      const parsed = new URL(candidate);
      const fromQuery = parsed.searchParams.get('room');
      if (fromQuery && fromQuery.trim()) {
        return fromQuery.trim();
      }
      const fromPath = readInviteRoomFromPathname(parsed.pathname);
      if (fromPath) {
        return fromPath;
      }
      const lastSeg = parsed.pathname.split('/').filter(Boolean).pop();
      if (lastSeg) {
        const fallbackPath = readInviteRoomFromPathname(`/${lastSeg}`);
        if (fallbackPath) return fallbackPath;
      }
      return '';
    } catch {
      // fall through to plain room code
    }
  }

  return trimmed.replace(/^#+/, '').trim();
}

function readStoredNickname(): string {
  try {
    return window.localStorage.getItem(NICKNAME_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

function writeStoredNickname(value: string): void {
  try {
    window.localStorage.setItem(NICKNAME_STORAGE_KEY, value);
  } catch {
    // ignore storage errors in restricted environments
  }
}

export function updateBrowserRoomUrl(nextRoomId: string | null): void {
  try {
    const url = new URL(window.location.href);
    const before = url.toString();
    if (nextRoomId) {
      url.pathname = `/${encodeURIComponent(nextRoomId)}`;
      url.searchParams.delete('room');
    } else {
      url.pathname = '/';
      url.searchParams.delete('room');
    }
    const after = url.toString();
    if (after !== before) {
      window.history.replaceState({}, '', after);
    }
  } catch {
    // ignore URL errors in synthetic environments
  }
}

export function App(): React.ReactElement {
  // Re-render the whole tree (without remounting players) when the language changes.
  const [lang] = useLang();
  const {
    socket,
    connected,
    reconnecting,
    roomId,
    userId,
    nickname,
    room,
    joinRoom,
    createRoom,
    leaveRoom,
    updateNickname,
    setRoomTheme,
  } = useRoom();

  const activeRoomId = room?.roomId ?? roomId;
  const isInsideRoom = Boolean(room && activeRoomId);
  const living = useRoomLayout() === 'living' && isInsideRoom;
  useShareMyAvatar();
  useLayoutEffect(() => {
    setLivingRoomOnScreen(living);
    return () => setLivingRoomOnScreen(false);
  }, [living]);
  const sleepTimer = useSleepTimer();

  const myRole = useMemo(() => {
    if (!room) return 'member' as const;
    const self = room.participants.find(
      (p) => (socket?.id && p.socketId === socket.id) || (userId && p.userId === userId)
    );
    return resolveEffectiveParticipantRole(room, self);
  }, [room, socket, userId]);

  const { setRoomThemeEnabled, setRoomThemeAllowMembers } = useRoomThemeSync({
    room: room ?? null,
    isHost: myRole === 'host',
    setRoomTheme,
  });

  const [inviteRoomParam, setInviteRoomParam] = useState<string>(() =>
    readInviteRoomFromLocation(window.location)
  );
  const [nicknameInput, setNicknameInput] = useState<string>(
    () => nickname || readStoredNickname()
  );
  // Signed in with Google and no nickname yet: use the account's name.
  const account = useAccount();
  const accountName = account.user?.displayName ?? '';
  useEffect(() => {
    if (!accountName) return;
    setNicknameInput((prev) => (prev.trim() ? prev : accountName.slice(0, 32)));
  }, [accountName]);

  const [roomCodeInput, setRoomCodeInput] = useState<string>(() =>
    readInviteRoomFromLocation(window.location)
  );
  const [offlineNotesOpen, setOfflineNotesOpen] = useState(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedToast, setCopiedToast] = useState<boolean>(false);
  const [uncopiedLink, setUncopiedLink] = useState<string | null>(null);
  const [utilitiesMenuOpen, setUtilitiesMenuOpen] = useState(false);
  const utilitiesButton = useRef<HTMLButtonElement>(null);
  const utilitiesPanel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!utilitiesMenuOpen) return;
    function dismiss(event: MouseEvent) {
      const target = event.target;
      if (!(target instanceof Element) || utilitiesButton.current?.contains(target) ||
          utilitiesPanel.current?.contains(target)) return;
      // Timer, theme and account dialogs render outside the header via portals.
      if (target.closest('[data-testid="sleep-timer-popover"], [data-testid="sleep-timer-backdrop"], [data-testid="theme-picker-backdrop"], [role="dialog"]')) return;
      setUtilitiesMenuOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      setUtilitiesMenuOpen(false);
      utilitiesButton.current?.focus();
    }
    document.addEventListener('click', dismiss, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('click', dismiss, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [utilitiesMenuOpen]);

  const [headerMenuOpen, setHeaderMenuOpen] = useState(false);
  const [editingName, setEditingName] = useState<boolean>(false);
  const [editNameValue, setEditNameValue] = useState<string>('');
  const [videoHost, setVideoHost] = useState<HTMLDivElement | null>(null);
  const [mobileTab, setMobileTab] = useState<'player' | 'comms'>('player');
  /** Living room: which side panel is open. */
  const [sidePanel, setSidePanel] = useState<'player' | 'comms' | null>(null);
  const shownTab = living ? sidePanel : mobileTab;
  const [unreadChatCount, setUnreadChatCount] = useState<number>(0);

  const wasInRoomRef = useRef<boolean>(isInsideRoom);
  const toastTimerRef = useRef<number | null>(null);
  const trackedRoomIdRef = useRef<string | null>(null);
  const seenMessageIdsRef = useRef<Set<string>>(new Set());
  const shownTabRef = useRef(shownTab);
  shownTabRef.current = shownTab;

  // Track unseen peer 'user' chat messages across both Socket.IO and Vercel WebRTC P2P modes
  useEffect(() => {
    if (!room || !activeRoomId) {
      trackedRoomIdRef.current = null;
      seenMessageIdsRef.current.clear();
      setUnreadChatCount((prev) => (prev === 0 ? prev : 0));
      return;
    }

    // Entering a room or switching rooms: seed seenMessageIds with existing history and reset count
    if (trackedRoomIdRef.current !== activeRoomId) {
      trackedRoomIdRef.current = activeRoomId;
      seenMessageIdsRef.current = new Set(room.messages.map((msg) => msg.id));
      setUnreadChatCount((prev) => (prev === 0 ? prev : 0));
      return;
    }

    // Viewing Comms tab: mark all current messages as seen and keep unread count at 0
    if (shownTab === 'comms') {
      for (const msg of room.messages) {
        seenMessageIdsRef.current.add(msg.id);
      }
      setUnreadChatCount((prev) => (prev === 0 ? prev : 0));
      return;
    }

    // Viewing another tab (e.g. 'player'): increment only for newly arrived peer 'user' messages
    let newlyUnread = 0;
    for (const msg of room.messages) {
      if (seenMessageIdsRef.current.has(msg.id)) continue;
      seenMessageIdsRef.current.add(msg.id);
      if (
        msg.kind === 'user' &&
        msg.senderId !== userId &&
        (!socket?.id || msg.senderId !== socket.id)
      ) {
        newlyUnread += 1;
      }
    }

    if (newlyUnread > 0) {
      setUnreadChatCount((prev) => prev + newlyUnread);
    }
  }, [room, activeRoomId, shownTab, userId, socket?.id]);

  // Also subscribe to live 'chat:message' socket events (deduplicated via seenMessageIdsRef)
  useEffect(() => {
    if (!socket || !room || !activeRoomId) return;

    const handleLiveChatMessage = (msg: ChatMessage) => {
      if (!msg?.id || trackedRoomIdRef.current !== activeRoomId) return;
      if (msg.roomId && msg.roomId !== activeRoomId) return;
      if (seenMessageIdsRef.current.has(msg.id)) return;
      seenMessageIdsRef.current.add(msg.id);

      if (
        shownTabRef.current !== 'comms' &&
        msg.kind === 'user' &&
        msg.senderId !== userId &&
        (!socket.id || msg.senderId !== socket.id)
      ) {
        setUnreadChatCount((prev) => prev + 1);
      }
    };

    socket.on('chat:message', handleLiveChatMessage);
    return () => {
      socket.off('chat:message', handleLiveChatMessage);
    };
  }, [socket, room, activeRoomId, userId]);

  useEffect(() => {
    if (!nicknameInput && nickname) {
      setNicknameInput(nickname);
    }
  }, [nickname, nicknameInput]);

  // Keep /<roomId> synced when inside a room and reset to / on leave
  useEffect(() => {
    if (room && activeRoomId) {
      wasInRoomRef.current = true;
      updateBrowserRoomUrl(activeRoomId);
    } else if (wasInRoomRef.current) {
      wasInRoomRef.current = false;
      setInviteRoomParam('');
      setRoomCodeInput('');
      setEditingName(false);
      setCopiedToast(false);
      updateBrowserRoomUrl(null);
    }
  }, [room, activeRoomId]);

  // Sync invite location parameter on browser navigation while on landing screen
  useEffect(() => {
    if (isInsideRoom) return;
    const handlePopState = () => {
      const nextInvite = readInviteRoomFromLocation(window.location);
      setInviteRoomParam(nextInvite);
      setRoomCodeInput(nextInvite);
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [isInsideRoom]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const parsedPreviewCode = useMemo(() => {
    const raw = roomCodeInput.trim();
    if (!raw) return '';
    const extracted = extractRoomCodeFromInput(raw);
    if (extracted && extracted !== raw) {
      return extracted;
    }
    return '';
  }, [roomCodeInput]);

  const handleNicknameInputChange = (value: string) => {
    setNicknameInput(value);
    if (value.trim()) {
      writeStoredNickname(value.trim());
    }
  };

  const handleCreateRoom = async (e: React.FormEvent | React.MouseEvent) => {
    e.preventDefault();
    void unlockPlatformAudio();
    setErrorMsg(null);
    const display = nicknameInput.trim() || 'Bạn nghe nhạc';
    writeStoredNickname(display);
    setSubmitting(true);
    const result = await createRoom(display);
    setSubmitting(false);
    if (!result.ok) {
      setErrorMsg(result.error ?? 'Không thể tạo phòng nghe nhạc mới.');
    }
  };

  const handleJoinRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    void unlockPlatformAudio();
    setErrorMsg(null);
    const targetCode = extractRoomCodeFromInput(inviteRoomParam || roomCodeInput);
    if (!targetCode) {
      setErrorMsg('Vui lòng nhập mã phòng hoặc dán link mời hợp lệ.');
      return;
    }
    const display = nicknameInput.trim() || 'Bạn nghe nhạc';
    writeStoredNickname(display);
    setSubmitting(true);
    const result = await joinRoom(targetCode, display);
    setSubmitting(false);
    if (!result.ok) {
      setErrorMsg(result.error ?? 'Không thể tham gia phòng nghe nhạc.');
    }
  };

  const handleSwitchFromInviteToCreate = () => {
    setErrorMsg(null);
    setInviteRoomParam('');
    setRoomCodeInput('');
    updateBrowserRoomUrl(null);
  };

  const handleCopyInviteLink = async () => {
    if (!activeRoomId) return;
    const inviteUrl = buildInviteUrl(activeRoomId, window.location.origin);
    const copied = await copyText(inviteUrl);
    setCopiedToast(copied);
    setUncopiedLink(copied ? null : inviteUrl);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setCopiedToast(false);
      setUncopiedLink(null);
      toastTimerRef.current = null;
    }, copied ? 2600 : 15_000);
  };

  const handleLeaveRoom = () => {
    trackedRoomIdRef.current = null;
    seenMessageIdsRef.current.clear();
    setUnreadChatCount(0);
    setMobileTab('player');
    setSidePanel(null);
    setInviteRoomParam('');
    setRoomCodeInput('');
    setEditingName(false);
    setCopiedToast(false);
    setUncopiedLink(null);
    leaveRoom();
    updateBrowserRoomUrl(null);
  };

  const handleSelectCommsTab = () => {
    if (room) {
      for (const msg of room.messages) {
        seenMessageIdsRef.current.add(msg.id);
      }
    }
    shownTabRef.current = 'comms';
    setUnreadChatCount(0);
    if (living) setSidePanel('comms');
    else setMobileTab('comms');
  };

  const [liveRecordingOverride, setLiveRecordingOverride] = useState<boolean | null>(null);
  const lastRoomMeetingRef = useRef<RoomMeetingNotesState | undefined>(room?.meetingNotes);
  const activeRecordingOverride =
    room?.meetingNotes === lastRoomMeetingRef.current ? liveRecordingOverride : null;
  if (room?.meetingNotes !== lastRoomMeetingRef.current) {
    lastRoomMeetingRef.current = room?.meetingNotes;
    if (liveRecordingOverride !== null) {
      setLiveRecordingOverride(null);
    }
  }

  useEffect(() => {
    if (!socket || !room) return;
    const handleMeetingUpdated = (nextNotes: RoomMeetingNotesState) => {
      if (nextNotes && typeof nextNotes.isRecording === 'boolean') {
        setLiveRecordingOverride(nextNotes.isRecording);
      }
    };
    socket.on('meeting:updated', handleMeetingUpdated);
    return () => {
      socket.off('meeting:updated', handleMeetingUpdated);
    };
  }, [socket, room]);

  const isMeetingRecording = Boolean(
    activeRecordingOverride ?? room?.meetingNotes?.isRecording
  );

  const handleOpenMeetingMinutesFromHeader = () => {
    handleSelectCommsTab();
    window.dispatchEvent(
      new CustomEvent(OPEN_MEETING_MINUTES_MODAL_EVENT, {
        detail: { tab: 'minutes' },
      })
    );
  };

  const handleSaveNickname = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = editNameValue.trim();
    if (cleaned) {
      writeStoredNickname(cleaned);
      updateNickname(cleaned);
      setNicknameInput(cleaned);
    }
    setEditingName(false);
  };

  // Landing & Invite-Link Onboarding Screen
  if (!room || !activeRoomId) {
    return (
      <div className="studio-lounge-bg relative flex min-h-screen min-h-[100dvh] flex-col items-center justify-center overflow-hidden px-4 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] text-slate-100">
        <ThemeFx />
        {/* Studio ambient vinyl glow accents */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-36 left-1/2 h-[28rem] w-[28rem] -translate-x-1/2 rounded-full bg-indigo-500/15 blur-3xl"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-24 right-8 h-80 w-80 rounded-full bg-amber-500/10 blur-3xl"
        />

        <div className="relative z-10 my-8 w-full max-w-md rounded-3xl border border-slate-800/90 bg-slate-900/85 p-7 shadow-2xl shadow-black/60 backdrop-blur-xl sm:p-8">
          <div className="mb-6 flex flex-col items-center text-center">
            <div className="studio-vinyl-emblem relative mb-4 flex h-16 w-16 items-center justify-center rounded-full text-amber-300">
              <Headphones className="h-7 w-7 text-white drop-shadow" />
            </div>
            <span className="mb-1.5 inline-flex items-center gap-1.5 rounded-full border border-indigo-500/25 bg-indigo-500/10 px-3 py-0.5 text-[11px] font-medium tracking-wide text-indigo-300">
              <Disc3 className="h-3 w-3 text-amber-400" />
              Studio Vinyl Lounge
            </span>
            <h1 className="nnc-brand-title text-2xl font-bold tracking-tight text-white sm:text-[1.65rem]">{t('Nghe Nhạc Chung')}</h1>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-400">{t('Không gian nghe nhạc đồng bộ thời gian thực, trò chuyện & Voice Chat trực tiếp cùng bạn bè')}</p>
          </div>

          <div className="space-y-5">
            <div>
              <label
                htmlFor="nickname-input"
                className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-slate-300"
              >{t('Biệt danh hiển thị')}</label>
              <input
                id="nickname-input"
                data-testid="nickname-input"
                type="text"
                maxLength={32}
                value={nicknameInput}
                onChange={(e) => handleNicknameInputChange(e.target.value)}
                placeholder={t('Nhập tên của bạn (vd: Minh, Lan...)')}
                className="min-h-[44px] w-full rounded-xl border border-slate-700/80 bg-slate-950/85 px-4 py-3 text-base text-white placeholder-slate-500 outline-none transition focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/30 sm:text-sm"
              />
            </div>

            <AccountButton variant="card" />

            <ThemeQuickPick />
            <div className="-mt-2 flex justify-end">
              <LanguageSwitch />
            </div>

            {inviteRoomParam ? (
              <form onSubmit={handleJoinRoom} className="space-y-3.5">
                <div className="rounded-2xl border border-indigo-500/35 bg-gradient-to-br from-indigo-500/15 via-slate-900/90 to-amber-500/10 p-4">
                  <p className="text-xs font-medium text-indigo-200/90">{t('Lời mời tham gia phòng nghe nhạc trực tiếp')}</p>
                  <div className="mt-1.5 flex items-center justify-between gap-2">
                    <span
                      data-testid="invited-room-code"
                      className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-400/30 bg-slate-950/80 px-2.5 py-1 font-mono text-sm font-semibold text-amber-300"
                    >
                      #{inviteRoomParam}
                    </span>
                    <span className="text-[11px] text-slate-400">{t('Sẵn sàng đồng bộ')}</span>
                  </div>
                </div>

                <button
                  type="submit"
                  data-testid="join-room-submit"
                  disabled={submitting}
                  onClick={() => void unlockPlatformAudio()}
                  className="flex min-h-[44px] w-full cursor-pointer touch-manipulation items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-indigo-500 via-violet-500 to-indigo-600 px-5 py-3.5 text-sm font-semibold text-white shadow-lg shadow-indigo-500/25 transition hover:from-indigo-400 hover:via-violet-400 hover:to-indigo-500 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <Music2 className="h-4 w-4 shrink-0" />
                  <span>
                    {submitting
                      ? t('Đang kết nối vào phòng...')
                      : t(`Vào phòng ${inviteRoomParam} & Bật âm thanh`)}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={handleSwitchFromInviteToCreate}
                  className="min-h-[44px] w-full cursor-pointer touch-manipulation py-1 text-center text-xs text-slate-400 underline-offset-4 transition hover:text-slate-200 hover:underline sm:min-h-0"
                >{t('Hoặc tạo phòng mới / nhập mã phòng khác')}</button>
              </form>
            ) : (
              <>
                <button
                  type="button"
                  data-testid="create-room-btn"
                  disabled={submitting}
                  onClick={handleCreateRoom}
                  className="flex min-h-[44px] w-full cursor-pointer touch-manipulation items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-indigo-500 via-violet-500 to-indigo-600 px-5 py-3.5 text-sm font-semibold text-white shadow-lg shadow-indigo-500/25 transition hover:from-indigo-400 hover:via-violet-400 hover:to-indigo-500 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <Sparkles className="h-4 w-4 shrink-0 text-amber-200" />
                  <span>{submitting ? t('Đang khởi tạo...') : t('Tạo phòng nghe nhạc mới')}</span>
                </button>

                <div className="relative flex items-center py-0.5">
                  <div className="flex-grow border-t border-slate-800" />
                  <span className="mx-3 flex-shrink text-xs text-slate-500">{t('hoặc vào phòng có sẵn')}</span>
                  <div className="flex-grow border-t border-slate-800" />
                </div>

                <form onSubmit={handleJoinRoom} className="space-y-2">
                  <div className="flex gap-2">
                    <input
                      data-testid="room-code-input"
                      type="text"
                      value={roomCodeInput}
                      onChange={(e) => setRoomCodeInput(e.target.value)}
                      placeholder={t('Mã phòng hoặc link mời')}
                      aria-label={t('Mã phòng hoặc link mời')}
                      className="min-h-[44px] min-w-0 flex-1 rounded-xl border border-slate-700/80 bg-slate-950/85 px-3.5 py-2.5 text-base text-white placeholder-slate-500 outline-none transition focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/25 sm:text-sm"
                    />
                    <button
                      type="submit"
                      data-testid="join-room-submit"
                      disabled={submitting}
                      onClick={() => void unlockPlatformAudio()}
                      className="min-h-[44px] shrink-0 cursor-pointer touch-manipulation rounded-xl border border-slate-700 bg-slate-800/95 px-4 py-2.5 text-sm font-semibold text-slate-100 transition hover:border-indigo-500/50 hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-60"
                    >{t('Vào phòng')}</button>
                  </div>
                  {parsedPreviewCode && (
                    <p className="px-1 text-xs text-indigo-300">{t('Đã nhận diện mã phòng từ link mời:')}{' '}
                      <span className="font-mono font-semibold text-amber-300">
                        #{parsedPreviewCode}
                      </span>
                    </p>
                  )}
                </form>
              </>
            )}

            <button
              type="button"
              data-testid="open-offline-notes-btn"
              onClick={() => setOfflineNotesOpen(true)}
              className="flex min-h-[44px] w-full cursor-pointer flex-col gap-1 rounded-xl border border-indigo-400/60 bg-indigo-950/70 px-4 py-3 text-left text-sm font-semibold text-indigo-50 transition hover:bg-indigo-900 focus-visible:outline-2 focus-visible:outline-indigo-300"
            >
              <span>{t('📝 Ghi chú Offline & Live Stream')}</span>
              <span className="text-xs font-normal text-indigo-200">{t('Chép lời Tab video, file ghi âm hoặc mic không cần mạng')}</span>
            </button>
            <StandaloneOfflineNotesHost open={offlineNotesOpen} onClose={() => setOfflineNotesOpen(false)} />

            {errorMsg && (
              <p
                role="alert"
                className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200"
              >
                {t(errorMsg)}
              </p>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-4 text-xs text-slate-400">
              <div className="inline-flex items-center gap-2">
                <span
                  className={`h-2 w-2 rounded-full ${
                    connected ? 'bg-emerald-400 shadow-sm shadow-emerald-400/60' : 'animate-pulse bg-amber-400'
                  }`}
                />
                <span>
                  {connected ? t('Máy chủ đồng bộ sẵn sàng') : t('Đang kết nối máy chủ đồng bộ...')}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <InstallAppControl />
                <span className="text-[11px] text-slate-500">YouTube · SoundCloud · MP3 · Voice</span>
              </div>
            </div>
            <a
              data-testid="privacy-link"
              href={lang === 'en' ? '/privacy.html' : '/quyen-rieng-tu.html'}
              target="_blank"
              rel="noopener"
              className="-mt-3 -mb-3 flex min-h-[44px] w-fit items-center rounded-md text-xs text-slate-300 underline underline-offset-4 transition hover:text-white focus-visible:outline-2 focus-visible:outline-indigo-300"
            >
              {t('Quyền riêng tư')}
            </a>
          </div>
        </div>
      </div>
    );
  }

  // Active Studio Vinyl Lounge Shell
  return (
    <div className={`${living ? 'nnc-living' : 'studio-lounge-bg'} flex min-h-screen min-h-[100dvh] flex-col pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] text-slate-100 [@media(min-height:560px)]:h-[100dvh] [@media(min-height:560px)]:max-h-[100dvh] [@media(min-height:560px)]:overflow-hidden`}>
      {!living && <ThemeFx />}
      {/* Subtle Amber Reconnection Banner (never unmounts workspace) */}
      {reconnecting && (
        <div
          role="status"
          data-testid="reconnecting-banner"
          className="flex shrink-0 items-center justify-center gap-2 border-b border-amber-500/30 bg-amber-500/15 px-4 py-2 text-xs font-medium text-amber-200 backdrop-blur"
        >
          <WifiOff className="h-3.5 w-3.5 shrink-0 text-amber-300" />
          <span>{t('Mất kết nối tạm thời — đang tự động kết nối lại phòng nghe và đồng bộ vị trí nhạc...')}</span>
        </div>
      )}

      {/* Toast Notification for Invite Copy */}
      {copiedToast && (
        <div
          role="status"
          aria-live="polite"
          data-testid="copy-invite-toast"
          className="animate-studio-toast fixed top-16 right-4 z-50 flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-slate-900/95 px-4 py-2.5 text-xs font-semibold text-emerald-300 shadow-xl shadow-black/50 backdrop-blur-md sm:right-6"
        >
          <Check className="h-4 w-4 text-emerald-400" />
          <span>{t('Đã sao chép link mời!')}</span>
        </div>
      )}
      {uncopiedLink && (
        <div
          role="alert"
          data-testid="copy-invite-failed"
          className="fixed top-16 right-4 left-4 z-50 rounded-xl border border-amber-500/40 bg-slate-900/95 px-4 py-2.5 text-xs text-amber-200 shadow-xl shadow-black/50 sm:right-6 sm:left-auto"
        >
          <p className="font-semibold">{t('Trình duyệt không cho sao chép. Hãy chọn và chép link này:')}</p>
          <p className="mt-1 break-all text-slate-100 select-all">{uncopiedLink}</p>
        </div>
      )}

      {/* Active Room Studio Header */}
      <header className="sticky top-0 z-40 shrink-0 [@media(orientation:landscape)_and_(max-height:479px)]:static border-b border-slate-800/85 bg-slate-950/85 backdrop-blur-xl">
        <div className="mx-auto flex max-w-7xl 2xl:max-w-[92rem] min-[112.5rem]:max-w-[104rem] min-[137.5rem]:max-w-[min(94vw,170rem)] flex-wrap items-center justify-between gap-1.5 px-2.5 py-2.5 sm:flex-nowrap sm:gap-2 sm:px-3 sm:py-3 lg:gap-2 lg:px-4 lg:py-2">
          {/* Brand Logo & Room Code Badge */}
          <div className="flex min-w-0 flex-1 basis-0 items-center gap-1.5 sm:gap-2">
            <NowPlayingEmblem
              track={room.playback?.currentTrack}
              isPlaying={Boolean(room.playback?.isPlaying)}
              className="max-sm:h-8 max-sm:w-8 sm:max-md:hidden"
            />
            <div className="flex min-w-0 items-center gap-1 sm:gap-2">
              <span className="nnc-brand-title sm:max-md:hidden truncate text-[13px] font-bold tracking-tight text-white sm:text-base">{t('Nghe Nhạc Chung')}</span>
              <span
                title={t('Mã phòng hiện tại')}
                className="inline-flex max-w-[3.75rem] shrink-0 items-center gap-0.5 rounded-lg border border-indigo-500/35 bg-indigo-500/15 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-amber-300 sm:min-w-0 sm:max-w-full sm:shrink sm:gap-1 sm:px-2.5 sm:text-xs"
              >
                <span className="text-indigo-300/80 max-sm:hidden">#</span>
                <span data-testid="active-room-id" className="truncate">{activeRoomId}</span>
              </span>
            </div>
          </div>

          {/* Listener Count, Inline Nickname Editor, Copy Invite & Leave Controls.
              Phones: only the count, QR and a "⋯" toggle stay in the bar; the rest folds
              into a panel (hidden with CSS, never unmounted, so open editors keep state). */}
          <div className="ml-auto flex shrink-0 items-center gap-1 sm:hidden">
            <div
              title={t('Số người đang trực tuyến trong phòng')}
              className="inline-flex min-h-[40px] items-center gap-1 rounded-xl border border-slate-800 bg-slate-900/90 px-2 text-xs font-semibold text-white"
            >
              <Users className="h-3.5 w-3.5 text-emerald-400" />
              <span data-testid="online-count-mobile">{room.participants.length}</span>
            </div>
            <InviteQrButton roomId={activeRoomId} roomName={room.name} compact />
            <button
              type="button"
              data-testid="header-menu-btn"
              aria-expanded={headerMenuOpen}
              aria-controls="room-header-controls"
              aria-label={headerMenuOpen ? t('Thu gọn') : t('Thêm tuỳ chọn')}
              onClick={() => setHeaderMenuOpen((v) => !v)}
              className={`relative inline-flex h-10 w-10 cursor-pointer touch-manipulation items-center justify-center rounded-xl border transition ${
                headerMenuOpen
                  ? 'border-indigo-500/60 bg-indigo-500/15 text-white'
                  : sleepTimer.isActive
                    ? 'border-indigo-400/50 bg-slate-900/90 text-indigo-200'
                    : 'border-slate-800 bg-slate-900/90 text-slate-300'
              }`}
            >
              {headerMenuOpen ? <X className="h-4 w-4" /> : <MoreHorizontal className="h-4 w-4" />}
              {sleepTimer.isActive && !headerMenuOpen && (
                <span
                  aria-hidden="true"
                  data-testid="header-menu-sleep-dot"
                  className="pointer-events-none absolute top-1.5 right-1.5 h-1.5 w-1.5 rounded-full bg-indigo-400 ring-2 ring-slate-950"
                />
              )}
            </button>
          </div>

          {isMeetingRecording && (
            <button
              type="button"
              data-testid="header-meeting-recording-pill"
              onClick={handleOpenMeetingMinutesFromHeader}
              className="inline-flex min-h-[32px] w-full cursor-pointer touch-manipulation items-center justify-center gap-1.5 rounded-xl border border-rose-400/60 bg-rose-600 px-2.5 py-1 text-xs font-semibold text-white shadow-sm shadow-rose-600/25 transition hover:bg-rose-700 sm:min-h-[34px] sm:w-auto sm:shrink-0 sm:max-lg:w-9 sm:max-lg:px-0 sm:rounded-full sm:px-3"
            >
              <Radio aria-hidden className="hidden h-4 w-4 sm:max-lg:block" />
              <span className="animate-pulse truncate sm:max-lg:sr-only">{t('🔴 Đang ghi biên bản')}</span>
            </button>
          )}

          <div
            id="room-header-controls"
            data-testid="room-header-controls"
            data-open={headerMenuOpen ? 'true' : 'false'}
            className={`${
              headerMenuOpen ? 'flex' : 'hidden'
            } w-full flex-wrap items-center gap-2 border-t border-slate-800/70 pt-3 relative sm:flex sm:w-auto sm:flex-nowrap sm:items-center sm:gap-1.5 sm:border-0 sm:pt-0 lg:gap-2`}
          >
            <div
              title={t('Số người đang trực tuyến trong phòng')}
              className="hidden items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900/90 px-3 py-1.5 text-xs font-medium text-slate-200 sm:inline-flex"
            >
              <span className="h-2 w-2 rounded-full bg-emerald-400" />
              <Users className="h-3.5 w-3.5 text-emerald-400" />
              <span data-testid="online-count" className="font-semibold text-white">
                {room.participants.length}
              </span>
              <span className="sr-only">{t('người đang nghe')}</span>
            </div>

            {editingName ? (
              <form onSubmit={handleSaveNickname} className="flex items-center gap-1.5">
                <input
                  data-testid="edit-nickname-input"
                  type="text"
                  maxLength={32}
                  value={editNameValue}
                  onChange={(e) => setEditNameValue(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      setEditingName(false);
                    }
                  }}
                  aria-label={t('Đổi biệt danh hiển thị')}
                  className="w-28 rounded-lg border border-indigo-500 bg-slate-900 px-2.5 py-1 text-xs text-white outline-none focus:ring-2 focus:ring-indigo-500/30 sm:h-9 sm:w-20 md:w-24 lg:w-36"
                  autoFocus
                />
                <button
                  type="submit"
                  data-testid="save-nickname-btn"
                  className="cursor-pointer rounded-lg bg-indigo-600 px-2.5 py-1 text-xs font-semibold text-white transition hover:bg-indigo-500"
                >{t('Lưu')}</button>
                <button
                  type="button"
                  onClick={() => setEditingName(false)}
                  aria-label={t('Huỷ đổi tên')}
                  className="cursor-pointer rounded-lg border border-slate-700 bg-slate-900 p-1 text-slate-400 transition hover:text-slate-200"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </form>
            ) : (
              <button
                type="button"
                data-testid="edit-nickname-btn"
                onClick={() => {
                  setEditNameValue(nickname);
                  setEditingName(true);
                }}
                title={t('Nhấn để đổi biệt danh của bạn')}
                className="inline-flex min-h-[44px] cursor-pointer touch-manipulation items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900/90 px-3 py-1.5 text-xs text-slate-300 transition hover:border-indigo-500/40 hover:text-white sm:h-9 sm:min-h-[36px]"
              >
                <span className="sr-only">{t('Bạn:')}</span>
                <strong className="max-w-[6.5rem] truncate sm:max-md:max-w-12 lg:max-w-[8rem] font-semibold text-white">
                  {nickname}
                </strong>
                <span
                  data-testid="my-role-badge"
                  data-role={myRole}
                  className={`rounded-md border px-1.5 py-0.5 text-[10px] font-semibold ${
                    myRole === 'host'
                      ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                      : myRole === 'dj'
                        ? 'border-violet-500/40 bg-violet-500/15 text-violet-300'
                        : 'border-slate-700 bg-slate-800 text-slate-300'
                  }`}
                >
                  {t(getParticipantRoleLabelVi(myRole))}
                </span>
                <Pencil className="h-3 w-3 text-slate-400" />
              </button>
            )}

            <WhiteboardLaunchButton header onClick={() => setHeaderMenuOpen(false)} />
            <InstallAppControl className="sm:[&>button]:h-9 sm:max-lg:[&>button]:w-9 sm:max-lg:[&>button]:justify-center sm:max-lg:[&>button]:px-0 sm:max-lg:[&>button>span:last-child]:sr-only" />

            <InviteQrButton roomId={activeRoomId} roomName={room.name} className="hidden sm:inline-flex sm:h-9 sm:w-9 sm:justify-center sm:px-0 sm:[&>span]:sr-only" />

            <button
              type="button"
              data-testid="copy-invite-btn"
              title={t('Sao chép link mời')}
              onClick={handleCopyInviteLink}
              className="sm:h-9 sm:w-9 sm:justify-center sm:px-0 xl:w-auto xl:px-3 inline-flex min-h-[44px] cursor-pointer touch-manipulation items-center gap-1.5 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm shadow-indigo-500/20 transition hover:from-indigo-500 hover:to-violet-500 sm:min-h-[36px]"
            >
              {copiedToast ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-300" />
                  <span className="sm:max-xl:sr-only">{t('Đã sao chép link mời!')}</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  <span className="sm:max-xl:sr-only">{t('Sao chép link mời')}</span>
                </>
              )}
            </button>

            <button
              ref={utilitiesButton}
              type="button"
              data-testid="room-utilities-menu-btn"
              aria-label={t('Tiện ích phòng')}
              aria-haspopup="menu"
              aria-expanded={utilitiesMenuOpen}
              aria-controls="room-utilities-popover"
              onClick={() => setUtilitiesMenuOpen(open => !open)}
              className="relative hidden h-9 min-h-[36px] items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900/90 px-2.5 text-xs font-medium text-slate-200 hover:text-white aria-expanded:border-indigo-400 sm:inline-flex lg:px-3"
            >
              <SlidersHorizontal className="h-4 w-4" />
              <span className="hidden lg:inline">{t('Tiện ích')}</span>
              {(sleepTimer.isActive || account.user) && (
                <span data-testid="room-utilities-active-dot" className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-indigo-400" />
              )}
            </button>
            <div
              ref={utilitiesPanel}
              id="room-utilities-popover"
              data-testid="room-utilities-popover"
              className={`flex w-full flex-wrap items-center gap-2 sm:absolute sm:right-0 sm:top-full sm:z-40 sm:mt-2 sm:w-80 sm:flex-col sm:items-stretch sm:gap-3 sm:rounded-2xl sm:border sm:border-slate-700/90 sm:bg-slate-900/95 sm:p-3.5 sm:shadow-2xl sm:shadow-slate-950/70 sm:backdrop-blur-xl ${
                utilitiesMenuOpen ? 'sm:flex' : 'sm:hidden'
              }`}
            >
              <AccountButton variant="chip" />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <ThemePicker
                  onToggleRoomTheme={setRoomThemeEnabled}
                  onToggleAllowMembers={setRoomThemeAllowMembers}
                />
                <LanguageSwitch />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <SleepTimerControl currentTrack={room.playback?.currentTrack ?? null} />
                <WakeLockControl key={activeRoomId} />
              </div>
            </div>

            <button
              type="button"
              data-testid="leave-room-btn"
              title={t('Rời phòng')}
              onClick={handleLeaveRoom}
              className="sm:h-9 sm:w-9 sm:justify-center sm:px-0 inline-flex min-h-[44px] cursor-pointer touch-manipulation items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900/90 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-300 sm:min-h-[36px]"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span className="sm:sr-only">{t('Rời phòng')}</span>
            </button>
          </div>
        </div>

        {/* Mobile View Switcher (< 1024px) — toggles CSS display ONLY, never unmounts DOM */}
        {!living && <div
          role="tablist"
          aria-label={t('Chuyển đổi chế độ xem trên di động')}
          className="flex border-t border-slate-800/80 bg-slate-950/70 lg:hidden"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mobileTab === 'player'}
            data-testid="mobile-tab-player"
            onClick={() => setMobileTab('player')}
            className={`flex min-h-[44px] flex-1 cursor-pointer touch-manipulation items-center justify-center gap-2 py-2.5 text-xs font-semibold transition ${
              mobileTab === 'player'
                ? 'border-b-2 border-indigo-400 bg-indigo-500/10 text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <span>{t('🎵 Nghe nhạc')}</span>
            {room.queue.length > 0 && (
              <span className="rounded-full bg-indigo-500/20 px-1.5 py-0.5 text-[10px] text-indigo-300">
                {room.queue.length}
              </span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mobileTab === 'comms'}
            data-testid="mobile-tab-comms"
            onClick={handleSelectCommsTab}
            className={`flex min-h-[44px] flex-1 cursor-pointer touch-manipulation items-center justify-center gap-2 py-2.5 text-xs font-semibold transition ${
              mobileTab === 'comms'
                ? 'border-b-2 border-indigo-400 bg-indigo-500/10 text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <span>{t('💬 Trò chuyện & Voice')}</span>
            {isMeetingRecording && (
              <span
                data-testid="mobile-comms-recording-dot"
                aria-label={t('Đang ghi biên bản họp')}
                className="relative inline-flex h-2.5 w-2.5 shrink-0"
              >
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-rose-400 opacity-85" />
                <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-rose-500 ring-2 ring-slate-950" />
              </span>
            )}
            {unreadChatCount > 0 && (
              <span
                data-testid="mobile-comms-unread-badge"
                data-unread-count={unreadChatCount}
                aria-label={t(`${unreadChatCount} tin nhắn chưa đọc`)}
                className="inline-flex min-w-[20px] items-center justify-center rounded-full bg-rose-500 px-1.5 py-0.5 text-[11px] font-bold leading-none text-white shadow-md shadow-rose-500/40 ring-2 ring-slate-950"
              >
                {unreadChatCount > 99 ? '99+' : String(unreadChatCount)}
              </span>
            )}
          </button>
        </div>}
      </header>

      {/* Responsive 2-Column Studio Vinyl Lounge (~62% PlayerWorkspace / ~38% CommsPanel on >=1024px, draggable).
          CRITICAL: Uses CSS hidden/block so PlayerWorkspace and CommsPanel NEVER unmount!
          In the living room both are a side panel, so they keep their places in this list. */}
      <main className={living ? 'nnc-lr-main' : `mx-auto grid min-h-0 w-full max-w-7xl 2xl:max-w-[92rem] min-[112.5rem]:max-w-[104rem] min-[137.5rem]:max-w-[min(94vw,170rem)] flex-1 grid-cols-1 items-start gap-5 px-3 pt-3.5 pb-[calc(1.5rem+env(safe-area-inset-bottom))] sm:gap-6 sm:px-6 sm:pt-5 sm:pb-6 lg:gap-0 lg:px-4 lg:grid-cols-[clamp(30rem,calc(var(--nnc-split,62%)-0.6rem),calc(100%-22.5rem))_1rem_minmax(0,1fr)] lg:py-6 [@media(min-height:560px)]:grid-rows-[minmax(0,1fr)] [@media(min-height:560px)]:items-stretch [@media(min-height:560px)]:overflow-hidden [@media(min-height:560px)]:pt-2 [@media(min-height:560px)]:pb-0 sm:[@media(min-height:560px)]:py-2 lg:[@media(min-height:560px)]:py-1.5`}>
        {living && (
          <LivingRoom
            roomSize={room.participants.length}
            unreadChatCount={unreadChatCount}
            panel={sidePanel}
            onOpenMusic={() => setSidePanel('player')}
            onOpenChat={handleSelectCommsTab}
            onInvite={() => void handleCopyInviteLink()}
            onVideoHost={setVideoHost}
          />
        )}
        <div
          data-testid="player-workspace-pane"
          data-open={living ? sidePanel === 'player' : undefined}
          className={
            living ? 'nnc-lr-panel' : mobileTab === 'player'
              ? 'block min-h-0 min-w-0 [@media(min-height:560px)]:h-full'
              : 'hidden min-h-0 min-w-0 lg:block [@media(min-height:560px)]:h-full'
          }
        >
          <div className="flex h-full min-h-0 flex-col">
            {living && sidePanel === 'player' && <PanelBar title={t('Nhạc của phòng')} onClose={() => setSidePanel(null)} />}
            {!living && <div ref={setVideoHost} className="shrink-0 empty:hidden" />}
            <div className="min-h-0 flex-1 overflow-y-auto"><PlayerWorkspace /></div>
          </div>
        </div>
        {!living && <RoomSplitter />}
        <div
          data-testid="comms-panel-pane"
          data-open={living ? sidePanel === 'comms' : undefined}
          className={
            living ? 'nnc-lr-panel' : mobileTab === 'comms'
              ? 'block h-full min-h-0 min-w-0 overscroll-contain [scrollbar-width:thin] [@media(min-height:560px)]:h-full [@media(min-height:560px)]:overflow-y-auto'
              : 'hidden h-full min-h-0 min-w-0 overscroll-contain [scrollbar-width:thin] lg:block [@media(min-height:560px)]:h-full [@media(min-height:560px)]:overflow-y-auto'
          }
        >
          {living && sidePanel === 'comms' && <PanelBar title={t('Trò chuyện và công cụ')} onClose={() => setSidePanel(null)} />}
          <CommsPanel videoHost={videoHost} />
        </div>
      </main>

      {/* Subtle Studio Status Footer — hidden on mobile (<640px) to avoid truncation above bottom bar */}
      {!living && <footer
        data-testid="active-room-footer"
        className="hidden shrink-0 border-t border-slate-900/90 bg-slate-950/60 px-4 py-1.5 text-center text-[11px] text-slate-500 sm:block"
      >
        <span className="inline-flex items-center gap-1.5">
          <Radio className="h-3 w-3 text-indigo-400" />{t('Nghe Nhạc Chung · Cùng nghe, cùng trò chuyện')}</span>
      </footer>}
    </div>
  );
}

export default App;
