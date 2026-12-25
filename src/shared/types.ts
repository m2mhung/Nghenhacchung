import type { RoomAvatars } from './avatar.js';

export type TrackSourceType = 'audio' | 'youtube' | 'soundcloud' | 'upload' | 'tab-stream';

export interface TrackItem {
  id: string;
  url: string;
  title: string;
  artist?: string;
  thumbnailUrl?: string;
  sourceType: TrackSourceType;
  externalId?: string;
  durationSec?: number;
  addedBy: string;
  addedAt: number;
}

export type ResolvedTrack = Omit<TrackItem, 'id' | 'addedBy' | 'addedAt'>;

export interface DemoTrack {
  url: string;
  title: string;
  artist: string;
  durationSec: number;
}

export type ParticipantRole = 'host' | 'dj' | 'member';
export type RoomControlMode = 'open' | 'host-dj-only';

/**
 * Room-wide look. `enabled` (default true) makes everyone in the room share one
 * theme; `themeId`/`mode` stay null until the host publishes one.
 * `allowMembers` (default false, host-only switch) lets anyone in the room change
 * that shared theme for everybody.
 */
export interface RoomTheme {
  enabled: boolean;
  allowMembers: boolean;
  themeId: string | null;
  mode: 'dark' | 'light' | null;
  updatedBy?: string;
}

export const DEFAULT_ROOM_THEME: RoomTheme = {
  enabled: true,
  allowMembers: false,
  themeId: null,
  mode: null,
};

const ROOM_THEME_ID_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;

/** Validates a client-supplied room theme; returns null when it is malformed. */
export function normalizeRoomThemeInput(
  input: unknown
): (Omit<RoomTheme, 'updatedBy' | 'allowMembers'> & { allowMembers?: boolean }) | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Record<string, unknown>;
  if (typeof raw.enabled !== 'boolean') return null;
  if (raw.allowMembers !== undefined && typeof raw.allowMembers !== 'boolean') return null;
  const themeId =
    raw.themeId === undefined || raw.themeId === null
      ? null
      : typeof raw.themeId === 'string' && ROOM_THEME_ID_PATTERN.test(raw.themeId)
        ? raw.themeId
        : undefined;
  const mode =
    raw.mode === undefined || raw.mode === null
      ? null
      : raw.mode === 'dark' || raw.mode === 'light'
        ? raw.mode
        : undefined;
  if (themeId === undefined || mode === undefined) return null;
  const out: Omit<RoomTheme, 'updatedBy' | 'allowMembers'> & { allowMembers?: boolean } = {
    enabled: raw.enabled,
    themeId,
    mode,
  };
  if (typeof raw.allowMembers === 'boolean') out.allowMembers = raw.allowMembers;
  return out;
}

/**
 * Shared permission rule for `room:set-theme` (Node server and P2P host):
 *  - the host may change everything, including the two switches;
 *  - anyone else may only change the theme/mode, and only while the room theme
 *    is on and the host allows members to change it.
 */
export function applyRoomThemeChange(
  current: RoomTheme | undefined,
  input: unknown,
  caller: { role?: string; nickname: string }
): { ok: true; roomTheme: RoomTheme } | { ok: false; error: string } {
  const base: RoomTheme = { ...DEFAULT_ROOM_THEME, ...(current ?? {}) };
  const next = normalizeRoomThemeInput(input);
  if (!next) return { ok: false, error: 'Giao diện phòng không hợp lệ.' };
  if (caller.role === 'host') {
    return {
      ok: true,
      roomTheme: {
        enabled: next.enabled,
        allowMembers: next.allowMembers ?? base.allowMembers,
        themeId: next.themeId,
        mode: next.mode,
        updatedBy: caller.nickname,
      },
    };
  }
  if (!base.enabled || !base.allowMembers) {
    return { ok: false, error: 'Chủ phòng chưa cho phép mọi người đổi giao diện của phòng.' };
  }
  if (!next.themeId || !next.mode) return { ok: false, error: 'Giao diện phòng không hợp lệ.' };
  return {
    ok: true,
    roomTheme: { ...base, themeId: next.themeId, mode: next.mode, updatedBy: caller.nickname },
  };
}

