import { mergeBoardPatch } from '../../shared/whiteboardEngine.js';
import type { FileShareSendAck, ShareTeamFileResponse, ServerToClientEvents as RoomEvents } from '../../shared/types.js';
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { Socket } from 'socket.io-client';
import type {
  ChatMessage,
  ClientToServerEvents,
  CreateRoomResponse,
  MeetingActionAck,
  MeetingEntryAddPayload,
  MeetingMinutesUpdatePayload,
  MeetingSpeechLang,
  Participant,
  PlaybackState,
  RoomControlMode,
  RoomControlModeUpdatedPayload,
  RoomMeetingNotesState,
  RoomSetThemeAck,
  RoomSetThemePayload,
  RoomThemeUpdatedPayload,
  RoomJoinAck,
  RoomSetControlModeAck,
  RoomSetRoleAck,
  RoomSnapshot,
  RoomWhiteboardState,
  ServerToClientEvents,
  TrackItem,
  WhiteboardActionAck,
  WhiteboardCursorPayload,
  WhiteboardElementDeletePayload,
  WhiteboardElementUpsertPayload,
  WhiteboardPageAddPayload,
  WhiteboardSetConfigPayload,
  WhiteboardStickyResolvePayload,
  WhiteboardStickyVotePayload,
  WhiteboardUndoPayload,
} from '../../shared/types.js';
import { applyAvatars } from '../../shared/avatar.js';
import { computeFilteredClockSync } from '../features/player/syncMath.js';
import {
  type AdaptiveClientSocket,
  createAdaptiveSocket,
} from '../transport/createAdaptiveSocket.js';
import { sanitizeP2PRoomId } from '../transport/p2pSocketAdapter.js';

export type TypedClientSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

declare global {
  interface Window {
    __nncSetRoomControlMode?: (
      controlMode: RoomControlMode
    ) => Promise<{ ok: boolean; controlMode?: RoomControlMode; error?: string }>;
  }
}

export interface RoomContextValue {
  socket: TypedClientSocket | null;
  connected: boolean;
  reconnecting: boolean;
  roomId: string | null;
  userId: string;
  nickname: string;
  room: RoomSnapshot | null;
  /** Pictures people chose for the living room, by socket id. */
  avatars?: ReadonlyMap<string, string>;
  setAvatar?: (avatar: string | null) => Promise<boolean>;
  clockOffsetMs: number;
  rttMs: number;
  audioDuckingFactor: number;
  setAudioDuckingFactor: (factor: number) => void;
  shareTeamFile?: (file: File, comment?: string) => Promise<FileShareSendAck>;
  joinRoom: (
    targetRoomId: string,
    displayNickname: string
  ) => Promise<{ ok: boolean; room?: RoomSnapshot; error?: string }>;
  createRoom: (
    displayNickname: string,
    roomName?: string
  ) => Promise<{ ok: boolean; roomId?: string; room?: RoomSnapshot; error?: string }>;
  leaveRoom: () => void;
  updateNickname: (name: string) => void;
  setRoomControlMode?: (
    controlMode: RoomControlMode
  ) => Promise<{ ok: boolean; controlMode?: RoomControlMode; error?: string }>;
  setParticipantRole?: (
    targetSocketId: string,
    role: 'dj' | 'member'
  ) => Promise<{ ok: boolean; error?: string }>;
  setRoomTheme?: (payload: RoomSetThemePayload) => Promise<RoomSetThemeAck>;
  startMeetingRecording?: (lang?: MeetingSpeechLang) => Promise<MeetingActionAck>;
  stopMeetingRecording?: (autoGenerate?: boolean) => Promise<MeetingActionAck>;
  addMeetingTranscriptEntry?: (payload: MeetingEntryAddPayload) => Promise<MeetingActionAck>;
  generateMeetingMinutes?: () => Promise<MeetingActionAck>;
  updateMeetingMinutes?: (patch: MeetingMinutesUpdatePayload) => Promise<MeetingActionAck>;
  clearMeetingNotes?: () => Promise<MeetingActionAck>;
  requestWhiteboardSync?: () => Promise<WhiteboardActionAck>;
  upsertWhiteboardElement?: (payload: WhiteboardElementUpsertPayload) => Promise<WhiteboardActionAck>;
  deleteWhiteboardElement?: (payload: WhiteboardElementDeletePayload) => Promise<WhiteboardActionAck>;
  voteWhiteboardSticky?: (payload: WhiteboardStickyVotePayload) => Promise<WhiteboardActionAck>;
  resolveWhiteboardSticky?: (payload: WhiteboardStickyResolvePayload) => Promise<WhiteboardActionAck>;
  undoWhiteboard?: (payload?: WhiteboardUndoPayload) => Promise<WhiteboardActionAck>;
  addWhiteboardPage?: (payload?: WhiteboardPageAddPayload) => Promise<WhiteboardActionAck>;
  selectWhiteboardPage?: (pageId: string) => Promise<WhiteboardActionAck>;
  deleteWhiteboardPage?: (pageId: string) => Promise<WhiteboardActionAck>;
  clearWhiteboardPage?: (pageId?: string) => Promise<WhiteboardActionAck>;
  setWhiteboardConfig?: (payload: WhiteboardSetConfigPayload) => Promise<WhiteboardActionAck>;
  sendWhiteboardCursor?: (payload: WhiteboardCursorPayload) => void;
}

