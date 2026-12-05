import crypto from 'node:crypto';
import type {
  ChatMessage,
  Participant,
  PlaybackState,
  ReactionEvent,
  ResolvedTrack,
  RoomSnapshot,
  TrackItem,
  VoicePeerSummary,
} from '../shared/types.js';

const MAX_CHAT_HISTORY = 100;
const MAX_CHAT_TEXT_LENGTH = 1000;

interface InternalRoom {
  roomId: string;
  name: string;
  createdAt: number;
  participants: Map<string, Participant>;
  queue: TrackItem[];
  playback: PlaybackState;
  messages: ChatMessage[];
  activeTabStreamerSocketId: string | null;
}

function formatMmSs(sec: number): string {
  const clamped = Math.max(0, Math.floor(sec));
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function sanitizeRoomId(raw?: string): string {
  if (!raw || typeof raw !== 'string') {
    return `phong-${crypto.randomBytes(3).toString('hex')}`;
  }
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug.length >= 2 ? slug : `phong-${crypto.randomBytes(3).toString('hex')}`;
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

export class RoomStore {
  private readonly rooms = new Map<string, InternalRoom>();
  private readonly socketToRoom = new Map<string, string>();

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
    const room: InternalRoom = {
      roomId,
      name: input.name?.trim().slice(0, 80) || `Phòng nghe chung #${roomId}`,
      createdAt: now,
      participants: new Map(),
      queue: [],
      playback: {
        currentTrack: null,
        isPlaying: false,
        positionSec: 0,
        updatedAtServerMs: now,
        playbackRate: 1,
      },
      messages: [],
      activeTabStreamerSocketId: null,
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

    const participant: Participant = {
      socketId: params.socketId,
      userId,
      nickname,
      joinedAt: now,
      inVoice: false,
      isMuted: false,
      isDeafened: false,
      isSharingTabAudio: false,
    };

    room.participants.set(params.socketId, participant);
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

    room.participants.delete(socketId);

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

    const systemMessage = this.appendMessage(room, {
      senderId: 'system',
      senderName: 'Hệ thống',
      text: `${participant.nickname} đã rời phòng.`,
      kind: 'system',
    });

    return {
      roomId,
      participant,
      wasInVoice,
      wasTabStreamer,
      systemMessage,
      participants: this.getParticipantsList(room),
      playbackChanged,
      playback: this.clonePlayback(room.playback),
      queue: room.queue.map((t) => ({ ...t })),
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
        updatedAtServerMs: now,
        playbackRate: 1,
        controllerName: addedBy,
        lastAction: `${addedBy} đang phát "${track.title}"`,
      };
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
      updatedAtServerMs: now,
      playbackRate: 1,
      controllerName: actor,
      lastAction: `${actor} đã chọn phát "${selected.title}"`,
    };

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
        updatedAtServerMs: now,
        playbackRate: 1,
        controllerName: actor,
        lastAction: `${actor} bắt đầu phát "${next.title}"`,
      };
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

    this.advanceToNextInternal(room, 'Hệ thống', 'Tự động chuyển bài tiếp theo');
    return {
      roomId: room.roomId,
      advanced: true,
      playback: this.clonePlayback(room.playback),
      queue: room.queue.map((t) => ({ ...t })),
    };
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

  private advanceToNextInternal(room: InternalRoom, controllerName: string, actionLabel: string): void {
    const now = Date.now();
    if (room.queue.length > 0) {
      const next = room.queue.shift()!;
      room.playback = {
        currentTrack: next,
        isPlaying: true,
        positionSec: 0,
        updatedAtServerMs: now,
        playbackRate: 1,
        controllerName,
        lastAction: `${actionLabel}: "${next.title}"`,
      };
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
    }
  }

  private getRoomForSocket(socketId: string): InternalRoom | null {
    const roomId = this.socketToRoom.get(socketId);
    if (!roomId) return null;
    return this.rooms.get(roomId) ?? null;
  }

  private appendMessage(
    room: InternalRoom,
    input: { senderId: string; senderName: string; text: string; kind: 'user' | 'system' }
  ): ChatMessage {
    const message: ChatMessage = {
      id: crypto.randomUUID(),
      roomId: room.roomId,
      senderId: input.senderId,
      senderName: input.senderName,
      text: input.text,
      createdAt: Date.now(),
      kind: input.kind,
    };
    room.messages.push(message);
    if (room.messages.length > MAX_CHAT_HISTORY) {
      room.messages.splice(0, room.messages.length - MAX_CHAT_HISTORY);
    }
    return { ...message };
  }

  private getParticipantsList(room: InternalRoom): Participant[] {
    return Array.from(room.participants.values()).map((p) => ({ ...p }));
  }

  private clonePlayback(playback: PlaybackState): PlaybackState {
    return {
      ...playback,
      currentTrack: playback.currentTrack ? { ...playback.currentTrack } : null,
    };
  }

  private toSnapshot(room: InternalRoom): RoomSnapshot {
    const now = Date.now();
    const livePlayback: PlaybackState = room.playback.currentTrack
      ? {
          ...this.clonePlayback(room.playback),
          positionSec: computeLivePositionSec(room.playback, now),
          updatedAtServerMs: now,
        }
      : this.clonePlayback(room.playback);

    return {
      roomId: room.roomId,
      name: room.name,
      createdAt: room.createdAt,
      participants: this.getParticipantsList(room),
      queue: room.queue.map((t) => ({ ...t })),
      playback: livePlayback,
      messages: room.messages.map((m) => ({ ...m })),
      activeTabStreamerSocketId: room.activeTabStreamerSocketId,
    };
  }
}