export interface PlaybackState {
  currentTrack: TrackItem | null;
  isPlaying: boolean;
  positionSec: number;
  updatedAtServerMs: number;
  playbackRate: number;
  anchorPositionSec?: number;
  anchorTimestampMs?: number;
  controllerName?: string;
  lastAction?: string;
}

export interface Participant {
  socketId: string;
  userId: string;
  nickname: string;
  joinedAt: number;
  role?: ParticipantRole;
  inVoice: boolean;
  isMuted: boolean;
  isDeafened: boolean;
  isSharingTabAudio: boolean;
}

export type SharedFileKind = 'image' | 'document' | 'spreadsheet' | 'presentation' | 'archive' | 'audio' | 'video' | 'code-text';

export interface SharedFileAttachment {
  id: string;
  url: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  fileKind: SharedFileKind;
  uploadedBy: string;
  uploadedByUserId: string;
  uploadedAt: number;
}

export interface ShareTeamFileResponse {
  ok: boolean;
  url?: string;
  fileName?: string;
  mimeType?: string;
  sizeBytes?: number;
  fileKind?: SharedFileKind;
  error?: string;
}

export interface FileShareSendPayload {
  url: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  fileKind?: SharedFileKind;
  comment?: string;
}

export interface FileShareSendAck {
  ok: boolean;
  file?: SharedFileAttachment;
  message?: ChatMessage;
  sharedFiles?: SharedFileAttachment[];
  error?: string;
}

export interface ChatMessage {
  attachment?: SharedFileAttachment;
  id: string;
  roomId: string;
  senderId: string;
  senderName: string;
  text: string;
  createdAt: number;
  kind: 'user' | 'system';
}

export interface ReactionEvent {
  id: string;
  roomId: string;
  senderId: string;
  senderName: string;
  emoji: string;
  createdAt: number;
}

export type MeetingSpeechLang = 'vi-VN' | 'en-US';
export type MeetingTranscriptSource = 'speech' | 'manual' | 'livestream' | 'file' | 'offline-mic';
export type MeetingTaskStatus = 'todo' | 'in-progress' | 'done';

export interface MeetingTranscriptEntry {
  id: string;
  speakerId: string;
  speakerName: string;
  text: string;
  createdAt: number;
  source: MeetingTranscriptSource;
}

export interface MeetingTaskItem {
  id: string;
  title: string;
  assignee: string;
  dueDate: string;
  status: MeetingTaskStatus;
  sourceEntryId?: string;
  /** `assignee::title` as first heard, so edits survive regenerating the minutes. */
  originKey?: string;
}

export type MeetingEditableSection = 'summary' | 'discussionPoints' | 'decisions';

export interface MeetingMinutesDocument {
  title: string;
  summary: string;
  discussionPoints: string[];
  decisions: string[];
  tasks: MeetingTaskItem[];
  generatedAt: number | null;
  updatedAt: number | null;
  updatedBy?: string;
  /** Sections someone typed into; regenerating must not overwrite them. */
  editedSections?: MeetingEditableSection[];
  /** `originKey` → when it was deleted, so earlier speech does not bring the task back. */
  dismissedTasks?: Record<string, number>;
}

export interface RoomMeetingNotesState {
  isRecording: boolean;
  lang: MeetingSpeechLang;
  startedAt: number | null;
  startedBy: string | null;
  stoppedAt: number | null;
  stoppedBy: string | null;
  entries: MeetingTranscriptEntry[];
  minutes: MeetingMinutesDocument;
}

export type WhiteboardTool =
  | 'pen'
  | 'highlighter'
  | 'line'
  | 'arrow'
  | 'rect'
  | 'ellipse'
  | 'text'
  | 'sticky'
  | 'eraser'
  | 'pan'
  | 'laser';

export type WhiteboardBackground = 'dark-grid' | 'light-grid' | 'plain-dark' | 'plain-light';
export type WhiteboardStickyCategory = 'idea' | 'question' | 'opinion';

export interface WhiteboardPoint {
  x: number;
  y: number;
  /** Optional stylus/pen pressure in [0.05, 1.0]. */
  p?: number;
}

export interface WhiteboardElementBase {
  id: string;
  authorId: string;
  authorName: string;
  createdAt: number;
  updatedAt: number;
}

