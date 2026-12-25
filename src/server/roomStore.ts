import { emptyVideoState, updateRoomVideo, type RoomVideoState, type VideoCommand } from '../shared/types.js';
import { cloneChatMessage, makeTeamShare, MAX_ROOM_SHARED_FILES } from '../shared/teamFileValidation.js';
import type { SharedFileAttachment } from '../shared/types.js';
import crypto from 'node:crypto';
import {
  applyMeetingClear,
  applyMeetingEntryAdd,
  applyMeetingGenerate,
  applyMeetingMinutesUpdate,
  applyMeetingStart,
  applyMeetingStop,
  cloneRoomMeetingNotes,
  createDefaultRoomMeetingNotes,
} from '../shared/meetingMinutesEngine.js';
import {
  applyWhiteboardClearPage,
  applyWhiteboardElementDelete,
  applyWhiteboardElementUpsert,
  whiteboardUpsertResult,
  applyWhiteboardPageAdd,
  applyWhiteboardPageDelete,
  applyWhiteboardPageSelect,
  applyWhiteboardSetConfig,
  applyWhiteboardStickyResolve,
  applyWhiteboardStickyVote,
  applyWhiteboardUndo,
  cloneRoomWhiteboard,
  createDefaultRoomWhiteboard,
  formatWhiteboardShareSystemMessage,
  sanitizeWhiteboardCursor,
  type WhiteboardCaller,
} from '../shared/whiteboardEngine.js';
import type {
  ChatMessage,
  MeetingStartPayload,
  MeetingStopPayload,
  MeetingTranscriptEntry,
  Participant,
  ParticipantRole,
  PlaybackState,
  ReactionEvent,
  ResolvedTrack,
  RoomControlMode,
  RoomMeetingNotesState,
  RoomSnapshot,
  RoomTheme,
  RoomWhiteboardState,
  TrackItem,
  VoicePeerSummary,
  WhiteboardCursorBroadcastPayload,
  WhiteboardElement,
  WhiteboardPage,
  WhiteboardStickyElement,
} from '../shared/types.js';
import { DEFAULT_ROOM_THEME, applyRoomThemeChange } from '../shared/types.js';
import { trackStartsAtMs } from '../shared/playbackStart.js';
import { repeatCurrentTrack } from '../shared/repeatOne.js';
import { moveQueuedTrack } from '../shared/queueOrder.js';
import { generateRoomCode } from '../shared/roomCode.js';
import { cleanAvatar, type RoomAvatars } from '../shared/avatar.js';

const MAX_CHAT_HISTORY = 100;
const MAX_CHAT_TEXT_LENGTH = 1000;
export const LOCKED_ROOM_PERMISSION_ERROR =
  'Phòng đang bật chế độ Chỉ Chủ phòng & DJ điều khiển.';

interface InternalRoom {
  roomId: string;
  name: string;
  createdAt: number;
  controlMode: RoomControlMode;
  roomTheme: RoomTheme;
  videoState: RoomVideoState;
  participants: Map<string, Participant>;
  /** Pictures by socket id. Not part of the snapshot, which is sent again on every change. */
  avatars: Map<string, string>;
  queue: TrackItem[];
  playback: PlaybackState;
  repeatOne: boolean;
  sharedFiles: SharedFileAttachment[];
  messages: ChatMessage[];
  activeTabStreamerSocketId: string | null;
  meetingNotes: RoomMeetingNotesState;
  whiteboard: RoomWhiteboardState;
}