export const RoomContext = createContext<RoomContextValue | null>(null);

const USER_ID_STORAGE_KEY = 'nnc_user_id';
const NICKNAME_STORAGE_KEY = 'nnc_nickname';
const MAX_CLOCK_SAMPLES = 7;
const SYNC_PING_INTERVAL_MS = 5000;

function getOrCreateStoredUserId(): string {
  try {
    const store = window.sessionStorage ?? window.localStorage;
    const existing = store.getItem(USER_ID_STORAGE_KEY);
    if (existing && existing.trim()) return existing;
    const generated =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'undefined'
        ? `u-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
        : crypto.randomUUID();
    store.setItem(USER_ID_STORAGE_KEY, generated);
    return generated;
  } catch {
    return `u-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
  }
}

function getStoredNickname(): string {
  try {
    return window.localStorage.getItem(NICKNAME_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

function persistNickname(name: string): void {
  try {
    window.localStorage.setItem(NICKNAME_STORAGE_KEY, name);
  } catch {
    // ignore storage errors in private mode
  }
}

export interface RoomProviderProps {
  children: React.ReactNode;
  serverUrl?: string;
  socketFactory?: () => TypedClientSocket;
}

export function RoomProvider({
  children,
  serverUrl,
  socketFactory,
}: RoomProviderProps): React.ReactElement {
  const [socket, setSocket] = useState<TypedClientSocket | null>(null);
  const [connected, setConnected] = useState<boolean>(false);
  const [reconnecting, setReconnecting] = useState<boolean>(false);
  const [userId] = useState<string>(() => getOrCreateStoredUserId());
  const [nickname, setNickname] = useState<string>(() => getStoredNickname());
  const [roomId, setRoomId] = useState<string | null>(null);
  const latestWhiteboardUpdatedAtRef = useRef(0);
  const boardEpoch = useRef(0);
  const [pendingInk, setPendingInk] = useState<WhiteboardElementUpsertPayload[]>([]);
  const resetBoard = (snapshot?: RoomSnapshot) => {
    boardEpoch.current++;
    latestWhiteboardUpdatedAtRef.current = snapshot?.whiteboard?.updatedAt ?? 0;
    setPendingInk([]);
  };
  const acceptBoard = useCallback((whiteboard: RoomWhiteboardState, epoch = boardEpoch.current) => {
    if (epoch !== boardEpoch.current || whiteboard.updatedAt < latestWhiteboardUpdatedAtRef.current) return;
    latestWhiteboardUpdatedAtRef.current = whiteboard.updatedAt;
    setRoom(prev => prev && whiteboard.updatedAt >= (prev.whiteboard?.updatedAt ?? 0)
      ? { ...prev, whiteboard } : prev);
  }, []);
  const [room, setRoom] = useState<RoomSnapshot | null>(null);
  const [avatars, setAvatars] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [clockOffsetMs, setClockOffsetMs] = useState<number>(0);
  const [rttMs, setRttMs] = useState<number>(0);
  const [audioDuckingFactorState, setAudioDuckingFactorState] = useState<number>(1);

  const activeJoinRef = useRef<{ roomId: string; nickname: string } | null>(null);
  const clockSamplesRef = useRef<Array<{ offsetMs: number; rttMs: number }>>([]);

  const setAudioDuckingFactor = useCallback((factor: number) => {
    const clamped = Number.isFinite(factor) ? Math.max(0, Math.min(1, factor)) : 1;
    setAudioDuckingFactorState(clamped);
  }, []);

  const sendClockPing = useCallback((sock: TypedClientSocket) => {
    if (!sock.connected) return;
    const clientSendMs = Date.now();
    sock.emit('sync:ping', { clientSendMs }, (pong) => {
      const clientRecvMs = Date.now();
      const sampleRtt = Math.max(0, clientRecvMs - pong.clientSendMs);
      const sampleOffset = pong.serverNowMs - (pong.clientSendMs + sampleRtt / 2);

      const nextSamples = [
        ...clockSamplesRef.current.slice(-(MAX_CLOCK_SAMPLES - 1)),
        { offsetMs: sampleOffset, rttMs: sampleRtt },
      ];
      clockSamplesRef.current = nextSamples;

      const filtered = computeFilteredClockSync(nextSamples);
      setRttMs(filtered.rttMs);
      setClockOffsetMs(filtered.clockOffsetMs);
    });
  }, []);

  useEffect(() => {
    const sock: TypedClientSocket = socketFactory
      ? socketFactory()
      : createAdaptiveSocket({ serverUrl });

    setSocket(sock);

    let wakePingTimer: number | undefined;
    const connectPingTimers = new Set<number>();
    const refreshOnWake = () => {
      if (!activeJoinRef.current) return;
      if (!sock.connected) {
        sock.connect();
        return; // The connect handler runs its own clock burst.
      }
      sendClockPing(sock);
      window.clearTimeout(wakePingTimer);
      wakePingTimer = window.setTimeout(() => {
        if (activeJoinRef.current) sendClockPing(sock);
      }, 250);
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') refreshOnWake();
    };
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('online', refreshOnWake);

    const handleConnect = () => {
      setConnected(true);
      setReconnecting(false);

      // Multi-round burst of NTP clock sync samples
      sendClockPing(sock);
      for (const timer of connectPingTimers) window.clearTimeout(timer);
      connectPingTimers.clear();
      for (const delay of [200, 500, 1000]) {
        const timer = window.setTimeout(() => {
          connectPingTimers.delete(timer);
          sendClockPing(sock);
        }, delay);
        connectPingTimers.add(timer);
      }

      // Seamlessly rejoin active room after temporary disconnect
      const active = activeJoinRef.current;
      if (active) {
        sock.emit(
          'room:join',
          {
            roomId: active.roomId,
            userId,
            nickname: active.nickname,
          },
          (ack: RoomJoinAck) => {
            if (ack.ok && ack.room) {
              resetBoard(ack.room);
              setRoom(ack.room);
              setRoomId(ack.room.roomId);
            }
          }
        );
      }
    };

    const handleDisconnect = () => {
      setConnected(false);
      if (activeJoinRef.current) {
        setReconnecting(true);
      }
    };

    const handleReconnecting: ServerToClientEvents['room:reconnecting'] = (state) => {
      setReconnecting(state.reconnecting && activeJoinRef.current !== null);
    };

    const handleRoomState = (snapshot: RoomSnapshot) => {
      resetBoard(snapshot);
      setRoom(snapshot);
      setRoomId(snapshot.roomId);
    };

    const handleParticipants = (participants: Participant[]) => {
      const nextHostSocketId = participants.find((p) => p.role === 'host')?.socketId ?? null;
      setRoom((prev) =>
        prev ? { ...prev, participants, hostSocketId: nextHostSocketId } : prev
      );
      const here = new Set(participants.map((p) => p.socketId));
      setAvatars((prev) => {
        const kept = [...prev].filter(([socketId]) => here.has(socketId));
        return kept.length === prev.size ? prev : new Map(kept);
      });
    };

    const handleAvatars: ServerToClientEvents['room:avatars'] = (changes) => {
      setAvatars((prev) => {
        const next = new Map(prev);
        applyAvatars(next, changes);
        return next;
      });
    };

    const handleControlMode = ({ controlMode }: RoomControlModeUpdatedPayload) => {
      setRoom((prev) => (prev ? { ...prev, controlMode } : prev));
    };

    const handleRoomTheme = ({ roomTheme }: RoomThemeUpdatedPayload) => {
      setRoom((prev) => (prev ? { ...prev, roomTheme } : prev));
    };

    const handleQueueUpdated = (queue: TrackItem[]) => {
      setRoom((prev) => (prev ? { ...prev, queue } : prev));
    };

    const handlePlaybackUpdated = (playback: PlaybackState) => {
      setRoom((prev) => (prev ? { ...prev, playback } : prev));
    };

    const handleRepeat: ServerToClientEvents['playback:repeat'] = ({ repeatOne }) => {
      setRoom((prev) => (prev ? { ...prev, repeatOne } : prev));
    };

    const handleFileShared: RoomEvents['file:shared'] = ({ message, sharedFiles }) => {
      handleChatMessage(message);
      setRoom(prev => prev && prev.roomId === message.roomId ? { ...prev, sharedFiles } : prev);
    };

    const handleChatMessage = (msg: ChatMessage) => {
      setRoom((prev) => {
        if (!prev) return prev;
        if (prev.roomId !== msg.roomId) return prev;
        if (prev.messages.some((m) => m.id === msg.id)) return prev;
        const nextMessages = [...prev.messages, msg].slice(-100);
        return { ...prev, messages: nextMessages };
      });
    };

    const handleTabStarted = ({ streamerSocketId }: { streamerSocketId: string }) => {
      setRoom((prev) =>
        prev ? { ...prev, activeTabStreamerSocketId: streamerSocketId } : prev
      );
    };

    const handleTabStopped = () => {
      setRoom((prev) => (prev ? { ...prev, activeTabStreamerSocketId: null } : prev));
    };

    const handleMeetingUpdated = (meetingNotes: RoomMeetingNotesState) => {
      setRoom((prev) => (prev ? { ...prev, meetingNotes } : prev));
    };

    const handleWhiteboardUpdated = (whiteboard: RoomWhiteboardState) => {
      acceptBoard(whiteboard);
    };
    const handlePatch: ServerToClientEvents['whiteboard:element-patch'] = patch => {
      if (patch.updatedAt < latestWhiteboardUpdatedAtRef.current) return;
      latestWhiteboardUpdatedAtRef.current = patch.updatedAt;
      setRoom(prev => prev?.whiteboard
        ? { ...prev, whiteboard: mergeBoardPatch(prev.whiteboard, patch) } : prev);
    };

    sock.on('connect', handleConnect);
    sock.on('disconnect', handleDisconnect);
    sock.on('room:reconnecting', handleReconnecting);
    sock.on('room:state', handleRoomState);
    sock.on('room:participants', handleParticipants);
    sock.on('room:control-mode', handleControlMode);
    sock.on('room:theme', handleRoomTheme);
    sock.on('room:avatars', handleAvatars);
    sock.on('queue:updated', handleQueueUpdated);
    sock.on('playback:updated', handlePlaybackUpdated);
    sock.on('playback:repeat', handleRepeat);
    sock.on('file:shared', handleFileShared);
    sock.on('chat:message', handleChatMessage);
    sock.on('tab-audio:started', handleTabStarted);
    sock.on('tab-audio:stopped', handleTabStopped);
    sock.on('meeting:updated', handleMeetingUpdated);
    sock.on('whiteboard:updated', handleWhiteboardUpdated);
    sock.on('whiteboard:element-patch', handlePatch);

    if (sock.connected) {
      handleConnect();
    }

    const pingInterval = window.setInterval(() => {
      sendClockPing(sock);
    }, SYNC_PING_INTERVAL_MS);

    return () => {
      window.clearInterval(pingInterval);
      window.clearTimeout(wakePingTimer);
      for (const timer of connectPingTimers) window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('online', refreshOnWake);
      sock.off('connect', handleConnect);
      sock.off('disconnect', handleDisconnect);
      sock.off('room:reconnecting', handleReconnecting);
      sock.off('room:state', handleRoomState);
      sock.off('room:participants', handleParticipants);
      sock.off('room:control-mode', handleControlMode);
      sock.off('room:theme', handleRoomTheme);
      sock.off('room:avatars', handleAvatars);
      sock.off('queue:updated', handleQueueUpdated);
      sock.off('playback:updated', handlePlaybackUpdated);
      sock.off('playback:repeat', handleRepeat);
      sock.off('file:shared', handleFileShared);
      sock.off('chat:message', handleChatMessage);
      sock.off('tab-audio:started', handleTabStarted);
      sock.off('tab-audio:stopped', handleTabStopped);
      sock.off('meeting:updated', handleMeetingUpdated);
      sock.off('whiteboard:updated', handleWhiteboardUpdated);
      sock.off('whiteboard:element-patch', handlePatch);
      sock.disconnect();
    };
  }, [serverUrl, socketFactory, sendClockPing, userId]);

  const syncUrlRoomParam = useCallback((nextRoomId: string | null) => {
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
      // ignore URL replace errors in synthetic test environments
    }
  }, []);

  const shareTeamFile = useCallback(async (file: File, comment?: string): Promise<FileShareSendAck> => {
    const activeRoomId = activeJoinRef.current?.roomId;
    if (!socket?.connected || !activeRoomId) return { ok: false, error: 'Chưa tham gia phòng.' };
    const senderId = socket.id;
    const body = new FormData();
    body.append('file', file);
    try {
      const response = await fetch('/api/rooms/' + encodeURIComponent(activeRoomId) + '/share-file', {
        method: 'POST', headers: { 'x-nnc-socket-id': senderId ?? '' }, body,
      });
      const data: ShareTeamFileResponse = await response.json();
      const { url, fileName, mimeType, sizeBytes, fileKind } = data;
      if (!response.ok || !data.ok || !url || !fileName || !mimeType || !sizeBytes ||
          !socket.connected || senderId !== socket.id || activeJoinRef.current?.roomId !== activeRoomId) {
        return { ok: false, error: data.error ?? 'Không thể chia sẻ tệp.' };
      }
      return new Promise(resolve => {
        const timer = setTimeout(() => resolve({ ok: false, error: 'Hết thời gian chờ.' }), 15000);
        socket.emit('file:share', { url, fileName, mimeType, sizeBytes, fileKind, comment }, ack => {
          clearTimeout(timer);
          resolve(ack);
        });
      });
    } catch {
      return { ok: false, error: 'Không thể tải tệp lên.' };
    }
  }, [socket]);

  const joinRoom = useCallback(
    async (
      targetRoomId: string,
      displayNickname: string
    ): Promise<{ ok: boolean; room?: RoomSnapshot; error?: string }> => {
      if (!socket) {
        return { ok: false, error: 'Đang kết nối máy chủ, vui lòng thử lại sau giây lát.' };
      }

      const cleanRoom = targetRoomId.trim();
      const cleanName = displayNickname.trim() || 'Bạn nghe nhạc';
      if (!cleanRoom) {
        return { ok: false, error: 'Vui lòng nhập mã phòng nghe nhạc.' };
      }

      setNickname(cleanName);
      persistNickname(cleanName);

      if (!socket.connected) {
        socket.connect();
      }

      return new Promise((resolve) => {
        let timedOut = false;
        const timeout = window.setTimeout(() => {
          timedOut = true;
          // The person sees an error now, so they must not appear in the room later.
          if (!activeJoinRef.current) socket.emit('room:leave');
          resolve({ ok: false, error: 'Vào phòng quá lâu. Vui lòng kiểm tra mạng rồi thử lại.' });
        }, 15_000);

        socket.emit(
          'room:join',
          {
            roomId: cleanRoom,
            userId,
            nickname: cleanName,
          },
          (ack: RoomJoinAck) => {
            if (timedOut) return;
            window.clearTimeout(timeout);
            if (ack.ok && ack.room) {
              activeJoinRef.current = { roomId: ack.room.roomId, nickname: cleanName };
              setReconnecting(false);
              resetBoard(ack.room);
              setRoom(ack.room);
              setRoomId(ack.room.roomId);
              syncUrlRoomParam(ack.room.roomId);
              sendClockPing(socket);
              resolve({ ok: true, room: ack.room });
            } else {
              resolve({ ok: false, error: ack.error ?? 'Không thể vào phòng nghe nhạc.' });
            }
          }
        );
      });
    },
    [socket, userId, syncUrlRoomParam, sendClockPing]
  );

  const createRoom = useCallback(
    async (
      displayNickname: string,
      roomName?: string
    ): Promise<{ ok: boolean; roomId?: string; room?: RoomSnapshot; error?: string }> => {
      const cleanName = displayNickname.trim() || 'Bạn nghe nhạc';
      setNickname(cleanName);
      persistNickname(cleanName);

      const resolvedTransport = (
        socket as AdaptiveClientSocket | null
      )?.getResolvedTransport?.();
      const isP2PTransport =
        resolvedTransport === 'p2p' || resolvedTransport === 'p2p-local';

      try {
        const res = await fetch('/api/rooms', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ nickname: cleanName, name: roomName }),
        });

        if (res.status === 404 && isP2PTransport) {
          const fallbackRoomId = sanitizeP2PRoomId();
          const joined = await joinRoom(fallbackRoomId, cleanName);
          if (!joined.ok) return { ok: false, error: joined.error };
          return {
            ok: true,
            roomId: joined.room?.roomId ?? fallbackRoomId,
            room: joined.room,
          };
        }

        const data = (await res.json()) as CreateRoomResponse & { error?: string };
        if (!res.ok || !data.ok || !data.roomId) {
          return { ok: false, error: data.error ?? 'Không thể khởi tạo phòng mới.' };
        }
        const joined = await joinRoom(data.roomId, cleanName);
        if (!joined.ok) {
          return { ok: false, error: joined.error };
        }
        return { ok: true, roomId: joined.room?.roomId ?? data.roomId, room: joined.room };
      } catch {
        if (isP2PTransport) {
          const fallbackRoomId = sanitizeP2PRoomId();
          const joined = await joinRoom(fallbackRoomId, cleanName);
          if (!joined.ok) return { ok: false, error: joined.error };
          return {
            ok: true,
            roomId: joined.room?.roomId ?? fallbackRoomId,
            room: joined.room,
          };
        }
        return { ok: false, error: 'Lỗi kết nối khi tạo phòng nghe nhạc.' };
      }
    },
    [joinRoom, socket]
  );

  const leaveRoom = useCallback(() => {
    activeJoinRef.current = null;
    setReconnecting(false);
    setAudioDuckingFactorState(1);
    if (socket && socket.connected) {
      socket.emit('room:leave');
    }
    resetBoard();
    setAvatars(new Map());
    setRoom(null);
    setRoomId(null);
    syncUrlRoomParam(null);
  }, [socket, syncUrlRoomParam]);

  const updateNickname = useCallback(
    (name: string) => {
      const clean = name.trim().slice(0, 32);
      if (!clean) return;
      setNickname(clean);
      persistNickname(clean);
      if (activeJoinRef.current) {
        activeJoinRef.current = { ...activeJoinRef.current, nickname: clean };
      }
      if (socket && socket.connected) {
        socket.emit('room:nickname', { nickname: clean });
      }
    },
    [socket]
  );

  const setAvatar = useCallback(
    (avatar: string | null): Promise<boolean> =>
      new Promise((resolve) => {
        // A room kept by an older version of the app never answers or says no: the others see the drawn face.
        if (!socket) resolve(false);
        else socket.emit('room:set-avatar', { avatar }, (ack) => resolve(ack.ok));
      }),
    [socket]
  );

  const setRoomControlMode = useCallback(
    (
      controlMode: RoomControlMode
    ): Promise<{ ok: boolean; controlMode?: RoomControlMode; error?: string }> => {
      if (!socket) {
        return Promise.resolve({ ok: false, error: 'Chưa kết nối tới máy chủ.' });
      }
      return new Promise((resolve) => {
        socket.emit('room:set-control-mode', { controlMode }, (ack: RoomSetControlModeAck) => {
          if (ack.ok && ack.controlMode) {
            setRoom((prev) => (prev ? { ...prev, controlMode: ack.controlMode } : prev));
          }
          resolve(ack);
        });
      });
    },
    [socket]
  );

  const setRoomTheme = useCallback(
    (payload: RoomSetThemePayload): Promise<RoomSetThemeAck> => {
      if (!socket) {
        return Promise.resolve({ ok: false, error: 'Chưa kết nối tới máy chủ.' });
      }
      return new Promise((resolve) => {
        socket.emit('room:set-theme', payload, (ack: RoomSetThemeAck) => {
          if (ack.ok && ack.roomTheme) {
            const roomTheme = ack.roomTheme;
            setRoom((prev) => (prev ? { ...prev, roomTheme } : prev));
          }
          resolve(ack);
        });
      });
    },
    [socket]
  );

  const setParticipantRole = useCallback(
    (
      targetSocketId: string,
      role: 'dj' | 'member'
    ): Promise<{ ok: boolean; error?: string }> => {
      if (!socket) {
        return Promise.resolve({ ok: false, error: 'Chưa kết nối tới máy chủ.' });
      }
      return new Promise((resolve) => {
        socket.emit('room:set-role', { targetSocketId, role }, (ack: RoomSetRoleAck) => {
          if (ack.ok && ack.participants) {
            setRoom((prev) =>
              prev ? { ...prev, participants: ack.participants! } : prev
            );
          }
          resolve({ ok: ack.ok, error: ack.error });
        });
      });
    },
    [socket]
  );

  const startMeetingRecording = useCallback(
    (lang?: MeetingSpeechLang): Promise<MeetingActionAck> => {
      if (!socket) {
        return Promise.resolve({ ok: false, error: 'Chưa kết nối tới máy chủ.' });
      }
      return new Promise((resolve) => {
        socket.emit('meeting:start', lang ? { lang } : {}, (ack: MeetingActionAck) => {
          if (ack.ok && ack.meetingNotes) {
            setRoom((prev) => (prev ? { ...prev, meetingNotes: ack.meetingNotes } : prev));
          }
          resolve(ack);
        });
      });
    },
    [socket]
  );

  const stopMeetingRecording = useCallback(
    (autoGenerate?: boolean): Promise<MeetingActionAck> => {
      if (!socket) {
        return Promise.resolve({ ok: false, error: 'Chưa kết nối tới máy chủ.' });
      }
      return new Promise((resolve) => {
        socket.emit(
          'meeting:stop',
          autoGenerate !== undefined ? { autoGenerate } : {},
          (ack: MeetingActionAck) => {
            if (ack.ok && ack.meetingNotes) {
              setRoom((prev) => (prev ? { ...prev, meetingNotes: ack.meetingNotes } : prev));
            }
            resolve(ack);
          }
        );
      });
    },
    [socket]
  );

  const addMeetingTranscriptEntry = useCallback(
    (payload: MeetingEntryAddPayload): Promise<MeetingActionAck> => {
      if (!socket) {
        return Promise.resolve({ ok: false, error: 'Chưa kết nối tới máy chủ.' });
      }
      return new Promise((resolve) => {
        socket.emit('meeting:entry-add', payload, (ack: MeetingActionAck) => {
          if (ack.ok && ack.meetingNotes) {
            setRoom((prev) => (prev ? { ...prev, meetingNotes: ack.meetingNotes } : prev));
          }
          resolve(ack);
        });
      });
    },
    [socket]
  );

  const generateMeetingMinutes = useCallback((): Promise<MeetingActionAck> => {
    if (!socket) {
      return Promise.resolve({ ok: false, error: 'Chưa kết nối tới máy chủ.' });
    }
    return new Promise((resolve) => {
      socket.emit('meeting:generate', {}, (ack: MeetingActionAck) => {
        if (ack.ok && ack.meetingNotes) {
          setRoom((prev) => (prev ? { ...prev, meetingNotes: ack.meetingNotes } : prev));
        }
        resolve(ack);
      });
    });
  }, [socket]);

  const updateMeetingMinutes = useCallback(
    (patch: MeetingMinutesUpdatePayload): Promise<MeetingActionAck> => {
      if (!socket) {
        return Promise.resolve({ ok: false, error: 'Chưa kết nối tới máy chủ.' });
      }
      return new Promise((resolve) => {
        socket.emit('meeting:minutes-update', patch, (ack: MeetingActionAck) => {
          if (ack.ok && ack.meetingNotes) {
            setRoom((prev) => (prev ? { ...prev, meetingNotes: ack.meetingNotes } : prev));
          }
          resolve(ack);
        });
      });
    },
    [socket]
  );

  const clearMeetingNotes = useCallback((): Promise<MeetingActionAck> => {
    if (!socket) {
      return Promise.resolve({ ok: false, error: 'Chưa kết nối tới máy chủ.' });
    }
    return new Promise((resolve) => {
      socket.emit('meeting:clear', {}, (ack: MeetingActionAck) => {
        if (ack.ok && ack.meetingNotes) {
          setRoom((prev) => (prev ? { ...prev, meetingNotes: ack.meetingNotes } : prev));
        }
        resolve(ack);
      });
    });
  }, [socket]);

  const upsertWhiteboardElement = useCallback(
    (payload: WhiteboardElementUpsertPayload): Promise<WhiteboardActionAck> => {
      if (!socket) {
        return Promise.resolve({ ok: false, error: 'Chưa kết nối tới máy chủ.' });
      }
      return new Promise((resolve) => {
        const epoch = boardEpoch.current;
        const optimistic = !payload.stream;
        if (optimistic) setPendingInk(old => [...old, payload]);
        const settle = () => setPendingInk(old => old.filter(item => item !== payload));
        const timeout = optimistic ? setTimeout(() => {
          settle();
          resolve({ ok: false });
        }, 2000) : undefined;
        socket.emit('whiteboard:element-upsert', payload, (ack: WhiteboardActionAck) => {
          clearTimeout(timeout);
          if (optimistic) settle();
          if (ack.ok && ack.whiteboard) {
            acceptBoard(ack.whiteboard, epoch);
          }
          resolve(ack);
        });
      });
    },
    [socket]
  );

  const deleteWhiteboardElement = useCallback(
    (payload: WhiteboardElementDeletePayload): Promise<WhiteboardActionAck> => {
      if (!socket) {
        return Promise.resolve({ ok: false, error: 'Chưa kết nối tới máy chủ.' });
      }
      return new Promise((resolve) => {
        const epoch = boardEpoch.current;
        socket.emit('whiteboard:element-delete', payload, (ack: WhiteboardActionAck) => {
          if (ack.ok && ack.whiteboard) {
            acceptBoard(ack.whiteboard, epoch);
          }
          resolve(ack);
        });
      });
    },
    [socket]
  );

  const voteWhiteboardSticky = useCallback(
    (payload: WhiteboardStickyVotePayload): Promise<WhiteboardActionAck> => {
      if (!socket) {
        return Promise.resolve({ ok: false, error: 'Chưa kết nối tới máy chủ.' });
      }
      return new Promise((resolve) => {
        const epoch = boardEpoch.current;
        socket.emit('whiteboard:sticky-vote', payload, (ack: WhiteboardActionAck) => {
          if (ack.ok && ack.whiteboard) {
            acceptBoard(ack.whiteboard, epoch);
          }
          resolve(ack);
        });
      });
    },
    [socket]
  );

  const resolveWhiteboardSticky = useCallback(
    (payload: WhiteboardStickyResolvePayload): Promise<WhiteboardActionAck> => {
      if (!socket) {
        return Promise.resolve({ ok: false, error: 'Chưa kết nối tới máy chủ.' });
      }
      return new Promise((resolve) => {
        const epoch = boardEpoch.current;
        socket.emit('whiteboard:sticky-resolve', payload, (ack: WhiteboardActionAck) => {
          if (ack.ok && ack.whiteboard) {
            acceptBoard(ack.whiteboard, epoch);
          }
          resolve(ack);
        });
      });
    },
    [socket]
  );

  const undoWhiteboard = useCallback(
    (payload?: WhiteboardUndoPayload): Promise<WhiteboardActionAck> => {
      if (!socket) {
        return Promise.resolve({ ok: false, error: 'Chưa kết nối tới máy chủ.' });
      }
      return new Promise((resolve) => {
        const epoch = boardEpoch.current;
        socket.emit('whiteboard:undo', payload ?? {}, (ack: WhiteboardActionAck) => {
          if (ack.ok && ack.whiteboard) {
            acceptBoard(ack.whiteboard, epoch);
          }
          resolve(ack);
        });
      });
    },
    [socket]
  );

  const addWhiteboardPage = useCallback(
    (payload?: WhiteboardPageAddPayload): Promise<WhiteboardActionAck> => {
      if (!socket) {
        return Promise.resolve({ ok: false, error: 'Chưa kết nối tới máy chủ.' });
      }
      return new Promise((resolve) => {
        const epoch = boardEpoch.current;
        socket.emit('whiteboard:page-add', payload ?? {}, (ack: WhiteboardActionAck) => {
          if (ack.ok && ack.whiteboard) {
            acceptBoard(ack.whiteboard, epoch);
          }
          resolve(ack);
        });
      });
    },
    [socket]
  );

  const selectWhiteboardPage = useCallback(
    (pageId: string): Promise<WhiteboardActionAck> => {
      if (!socket) {
        return Promise.resolve({ ok: false, error: 'Chưa kết nối tới máy chủ.' });
      }
      return new Promise((resolve) => {
        const epoch = boardEpoch.current;
        socket.emit('whiteboard:page-select', { pageId }, (ack: WhiteboardActionAck) => {
          if (ack.ok && ack.whiteboard) {
            acceptBoard(ack.whiteboard, epoch);
          }
          resolve(ack);
        });
      });
    },
    [socket]
  );

  const deleteWhiteboardPage = useCallback(
    (pageId: string): Promise<WhiteboardActionAck> => {
      if (!socket) {
        return Promise.resolve({ ok: false, error: 'Chưa kết nối tới máy chủ.' });
      }
      return new Promise((resolve) => {
        const epoch = boardEpoch.current;
        socket.emit('whiteboard:page-delete', { pageId }, (ack: WhiteboardActionAck) => {
          if (ack.ok && ack.whiteboard) {
            acceptBoard(ack.whiteboard, epoch);
          }
          resolve(ack);
        });
      });
    },
    [socket]
  );

  const clearWhiteboardPage = useCallback(
    (pageId?: string): Promise<WhiteboardActionAck> => {
      if (!socket) {
        return Promise.resolve({ ok: false, error: 'Chưa kết nối tới máy chủ.' });
      }
      return new Promise((resolve) => {
        const epoch = boardEpoch.current;
        socket.emit('whiteboard:clear-page', pageId ? { pageId } : {}, (ack: WhiteboardActionAck) => {
          if (ack.ok && ack.whiteboard) {
            acceptBoard(ack.whiteboard, epoch);
          }
          resolve(ack);
        });
      });
    },
    [socket]
  );

  const setWhiteboardConfig = useCallback(
    (payload: WhiteboardSetConfigPayload): Promise<WhiteboardActionAck> => {
      if (!socket) {
        return Promise.resolve({ ok: false, error: 'Chưa kết nối tới máy chủ.' });
      }
      return new Promise((resolve) => {
        const epoch = boardEpoch.current;
        socket.emit('whiteboard:set-config', payload, (ack: WhiteboardActionAck) => {
          if (ack.ok && ack.whiteboard) {
            acceptBoard(ack.whiteboard, epoch);
          }
          resolve(ack);
        });
      });
    },
    [socket]
  );

  const requestWhiteboardSync = useCallback((): Promise<WhiteboardActionAck> => {
    if (!socket) return Promise.resolve({ ok: false });
    const epoch = boardEpoch.current;
    return new Promise(resolve => {
      socket.emit('whiteboard:sync-state', {}, ack => {
        if (ack.ok && ack.whiteboard) acceptBoard(ack.whiteboard, epoch);
        resolve(ack);
      });
    });
  }, [socket, acceptBoard]);

  const sendWhiteboardCursor = useCallback(
    (payload: WhiteboardCursorPayload): void => {
      if (!socket || !socket.connected) return;
      socket.emit('whiteboard:cursor', payload);
    },
    [socket]
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    window.__nncSetRoomControlMode = (controlMode: RoomControlMode) =>
      setRoomControlMode(controlMode);
    return () => {
      delete window.__nncSetRoomControlMode;
    };
  }, [setRoomControlMode]);

  const contextValue = useMemo<RoomContextValue>(
    () => ({
      socket,
      connected,
      reconnecting,
      roomId,
      userId,
      nickname,
      room: room?.whiteboard && pendingInk.length ? {
        ...room,
        whiteboard: pendingInk.reduce((board, item) => mergeBoardPatch(board, {
          pageId: item.pageId ?? board.activePageId, element: item.element, updatedAt: board.updatedAt,
        }), room.whiteboard),
      } : room,
      clockOffsetMs,
      rttMs,
      audioDuckingFactor: audioDuckingFactorState,
      setAudioDuckingFactor,
      shareTeamFile,
      joinRoom,
      createRoom,
      leaveRoom,
      updateNickname,
      setRoomControlMode,
      setParticipantRole,
      setRoomTheme,
      avatars,
      setAvatar,
      startMeetingRecording,
      stopMeetingRecording,
      addMeetingTranscriptEntry,
      generateMeetingMinutes,
      updateMeetingMinutes,
      clearMeetingNotes,
      upsertWhiteboardElement,
      deleteWhiteboardElement,
      voteWhiteboardSticky,
      resolveWhiteboardSticky,
      undoWhiteboard,
      addWhiteboardPage,
      selectWhiteboardPage,
      deleteWhiteboardPage,
      clearWhiteboardPage,
      setWhiteboardConfig,
      requestWhiteboardSync,
      sendWhiteboardCursor,
    }),
    [
      socket,
      connected,
      reconnecting,
      roomId,
      userId,
      nickname,
      room,
      pendingInk,
      clockOffsetMs,
      rttMs,
      audioDuckingFactorState,
      setAudioDuckingFactor,
      shareTeamFile,
      joinRoom,
      createRoom,
      leaveRoom,
      updateNickname,
      setRoomControlMode,
      setParticipantRole,
      setRoomTheme,
      avatars,
      setAvatar,
      startMeetingRecording,
      stopMeetingRecording,
      addMeetingTranscriptEntry,
      generateMeetingMinutes,
      updateMeetingMinutes,
      clearMeetingNotes,
      upsertWhiteboardElement,
      deleteWhiteboardElement,
      voteWhiteboardSticky,
      resolveWhiteboardSticky,
      undoWhiteboard,
      addWhiteboardPage,
      selectWhiteboardPage,
      deleteWhiteboardPage,
      clearWhiteboardPage,
      setWhiteboardConfig,
      requestWhiteboardSync,
      sendWhiteboardCursor,
    ]
  );

  return <RoomContext.Provider value={contextValue}>{children}</RoomContext.Provider>;
}

export function useRoom(): RoomContextValue {
  const ctx = useContext(RoomContext);
  if (!ctx) {
    throw new Error('useRoom() must be used within a <RoomProvider> or <RoomContext.Provider>.');
  }
  return ctx;
}