export interface WhiteboardStrokeElement extends WhiteboardElementBase {
  kind: 'stroke';
  mode: 'pen' | 'highlighter';
  points: WhiteboardPoint[];
  color: string;
  width: number;
  opacity: number;
}

export interface WhiteboardShapeElement extends WhiteboardElementBase {
  kind: 'shape';
  shape: 'line' | 'arrow' | 'rect' | 'ellipse';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: string;
  width: number;
  fill?: string | null;
}

export interface WhiteboardTextElement extends WhiteboardElementBase {
  kind: 'text';
  x: number;
  y: number;
  text: string;
  color: string;
  fontSize: number;
}

export interface WhiteboardStickyElement extends WhiteboardElementBase {
  kind: 'sticky';
  category: WhiteboardStickyCategory;
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
  color?: string;
  /** List of participant userIds who upvoted (+1) this card. */
  votes: string[];
  /** Whether a question/topic has been answered/resolved. */
  resolved: boolean;
  /** Optional concise answer / resolution note. */
  answer?: string;
  answeredBy?: string;
}

export type WhiteboardElement =
  | WhiteboardStrokeElement
  | WhiteboardShapeElement
  | WhiteboardTextElement
  | WhiteboardStickyElement;

export interface WhiteboardPage {
  id: string;
  title: string;
  elements: WhiteboardElement[];
  createdAt: number;
}

export interface RoomWhiteboardState {
  activePageId: string;
  pages: WhiteboardPage[];
  background: WhiteboardBackground;
  /** When true, the whiteboard is actively shared/presented to the whole room so every member sees it automatically. Default false. */
  isShared: boolean;
  sharedBy?: string | null;
  sharedByUserId?: string | null;
  sharedAt?: number | null;
  /** When false (default), everyone in the room can draw & collaborate ("Cho phép mọi người cùng tham gia"). When true, only Host/DJ/active sharer can draw/edit (members can still view & upvote sticky cards). */
  locked: boolean;
  presenterName?: string | null;
  updatedAt: number;
  updatedBy?: string;
}

export interface RoomSnapshot {
  videoState?: RoomVideoState;
  roomId: string;
  name: string;
  createdAt: number;
  controlMode?: RoomControlMode;
  roomTheme?: RoomTheme;
  hostSocketId?: string | null;
  participants: Participant[];
  queue: TrackItem[];
  playback: PlaybackState;
  /** The whole room hears the current song again and again until someone turns this off. */
  repeatOne?: boolean;
  sharedFiles?: SharedFileAttachment[];
  messages: ChatMessage[];
  activeTabStreamerSocketId: string | null;
  meetingNotes?: RoomMeetingNotesState;
  whiteboard?: RoomWhiteboardState;
}

// REST API Contracts
export interface HealthResponse {
  ok: true;
  rooms: number;
  uptimeSec: number;
}

export interface CreateRoomRequest {
  roomId?: string;
  name?: string;
  nickname?: string;
}

export interface CreateRoomResponse {
  ok: true;
  roomId: string;
  room: RoomSnapshot;
}

export interface GetRoomResponse {
  ok: boolean;
  room?: RoomSnapshot;
  error?: string;
}

export interface DemoTracksResponse {
  ok: true;
  tracks: DemoTrack[];
}

export interface ResolveLinkResponse {
  ok: boolean;
  track?: ResolvedTrack;
  error?: string;
}

export interface UploadAudioResponse {
  ok: boolean;
  url?: string;
  title?: string;
  error?: string;
}

// Socket.IO Payloads & Acknowledgements
export interface RoomJoinPayload {
  roomId: string;
  userId?: string;
  nickname: string;
}

export interface RoomJoinAck {
  ok: boolean;
  room?: RoomSnapshot;
  userId?: string;
  socketId?: string;
  error?: string;
}

export interface SyncPingPayload {
  clientSendMs: number;
}

export interface SyncPongPayload {
  clientSendMs: number;
  serverNowMs: number;
}

export interface QueueAddPayload {
  url: string;
  title?: string;
  artist?: string;
  thumbnailUrl?: string;
  durationSec?: number;
  sourceType?: TrackSourceType;
  playNow?: boolean;
}