function formatMmSs(sec: number): string {
  const clamped = Math.max(0, Math.floor(sec));
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function sanitizeRoomId(raw?: string): string {
  if (!raw || typeof raw !== 'string') {
    return generateRoomCode();
  }
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug.length >= 2 ? slug : generateRoomCode();
}

export function sanitizeNickname(raw?: string): string {
  if (!raw || typeof raw !== 'string') return 'Bạn nghe nhạc';
  const cleaned = raw.trim().replace(/\s+/g, ' ').slice(0, 32);
  return cleaned || 'Bạn nghe nhạc';
}

export function computeLivePositionSec(playback: PlaybackState, nowMs = Date.now()): number {
  if (!playback.currentTrack) return 0;
  if (!playback.isPlaying) return Math.max(0, playback.positionSec);
  const elapsedSec = Math.max(0, (nowMs - playback.updatedAtServerMs) / 1000) * playback.playbackRate;
  const rawPos = playback.positionSec + elapsedSec;
  if (typeof playback.currentTrack.durationSec === 'number' && playback.currentTrack.durationSec > 0) {
    return Math.min(rawPos, playback.currentTrack.durationSec);
  }
  return rawPos;
}

export interface RoomStoreOptions {
  autoAdvanceGraceMs?: number;
  onAutoAdvance?: (payload: { roomId: string; playback: PlaybackState; queue: TrackItem[] }) => void;
}

export class RoomStore {
  private readonly autoAdvanceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private disposed = false;

  constructor(private readonly options: RoomStoreOptions = {}) {}

  public dispose(): void {
    this.disposed = true;
    for (const timer of this.autoAdvanceTimers.values()) clearTimeout(timer);
    this.autoAdvanceTimers.clear();
  }

  private scheduleAutoAdvance(room: InternalRoom): void {
    const { roomId, playback } = room;
    const previous = this.autoAdvanceTimers.get(roomId);
    if (previous) clearTimeout(previous);
    this.autoAdvanceTimers.delete(roomId);

    const track = playback.currentTrack;
    const duration = track?.durationSec;
    if (this.disposed || !room.participants.size || !playback.isPlaying ||
        !track || track.sourceType === 'tab-stream' || !duration ||
        !Number.isFinite(duration) || duration < 0) return;

    const untilStart = Math.max(0, playback.updatedAtServerMs - Date.now()) / 1000;
    const remaining = Math.max(0, duration - computeLivePositionSec(playback)) + untilStart;
    const rate = Math.max(0.25, playback.playbackRate || 1);
    const delay = Math.max(50, Math.round(remaining * 1000 / rate + (this.options.autoAdvanceGraceMs ?? 1500)));
    const timer = setTimeout(() => {
      if (this.autoAdvanceTimers.get(roomId) !== timer) return;
      this.autoAdvanceTimers.delete(roomId);
      if (this.rooms.get(roomId) !== room || !room.playback.isPlaying ||
          room.playback.currentTrack?.id !== track.id) return;
      if (delay > 2_147_483_647) {
        this.scheduleAutoAdvance(room);
        return;
      }
      this.finishCurrentTrack(room);
      this.options.onAutoAdvance?.({
        roomId,
        playback: this.clonePlayback(room.playback),
        queue: room.queue.map((item) => ({ ...item })),
      });
    }, Math.min(delay, 2_147_483_647));
    timer.unref?.();
    this.autoAdvanceTimers.set(roomId, timer);
  }

  private readonly rooms = new Map<string, InternalRoom>();
  private readonly socketToRoom = new Map<string, string>();

  public videoCommand(socketId: string, event: VideoCommand, payload: unknown) {
    const room = this.getRoomForSocket(socketId);
    const participant = room?.participants.get(socketId);
    if (!room || !participant) return null;
    return { roomId: room.roomId, participant, result: updateRoomVideo(room, participant, event, payload) };
  }

  public getRoomCount(): number {
    return this.rooms.size;
  }

  public createRoom(input: { roomId?: string; name?: string } = {}): RoomSnapshot {
    let roomId = input.roomId ? sanitizeRoomId(input.roomId) : '';
    if (!roomId) {
      do {
        roomId = sanitizeRoomId();
      } while (this.rooms.has(roomId));
    }

    const existing = this.rooms.get(roomId);
    if (existing) {
      return this.toSnapshot(existing);
    }

    const now = Date.now();
    const roomName = input.name?.trim().slice(0, 80) || `Phòng nghe chung #${roomId}`;
    const room: InternalRoom = {
      roomId,
      name: roomName,
      createdAt: now,
      controlMode: 'open',
      roomTheme: { ...DEFAULT_ROOM_THEME },
      participants: new Map(),
      avatars: new Map(),
      queue: [],
      playback: {
        currentTrack: null,
        isPlaying: false,
        positionSec: 0,
        updatedAtServerMs: now,
        playbackRate: 1,
        anchorPositionSec: 0,
        anchorTimestampMs: now,
      },
      repeatOne: false,
      sharedFiles: [],
      messages: [],
      activeTabStreamerSocketId: null,
      meetingNotes: createDefaultRoomMeetingNotes(roomName),
      videoState: emptyVideoState(now),
      whiteboard: createDefaultRoomWhiteboard(now),
    };

    this.rooms.set(roomId, room);
    return this.toSnapshot(room);
  }

  public getRoomSnapshot(roomId: string): RoomSnapshot | null {
    const normalized = sanitizeRoomId(roomId);
    const room = this.rooms.get(normalized) ?? this.rooms.get(roomId);
    if (!room) return null;
    return this.toSnapshot(room);
  }

  private getOrCreateInternalRoom(roomId: string): InternalRoom {
    const normalized = sanitizeRoomId(roomId);
    let room = this.rooms.get(normalized);
    if (!room) {
      this.createRoom({ roomId: normalized });
      room = this.rooms.get(normalized)!;
    }
    return room;
  }

  public getSocketRoomId(socketId: string): string | undefined {
    return this.socketToRoom.get(socketId);
  }

  public getParticipant(roomId: string, socketId: string): Participant | undefined {
    return this.rooms.get(roomId)?.participants.get(socketId);
  }

  public joinRoom(params: {
    socketId: string;
    roomId: string;
    userId?: string;
    nickname: string;
  }): {
    room: RoomSnapshot;
    participant: Participant;
    systemMessage: ChatMessage;
    activeTabStreamerSocketId: string | null;
  } {
    const room = this.getOrCreateInternalRoom(params.roomId);
    const now = Date.now();
    const nickname = sanitizeNickname(params.nickname);
    const userId =
      typeof params.userId === 'string' && params.userId.trim()
        ? params.userId.trim().slice(0, 64)
        : crypto.randomUUID();

    const hasActiveHost = Array.from(room.participants.values()).some((p) => p.role === 'host');
    const assignedRole: ParticipantRole = hasActiveHost ? 'member' : 'host';

    const participant: Participant = {
      socketId: params.socketId,
      userId,
      nickname,
      joinedAt: now,
      role: assignedRole,
      inVoice: false,
      isMuted: false,
      isDeafened: false,
      isSharingTabAudio: false,
    };

    room.participants.set(params.socketId, participant);
    if (room.participants.size === 1) this.scheduleAutoAdvance(room);
    this.socketToRoom.set(params.socketId, room.roomId);

    const systemMessage = this.appendMessage(room, {
      senderId: 'system',
      senderName: 'Hệ thống',
      text: `${nickname} đã tham gia phòng nghe nhạc.`,
      kind: 'system',
    });

    return {
      room: this.toSnapshot(room),
      participant: { ...participant },
      systemMessage,
      activeTabStreamerSocketId: room.activeTabStreamerSocketId,
    };
  }

  public removeSocket(socketId: string): {
    roomId: string;
    participant: Participant;
    promotedHost: Participant | null;
    wasInVoice: boolean;
    wasTabStreamer: boolean;
    systemMessage: ChatMessage;
    participants: Participant[];
    playbackChanged: boolean;
    playback: PlaybackState;
    queue: TrackItem[];
  } | null {
    const roomId = this.socketToRoom.get(socketId);
    if (!roomId) return null;
    this.socketToRoom.delete(socketId);

    const room = this.rooms.get(roomId);
    if (!room) return null;

    const participant = room.participants.get(socketId);
    if (!participant) return null;

    updateRoomVideo(room, participant, 'leave');
    room.participants.delete(socketId);
    room.avatars.delete(socketId);
    if (!room.participants.size) this.scheduleAutoAdvance(room);

    let promotedHost: Participant | null = null;
    const remaining = Array.from(room.participants.values());
    if (remaining.length > 0 && !remaining.some((p) => p.role === 'host')) {
      remaining.sort((a, b) => {
        const rankA = a.role === 'dj' ? 0 : 1;
        const rankB = b.role === 'dj' ? 0 : 1;
        if (rankA !== rankB) return rankA - rankB;
        return a.joinedAt - b.joinedAt;
      });
      remaining[0].role = 'host';
      promotedHost = { ...remaining[0] };
    }

    const wasInVoice = participant.inVoice;
    const wasTabStreamer = room.activeTabStreamerSocketId === socketId || participant.isSharingTabAudio;
    let playbackChanged = false;

    if (room.activeTabStreamerSocketId === socketId) {
      room.activeTabStreamerSocketId = null;
      if (room.playback.currentTrack?.sourceType === 'tab-stream') {
        this.advanceToNextInternal(room, 'Hệ thống', 'Luồng chia sẻ âm thanh Tab đã kết thúc');
        playbackChanged = true;
      }
    }

    const leaveNote = promotedHost
      ? `${participant.nickname} đã rời phòng. ${promotedHost.nickname} hiện là Chủ phòng.`
      : `${participant.nickname} đã rời phòng.`;

    const systemMessage = this.appendMessage(room, {
      senderId: 'system',
      senderName: 'Hệ thống',
      text: leaveNote,
      kind: 'system',
    });

    return {
      roomId,
      participant,
      promotedHost,
      wasInVoice,
      wasTabStreamer,
      systemMessage,
      participants: this.getParticipantsList(room),
      playbackChanged,
      playback: this.clonePlayback(room.playback),
      queue: room.queue.map((t) => ({ ...t })),
    };
  }

  public canControlPlayback(
    socketId: string
  ): { ok: true } | { ok: false; error: string } {
    const room = this.getRoomForSocket(socketId);
    if (!room) {
      return { ok: false, error: 'Bạn chưa tham gia phòng.' };
    }
    const participant = room.participants.get(socketId);
    if (!participant) {
      return { ok: false, error: 'Bạn chưa tham gia phòng.' };
    }
    if (room.controlMode === 'open') {
      return { ok: true };
    }
    if (participant.role === 'host' || participant.role === 'dj') {
      return { ok: true };
    }
    return { ok: false, error: LOCKED_ROOM_PERMISSION_ERROR };
  }

  public setControlMode(
    socketId: string,
    nextMode: RoomControlMode
  ):
    | {
        ok: true;
        roomId: string;
        controlMode: RoomControlMode;
        updatedBy: string;
        room: RoomSnapshot;
      }
    | { ok: false; error: string } {
    const room = this.getRoomForSocket(socketId);
    if (!room) {
      return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };
    }
    const caller = room.participants.get(socketId);
    if (!caller || caller.role !== 'host') {
      return {
        ok: false,
        error: 'Chỉ Chủ phòng mới có quyền thay đổi chế độ điều khiển phòng.',
      };
    }
    if (nextMode !== 'open' && nextMode !== 'host-dj-only') {
      return { ok: false, error: 'Chế độ phân quyền không hợp lệ.' };
    }

    room.controlMode = nextMode;
    return {
      ok: true,
      roomId: room.roomId,
      controlMode: room.controlMode,
      updatedBy: caller.nickname,
      room: this.toSnapshot(room),
    };
  }

  public setRoomTheme(
    socketId: string,
    input: unknown
  ):
    | { ok: true; roomId: string; roomTheme: RoomTheme; room: RoomSnapshot }
    | { ok: false; error: string } {
    const room = this.getRoomForSocket(socketId);
    if (!room) {
      return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };
    }
    const caller = room.participants.get(socketId);
    if (!caller) {
      return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };
    }
    const res = applyRoomThemeChange(room.roomTheme, input, caller);
    if (!res.ok) return res;
    room.roomTheme = res.roomTheme;
    return {
      ok: true,
      roomId: room.roomId,
      roomTheme: { ...room.roomTheme },
      room: this.toSnapshot(room),
    };
  }

  public setAvatar(
    socketId: string,
    input: unknown
  ): { ok: true; roomId: string; avatar: string | null } | { ok: false; error: string } {
    const room = this.getRoomForSocket(socketId);
    if (!room?.participants.has(socketId)) {
      return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };
    }
    const avatar = cleanAvatar(input);
    if (input !== null && !avatar) return { ok: false, error: 'Không dùng được hình này.' };
    if (avatar) room.avatars.set(socketId, avatar);
    else room.avatars.delete(socketId);
    return { ok: true, roomId: room.roomId, avatar };
  }

  public getAvatars(roomId: string): RoomAvatars {
    return Object.fromEntries(this.rooms.get(roomId)?.avatars ?? []);
  }

  public setParticipantRole(
    socketId: string,
    target: { targetSocketId?: string; targetUserId?: string },
    nextRole: 'dj' | 'member'
  ):
    | {
        ok: true;
        roomId: string;
        participants: Participant[];
        room: RoomSnapshot;
      }
    | { ok: false; error: string } {
    const room = this.getRoomForSocket(socketId);
    if (!room) {
      return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };
    }
    const caller = room.participants.get(socketId);
    if (!caller || caller.role !== 'host') {
      return { ok: false, error: 'Chỉ Chủ phòng mới có quyền phân quyền DJ.' };
    }
    if (nextRole !== 'dj' && nextRole !== 'member') {
      return { ok: false, error: 'Vai trò không hợp lệ.' };
    }

    let found: Participant | undefined;
    if (target.targetSocketId) {
      found = room.participants.get(target.targetSocketId);
    }
    if (!found && target.targetUserId) {
      for (const p of room.participants.values()) {
        if (p.userId === target.targetUserId) {
          found = p;
          break;
        }
      }
    }

    if (!found) {
      return { ok: false, error: 'Không tìm thấy thành viên trong phòng.' };
    }
    if (found.socketId === socketId || found.role === 'host') {
      return { ok: false, error: 'Không thể thay đổi vai trò của Chủ phòng.' };
    }

    found.role = nextRole;
    return {
      ok: true,
      roomId: room.roomId,
      participants: this.getParticipantsList(room),
      room: this.toSnapshot(room),
    };
  }

  public updateNickname(
    socketId: string,
    rawNickname: string
  ): { roomId: string; nickname: string; participants: Participant[] } | null {
    const room = this.getRoomForSocket(socketId);
    if (!room) return null;
    const participant = room.participants.get(socketId);
    if (!participant) return null;

    const nickname = sanitizeNickname(rawNickname);
    participant.nickname = nickname;
    updateRoomVideo(room, participant, 'rename');

    return {
      roomId: room.roomId,
      nickname,
      participants: this.getParticipantsList(room),
    };
  }

  public addTrack(
    socketId: string,
    resolved: ResolvedTrack,
    options: { playNow?: boolean } = {}
  ): {
    roomId: string;
    track: TrackItem;
    startedImmediately: boolean;
    playback: PlaybackState;
    queue: TrackItem[];
    stoppedTabStreamerSocketId: string | null;
  } | null {
    const room = this.getRoomForSocket(socketId);
    if (!room) return null;
    const participant = room.participants.get(socketId);
    const addedBy = participant?.nickname ?? 'Bạn nghe nhạc';
    const now = Date.now();

    const track: TrackItem = {
      ...resolved,
      id: crypto.randomUUID(),
      addedBy,
      addedAt: now,
    };

    let stoppedTabStreamerSocketId: string | null = null;
    const shouldPlayImmediately = options.playNow === true || room.playback.currentTrack === null;

    if (shouldPlayImmediately) {
      if (room.activeTabStreamerSocketId) {
        stoppedTabStreamerSocketId = room.activeTabStreamerSocketId;
        const prevStreamer = room.participants.get(stoppedTabStreamerSocketId);
        if (prevStreamer) prevStreamer.isSharingTabAudio = false;
        room.activeTabStreamerSocketId = null;
      }

      room.playback = {
        currentTrack: track,
        isPlaying: true,
        positionSec: 0,
        updatedAtServerMs: trackStartsAtMs(track, now, room.playback.currentTrack),
        playbackRate: 1,
        controllerName: addedBy,
        lastAction: `${addedBy} đang phát "${track.title}"`,
      };
      this.scheduleAutoAdvance(room);
    } else {
      room.queue.push(track);
    }

    return {
      roomId: room.roomId,
      track: { ...track },
      startedImmediately: shouldPlayImmediately,
      playback: this.clonePlayback(room.playback),
      queue: room.queue.map((t) => ({ ...t })),
      stoppedTabStreamerSocketId,
    };
  }

  public removeTrack(
    socketId: string,
    trackId: string
  ): { roomId: string; removed: boolean; queue: TrackItem[] } | null {
    const room = this.getRoomForSocket(socketId);
    if (!room) return null;
    const idx = room.queue.findIndex((t) => t.id === trackId);
    if (idx !== -1) {
      room.queue.splice(idx, 1);
    }
    return {
      roomId: room.roomId,
      removed: idx !== -1,
      queue: room.queue.map((t) => ({ ...t })),
    };
  }

  public moveTrack(
    socketId: string,
    trackId: unknown,
    toIndex: unknown
  ): { roomId: string; queue: TrackItem[] } | null {
    const room = this.getRoomForSocket(socketId);
    if (!room || !moveQueuedTrack(room.queue, trackId, toIndex)) return null;
    return { roomId: room.roomId, queue: room.queue.map((t) => ({ ...t })) };
  }

  public playTrackFromQueue(
    socketId: string,
    trackId: string
  ): { roomId: string; playback: PlaybackState; queue: TrackItem[] } | null {
    const room = this.getRoomForSocket(socketId);
    if (!room) return null;
    const idx = room.queue.findIndex((t) => t.id === trackId);
    if (idx === -1) return null;

    const [selected] = room.queue.splice(idx, 1);
    const actor = room.participants.get(socketId)?.nickname ?? 'Bạn nghe nhạc';
    const now = Date.now();

    if (room.activeTabStreamerSocketId) {
      const prevStreamer = room.participants.get(room.activeTabStreamerSocketId);
      if (prevStreamer) prevStreamer.isSharingTabAudio = false;
      room.activeTabStreamerSocketId = null;
    }

    room.playback = {
      currentTrack: selected,
      isPlaying: true,
      positionSec: 0,
      updatedAtServerMs: trackStartsAtMs(selected, now, room.playback.currentTrack),
      playbackRate: 1,
      controllerName: actor,
      lastAction: `${actor} đã chọn phát "${selected.title}"`,
    };
    this.scheduleAutoAdvance(room);

    return {
      roomId: room.roomId,
      playback: this.clonePlayback(room.playback),
      queue: room.queue.map((t) => ({ ...t })),
    };
  }

  public play(
    socketId: string,
    requestedPositionSec?: number
  ): { roomId: string; playback: PlaybackState; queue: TrackItem[]; queueChanged: boolean } | null {
    const room = this.getRoomForSocket(socketId);
    if (!room) return null;
    const actor = room.participants.get(socketId)?.nickname ?? 'Bạn nghe nhạc';
    const now = Date.now();
    let queueChanged = false;

    if (!room.playback.currentTrack && room.queue.length > 0) {
      const next = room.queue.shift()!;
      queueChanged = true;
      room.playback = {
        currentTrack: next,
        isPlaying: true,
        positionSec: 0,
        updatedAtServerMs: trackStartsAtMs(next, now, room.playback.currentTrack),
        playbackRate: 1,
        controllerName: actor,
        lastAction: `${actor} bắt đầu phát "${next.title}"`,
      };
      this.scheduleAutoAdvance(room);
    } else if (room.playback.currentTrack) {
      const pos =
        typeof requestedPositionSec === 'number' && Number.isFinite(requestedPositionSec)
          ? Math.max(0, requestedPositionSec)
          : computeLivePositionSec(room.playback, now);

      room.playback = {
        ...room.playback,
        isPlaying: true,
        positionSec: pos,
        updatedAtServerMs: now,
        controllerName: actor,
        lastAction: `${actor} đã tiếp tục phát`,
      };
      this.scheduleAutoAdvance(room);
    }

    return {
      roomId: room.roomId,
      playback: this.clonePlayback(room.playback),
      queue: room.queue.map((t) => ({ ...t })),
      queueChanged,
    };
  }

  public pause(
    socketId: string,
    requestedPositionSec?: number
  ): { roomId: string; playback: PlaybackState } | null {
    const room = this.getRoomForSocket(socketId);
    if (!room) return null;
    const actor = room.participants.get(socketId)?.nickname ?? 'Bạn nghe nhạc';
    const now = Date.now();

    if (room.playback.currentTrack) {
      const pos =
        typeof requestedPositionSec === 'number' && Number.isFinite(requestedPositionSec)
          ? Math.max(0, requestedPositionSec)
          : computeLivePositionSec(room.playback, now);

      room.playback = {
        ...room.playback,
        isPlaying: false,
        positionSec: pos,
        updatedAtServerMs: now,
        controllerName: actor,
        lastAction: `${actor} đã tạm dừng tại ${formatMmSs(pos)}`,
      };
      this.scheduleAutoAdvance(room);
    }

    return {
      roomId: room.roomId,
      playback: this.clonePlayback(room.playback),
    };
  }

  public seek(
    socketId: string,
    positionSec: number
  ): { roomId: string; playback: PlaybackState } | null {
    const room = this.getRoomForSocket(socketId);
    if (!room) return null;
    const actor = room.participants.get(socketId)?.nickname ?? 'Bạn nghe nhạc';
    const now = Date.now();
    const safePos = Number.isFinite(positionSec) ? Math.max(0, positionSec) : 0;

    if (room.playback.currentTrack) {
      room.playback = {
        ...room.playback,
        positionSec: safePos,
        updatedAtServerMs: now,
        controllerName: actor,
        lastAction: `${actor} vừa tua đến ${formatMmSs(safePos)}`,
      };
      this.scheduleAutoAdvance(room);
    }

    return {
      roomId: room.roomId,
      playback: this.clonePlayback(room.playback),
    };
  }

  public skipNext(
    socketId: string
  ): { roomId: string; playback: PlaybackState; queue: TrackItem[] } | null {
    const room = this.getRoomForSocket(socketId);
    if (!room) return null;
    const actor = room.participants.get(socketId)?.nickname ?? 'Bạn nghe nhạc';
    this.advanceToNextInternal(room, actor, `${actor} đã chuyển sang bài tiếp theo`);

    return {
      roomId: room.roomId,
      playback: this.clonePlayback(room.playback),
      queue: room.queue.map((t) => ({ ...t })),
    };
  }

  public setRepeatOne(
    socketId: string,
    repeatOne: unknown
  ): { roomId: string; repeatOne: boolean } | null {
    const room = this.getRoomForSocket(socketId);
    if (!room) return null;
    room.repeatOne = repeatOne === true;
    return { roomId: room.roomId, repeatOne: room.repeatOne };
  }

  public handleTrackEnded(
    socketId: string,
    trackId: string
  ): { roomId: string; advanced: boolean; playback: PlaybackState; queue: TrackItem[] } | null {
    const room = this.getRoomForSocket(socketId);
    if (!room) return null;

    // Idempotent check: only advance if the ended track is still the active currentTrack
    if (!trackId || !room.playback.currentTrack || room.playback.currentTrack.id !== trackId) {
      return {
        roomId: room.roomId,
        advanced: false,
        playback: this.clonePlayback(room.playback),
        queue: room.queue.map((t) => ({ ...t })),
      };
    }

    this.finishCurrentTrack(room);
    return {
      roomId: room.roomId,
      advanced: true,
      playback: this.clonePlayback(room.playback),
      queue: room.queue.map((t) => ({ ...t })),
    };
  }

  public shareFile(socketId: string, payload: unknown) {
    const room = this.getRoomForSocket(socketId);
    const participant = room?.participants.get(socketId);
    if (!room || !participant) return null;
    const share = makeTeamShare(payload, participant, crypto.randomUUID(), Date.now());
    if (!share) return null;
    const { file, text } = share;
    room.sharedFiles.push(file);
    if (room.sharedFiles.length > MAX_ROOM_SHARED_FILES) room.sharedFiles.shift();
    const message = this.appendMessage(room, {
      senderId: participant.userId, senderName: participant.nickname, kind: 'user',
      text: text.slice(0, MAX_CHAT_TEXT_LENGTH), attachment: file,
    });
    return { roomId: room.roomId, file: { ...file }, message, sharedFiles: room.sharedFiles.map(item => ({ ...item })) };
  }

  public addChatMessage(
    socketId: string,
    rawText: string
  ): { roomId: string; message: ChatMessage } | null {
    const room = this.getRoomForSocket(socketId);
    if (!room) return null;
    if (typeof rawText !== 'string') return null;
    const trimmed = rawText.trim().slice(0, MAX_CHAT_TEXT_LENGTH);
    if (!trimmed) return null;

    const participant = room.participants.get(socketId);
    const message = this.appendMessage(room, {
      senderId: participant?.userId ?? socketId,
      senderName: participant?.nickname ?? 'Bạn nghe nhạc',
      text: trimmed,
      kind: 'user',
    });

    return { roomId: room.roomId, message };
  }

  public createReaction(
    socketId: string,
    rawEmoji: string
  ): { roomId: string; reaction: ReactionEvent } | null {
    const room = this.getRoomForSocket(socketId);
    if (!room) return null;
    if (typeof rawEmoji !== 'string') return null;
    const emoji = rawEmoji.trim().slice(0, 16);
    if (!emoji) return null;

    const participant = room.participants.get(socketId);
    const reaction: ReactionEvent = {
      id: crypto.randomUUID(),
      roomId: room.roomId,
      senderId: participant?.userId ?? socketId,
      senderName: participant?.nickname ?? 'Bạn nghe nhạc',
      emoji,
      createdAt: Date.now(),
    };

    return { roomId: room.roomId, reaction };
  }

  public joinVoice(
    socketId: string,
    initialState?: { isMuted?: boolean; isDeafened?: boolean }
  ): {
    roomId: string;
    participant: Participant;
    existingPeers: VoicePeerSummary[];
    participants: Participant[];
  } | null {
    const room = this.getRoomForSocket(socketId);
    if (!room) return null;
    const participant = room.participants.get(socketId);
    if (!participant) return null;

    const existingPeers: VoicePeerSummary[] = [];
    for (const p of room.participants.values()) {
      if (p.socketId !== socketId && p.inVoice) {
        existingPeers.push({
          socketId: p.socketId,
          userId: p.userId,
          nickname: p.nickname,
          isMuted: p.isMuted,
          isDeafened: p.isDeafened,
        });
      }
    }

    participant.inVoice = true;
    participant.isMuted = Boolean(initialState?.isMuted);
    participant.isDeafened = Boolean(initialState?.isDeafened);

    return {
      roomId: room.roomId,
      participant: { ...participant },
      existingPeers,
      participants: this.getParticipantsList(room),
    };
  }

  public leaveVoice(
    socketId: string
  ): { roomId: string; participant: Participant; wasInVoice: boolean; participants: Participant[] } | null {
    const room = this.getRoomForSocket(socketId);
    if (!room) return null;
    const participant = room.participants.get(socketId);
    if (!participant) return null;

    const wasInVoice = participant.inVoice;
    participant.inVoice = false;
    participant.isMuted = false;
    participant.isDeafened = false;

    return {
      roomId: room.roomId,
      participant: { ...participant },
      wasInVoice,
      participants: this.getParticipantsList(room),
    };
  }

  public updateVoiceState(
    socketId: string,
    state: { isMuted: boolean; isDeafened: boolean }
  ): { roomId: string; participant: Participant; participants: Participant[] } | null {
    const room = this.getRoomForSocket(socketId);
    if (!room) return null;
    const participant = room.participants.get(socketId);
    if (!participant) return null;

    participant.isMuted = Boolean(state.isMuted);
    participant.isDeafened = Boolean(state.isDeafened);

    return {
      roomId: room.roomId,
      participant: { ...participant },
      participants: this.getParticipantsList(room),
    };
  }

  public startTabAudio(
    socketId: string,
    rawTitle?: string
  ): {
    roomId: string;
    streamer: Participant;
    title: string;
    peerSocketIds: string[];
    previousStreamerSocketId: string | null;
    participants: Participant[];
    playback: PlaybackState;
  } | null {
    const room = this.getRoomForSocket(socketId);
    if (!room) return null;
    const participant = room.participants.get(socketId);
    if (!participant) return null;

    let previousStreamerSocketId: string | null = null;
    if (room.activeTabStreamerSocketId && room.activeTabStreamerSocketId !== socketId) {
      previousStreamerSocketId = room.activeTabStreamerSocketId;
      const prev = room.participants.get(previousStreamerSocketId);
      if (prev) prev.isSharingTabAudio = false;
    }

    participant.isSharingTabAudio = true;
    room.activeTabStreamerSocketId = socketId;

    const title =
      typeof rawTitle === 'string' && rawTitle.trim()
        ? rawTitle.trim().slice(0, 120)
        : `Âm thanh Tab trực tiếp từ ${participant.nickname}`;

    const now = Date.now();
    const tabTrack: TrackItem = {
      id: `tab-${socketId}-${now}`,
      url: `tab-stream://${socketId}`,
      title,
      artist: participant.nickname,
      sourceType: 'tab-stream',
      addedBy: participant.nickname,
      addedAt: now,
    };

    room.playback = {
      currentTrack: tabTrack,
      isPlaying: true,
      positionSec: 0,
      updatedAtServerMs: now,
      playbackRate: 1,
      controllerName: participant.nickname,
      lastAction: `${participant.nickname} đang phát trực tiếp âm thanh Tab`,
    };
    this.scheduleAutoAdvance(room);

    const peerSocketIds: string[] = [];
    for (const p of room.participants.values()) {
      if (p.socketId !== socketId) {
        peerSocketIds.push(p.socketId);
      }
    }

    return {
      roomId: room.roomId,
      streamer: { ...participant },
      title,
      peerSocketIds,
      previousStreamerSocketId,
      participants: this.getParticipantsList(room),
      playback: this.clonePlayback(room.playback),
    };
  }

  public stopTabAudio(
    socketId: string
  ): {
    roomId: string;
    wasStreaming: boolean;
    participants: Participant[];
    playback: PlaybackState;
    queue: TrackItem[];
  } | null {
    const room = this.getRoomForSocket(socketId);
    if (!room) return null;
    const participant = room.participants.get(socketId);
    if (!participant) return null;

    const wasStreaming = participant.isSharingTabAudio || room.activeTabStreamerSocketId === socketId;
    participant.isSharingTabAudio = false;

    if (room.activeTabStreamerSocketId === socketId) {
      room.activeTabStreamerSocketId = null;
      if (room.playback.currentTrack?.sourceType === 'tab-stream') {
        this.advanceToNextInternal(room, participant.nickname, 'Đã dừng chia sẻ âm thanh Tab');
      }
    }

    return {
      roomId: room.roomId,
      wasStreaming,
      participants: this.getParticipantsList(room),
      playback: this.clonePlayback(room.playback),
      queue: room.queue.map((t) => ({ ...t })),
    };
  }

  public canRelayInSameRoom(fromSocketId: string, targetSocketId: string): Participant | null {
    const room = this.getRoomForSocket(fromSocketId);
    if (!room) return null;
    if (!room.participants.has(targetSocketId)) return null;
    return room.participants.get(fromSocketId) ?? null;
  }

  public startMeeting(
    socketId: string,
    payload?: MeetingStartPayload,
    nowMs = Date.now()
  ):
    | {
        ok: true;
        roomId: string;
        meetingNotes: RoomMeetingNotesState;
        systemMessage?: ChatMessage;
      }
    | { ok: false; error: string } {
    const room = this.getRoomForSocket(socketId);
    if (!room) return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };
    const caller = room.participants.get(socketId);
    if (!caller) return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };

    const res = applyMeetingStart(
      room.meetingNotes,
      { userId: caller.userId, nickname: caller.nickname },
      payload,
      nowMs
    );
    room.meetingNotes = res.meetingNotes;

    let systemMessage: ChatMessage | undefined;
    if (res.transitioned) {
      systemMessage = this.appendMessage(room, {
        senderId: 'system',
        senderName: 'Hệ thống',
        text: `🔴 ${caller.nickname} đã bắt đầu ghi biên bản cuộc họp.`,
        kind: 'system',
      });
    }

    return {
      ok: true,
      roomId: room.roomId,
      meetingNotes: cloneRoomMeetingNotes(room.meetingNotes, room.name),
      ...(systemMessage ? { systemMessage } : {}),
    };
  }

  public stopMeeting(
    socketId: string,
    payload?: MeetingStopPayload,
    nowMs = Date.now()
  ):
    | {
        ok: true;
        roomId: string;
        meetingNotes: RoomMeetingNotesState;
        systemMessage?: ChatMessage;
      }
    | { ok: false; error: string } {
    const room = this.getRoomForSocket(socketId);
    if (!room) return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };
    const caller = room.participants.get(socketId);
    if (!caller) return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };

    const res = applyMeetingStop(
      room.meetingNotes,
      { userId: caller.userId, nickname: caller.nickname },
      this.getParticipantsList(room),
      payload,
      nowMs
    );
    room.meetingNotes = res.meetingNotes;

    let systemMessage: ChatMessage | undefined;
    if (res.transitioned) {
      systemMessage = this.appendMessage(room, {
        senderId: 'system',
        senderName: 'Hệ thống',
        text: `📋 ${caller.nickname} đã dừng ghi và lập biên bản cuộc họp.`,
        kind: 'system',
      });
    }

    return {
      ok: true,
      roomId: room.roomId,
      meetingNotes: cloneRoomMeetingNotes(room.meetingNotes, room.name),
      ...(systemMessage ? { systemMessage } : {}),
    };
  }

  public addMeetingEntry(
    socketId: string,
    payload: unknown,
    nowMs = Date.now()
  ):
    | {
        ok: true;
        roomId: string;
        meetingNotes: RoomMeetingNotesState;
        entry: MeetingTranscriptEntry;
        deduplicated: boolean;
      }
    | { ok: false; error: string } {
    const room = this.getRoomForSocket(socketId);
    if (!room) return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };
    const caller = room.participants.get(socketId);
    if (!caller) return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };

    const res = applyMeetingEntryAdd(
      room.meetingNotes,
      { userId: caller.userId, nickname: caller.nickname },
      payload,
      nowMs,
      this.getParticipantsList(room)
    );
    if (!res.ok) return res;

    room.meetingNotes = res.meetingNotes;
    return {
      ok: true,
      roomId: room.roomId,
      meetingNotes: cloneRoomMeetingNotes(room.meetingNotes, room.name),
      entry: { ...res.entry },
      deduplicated: res.deduplicated,
    };
  }

  public generateMeetingMinutes(
    socketId: string,
    nowMs = Date.now()
  ):
    | {
        ok: true;
        roomId: string;
        meetingNotes: RoomMeetingNotesState;
      }
    | { ok: false; error: string } {
    const room = this.getRoomForSocket(socketId);
    if (!room) return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };
    const caller = room.participants.get(socketId);
    if (!caller) return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };

    const res = applyMeetingGenerate(
      room.meetingNotes,
      { nickname: caller.nickname },
      this.getParticipantsList(room),
      nowMs
    );
    if (!res.ok) return res;

    room.meetingNotes = res.meetingNotes;
    return {
      ok: true,
      roomId: room.roomId,
      meetingNotes: cloneRoomMeetingNotes(room.meetingNotes, room.name),
    };
  }

  public updateMeetingMinutes(
    socketId: string,
    patch: unknown,
    nowMs = Date.now()
  ):
    | {
        ok: true;
        roomId: string;
        meetingNotes: RoomMeetingNotesState;
      }
    | { ok: false; error: string } {
    const room = this.getRoomForSocket(socketId);
    if (!room) return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };
    const caller = room.participants.get(socketId);
    if (!caller) return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };

    const res = applyMeetingMinutesUpdate(
      room.meetingNotes,
      { nickname: caller.nickname },
      patch,
      nowMs
    );
    if (!res.ok) return res;

    room.meetingNotes = res.meetingNotes;
    return {
      ok: true,
      roomId: room.roomId,
      meetingNotes: cloneRoomMeetingNotes(room.meetingNotes, room.name),
    };
  }

  public clearMeetingNotes(
    socketId: string
  ):
    | {
        ok: true;
        roomId: string;
        meetingNotes: RoomMeetingNotesState;
      }
    | { ok: false; error: string } {
    const room = this.getRoomForSocket(socketId);
    if (!room) return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };
    const caller = room.participants.get(socketId);
    if (!caller) return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };

    const res = applyMeetingClear(
      room.meetingNotes,
      { nickname: caller.nickname },
      room.name
    );
    room.meetingNotes = res.meetingNotes;
    return {
      ok: true,
      roomId: room.roomId,
      meetingNotes: cloneRoomMeetingNotes(room.meetingNotes, room.name),
    };
  }

  private resolveWhiteboardCaller(
    socketId: string
  ): { room: InternalRoom; caller: WhiteboardCaller; participant: Participant } | null {
    const room = this.getRoomForSocket(socketId);
    if (!room) return null;
    const participant = room.participants.get(socketId);
    if (!participant) return null;
    const role: ParticipantRole =
      participant.role === 'host' || participant.role === 'dj' ? participant.role : 'member';
    return {
      room,
      participant,
      caller: {
        userId: participant.userId,
        nickname: participant.nickname,
        role,
      },
    };
  }

  public upsertWhiteboardElement(
    socketId: string,
    payload: unknown,
    nowMs = Date.now()
  ):
    | (ReturnType<typeof whiteboardUpsertResult> & { roomId: string })
    | { ok: false; error: string } {
    const ctx = this.resolveWhiteboardCaller(socketId);
    if (!ctx) return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };

    const res = applyWhiteboardElementUpsert(ctx.room.whiteboard, ctx.caller, payload, nowMs);
    if (!res.ok) return res;

    ctx.room.whiteboard = res.whiteboard;
    return { roomId: ctx.room.roomId, ...whiteboardUpsertResult(payload, res) };
  }

  public deleteWhiteboardElement(
    socketId: string,
    payload: unknown,
    nowMs = Date.now()
  ):
    | {
        ok: true;
        roomId: string;
        whiteboard: RoomWhiteboardState;
        removedElementId: string;
      }
    | { ok: false; error: string } {
    const ctx = this.resolveWhiteboardCaller(socketId);
    if (!ctx) return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };

    const res = applyWhiteboardElementDelete(ctx.room.whiteboard, ctx.caller, payload, nowMs);
    if (!res.ok) return res;

    ctx.room.whiteboard = res.whiteboard;
    return {
      ok: true,
      roomId: ctx.room.roomId,
      whiteboard: cloneRoomWhiteboard(ctx.room.whiteboard, nowMs),
      removedElementId: res.removedElementId,
    };
  }

  public voteWhiteboardSticky(
    socketId: string,
    payload: unknown,
    nowMs = Date.now()
  ):
    | {
        ok: true;
        roomId: string;
        whiteboard: RoomWhiteboardState;
        element: WhiteboardStickyElement;
      }
    | { ok: false; error: string } {
    const ctx = this.resolveWhiteboardCaller(socketId);
    if (!ctx) return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };

    const res = applyWhiteboardStickyVote(ctx.room.whiteboard, ctx.caller, payload, nowMs);
    if (!res.ok) return res;

    ctx.room.whiteboard = res.whiteboard;
    return {
      ok: true,
      roomId: ctx.room.roomId,
      whiteboard: cloneRoomWhiteboard(ctx.room.whiteboard, nowMs),
      element: res.element,
    };
  }

  public resolveWhiteboardSticky(
    socketId: string,
    payload: unknown,
    nowMs = Date.now()
  ):
    | {
        ok: true;
        roomId: string;
        whiteboard: RoomWhiteboardState;
        element: WhiteboardStickyElement;
      }
    | { ok: false; error: string } {
    const ctx = this.resolveWhiteboardCaller(socketId);
    if (!ctx) return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };

    const res = applyWhiteboardStickyResolve(ctx.room.whiteboard, ctx.caller, payload, nowMs);
    if (!res.ok) return res;

    ctx.room.whiteboard = res.whiteboard;
    return {
      ok: true,
      roomId: ctx.room.roomId,
      whiteboard: cloneRoomWhiteboard(ctx.room.whiteboard, nowMs),
      element: res.element,
    };
  }

  public undoWhiteboard(
    socketId: string,
    payload?: unknown,
    nowMs = Date.now()
  ):
    | {
        ok: true;
        roomId: string;
        whiteboard: RoomWhiteboardState;
        removedElementId: string;
      }
    | { ok: false; error: string } {
    const ctx = this.resolveWhiteboardCaller(socketId);
    if (!ctx) return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };

    const res = applyWhiteboardUndo(ctx.room.whiteboard, ctx.caller, payload, nowMs);
    if (!res.ok) return res;

    ctx.room.whiteboard = res.whiteboard;
    return {
      ok: true,
      roomId: ctx.room.roomId,
      whiteboard: cloneRoomWhiteboard(ctx.room.whiteboard, nowMs),
      removedElementId: res.removedElementId,
    };
  }

  public addWhiteboardPage(
    socketId: string,
    payload?: unknown,
    nowMs = Date.now()
  ):
    | {
        ok: true;
        roomId: string;
        whiteboard: RoomWhiteboardState;
        page: WhiteboardPage;
      }
    | { ok: false; error: string } {
    const ctx = this.resolveWhiteboardCaller(socketId);
    if (!ctx) return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };

    const res = applyWhiteboardPageAdd(ctx.room.whiteboard, ctx.caller, payload, nowMs);
    if (!res.ok) return res;

    ctx.room.whiteboard = res.whiteboard;
    return {
      ok: true,
      roomId: ctx.room.roomId,
      whiteboard: cloneRoomWhiteboard(ctx.room.whiteboard, nowMs),
      page: res.page,
    };
  }

  public selectWhiteboardPage(
    socketId: string,
    payload: unknown,
    nowMs = Date.now()
  ):
    | {
        ok: true;
        roomId: string;
        whiteboard: RoomWhiteboardState;
      }
    | { ok: false; error: string } {
    const ctx = this.resolveWhiteboardCaller(socketId);
    if (!ctx) return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };

    const res = applyWhiteboardPageSelect(ctx.room.whiteboard, ctx.caller, payload, nowMs);
    if (!res.ok) return res;

    ctx.room.whiteboard = res.whiteboard;
    return {
      ok: true,
      roomId: ctx.room.roomId,
      whiteboard: cloneRoomWhiteboard(ctx.room.whiteboard, nowMs),
    };
  }

  public deleteWhiteboardPage(
    socketId: string,
    payload: unknown,
    nowMs = Date.now()
  ):
    | {
        ok: true;
        roomId: string;
        whiteboard: RoomWhiteboardState;
      }
    | { ok: false; error: string } {
    const ctx = this.resolveWhiteboardCaller(socketId);
    if (!ctx) return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };

    const res = applyWhiteboardPageDelete(ctx.room.whiteboard, ctx.caller, payload, nowMs);
    if (!res.ok) return res;

    ctx.room.whiteboard = res.whiteboard;
    return {
      ok: true,
      roomId: ctx.room.roomId,
      whiteboard: cloneRoomWhiteboard(ctx.room.whiteboard, nowMs),
    };
  }

  public clearWhiteboardPage(
    socketId: string,
    payload?: unknown,
    nowMs = Date.now()
  ):
    | {
        ok: true;
        roomId: string;
        whiteboard: RoomWhiteboardState;
      }
    | { ok: false; error: string } {
    const ctx = this.resolveWhiteboardCaller(socketId);
    if (!ctx) return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };

    const res = applyWhiteboardClearPage(ctx.room.whiteboard, ctx.caller, payload, nowMs);
    if (!res.ok) return res;

    ctx.room.whiteboard = res.whiteboard;
    return {
      ok: true,
      roomId: ctx.room.roomId,
      whiteboard: cloneRoomWhiteboard(ctx.room.whiteboard, nowMs),
    };
  }

  public setWhiteboardConfig(
    socketId: string,
    payload: unknown,
    nowMs = Date.now()
  ):
    | {
        ok: true;
        roomId: string;
        whiteboard: RoomWhiteboardState;
        systemMessage?: ChatMessage;
      }
    | { ok: false; error: string } {
    const ctx = this.resolveWhiteboardCaller(socketId);
    if (!ctx) return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };

    const res = applyWhiteboardSetConfig(ctx.room.whiteboard, ctx.caller, payload, nowMs);
    if (!res.ok) return res;

    ctx.room.whiteboard = res.whiteboard;
    let systemMessage: ChatMessage | undefined;
    if (res.shareTransition === 'started' || res.shareTransition === 'stopped') {
      systemMessage = this.appendMessage(ctx.room, {
        senderId: 'system',
        senderName: 'Hệ thống',
        text: formatWhiteboardShareSystemMessage(
          res.shareTransition,
          ctx.participant.nickname,
          ctx.room.whiteboard.locked
        ),
        kind: 'system',
      });
    }

    return {
      ok: true,
      roomId: ctx.room.roomId,
      whiteboard: cloneRoomWhiteboard(ctx.room.whiteboard, nowMs),
      ...(systemMessage ? { systemMessage } : {}),
    };
  }

  public buildWhiteboardCursor(
    socketId: string,
    payload: unknown,
    nowMs = Date.now()
  ): { roomId: string; cursor: WhiteboardCursorBroadcastPayload } | null {
    const ctx = this.resolveWhiteboardCaller(socketId);
    if (!ctx) return null;
    const cursor = sanitizeWhiteboardCursor(
      {
        socketId: ctx.participant.socketId,
        userId: ctx.participant.userId,
        nickname: ctx.participant.nickname,
      },
      payload,
      nowMs
    );
    if (!cursor) return null;
    return {
      roomId: ctx.room.roomId,
      cursor,
    };
  }

  /** The song played to its end: play it again on repeat, otherwise go on with the queue. */
  private finishCurrentTrack(room: InternalRoom): void {
    const again = room.repeatOne
      ? repeatCurrentTrack(room.playback, computeLivePositionSec(room.playback), Date.now(), crypto.randomUUID())
      : null;
    if (!again) {
      this.advanceToNextInternal(room, 'Hệ thống', 'Tự động chuyển bài tiếp theo');
      return;
    }
    room.playback = again;
    this.scheduleAutoAdvance(room);
  }

  private advanceToNextInternal(room: InternalRoom, controllerName: string, actionLabel: string): void {
    const now = Date.now();
    if (room.queue.length > 0) {
      const next = room.queue.shift()!;
      room.playback = {
        currentTrack: next,
        isPlaying: true,
        positionSec: 0,
        updatedAtServerMs: trackStartsAtMs(next, now, room.playback.currentTrack),
        playbackRate: 1,
        controllerName,
        lastAction: `${actionLabel}: "${next.title}"`,
      };
      this.scheduleAutoAdvance(room);
    } else {
      room.playback = {
        currentTrack: null,
        isPlaying: false,
        positionSec: 0,
        updatedAtServerMs: now,
        playbackRate: 1,
        controllerName,
        lastAction: actionLabel,
      };
      this.scheduleAutoAdvance(room);
    }
  }

  private getRoomForSocket(socketId: string): InternalRoom | null {
    const roomId = this.socketToRoom.get(socketId);
    if (!roomId) return null;
    return this.rooms.get(roomId) ?? null;
  }

  private appendMessage(
    room: InternalRoom,
    input: { senderId: string; senderName: string; text: string; attachment?: SharedFileAttachment; kind: 'user' | 'system' }
  ): ChatMessage {
    const message: ChatMessage = {
      id: crypto.randomUUID(),
      roomId: room.roomId,
      senderId: input.senderId,
      senderName: input.senderName,
      text: input.text,
      createdAt: Date.now(),
      kind: input.kind,
      ...(input.attachment && { attachment: input.attachment }),
    };
    room.messages.push(message);
    if (room.messages.length > MAX_CHAT_HISTORY) {
      room.messages.splice(0, room.messages.length - MAX_CHAT_HISTORY);
    }
    return cloneChatMessage(message);
  }

  private getParticipantsList(room: InternalRoom): Participant[] {
    return Array.from(room.participants.values()).map((p) => ({ ...p }));
  }

  private clonePlayback(playback: PlaybackState): PlaybackState {
    return {
      ...playback,
      anchorPositionSec: playback.positionSec,
      anchorTimestampMs: playback.updatedAtServerMs,
      currentTrack: playback.currentTrack ? { ...playback.currentTrack } : null,
    };
  }

  private toSnapshot(room: InternalRoom): RoomSnapshot {
    const now = Date.now();
    const livePos = room.playback.currentTrack ? computeLivePositionSec(room.playback, now) : 0;
    // A track that has not started yet keeps its start time.
    const anchorMs = room.playback.isPlaying ? Math.max(now, room.playback.updatedAtServerMs) : now;
    const livePlayback: PlaybackState = room.playback.currentTrack
      ? {
          ...this.clonePlayback(room.playback),
          positionSec: livePos,
          updatedAtServerMs: anchorMs,
          anchorPositionSec: livePos,
          anchorTimestampMs: anchorMs,
        }
      : this.clonePlayback(room.playback);

    const participants = this.getParticipantsList(room);
    const hostSocketId = participants.find((p) => p.role === 'host')?.socketId ?? null;

    return {
      roomId: room.roomId,
      name: room.name,
      createdAt: room.createdAt,
      controlMode: room.controlMode,
      roomTheme: { ...room.roomTheme },
      hostSocketId,
      participants,
      queue: room.queue.map((t) => ({ ...t })),
      playback: livePlayback,
      repeatOne: room.repeatOne,
      sharedFiles: (room.sharedFiles ?? []).map(file => ({ ...file })),
      messages: room.messages.map(cloneChatMessage),
      activeTabStreamerSocketId: room.activeTabStreamerSocketId,
      meetingNotes: cloneRoomMeetingNotes(room.meetingNotes, room.name),
      videoState: room.videoState,
      whiteboard: cloneRoomWhiteboard(room.whiteboard, now),
    };
  }
}