export interface QueueAddAck {
  ok: boolean;
  track?: TrackItem;
  playback?: PlaybackState;
  queue?: TrackItem[];
  error?: string;
}

export interface QueueTrackActionPayload {
  trackId: string;
}

export interface QueueMovePayload {
  trackId: string;
  /** Place in the queue after the move, counted from 0. */
  toIndex: number;
}

export interface PlaybackSeekPayload {
  positionSec: number;
}

export interface PlaybackPositionPayload {
  positionSec?: number;
}

export interface PlaybackEndedPayload {
  trackId: string;
}

export interface PlaybackEndedAck {
  ok: boolean;
  advanced: boolean;
  playback?: PlaybackState;
}

export interface ChatSendPayload {
  text: string;
}

export interface ChatSendAck {
  ok: boolean;
  message?: ChatMessage;
  error?: string;
}

export interface ChatReactPayload {
  emoji: string;
}

export interface VoicePeerSummary {
  socketId: string;
  userId: string;
  nickname: string;
  isMuted: boolean;
  isDeafened: boolean;
}

export interface VoiceJoinAck {
  ok: boolean;
  peerSocketIds: string[];
  peers: VoicePeerSummary[];
  error?: string;
}

export interface VoiceStatePayload {
  isMuted: boolean;
  isDeafened: boolean;
}

export interface VoicePeerEventPayload {
  socketId: string;
  userId: string;
  nickname: string;
}

export interface WebRTCSignalData {
  type: 'offer' | 'answer' | 'ice-candidate';
  sdp?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit | null;
}

export interface VoiceSignalSendPayload {
  targetSocketId: string;
  signal?: WebRTCSignalData;
  type?: 'offer' | 'answer' | 'ice-candidate';
  sdp?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit | null;
}

export interface VoiceSignalReceivePayload {
  fromSocketId: string;
  fromNickname: string;
  signal: WebRTCSignalData;
  type: 'offer' | 'answer' | 'ice-candidate';
  sdp?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit | null;
}

export interface TabAudioStartPayload {
  title?: string;
}

export interface TabAudioStartAck {
  ok: boolean;
  peerSocketIds: string[];
  error?: string;
}

export interface TabAudioStartedPayload {
  streamerSocketId: string;
  streamerName: string;
  title: string;
}

export interface TabAudioStoppedPayload {
  streamerSocketId: string;
}

export interface TabAudioPeerJoinedPayload {
  listenerSocketId: string;
  listenerNickname: string;
}

export interface RoomSetControlModePayload {
  controlMode: RoomControlMode;
}

export interface RoomSetControlModeAck {
  ok: boolean;
  controlMode?: RoomControlMode;
  error?: string;
}

export interface RoomSetRolePayload {
  targetSocketId?: string;
  targetUserId?: string;
  role: 'dj' | 'member';
}

export interface RoomSetRoleAck {
  ok: boolean;
  participants?: Participant[];
  error?: string;
}

export interface RoomSetThemePayload {
  enabled: boolean;
  /** Host only: let everyone in the room change the shared theme. */
  allowMembers?: boolean;
  themeId?: string | null;
  mode?: 'dark' | 'light' | null;
}

export interface RoomSetThemeAck {
  ok: boolean;
  roomTheme?: RoomTheme;
  error?: string;
}

export interface RoomThemeUpdatedPayload {
  roomTheme: RoomTheme;
}

export interface RoomControlModeUpdatedPayload {
  controlMode: RoomControlMode;
  updatedBy: string;
}

export interface MeetingStartPayload {
  lang?: MeetingSpeechLang;
}

export interface MeetingStopPayload {
  autoGenerate?: boolean;
}

export interface MeetingEntryAddPayload {
  text: string;
  source?: MeetingTranscriptSource;
  speakerName?: string;
  createdAt?: number;
}

export interface MeetingMinutesUpdatePayload {
  title?: string;
  summary?: string;
  discussionPoints?: string[];
  decisions?: string[];
  tasks?: MeetingTaskItem[];
  /**
   * When present, only these tasks change (missing from `tasks` = deleted) and every other task
   * keeps the room's copy, so two people editing at once do not undo each other.
   */
  touchedTaskIds?: string[];
}

export interface MeetingActionAck {
  ok: boolean;
  meetingNotes?: RoomMeetingNotesState;
  entry?: MeetingTranscriptEntry;
  deduplicated?: boolean;
  error?: string;
}

export interface WhiteboardElementUpsertPayload {
  stream?: boolean;
  pageId?: string;
  element: WhiteboardElement;
}

export interface WhiteboardElementDeletePayload {
  pageId?: string;
  elementId: string;
}

export interface WhiteboardStickyVotePayload {
  pageId?: string;
  elementId: string;
}

export interface WhiteboardStickyResolvePayload {
  pageId?: string;
  elementId: string;
  resolved: boolean;
  answer?: string;
}

export interface WhiteboardUndoPayload {
  pageId?: string;
}

export interface WhiteboardPageAddPayload {
  title?: string;
}

export interface WhiteboardPageSelectPayload {
  pageId: string;
}

export interface WhiteboardPageDeletePayload {
  pageId: string;
}

export interface WhiteboardClearPagePayload {
  pageId?: string;
}

export interface WhiteboardSetConfigPayload {
  isShared?: boolean;
  locked?: boolean;
  background?: WhiteboardBackground;
  presenterName?: string | null;
}

export interface WhiteboardCursorPayload {
  wbUpdatedAt?: number;
  wbElementCount?: number;
  wbIsShared?: boolean;
  wbActivePageId?: string;
  digestOnly?: boolean;
  pageId: string;
  x: number;
  y: number;
  tool?: 'cursor' | 'laser' | 'pen';
  isDrawing?: boolean;
  pointerType?: 'mouse' | 'pen' | 'touch';
  color?: string;
}

export interface WhiteboardCursorBroadcastPayload extends WhiteboardCursorPayload {
  socketId: string;
  userId: string;
  nickname: string;
  updatedAt: number;
}

export interface WhiteboardActionAck {
  ok: boolean;
  whiteboard?: RoomWhiteboardState;
  element?: WhiteboardElement;
  removedElementId?: string;
  error?: string;
}

export interface PlaybackRepeatPayload {
  repeatOne: boolean;
}

export interface ClientToServerEvents {
  'room:join': (payload: RoomJoinPayload, ack?: (res: RoomJoinAck) => void) => void;
  'room:leave': (ack?: (res: { ok: boolean }) => void) => void;
  'room:nickname': (
    payload: { nickname: string },
    ack?: (res: { ok: boolean; nickname?: string; error?: string }) => void
  ) => void;
  'room:set-control-mode': (
    payload: RoomSetControlModePayload,
    ack?: (res: RoomSetControlModeAck) => void
  ) => void;
  'room:set-theme': (payload: RoomSetThemePayload, ack?: (res: RoomSetThemeAck) => void) => void;
  /** Your picture in the living room; null goes back to the drawn face. */
  'room:set-avatar': (
    payload: { avatar: string | null },
    ack?: (res: { ok: boolean; error?: string }) => void
  ) => void;
  'room:set-role': (
    payload: RoomSetRolePayload,
    ack?: (res: RoomSetRoleAck) => void
  ) => void;
  'sync:ping': (payload: SyncPingPayload, ack?: (res: SyncPongPayload) => void) => void;

  'queue:add': (payload: QueueAddPayload, ack?: (res: QueueAddAck) => void) => void;
  'queue:remove': (
    payload: QueueTrackActionPayload,
    ack?: (res: { ok: boolean; error?: string }) => void
  ) => void;
  'queue:move': (
    payload: QueueMovePayload,
    ack?: (res: { ok: boolean; error?: string }) => void
  ) => void;
  'queue:play-track': (
    payload: QueueTrackActionPayload,
    ack?: (res: { ok: boolean; playback?: PlaybackState; error?: string }) => void
  ) => void;

  'playback:play': (
    ...args:
      | [ack?: (res: { ok: boolean; playback?: PlaybackState; error?: string }) => void]
      | [
          payload: PlaybackPositionPayload,
          ack?: (res: { ok: boolean; playback?: PlaybackState; error?: string }) => void,
        ]
  ) => void;
  'playback:pause': (
    ...args:
      | [ack?: (res: { ok: boolean; playback?: PlaybackState; error?: string }) => void]
      | [
          payload: PlaybackPositionPayload,
          ack?: (res: { ok: boolean; playback?: PlaybackState; error?: string }) => void,
        ]
  ) => void;
  'playback:seek': (
    payload: PlaybackSeekPayload,
    ack?: (res: { ok: boolean; playback?: PlaybackState; error?: string }) => void
  ) => void;
  'playback:next': (
    ...args:
      | [ack?: (res: { ok: boolean; playback?: PlaybackState; error?: string }) => void]
      | [
          payload: Record<string, never>,
          ack?: (res: { ok: boolean; playback?: PlaybackState; error?: string }) => void,
        ]
  ) => void;
  'playback:ended': (payload: PlaybackEndedPayload, ack?: (res: PlaybackEndedAck) => void) => void;
  'playback:set-repeat': (
    payload: PlaybackRepeatPayload,
    ack?: (res: { ok: boolean; repeatOne?: boolean; error?: string }) => void
  ) => void;

  'library:sync': (payload: unknown, ack?: (res: { ok: boolean }) => void) => void;

  'file:share': (payload: FileShareSendPayload, ack?: (res: FileShareSendAck) => void) => void;
  'chat:send': (payload: ChatSendPayload, ack?: (res: ChatSendAck) => void) => void;
  'chat:react': (payload: ChatReactPayload, ack?: (res: { ok: boolean; reaction?: ReactionEvent }) => void) => void;

  'voice:join': (
    ...args:
      | [ack?: (res: VoiceJoinAck) => void]
      | [payload: Partial<VoiceStatePayload>, ack?: (res: VoiceJoinAck) => void]
  ) => void;
  'voice:leave': (
    ...args:
      | [ack?: (res: { ok: boolean }) => void]
      | [payload: Record<string, never>, ack?: (res: { ok: boolean }) => void]
  ) => void;
  'voice:state': (payload: VoiceStatePayload, ack?: (res: { ok: boolean }) => void) => void;
  'video:camera-set': (payload: { enabled: boolean; facingMode?: CameraFacingMode }, ack?: VideoAck) => void;
  'video:screen-start': (payload: { mode?: ScreenShareContentMode; hasAudio?: boolean }, ack?: VideoAck) => void;
  'video:screen-mode': (payload: { mode: ScreenShareContentMode }, ack?: VideoAck) => void;
  'video:screen-stop': (payload?: Record<string, never>, ack?: VideoAck) => void;
  'video:signal': (payload: VideoSignalSendPayload, ack?: (res: { ok: boolean; error?: string }) => void) => void;
  'voice:signal': (payload: VoiceSignalSendPayload, ack?: (res: { ok: boolean; error?: string }) => void) => void;

  'tab-audio:start': (
    ...args:
      | [ack?: (res: TabAudioStartAck) => void]
      | [payload: TabAudioStartPayload, ack?: (res: TabAudioStartAck) => void]
  ) => void;
  'tab-audio:stop': (
    ...args:
      | [ack?: (res: { ok: boolean }) => void]
      | [payload: Record<string, never>, ack?: (res: { ok: boolean }) => void]
  ) => void;
  'tab-audio:signal': (payload: VoiceSignalSendPayload, ack?: (res: { ok: boolean; error?: string }) => void) => void;

  'meeting:start': (payload: MeetingStartPayload, ack?: (res: MeetingActionAck) => void) => void;
  'meeting:stop': (payload: MeetingStopPayload, ack?: (res: MeetingActionAck) => void) => void;
  'meeting:entry-add': (
    payload: MeetingEntryAddPayload,
    ack?: (res: MeetingActionAck) => void
  ) => void;
  'meeting:generate': (
    payload: Record<string, never>,
    ack?: (res: MeetingActionAck) => void
  ) => void;
  'meeting:minutes-update': (
    payload: MeetingMinutesUpdatePayload,
    ack?: (res: MeetingActionAck) => void
  ) => void;
  'meeting:clear': (
    payload: Record<string, never>,
    ack?: (res: MeetingActionAck) => void
  ) => void;

  'whiteboard:sync-state': (payload?: Record<string, never>, ack?: (res: WhiteboardActionAck) => void) => void;
  'whiteboard:element-upsert': (
    payload: WhiteboardElementUpsertPayload,
    ack?: (res: WhiteboardActionAck) => void
  ) => void;
  'whiteboard:element-delete': (
    payload: WhiteboardElementDeletePayload,
    ack?: (res: WhiteboardActionAck) => void
  ) => void;
  'whiteboard:sticky-vote': (
    payload: WhiteboardStickyVotePayload,
    ack?: (res: WhiteboardActionAck) => void
  ) => void;
  'whiteboard:sticky-resolve': (
    payload: WhiteboardStickyResolvePayload,
    ack?: (res: WhiteboardActionAck) => void
  ) => void;
  'whiteboard:undo': (
    payload: WhiteboardUndoPayload,
    ack?: (res: WhiteboardActionAck) => void
  ) => void;
  'whiteboard:page-add': (
    payload: WhiteboardPageAddPayload,
    ack?: (res: WhiteboardActionAck) => void
  ) => void;
  'whiteboard:page-select': (
    payload: WhiteboardPageSelectPayload,
    ack?: (res: WhiteboardActionAck) => void
  ) => void;
  'whiteboard:page-delete': (
    payload: WhiteboardPageDeletePayload,
    ack?: (res: WhiteboardActionAck) => void
  ) => void;
  'whiteboard:clear-page': (
    payload: WhiteboardClearPagePayload,
    ack?: (res: WhiteboardActionAck) => void
  ) => void;
  'whiteboard:set-config': (
    payload: WhiteboardSetConfigPayload,
    ack?: (res: WhiteboardActionAck) => void
  ) => void;
  'whiteboard:cursor': (
    payload: WhiteboardCursorPayload,
    ack?: (res: { ok: boolean }) => void
  ) => void;
}

export interface ServerToClientEvents {
  /** Raised on this device only: the way back to the room's host is taking a while. */
  'room:reconnecting': (payload: { reconnecting: boolean }) => void;
  'room:state': (room: RoomSnapshot) => void;
  'room:participants': (participants: Participant[]) => void;
  'room:control-mode': (payload: RoomControlModeUpdatedPayload) => void;
  'room:theme': (payload: RoomThemeUpdatedPayload) => void;
  /** Only the pictures that changed. Kept out of RoomSnapshot, which is sent again on every change. */
  'room:avatars': (avatars: RoomAvatars) => void;
  'sync:pong': (payload: SyncPongPayload) => void;

  'queue:updated': (queue: TrackItem[]) => void;
  'playback:updated': (playback: PlaybackState) => void;
  'playback:repeat': (payload: PlaybackRepeatPayload) => void;
  'library:sync': (payload: unknown) => void;

  'file:shared': (payload: { file: SharedFileAttachment; sharedFiles: SharedFileAttachment[]; message: ChatMessage }) => void;
  'chat:message': (message: ChatMessage) => void;
  'chat:reaction': (reaction: ReactionEvent) => void;

  'voice:peer-joined': (peer: VoicePeerEventPayload) => void;
  'voice:peer-left': (peer: VoicePeerEventPayload) => void;
  'voice:peer-state': (state: { socketId: string; isMuted: boolean; isDeafened: boolean }) => void;
  'video:state-updated': (state: RoomVideoState) => void;
  'video:screen-replaced': (payload: ScreenReplacement) => void;
  'video:signal': (payload: VideoSignalReceivePayload) => void;
  'voice:signal': (payload: VoiceSignalReceivePayload) => void;

  'tab-audio:started': (payload: TabAudioStartedPayload) => void;
  'tab-audio:stopped': (payload: TabAudioStoppedPayload) => void;
  'tab-audio:peer-joined': (payload: TabAudioPeerJoinedPayload) => void;
  'tab-audio:signal': (payload: VoiceSignalReceivePayload) => void;

  'meeting:updated': (meetingNotes: RoomMeetingNotesState) => void;
  'whiteboard:updated': (whiteboard: RoomWhiteboardState) => void;
  'whiteboard:element-patch': (patch: {pageId: string; element: WhiteboardElement; updatedAt: number}) => void;
  'whiteboard:cursor': (cursor: WhiteboardCursorBroadcastPayload) => void;
}

export const MAX_ROOM_ACTIVE_CAMERAS = 6;
export type CameraFacingMode = 'user' | 'environment';
export type ScreenShareContentMode = 'detail' | 'motion';
export interface RoomActiveCamera {
  socketId: string; userId?: string; nickname: string; facingMode: CameraFacingMode; updatedAt: number;
}
export interface RoomActiveScreenShare {
  presenterSocketId: string; presenterUserId?: string; presenterName: string;
  mode: ScreenShareContentMode; hasAudio: boolean; startedAt: number;
}
export interface RoomVideoState {
  cameras: Record<string, RoomActiveCamera>;
  screenShare: RoomActiveScreenShare | null;
  updatedAt: number;
}
export interface ScreenReplacement {
  previousPresenterSocketId: string; newPresenterSocketId: string; newPresenterName: string;
}
interface VideoStreamIds { cameraStreamId?: string | null; screenStreamId?: string | null }
export interface VideoSignalSendPayload extends VoiceSignalSendPayload, VideoStreamIds {}
export interface VideoSignalReceivePayload extends Pick<VoiceSignalReceivePayload, 'fromSocketId' | 'fromNickname' | 'signal'>, VideoStreamIds {}
export interface VideoResult {
  ok: boolean; error?: string; videoState?: RoomVideoState; replacedSocketId?: string | null;
}
type VideoAck = (result: VideoResult) => void;
export type VideoCommand = 'video:camera-set' | 'video:screen-start' | 'video:screen-mode' | 'video:screen-stop';
export const emptyVideoState = (updatedAt = Date.now()): RoomVideoState => ({ cameras: {}, screenShare: null, updatedAt });

// Replace the entire state so already issued room snapshots remain stable.
export function updateRoomVideo(room: { videoState: RoomVideoState }, participant: Participant,
  event: VideoCommand | 'leave' | 'rename', input: unknown = {}): VideoResult {
  const { socketId, nickname, userId } = participant;
  const data = (input ?? {}) as Record<string, unknown>;
  const cameras = { ...room.videoState.cameras };
  let { screenShare } = room.videoState;
  const presenting = screenShare?.presenterSocketId === socketId;
  const now = Date.now();
  let replacedSocketId: string | null = null;
  const mode = data.mode === 'motion' ? 'motion' : 'detail';
  switch (event) {
    case 'video:camera-set':
      if (data.enabled === true) {
        if (!Object.hasOwn(cameras, socketId) && Object.keys(cameras).length >= MAX_ROOM_ACTIVE_CAMERAS)
          return { ok: false, error: 'Phòng đã đạt tối đa 6 webcam bật cùng lúc để giữ đường truyền mượt.' };
        cameras[socketId] = { socketId, userId, nickname, updatedAt: now,
          facingMode: data.facingMode === 'environment' ? 'environment' : 'user' };
      } else {
        if (!cameras[socketId]) return { ok: true };
        delete cameras[socketId];
      }
      break;
    case 'video:screen-start':
      if (!presenting) replacedSocketId = screenShare?.presenterSocketId ?? null;
      screenShare = { presenterSocketId: socketId, presenterUserId: userId, presenterName: nickname,
        mode, hasAudio: Boolean(data.hasAudio), startedAt: now };
      break;
    case 'video:screen-mode':
      if (!presenting || !screenShare) return { ok: false, error: 'Chỉ người đang chia sẻ mới được đổi chế độ.' };
      screenShare = { ...screenShare, mode };
      break;
    case 'video:screen-stop':
      if (!presenting) return { ok: true };
      screenShare = null;
      break;
    case 'leave':
      delete cameras[socketId];
      if (presenting) screenShare = null;
      break;
    case 'rename':
      if (cameras[socketId]) cameras[socketId] = { ...cameras[socketId], nickname, updatedAt: now };
      if (presenting && screenShare) screenShare = { ...screenShare, presenterName: nickname };
      break;
  }
  room.videoState = { cameras, screenShare, updatedAt: now };
  return { ok: true, videoState: room.videoState, replacedSocketId };
}
