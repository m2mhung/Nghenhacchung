import { emptyVideoState, updateRoomVideo, type RoomVideoState, type VideoCommand, type VideoSignalSendPayload } from '../../shared/types.js';
import { cloneChatMessage, makeTeamShare, MAX_ROOM_SHARED_FILES } from '../../shared/teamFileValidation.js';
import type { SharedFileAttachment } from '../../shared/types.js';
import { canonicalSoundCloudUrl, isReservedSoundCloudPath, SOUNDCLOUD_HOSTS, SOUNDCLOUD_ROUTE_ERROR } from '../../shared/soundCloudLinks.js';
import type { TypedClientSocket } from '../context/RoomContext.js';
import {
  applyMeetingClear,
  applyMeetingEntryAdd,
  applyMeetingGenerate,
  applyMeetingMinutesUpdate,
  applyMeetingStart,
  applyMeetingStop,
  buildMeetingActionAck,
  cloneRoomMeetingNotes,
  createDefaultRoomMeetingNotes,
} from '../../shared/meetingMinutesEngine.js';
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
  buildWhiteboardActionAck,
  cloneRoomWhiteboard,
  mergeBoardPatch,
  createDefaultRoomWhiteboard,
  formatWhiteboardShareSystemMessage,
  sanitizeWhiteboardCursor,
  type WhiteboardCaller,
} from '../../shared/whiteboardEngine.js';
import type {
  ChatMessage,
  ChatReactPayload,
  ChatSendAck,
  ChatSendPayload,
  ClientToServerEvents,
  DemoTrack,
  MeetingActionAck,
  MeetingStartPayload,
  MeetingStopPayload,
  MeetingTranscriptEntry,
  Participant,
  ParticipantRole,
  PlaybackEndedAck,
  PlaybackEndedPayload,
  PlaybackRepeatPayload,
  PlaybackSeekPayload,
  PlaybackState,
  QueueAddAck,
  QueueAddPayload,
  QueueMovePayload,
  QueueTrackActionPayload,
  ReactionEvent,
  ResolvedTrack,
  ResolveLinkResponse,
  RoomControlMode,
  RoomJoinAck,
  RoomJoinPayload,
  RoomMeetingNotesState,
  RoomSetControlModeAck,
  RoomSetControlModePayload,
  RoomSetThemeAck,
  RoomTheme,
  RoomSetRoleAck,
  RoomSetRolePayload,
  RoomSnapshot,
  RoomWhiteboardState,
  ServerToClientEvents,
  SyncPingPayload,
  SyncPongPayload,
  TabAudioStartAck,
  VoiceJoinAck,
  VoicePeerSummary,
  VoiceSignalReceivePayload,
  VoiceSignalSendPayload,
  VoiceStatePayload,
  WebRTCSignalData,
  WhiteboardCursorBroadcastPayload,
  WhiteboardElement,
  WhiteboardActionAck,
  WhiteboardPage,
  WhiteboardStickyElement,
} from '../../shared/types.js';
import { DEFAULT_ROOM_THEME, applyRoomThemeChange } from '../../shared/types.js';
import { trackStartsAtMs } from '../../shared/playbackStart.js';
import { repeatCurrentTrack } from '../../shared/repeatOne.js';
import { moveQueuedTrack } from '../../shared/queueOrder.js';
import { applyAvatars, cleanAvatar } from '../../shared/avatar.js';
import { generateRoomCode } from '../../shared/roomCode.js';
import {
  P2P_AUDIO_SCHEME,
  P2PFileShareController,
  sanitizeP2PUploadTitle,
  type StoredP2PAudioFile,
} from './p2pFileShare.js';
import type {
  P2PFileProtocolMessage,
  P2PWireMessage,
  PeerDataConnection,
  PeerDriverError,
  PeerNode,
  PeerTransportDriver,
} from './types.js';

const MAX_CHAT_HISTORY = 100;
const MAX_CHAT_TEXT_LENGTH = 1000;

const CLIENT_DEMO_TRACKS: DemoTrack[] = [
  {
    url: '/demo-tracks/dem-mua-sai-gon.wav',
    title: 'Đêm Mưa Sài Gòn',
    artist: 'NgheNhacChung Acoustic',
    durationSec: 15,
  },
  {
    url: '/demo-tracks/lofi-chieu-cuoi-tuan.wav',
    title: 'Lofi Chiều Cuối Tuần',
    artist: 'Sài Gòn Chill Beats',
    durationSec: 14,
  },
  {
    url: '/demo-tracks/song-bien-hoang-hon.wav',
    title: 'Sóng Biển Hoàng Hôn',
    artist: 'Acoustic Du Mục',
    durationSec: 16,
  },
];

const DIRECT_AUDIO_EXTS = new Set([
  '.mp3',
  '.wav',
  '.m4a',
  '.ogg',
  '.aac',
  '.flac',
  '.opus',
  '.weba',
]);

const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
]);


function randomId(len = 8): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const buf = new Uint8Array(len);
    crypto.getRandomValues(buf);
    for (let i = 0; i < len; i++) {
      out += chars[buf[i] % chars.length];
    }
    return out;
  }
  for (let i = 0; i < len; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

function createUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `id-${Date.now().toString(36)}-${randomId(10)}`;
}

export function sanitizeP2PRoomId(raw?: string): string {
  if (!raw || typeof raw !== 'string') {
    return generateRoomCode();
  }
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^[-\s_]+|[-\s_]+$/g, '')
    .slice(0, 48);
  return slug.length >= 2 ? slug : generateRoomCode();
}

export function buildHostPeerId(sanitizedRoomId: string): string {
  const safe = sanitizedRoomId.replace(/[^a-z0-9-_]/gi, '-').replace(/^-+|-+$/g, '') || 'room';
  return `nnc-v1-${safe}-host`;
}

export function buildGuestPeerId(sanitizedRoomId: string): string {
  const safe = sanitizedRoomId.replace(/[^a-z0-9-_]/gi, '-').replace(/^-+|-+$/g, '') || 'room';
  return `nnc-v1-${safe}-${randomId(6)}`;
}

function sanitizeNickname(raw?: string): string {
  if (!raw || typeof raw !== 'string') return 'Bạn nghe nhạc';
  const cleaned = raw.trim().replace(/\s+/g, ' ').slice(0, 32);
  return cleaned || 'Bạn nghe nhạc';
}

function formatMmSs(sec: number): string {
  const clamped = Math.max(0, Math.floor(sec));
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function computeLivePositionSec(playback: PlaybackState, nowMs: number): number {
  if (!playback.currentTrack) return 0;
  if (!playback.isPlaying) return Math.max(0, playback.positionSec);
  const elapsedSec =
    Math.max(0, (nowMs - playback.updatedAtServerMs) / 1000) * playback.playbackRate;
  const rawPos = playback.positionSec + elapsedSec;
  if (
    typeof playback.currentTrack.durationSec === 'number' &&
    playback.currentTrack.durationSec > 0
  ) {
    return Math.min(rawPos, playback.currentTrack.durationSec);
  }
  return rawPos;
}

function extractAck<T>(arg1?: unknown, arg2?: unknown): ((res: T) => void) | undefined {
  if (typeof arg1 === 'function') return arg1 as (res: T) => void;
  if (typeof arg2 === 'function') return arg2 as (res: T) => void;
  return undefined;
}

function normalizeSignalData(payload: VoiceSignalSendPayload): WebRTCSignalData | null {
  if (!payload || typeof payload !== 'object') return null;
  const src = payload.signal ?? payload;
  const type = src.type;
  if (type !== 'offer' && type !== 'answer' && type !== 'ice-candidate') {
    return null;
  }
  return {
    type,
    sdp: src.sdp,
    candidate: src.candidate,
  };
}

function humanizeFilename(raw: string): string {
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    decoded = raw;
  }
  const withoutExt = decoded.replace(/\.[a-z0-9]{2,5}$/i, '');
  const strippedPrefix = withoutExt.replace(/^\d{10,15}-[a-f0-9]{4,12}-/i, '');
  const cleaned = strippedPrefix.replace(/[-_+]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return 'Bản nhạc âm thanh';
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

function extractYouTubeId(parsed: URL): string | null {
  const host = parsed.hostname.toLowerCase();
  if (host === 'youtu.be' || host === 'www.youtu.be') {
    const id = parsed.pathname.split('/').filter(Boolean)[0] ?? '';
    return /^[A-Za-z0-9_-]{6,20}$/.test(id) ? id : null;
  }
  if (!YOUTUBE_HOSTS.has(host)) return null;
  const segs = parsed.pathname.split('/').filter(Boolean);
  if (parsed.pathname === '/watch' || segs[0] === 'watch') {
    const v = parsed.searchParams.get('v') ?? '';
    return /^[A-Za-z0-9_-]{6,20}$/.test(v) ? v : null;
  }
  if (
    (segs[0] === 'shorts' || segs[0] === 'embed' || segs[0] === 'live' || segs[0] === 'v') &&
    segs[1]
  ) {
    return /^[A-Za-z0-9_-]{6,20}$/.test(segs[1]) ? segs[1] : null;
  }
  return null;
}

function resolveMusicLinkFallbackClient(rawUrl: string): ResolvedTrack {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) {
    throw new Error('Đường dẫn nhạc trống hoặc quá dài.');
  }

  if (trimmed.startsWith(P2P_AUDIO_SCHEME)) {
    const rest = trimmed.slice(P2P_AUDIO_SCHEME.length);
    const slashIdx = rest.indexOf('/');
    const filePart = slashIdx >= 0 ? rest.slice(slashIdx + 1) : rest;
    return {
      url: trimmed,
      title: sanitizeP2PUploadTitle(filePart),
      artist: 'Tệp chia sẻ',
      sourceType: 'upload',
    };
  }

  if (trimmed.startsWith('/demo-tracks/') || trimmed.startsWith('/uploads/')) {
    if (trimmed.includes('..') || trimmed.includes('\\') || /\s/.test(trimmed)) {
      throw new Error('Đường dẫn tệp nội bộ không hợp lệ.');
    }
    const cleanPath = trimmed.split('?')[0].split('#')[0];
    const baseName = cleanPath.split('/').pop() ?? '';
    if (!baseName) {
      throw new Error('Không tìm thấy tên tệp âm thanh.');
    }
    if (cleanPath.startsWith('/demo-tracks/')) {
      const demo = CLIENT_DEMO_TRACKS.find((d) => d.url === cleanPath || d.url.endsWith(`/${baseName}`));
      if (demo) {
        return {
          url: cleanPath,
          title: demo.title,
          artist: demo.artist,
          durationSec: demo.durationSec,
          sourceType: 'audio',
        };
      }
      return {
        url: cleanPath,
        title: humanizeFilename(baseName),
        artist: 'Nhạc mẫu',
        sourceType: 'audio',
      };
    }
    return {
      url: cleanPath,
      title: humanizeFilename(baseName),
      artist: 'Tệp tải lên',
      sourceType: 'upload',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Đường dẫn URL không đúng định dạng.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(
      `Giao thức "${parsed.protocol}" không được hỗ trợ. Chỉ chấp nhận http:// hoặc https://.`
    );
  }

  const host = parsed.hostname.toLowerCase();
  if (host === 'youtu.be' || host === 'www.youtu.be' || YOUTUBE_HOSTS.has(host)) {
    const videoId = extractYouTubeId(parsed);
    if (!videoId) {
      throw new Error('Không tìm thấy mã video hợp lệ trong link YouTube.');
    }
    return {
      url: `https://www.youtube.com/watch?v=${videoId}`,
      title: `YouTube Music (${videoId})`,
      artist: 'YouTube',
      thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
      sourceType: 'youtube',
      externalId: videoId,
    };
  }

  if (SOUNDCLOUD_HOSTS.has(host)) {
    if (isReservedSoundCloudPath(parsed)) throw new Error(SOUNDCLOUD_ROUTE_ERROR);
    const segs = parsed.pathname.split('/').filter(Boolean);
    if (segs.length === 0 || (host !== 'on.soundcloud.com' && segs.length < 2)) {
      throw new Error('Link SoundCloud cần trỏ tới một bài nhạc cụ thể.');
    }
    return {
      url: canonicalSoundCloudUrl(parsed),
      title: humanizeFilename(segs[segs[1]?.toLowerCase() === 'sets' ? 2 : (segs[1] ? 1 : 0)] ?? segs[0]),
      artist: segs.length >= 2 ? humanizeFilename(segs[0]) : 'SoundCloud',
      sourceType: 'soundcloud',
      externalId: segs.join('/'),
    };
  }

  if (parsed.pathname.startsWith('/demo-tracks/') && !parsed.pathname.includes('..')) {
    const baseName = parsed.pathname.split('/').pop() ?? 'demo.wav';
    const demo = CLIENT_DEMO_TRACKS.find((d) => d.url.endsWith(`/${baseName}`));
    return {
      url: parsed.toString(),
      title: demo?.title ?? humanizeFilename(baseName),
      artist: demo?.artist ?? 'Nhạc mẫu',
      durationSec: demo?.durationSec,
      sourceType: 'audio',
    };
  }

  if (parsed.pathname.startsWith('/uploads/') && !parsed.pathname.includes('..')) {
    const baseName = parsed.pathname.split('/').pop() ?? 'upload.mp3';
    return {
      url: parsed.toString(),
      title: humanizeFilename(baseName),
      artist: 'Tệp tải lên',
      sourceType: 'upload',
    };
  }

  const dotIdx = parsed.pathname.lastIndexOf('.');
  const ext = dotIdx >= 0 ? parsed.pathname.slice(dotIdx).toLowerCase() : '';
  if (DIRECT_AUDIO_EXTS.has(ext)) {
    const baseName = parsed.pathname.split('/').pop() ?? 'audio.mp3';
    return {
      url: parsed.toString(),
      title: humanizeFilename(baseName),
      artist: parsed.hostname,
      sourceType: 'audio',
    };
  }

  throw new Error(
    'Link nhạc chưa được hỗ trợ. Hãy dán link YouTube, SoundCloud hoặc link tệp âm thanh trực tiếp (.mp3, .wav, .m4a, .ogg, .aac, .flac).'
  );
}

async function resolveTrackForP2PCoordinator(
  rawUrl: string,
  fetchFn?: typeof fetch
): Promise<ResolvedTrack> {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!trimmed) {
    throw new Error('Vui lòng nhập đường dẫn nhạc hợp lệ.');
  }

  // Local P2P audio files & static demo tracks resolve instantaneously without round-tripping
  if (trimmed.startsWith(P2P_AUDIO_SCHEME) || trimmed.startsWith('/demo-tracks/')) {
    return resolveMusicLinkFallbackClient(trimmed);
  }

  const activeFetch = fetchFn ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch : undefined);
  if (activeFetch) {
    let validationError: string | undefined;
    try {
      const res = await activeFetch('/api/resolve-link', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: trimmed }),
      });
      if (res && typeof res.json === 'function') {
        if (res.ok) {
          const data = (await res.json()) as Partial<ResolveLinkResponse>;
          if (data?.ok && data.track && typeof data.track.url === 'string') return data.track;
        } else if (res.status >= 400 && res.status < 500) {
          const data = (await res.json()) as Partial<ResolveLinkResponse>;
          if (data?.ok === false && typeof data.error === 'string') validationError = data.error;
        }
      }
    } catch {
      // Offline or no JSON endpoint in a static deployment.
    }
    if (validationError !== undefined) throw new Error(validationError);
  }

  return resolveMusicLinkFallbackClient(trimmed);
}

function cloneRoomSnapshot(snap: RoomSnapshot): RoomSnapshot {
  return {
    roomId: snap.roomId,
    name: snap.name,
    createdAt: snap.createdAt,
    controlMode: snap.controlMode ?? 'open',
    roomTheme: { ...DEFAULT_ROOM_THEME, ...(snap.roomTheme ?? {}) },
    hostSocketId: snap.hostSocketId ?? null,
    participants: snap.participants.map((p) => ({ ...p })),
    queue: snap.queue.map((t) => ({ ...t })),
    playback: {
      ...snap.playback,
      anchorPositionSec: snap.playback.anchorPositionSec ?? snap.playback.positionSec,
      anchorTimestampMs: snap.playback.anchorTimestampMs ?? snap.playback.updatedAtServerMs,
      currentTrack: snap.playback.currentTrack ? { ...snap.playback.currentTrack } : null,
    },
    repeatOne: snap.repeatOne === true,
    sharedFiles: (snap.sharedFiles ?? []).map(file => ({ ...file })),
    messages: snap.messages.map(cloneChatMessage),
    activeTabStreamerSocketId: snap.activeTabStreamerSocketId,
    meetingNotes: cloneRoomMeetingNotes(snap.meetingNotes, snap.name),
    videoState: snap.videoState ? structuredClone(snap.videoState) : emptyVideoState(),
    whiteboard: cloneRoomWhiteboard(snap.whiteboard),
  };
}

// ============================================================================
// Driver 1: Production WebRTC PeerJS Driver
// ============================================================================

export const DEFAULT_FREE_STUN_URLS: string[] = [
  'stun:stun.l.google.com:19302',
  'stun:stun1.l.google.com:19302',
  'stun:stun.cloudflare.com:3478',
];

export function parseConfiguredIceServers(envJson?: string): RTCIceServer[] {
  const defaults: RTCIceServer[] = [
    {
      urls: [...DEFAULT_FREE_STUN_URLS],
    },
  ];
  const raw =
    envJson ??
    (typeof import.meta !== 'undefined' && import.meta.env
      ? (import.meta.env.VITE_ICE_SERVERS_JSON as string | undefined)
      : undefined);

  if (!raw || typeof raw !== 'string' || !raw.trim()) {
    return defaults;
  }

  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed) && parsed.length > 0) {
      const validCustom = parsed.filter(
        (item): item is RTCIceServer =>
          Boolean(
            item &&
              typeof item === 'object' &&
              'urls' in item &&
              (typeof (item as RTCIceServer).urls === 'string' ||
                Array.isArray((item as RTCIceServer).urls))
          )
      );
      if (validCustom.length > 0) {
        return [...defaults, ...validCustom];
      }
    }
  } catch {
    // ignore malformed VITE_ICE_SERVERS_JSON and keep STUN defaults
  }
  return defaults;
}

export interface PeerJsInstanceLike {
  destroyed?: boolean;
  disconnected?: boolean;
  connect: (peerId: string, opts?: Record<string, unknown>) => unknown;
  on: (event: string, handler: (...args: any[]) => void) => void;
  reconnect?: () => void;
  destroy: () => void;
}

// Both PeerJS JSON and native RTC channels use the same ordered framing.
export function createWireQueue(
  channel: () => RTCDataChannel | null | undefined,
  ready: () => boolean,
  write: (frame: unknown) => void,
  deliver: (message: unknown) => void,
  maxChunkChars = 12_000
) {
  if (!Number.isSafeInteger(maxChunkChars) || maxChunkChars < 1) {
    throw new RangeError('Invalid chunk size');
  }
  const queue: unknown[] = [];
  const assemblies = new Map<string, {
    parts: Map<number, string>; total: number; timer: ReturnType<typeof setTimeout>;
  }>();
  const encoder = new TextEncoder();
  let sequence = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let flushing = false;
  function flush() {
    if (flushing) return;
    flushing = true;
    try {
      while (queue.length && ready()) {
        const dc = channel();
        if ((dc?.bufferedAmount ?? 0) <= 512 * 1024) {
          try {
            write(queue[0]);
            queue.shift();
            continue;
          } catch {
            // A transient OperationError must not consume the head frame.
          }
        }
        if (!retry) retry = setTimeout(() => { retry = undefined; flush(); }, 16);
        break;
      }
    } finally {
      flushing = false;
    }
  }
  function send(data: unknown) {
    const json = JSON.stringify(data);
    if (json.length <= Math.min(maxChunkChars, 12_000) && encoder.encode(json).length <= 12_000) {
      queue.push(data);
    } else {
      const msgId = String(++sequence);
      const slices: string[] = [];
      for (let start = 0; start < json.length;) {
        let end = Math.min(json.length, start + maxChunkChars, start + 12_000);
        // Leave space for metadata and JSON escaping of quotes and backslashes.
        while (encoder.encode(JSON.stringify(json.slice(start, end))).length > 15_900) {
          end = start + Math.floor((end - start) / 2);
        }
        slices.push(json.slice(start, end));
        start = end;
      }
      slices.forEach((slice, index) => queue.push({
        __nncWireChunk: 1, msgId, index, total: slices.length, slice,
      }));
    }
    flush();
  }
  function discard(id: string) {
    clearTimeout(assemblies.get(id)?.timer);
    assemblies.delete(id);
  }
  function receive(data: unknown) {
    const frame = data as { __nncWireChunk?: number; msgId: string; total: number; index: number; slice: string };
    if (frame?.__nncWireChunk !== 1) return deliver(data);
    const { msgId, total, index, slice } = frame;
    if (typeof msgId !== 'string' || typeof slice !== 'string' || slice.length > 12_000 ||
        !Number.isSafeInteger(total) || !Number.isInteger(index) || index < 0 || index >= total) return;
    let assembly = assemblies.get(msgId);
    if (!assembly) {
      if (assemblies.size >= 64) discard(assemblies.keys().next().value!);
      assembly = { parts: new Map(), total, timer: setTimeout(() => discard(msgId), 30_000) };
      assemblies.set(msgId, assembly);
    }
    if (assembly.total !== total) return;
    assembly.parts.set(index, slice);
    if (assembly.parts.size !== total) return;
    discard(msgId);
    const json = Array.from({ length: total }, (_, i) => assembly.parts.get(i)).join('');
    let value: unknown;
    try { value = JSON.parse(json); } catch { return; }
    deliver(value);
  }
  function close() {
    clearTimeout(retry);
    queue.length = 0;
    for (const id of assemblies.keys()) discard(id);
  }
  return { send, receive, flush, close };
}

const MAX_RECONNECT_DELAY_MS = 15_000;

export interface PeerJsDriverOptions {
  iceServers?: RTCIceServer[];
  host?: string;
  port?: number;
  path?: string;
  secure?: boolean;
  maxReconnectAttempts?: number;
  reconnectBaseDelayMs?: number;
  peerCtor?: new (id: string, config: Record<string, unknown>) => PeerJsInstanceLike;
}

export function createPeerJsDriver(options: PeerJsDriverOptions = {}): PeerTransportDriver {
  const iceServers = options.iceServers ?? parseConfiguredIceServers();
  // Without the signaling server nobody new can find this room, so keep trying.
  const maxReconnectAttempts = Math.max(0, options.maxReconnectAttempts ?? Infinity);
  const reconnectBaseDelayMs = Math.max(10, options.reconnectBaseDelayMs ?? 400);

  const wrapDataConnection = (rawConn: {
    dataChannel?: RTCDataChannel;
    peerConnection?: RTCPeerConnection;
    peer: string;
    open: boolean;
    send: (data: unknown) => void;
    close: () => void;
    on: (ev: string, fn: (...args: unknown[]) => void) => void;
    off?: (ev: string, fn: (...args: unknown[]) => void) => void;
  }): PeerDataConnection => {
    const dataHandlers = new Set<(data: unknown) => void>();
    const openHandlers = new Set<() => void>();
    const closeHandlers = new Set<() => void>();
    const errorHandlers = new Set<(err: Error) => void>();
    let isOpen = Boolean(rawConn.open);
    let isClosed = false;

    const wire = createWireQueue(
      () => rawConn.dataChannel, () => isOpen && !isClosed,
      frame => rawConn.send(frame), data => { for (const h of dataHandlers) h(data); }
    );
    const watchBuffer = () => {
      const dc = rawConn.dataChannel;
      if (!dc) return;
      dc.bufferedAmountLowThreshold = 256 * 1024;
      dc.onbufferedamountlow = wire.flush;
    };
    if (isOpen) watchBuffer();
    rawConn.on('open', () => {
      isOpen = true;
      watchBuffer();
      wire.flush();
      for (const h of openHandlers) h();
    });

    rawConn.on('data', (payload: unknown) => {
      wire.receive(payload);
    });

    rawConn.on('close', () => {
      wire.close();
      if (isClosed) return;
      isClosed = true;
      isOpen = false;
      for (const h of closeHandlers) h();
    });

    // PeerJS waits for iceConnectionState "failed", but when the other side vanishes Chrome leaves
    // that at "disconnected" for good and reports the loss in connectionState only.
    const pc = rawConn.peerConnection;
    pc?.addEventListener?.('connectionstatechange', () => {
      if (pc.connectionState === 'failed') rawConn.close();
    });

    rawConn.on('error', (err: unknown) => {
      const normalized = err instanceof Error ? err : new Error(String(err));
      for (const h of errorHandlers) h(normalized);
    });

    return {
      get peerId() {
        return rawConn.peer;
      },
      get open() {
        return isOpen && !isClosed;
      },
      send(data: unknown) {
        if (isClosed) return;
        wire.send(data);
      },
      close() {
        if (isClosed) return;
        isClosed = true;
        isOpen = false;
        try {
          wire.close();
          rawConn.close();
        } catch {
          // ignore
        }
      },
      onData(handler) {
        dataHandlers.add(handler);
        return () => dataHandlers.delete(handler);
      },
      onOpen(handler) {
        openHandlers.add(handler);
        if (isOpen && !isClosed) {
          queueMicrotask(() => {
            if (isOpen && !isClosed && openHandlers.has(handler)) {
              handler();
            }
          });
        }
        return () => openHandlers.delete(handler);
      },
      onClose(handler) {
        closeHandlers.add(handler);
        return () => closeHandlers.delete(handler);
      },
      onError(handler) {
        errorHandlers.add(handler);
        return () => errorHandlers.delete(handler);
      },
    };
  };

  return {
    name: 'peerjs',
    async acquirePeer(requestedId: string): Promise<PeerNode> {
      let PeerCtor: new (id: string, config: Record<string, unknown>) => PeerJsInstanceLike;
      if (options.peerCtor) {
        PeerCtor = options.peerCtor;
      } else {
        const peerModule = await import('peerjs');
        PeerCtor = (peerModule.Peer ?? peerModule.default) as unknown as new (
          id: string,
          config: Record<string, unknown>
        ) => PeerJsInstanceLike;
      }

      return new Promise<PeerNode>((resolve, reject) => {
        const peerConfig: Record<string, unknown> = {
          config: { iceServers },
        };
        if (options.host) peerConfig.host = options.host;
        if (typeof options.port === 'number') peerConfig.port = options.port;
        if (options.path) peerConfig.path = options.path;
        if (typeof options.secure === 'boolean') peerConfig.secure = options.secure;

        const peer = new PeerCtor(requestedId, peerConfig);
        let settled = false;
        let destroyed = false;
        let reconnectAttempts = 0;
        let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
        let inReconnectCall = false;
        const nextReconnectDelay = () =>
          Math.min(MAX_RECONNECT_DELAY_MS, reconnectBaseDelayMs * Math.pow(2, reconnectAttempts - 1));

        const clearReconnectTimer = () => {
          if (reconnectTimer !== null) {
            clearTimeout(reconnectTimer);
            reconnectTimer = null;
          }
        };

        const runBoundedReconnect = () => {
          reconnectTimer = null;
          if (destroyed || peer.destroyed || inReconnectCall) return;
          if (reconnectAttempts >= maxReconnectAttempts) return;
          if (typeof peer.reconnect !== 'function') return;

          reconnectAttempts += 1;
          inReconnectCall = true;
          try {
            peer.reconnect();
          } catch {
            // ignore transient broker reconnect errors; bounded retry handles follow-up
          } finally {
            inReconnectCall = false;
          }

          if (
            !destroyed &&
            !peer.destroyed &&
            peer.disconnected === true &&
            reconnectAttempts < maxReconnectAttempts &&
            reconnectTimer === null
          ) {
            reconnectTimer = setTimeout(runBoundedReconnect, nextReconnectDelay());
          }
        };

        const incomingHandlers = new Set<(conn: PeerDataConnection) => void>();
        const disconnectedHandlers = new Set<() => void>();
        const errorHandlers = new Set<(err: PeerDriverError) => void>();

        peer.on('connection', (conn) => {
          const wrapped = wrapDataConnection(conn as unknown as Parameters<typeof wrapDataConnection>[0]);
          for (const h of incomingHandlers) h(wrapped);
        });

        peer.on('disconnected', () => {
          for (const h of disconnectedHandlers) h();
          if (destroyed || peer.destroyed || reconnectAttempts >= maxReconnectAttempts) {
            return;
          }
          if (reconnectAttempts === 0) {
            runBoundedReconnect();
          } else if (reconnectTimer === null) {
            reconnectTimer = setTimeout(runBoundedReconnect, nextReconnectDelay());
          }
        });

        peer.on('error', (err: Error & { type?: string }) => {
          if (!settled) {
            settled = true;
            destroyed = true;
            clearReconnectTimer();
            try {
              peer.destroy();
            } catch {
              // ignore
            }
            reject(err);
            return;
          }
          for (const h of errorHandlers) h(err);
        });

        peer.on('open', (openedId: string) => {
          reconnectAttempts = 0;
          clearReconnectTimer();
          if (settled) return;
          settled = true;

          const node: PeerNode = {
            get id() {
              return openedId || requestedId;
            },
            get destroyed() {
              return Boolean(destroyed || peer.destroyed);
            },
            connect(targetPeerId: string): PeerDataConnection {
              const rawConn = peer.connect(targetPeerId, {
                reliable: true,
                serialization: 'json',
              });
              return wrapDataConnection(
                rawConn as unknown as Parameters<typeof wrapDataConnection>[0]
              );
            },
            onIncomingConnection(handler) {
              incomingHandlers.add(handler);
              return () => incomingHandlers.delete(handler);
            },
            onDisconnected(handler) {
              disconnectedHandlers.add(handler);
              return () => disconnectedHandlers.delete(handler);
            },
            onError(handler) {
              errorHandlers.add(handler);
              return () => errorHandlers.delete(handler);
            },
            destroy() {
              if (destroyed) return;
              destroyed = true;
              clearReconnectTimer();
              try {
                peer.destroy();
              } catch {
                // ignore
              }
            },
          };

          resolve(node);
        });
      });
    },
  };
}

// ============================================================================
// Driver 2: Deterministic In-Memory + Same-Origin BroadcastChannel P2P Driver
// ============================================================================

interface LocalBusFrame {
  busVersion: 1;
  senderToken: string;
  kind:
    | 'claim-probe'
    | 'claim-conflict'
    | 'conn-open'
    | 'conn-accept'
    | 'conn-reject'
    | 'conn-data'
    | 'conn-close'
    | 'peer-destroyed';
  peerId?: string;
  probeId?: string;
  connId?: string;
  fromPeerId?: string;
  toPeerId?: string;
  payload?: unknown;
}

export interface InMemoryP2PNetwork {
  createDriver: () => PeerTransportDriver;
  getActivePeerIds: () => string[];
  destroyAll: () => void;
}

export function createInMemoryP2PNetwork(options?: {
  enableBroadcastChannel?: boolean;
  channelName?: string;
}): InMemoryP2PNetwork {
  const enableBC =
    Boolean(options?.enableBroadcastChannel) && typeof BroadcastChannel !== 'undefined';
  const channelName = options?.channelName ?? 'nnc-p2p-local-bus-v1';

  interface InternalLocalConn {
    connId: string;
    localPeerId: string;
    remotePeerId: string;
    isOpen: boolean;
    isClosed: boolean;
    pendingOutgoing: unknown[];
    dataHandlers: Set<(data: unknown) => void>;
    openHandlers: Set<() => void>;
    closeHandlers: Set<() => void>;
    errorHandlers: Set<(err: Error) => void>;
    markOpen: () => void;
    deliverData: (data: unknown) => void;
    markClosed: () => void;
    markError: (err: Error) => void;
  }

  interface InternalLocalNode {
    peerId: string;
    token: string;
    destroyed: boolean;
    incomingHandlers: Set<(conn: PeerDataConnection) => void>;
    disconnectedHandlers: Set<() => void>;
    errorHandlers: Set<(err: PeerDriverError) => void>;
    connections: Map<string, InternalLocalConn>;
    bc: BroadcastChannel | null;
    cleanupNode: () => void;
  }

  const localNodes = new Map<string, InternalLocalNode>();
  const subscribers = new Set<(frame: LocalBusFrame) => void>();

  const dispatchBusFrame = (frame: LocalBusFrame, bc?: BroadcastChannel | null) => {
    for (const sub of subscribers) {
      queueMicrotask(() => sub(frame));
    }
    if (bc) {
      try {
        bc.postMessage(frame);
      } catch {
        // ignore structured clone issues
      }
    }
  };

  const buildUnavailableError = (requestedId: string): PeerDriverError => {
    const err = new Error(`ID "${requestedId}" is taken`) as PeerDriverError;
    err.type = 'unavailable-id';
    return err;
  };

  const createDriver = (): PeerTransportDriver => ({
    name: 'local',
    async acquirePeer(requestedId: string): Promise<PeerNode> {
      if (localNodes.has(requestedId)) {
        throw buildUnavailableError(requestedId);
      }

      const token = `tok-${randomId(10)}`;
      const bc = enableBC ? new BroadcastChannel(channelName) : null;

      if (bc) {
        const probeId = `prb-${randomId(8)}`;
        const conflictDetected = await new Promise<boolean>((resolve) => {
          let done = false;
          const onMsg = (ev: MessageEvent<LocalBusFrame>) => {
            const msg = ev.data;
            if (!msg || msg.busVersion !== 1 || msg.senderToken === token) return;
            if (
              msg.kind === 'claim-conflict' &&
              msg.peerId === requestedId &&
              msg.probeId === probeId
            ) {
              if (!done) {
                done = true;
                bc.removeEventListener('message', onMsg);
                resolve(true);
              }
            }
          };
          bc.addEventListener('message', onMsg);
          bc.postMessage({
            busVersion: 1,
            senderToken: token,
            kind: 'claim-probe',
            peerId: requestedId,
            probeId,
          } satisfies LocalBusFrame);

          setTimeout(() => {
            if (!done) {
              done = true;
              bc.removeEventListener('message', onMsg);
              resolve(false);
            }
          }, 30);
        });

        if (conflictDetected || localNodes.has(requestedId)) {
          bc.close();
          throw buildUnavailableError(requestedId);
        }
      }

      if (localNodes.has(requestedId)) {
        bc?.close();
        throw buildUnavailableError(requestedId);
      }

      const incomingHandlers = new Set<(conn: PeerDataConnection) => void>();
      const disconnectedHandlers = new Set<() => void>();
      const errorHandlers = new Set<(err: PeerDriverError) => void>();
      const connections = new Map<string, InternalLocalConn>();

      const makeConnectionObject = (
        connId: string,
        remotePeerId: string,
        initiallyOpen: boolean
      ): { internal: InternalLocalConn; publicConn: PeerDataConnection } => {
        const dataHandlers = new Set<(data: unknown) => void>();
        const openHandlers = new Set<() => void>();
        const closeHandlers = new Set<() => void>();
        const connErrHandlers = new Set<(err: Error) => void>();
        const pendingOutgoing: unknown[] = [];

        const internal: InternalLocalConn = {
          connId,
          localPeerId: requestedId,
          remotePeerId,
          isOpen: initiallyOpen,
          isClosed: false,
          pendingOutgoing,
          dataHandlers,
          openHandlers,
          closeHandlers,
          errorHandlers: connErrHandlers,
          markOpen() {
            if (internal.isClosed || internal.isOpen) return;
            internal.isOpen = true;
            while (internal.pendingOutgoing.length > 0 && !internal.isClosed) {
              const item = internal.pendingOutgoing.shift();
              dispatchBusFrame(
                {
                  busVersion: 1,
                  senderToken: token,
                  kind: 'conn-data',
                  connId,
                  fromPeerId: requestedId,
                  toPeerId: remotePeerId,
                  payload: item,
                },
                bc
              );
            }
            for (const h of openHandlers) h();
          },
          deliverData(data: unknown) {
            if (internal.isClosed) return;
            const cloned =
              typeof structuredClone === 'function' ? structuredClone(data) : JSON.parse(JSON.stringify(data));
            for (const h of dataHandlers) h(cloned);
          },
          markClosed() {
            if (internal.isClosed) return;
            internal.isClosed = true;
            internal.isOpen = false;
            connections.delete(connId);
            for (const h of closeHandlers) h();
          },
          markError(err: Error) {
            for (const h of connErrHandlers) h(err);
          },
        };

        connections.set(connId, internal);

        const publicConn: PeerDataConnection = {
          get peerId() {
            return remotePeerId;
          },
          get open() {
            return internal.isOpen && !internal.isClosed;
          },
          send(data: unknown) {
            if (internal.isClosed || nodeRecord.destroyed) return;
            if (!internal.isOpen) {
              internal.pendingOutgoing.push(data);
              return;
            }
            dispatchBusFrame(
              {
                busVersion: 1,
                senderToken: token,
                kind: 'conn-data',
                connId,
                fromPeerId: requestedId,
                toPeerId: remotePeerId,
                payload: data,
              },
              bc
            );
          },
          close() {
            if (internal.isClosed) return;
            dispatchBusFrame(
              {
                busVersion: 1,
                senderToken: token,
                kind: 'conn-close',
                connId,
                fromPeerId: requestedId,
                toPeerId: remotePeerId,
              },
              bc
            );
            internal.markClosed();
          },
          onData(handler) {
            dataHandlers.add(handler);
            return () => dataHandlers.delete(handler);
          },
          onOpen(handler) {
            openHandlers.add(handler);
            if (internal.isOpen && !internal.isClosed) {
              queueMicrotask(() => {
                if (internal.isOpen && !internal.isClosed && openHandlers.has(handler)) {
                  handler();
                }
              });
            }
            return () => openHandlers.delete(handler);
          },
          onClose(handler) {
            closeHandlers.add(handler);
            return () => closeHandlers.delete(handler);
          },
          onError(handler) {
            connErrHandlers.add(handler);
            return () => connErrHandlers.delete(handler);
          },
        };

        return { internal, publicConn };
      };

      const handleBusFrame = (frame: LocalBusFrame) => {
        if (!frame || frame.busVersion !== 1 || nodeRecord.destroyed) return;
        if (frame.senderToken === token) return;

        if (frame.kind === 'claim-probe' && frame.peerId === requestedId) {
          bc?.postMessage({
            busVersion: 1,
            senderToken: token,
            kind: 'claim-conflict',
            peerId: requestedId,
            probeId: frame.probeId,
          } satisfies LocalBusFrame);
          return;
        }

        if (frame.kind === 'conn-open' && frame.toPeerId === requestedId && frame.connId && frame.fromPeerId) {
          const { internal, publicConn } = makeConnectionObject(frame.connId, frame.fromPeerId, true);
          for (const h of incomingHandlers) {
            h(publicConn);
          }
          dispatchBusFrame(
            {
              busVersion: 1,
              senderToken: token,
              kind: 'conn-accept',
              connId: frame.connId,
              fromPeerId: requestedId,
              toPeerId: frame.fromPeerId,
            },
            bc
          );
          for (const h of internal.openHandlers) h();
          return;
        }

        if (frame.kind === 'conn-accept' && frame.toPeerId === requestedId && frame.connId) {
          const existing = connections.get(frame.connId);
          existing?.markOpen();
          return;
        }

        if (frame.kind === 'conn-reject' && frame.toPeerId === requestedId && frame.connId) {
          const existing = connections.get(frame.connId);
          if (existing) {
            existing.markError(new Error(`Could not connect to peer ${existing.remotePeerId}`));
            existing.markClosed();
          }
          return;
        }

        if (frame.kind === 'conn-data' && frame.toPeerId === requestedId && frame.connId) {
          const existing = connections.get(frame.connId);
          existing?.deliverData(frame.payload);
          return;
        }

        if (frame.kind === 'conn-close' && frame.toPeerId === requestedId && frame.connId) {
          const existing = connections.get(frame.connId);
          existing?.markClosed();
          return;
        }

        if (frame.kind === 'peer-destroyed' && frame.peerId) {
          for (const c of Array.from(connections.values())) {
            if (c.remotePeerId === frame.peerId) {
              c.markClosed();
            }
          }
        }
      };

      const onBcMessage = (ev: MessageEvent<LocalBusFrame>) => {
        handleBusFrame(ev.data);
      };
      bc?.addEventListener('message', onBcMessage);
      subscribers.add(handleBusFrame);

      const handleBeforeUnload = () => {
        nodeRecord.cleanupNode();
      };
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('beforeunload', handleBeforeUnload);
      }

      const nodeRecord: InternalLocalNode = {
        peerId: requestedId,
        token,
        destroyed: false,
        incomingHandlers,
        disconnectedHandlers,
        errorHandlers,
        connections,
        bc,
        cleanupNode() {
          if (nodeRecord.destroyed) return;
          nodeRecord.destroyed = true;
          localNodes.delete(requestedId);
          subscribers.delete(handleBusFrame);
          if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
            window.removeEventListener('beforeunload', handleBeforeUnload);
          }

          dispatchBusFrame(
            {
              busVersion: 1,
              senderToken: token,
              kind: 'peer-destroyed',
              peerId: requestedId,
            },
            bc
          );

          for (const c of Array.from(connections.values())) {
            c.markClosed();
          }
          connections.clear();
          if (bc) {
            bc.removeEventListener('message', onBcMessage);
            bc.close();
          }
        },
      };

      localNodes.set(requestedId, nodeRecord);

      return {
        get id() {
          return requestedId;
        },
        get destroyed() {
          return nodeRecord.destroyed;
        },
        connect(targetPeerId: string): PeerDataConnection {
          const connId = `c-${randomId(10)}`;
          const { internal, publicConn } = makeConnectionObject(connId, targetPeerId, false);

          if (!enableBC && !localNodes.has(targetPeerId)) {
            queueMicrotask(() => {
              const peerUnavailableErr = new Error(
                `Could not connect to peer ${targetPeerId}`
              ) as PeerDriverError;
              peerUnavailableErr.type = 'peer-unavailable';
              internal.markError(peerUnavailableErr);
              internal.markClosed();
              for (const h of errorHandlers) h(peerUnavailableErr);
            });
            return publicConn;
          }

          queueMicrotask(() => {
            if (nodeRecord.destroyed || internal.isClosed) return;
            dispatchBusFrame(
              {
                busVersion: 1,
                senderToken: token,
                kind: 'conn-open',
                connId,
                fromPeerId: requestedId,
                toPeerId: targetPeerId,
              },
              bc
            );

            if (enableBC && !localNodes.has(targetPeerId)) {
              setTimeout(() => {
                if (!internal.isOpen && !internal.isClosed) {
                  const err = new Error(
                    `Could not connect to peer ${targetPeerId}`
                  ) as PeerDriverError;
                  err.type = 'peer-unavailable';
                  internal.markError(err);
                  internal.markClosed();
                  for (const h of errorHandlers) h(err);
                }
              }, 120);
            }
          });

          return publicConn;
        },
        onIncomingConnection(handler) {
          incomingHandlers.add(handler);
          return () => incomingHandlers.delete(handler);
        },
        onDisconnected(handler) {
          disconnectedHandlers.add(handler);
          return () => disconnectedHandlers.delete(handler);
        },
        onError(handler) {
          errorHandlers.add(handler);
          return () => errorHandlers.delete(handler);
        },
        destroy() {
          nodeRecord.cleanupNode();
        },
      };
    },
  });

  return {
    createDriver,
    getActivePeerIds() {
      return Array.from(localNodes.keys());
    },
    destroyAll() {
      for (const n of Array.from(localNodes.values())) {
        n.cleanupNode();
      }
      localNodes.clear();
    },
  };
}

export interface P2PDataChannelTelemetry {
  activeDataChannels: number;
  messagesSent: number;
  messagesReceived: number;
  bytesSent: number;
  bytesReceived: number;
}

export interface LocalWebRtcSignalPacket {
  packetId: string;
  senderToken: string;
  kind:
    | 'claim-probe'
    | 'claim-conflict'
    | 'webrtc-offer'
    | 'webrtc-answer'
    | 'webrtc-ice'
    | 'peer-destroyed';
  peerId?: string;
  probeId?: string;
  connId?: string;
  fromPeerId?: string;
  toPeerId?: string;
  sdp?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
}

declare global {
  interface Window {
    __nncLocalP2PSignalSend?: (packet: LocalWebRtcSignalPacket) => void;
    __nncLocalP2PSignalReceive?: (packet: LocalWebRtcSignalPacket) => void;
    __nncP2PDataChannelStats?: P2PDataChannelTelemetry;
  }
}

const localWebRtcSignalListeners = new Set<(packet: LocalWebRtcSignalPacket) => void>();
const localClaimedWebRtcPeers = new Set<string>();
const seenWebRtcSignalPacketIds = new Set<string>();

function recordSeenSignalPacket(packetId: string): boolean {
  if (!packetId) return false;
  if (seenWebRtcSignalPacketIds.has(packetId)) {
    return false;
  }
  seenWebRtcSignalPacketIds.add(packetId);
  if (seenWebRtcSignalPacketIds.size > 1024) {
    const oldest = seenWebRtcSignalPacketIds.values().next().value;
    if (oldest) {
      seenWebRtcSignalPacketIds.delete(oldest);
    }
  }
  return true;
}

function ensureWindowSignalHook(): void {
  if (typeof window === 'undefined') return;
  if (!window.__nncP2PDataChannelStats) {
    window.__nncP2PDataChannelStats = {
      activeDataChannels: 0,
      messagesSent: 0,
      messagesReceived: 0,
      bytesSent: 0,
      bytesReceived: 0,
    };
  }
  window.__nncLocalP2PSignalReceive = (packet: LocalWebRtcSignalPacket) => {
    if (!packet || !recordSeenSignalPacket(packet.packetId)) return;
    for (const listener of Array.from(localWebRtcSignalListeners)) {
      listener(packet);
    }
  };
}

export function createLocalWebRtcDataChannelDriver(
  channelName = 'nnc-p2p-local-webrtc-v1'
): PeerTransportDriver {
  ensureWindowSignalHook();

  const buildUnavailableError = (requestedId: string): PeerDriverError => {
    const err = new Error(`ID "${requestedId}" is taken`) as PeerDriverError;
    err.type = 'unavailable-id';
    return err;
  };

  return {
    name: 'local',
    async acquirePeer(requestedId: string): Promise<PeerNode> {
      if (localClaimedWebRtcPeers.has(requestedId)) {
        throw buildUnavailableError(requestedId);
      }

      ensureWindowSignalHook();
      const token = `wtok-${randomId(10)}`;
      const bc =
        typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(channelName) : null;

      const sendSignal = (
        partial: Omit<LocalWebRtcSignalPacket, 'packetId' | 'senderToken'>
      ): void => {
        const packet: LocalWebRtcSignalPacket = {
          ...partial,
          packetId: `pkt-${randomId(12)}`,
          senderToken: token,
        };
        recordSeenSignalPacket(packet.packetId);

        for (const listener of Array.from(localWebRtcSignalListeners)) {
          queueMicrotask(() => listener(packet));
        }
        if (bc) {
          try {
            bc.postMessage(packet);
          } catch {
            // ignore closed channel errors
          }
        }
        if (typeof window !== 'undefined' && typeof window.__nncLocalP2PSignalSend === 'function') {
          try {
            window.__nncLocalP2PSignalSend(packet);
          } catch {
            // ignore external bridge errors
          }
        }
      };

      const onBcMessage = (ev: MessageEvent<LocalWebRtcSignalPacket>) => {
        const pkt = ev.data;
        if (!pkt || !recordSeenSignalPacket(pkt.packetId)) return;
        for (const listener of Array.from(localWebRtcSignalListeners)) {
          listener(pkt);
        }
      };
      bc?.addEventListener('message', onBcMessage);

      // Probe whether another tab or BrowserContext has already claimed this peerId
      const probeId = `wprb-${randomId(8)}`;
      const conflictDetected = await new Promise<boolean>((resolve) => {
        let settled = false;
        const onProbeReply = (pkt: LocalWebRtcSignalPacket) => {
          if (pkt.senderToken === token) return;
          if (
            pkt.kind === 'claim-conflict' &&
            pkt.peerId === requestedId &&
            pkt.probeId === probeId
          ) {
            if (!settled) {
              settled = true;
              localWebRtcSignalListeners.delete(onProbeReply);
              resolve(true);
            }
          }
        };
        localWebRtcSignalListeners.add(onProbeReply);
        sendSignal({
          kind: 'claim-probe',
          peerId: requestedId,
          probeId,
        });
        setTimeout(() => {
          if (!settled) {
            settled = true;
            localWebRtcSignalListeners.delete(onProbeReply);
            resolve(false);
          }
        }, 55);
      });

      if (conflictDetected || localClaimedWebRtcPeers.has(requestedId)) {
        bc?.removeEventListener('message', onBcMessage);
        bc?.close();
        throw buildUnavailableError(requestedId);
      }

      localClaimedWebRtcPeers.add(requestedId);

      let destroyed = false;
      const incomingHandlers = new Set<(conn: PeerDataConnection) => void>();
      const disconnectedHandlers = new Set<() => void>();
      const errorHandlers = new Set<(err: PeerDriverError) => void>();

      interface ManagedRtcConn {
        connId: string;
        remotePeerId: string;
        pc: RTCPeerConnection;
        applyAnswer: (sdp: RTCSessionDescriptionInit) => Promise<void>;
        receiveIceCandidate: (cand: RTCIceCandidateInit) => void;
        closeCleanly: () => void;
      }

      const managedConns = new Map<string, ManagedRtcConn>();

      const createManagedRtcConnection = (
        connId: string,
        remotePeerId: string,
        pc: RTCPeerConnection,
        initialDc?: RTCDataChannel
      ): { managed: ManagedRtcConn; publicConn: PeerDataConnection } => {
        const dataHandlers = new Set<(data: unknown) => void>();
        const openHandlers = new Set<() => void>();
        const closeHandlers = new Set<() => void>();
        const connErrHandlers = new Set<(err: Error) => void>();
        const pendingIce: RTCIceCandidateInit[] = [];

        let dc: RTCDataChannel | null = null;
        let isOpen = false;
        let isClosed = false;
        let remoteDescSet = false;
        let connectTimeoutTimer: ReturnType<typeof setTimeout> | null = null;

        const clearConnectTimeout = () => {
          if (connectTimeoutTimer !== null) {
            clearTimeout(connectTimeoutTimer);
            connectTimeoutTimer = null;
          }
        };

        const wire = createWireQueue(
          () => dc, () => dc?.readyState === 'open' && !isClosed,
          frame => {
            const json = JSON.stringify(frame);
            dc!.send(json);
            if (typeof window !== 'undefined' && window.__nncP2PDataChannelStats) {
              window.__nncP2PDataChannelStats.messagesSent += 1;
              window.__nncP2PDataChannelStats.bytesSent += json.length;
            }
          },
          data => { for (const h of dataHandlers) h(data); }
        );

        const closeCleanly = () => {
          wire.close();
          if (isClosed) return;
          const wasOpen = isOpen;
          isClosed = true;
          isOpen = false;
          clearConnectTimeout();
          managedConns.delete(connId);

          if (wasOpen && typeof window !== 'undefined' && window.__nncP2PDataChannelStats) {
            window.__nncP2PDataChannelStats.activeDataChannels = Math.max(
              0,
              window.__nncP2PDataChannelStats.activeDataChannels - 1
            );
          }

          if (dc) {
            try {
              dc.onopen = null;
              dc.onmessage = null;
              dc.onclose = null;
              dc.onerror = null;
              dc.onbufferedamountlow = null;
              dc.close();
            } catch {
              // ignore
            }
          }
          try {
            pc.onicecandidate = null;
            pc.ondatachannel = null;
            pc.onconnectionstatechange = null;
            pc.close();
          } catch {
            // ignore
          }

          for (const h of closeHandlers) h();
        };

        const bindDataChannel = (channel: RTCDataChannel) => {
          dc = channel;
          try {
            dc.bufferedAmountLowThreshold = 256 * 1024;
          } catch {
            // ignore
          }
          dc.onbufferedamountlow = () => {
            wire.flush();
          };
          const notifyOpened = () => {
            if (isClosed || isOpen) return;
            isOpen = true;
            clearConnectTimeout();
            if (typeof window !== 'undefined' && window.__nncP2PDataChannelStats) {
              window.__nncP2PDataChannelStats.activeDataChannels += 1;
            }
            wire.flush();
            for (const h of openHandlers) h();
          };
          dc.onopen = notifyOpened;
          dc.onmessage = (ev: MessageEvent) => {
            if (isClosed) return;
            const rawStr = typeof ev.data === 'string' ? ev.data : String(ev.data ?? '');
            if (typeof window !== 'undefined' && window.__nncP2PDataChannelStats) {
              window.__nncP2PDataChannelStats.messagesReceived += 1;
              window.__nncP2PDataChannelStats.bytesReceived += rawStr.length;
            }
            try {
              const parsed = JSON.parse(rawStr) as unknown;
              wire.receive(parsed);
            } catch {
              // ignore malformed JSON frame
            }
          };
          dc.onclose = () => {
            closeCleanly();
          };
          dc.onerror = () => {
            if (isClosed) return;
          };
          if (dc.readyState === 'open') {
            queueMicrotask(notifyOpened);
          }
        };

        if (initialDc) {
          bindDataChannel(initialDc);
          connectTimeoutTimer = setTimeout(() => {
            if (!isOpen && !isClosed) {
              const unavailableErr = new Error(
                `Could not connect to peer ${remotePeerId}`
              ) as PeerDriverError;
              unavailableErr.type = 'peer-unavailable';
              for (const h of connErrHandlers) h(unavailableErr);
              for (const h of errorHandlers) h(unavailableErr);
              closeCleanly();
            }
          }, 2500);
        } else {
          pc.ondatachannel = (ev: RTCDataChannelEvent) => {
            if (isClosed) return;
            bindDataChannel(ev.channel);
          };
        }

        pc.onicecandidate = (ev: RTCPeerConnectionIceEvent) => {
          if (isClosed || destroyed || !ev.candidate) return;
          const candJson =
            typeof ev.candidate.toJSON === 'function'
              ? ev.candidate.toJSON()
              : {
                  candidate: ev.candidate.candidate,
                  sdpMid: ev.candidate.sdpMid,
                  sdpMLineIndex: ev.candidate.sdpMLineIndex,
                };
          sendSignal({
            kind: 'webrtc-ice',
            connId,
            fromPeerId: requestedId,
            toPeerId: remotePeerId,
            candidate: candJson,
          });
        };

        pc.onconnectionstatechange = () => {
          if (isClosed) return;
          if (
            pc.connectionState === 'failed' ||
            pc.connectionState === 'closed' ||
            pc.connectionState === 'disconnected'
          ) {
            closeCleanly();
          }
        };

        const flushPendingIce = async () => {
          while (pendingIce.length > 0 && !isClosed) {
            const nextCand = pendingIce.shift()!;
            try {
              await pc.addIceCandidate(nextCand);
            } catch {
              // ignore transient ICE candidate race
            }
          }
        };

        const managed: ManagedRtcConn = {
          connId,
          remotePeerId,
          pc,
          async applyAnswer(sdp: RTCSessionDescriptionInit) {
            if (isClosed) return;
            await pc.setRemoteDescription(sdp);
            remoteDescSet = true;
            await flushPendingIce();
          },
          receiveIceCandidate(cand: RTCIceCandidateInit) {
            if (isClosed) return;
            if (!remoteDescSet) {
              pendingIce.push(cand);
              return;
            }
            void pc.addIceCandidate(cand).catch(() => {});
          },
          closeCleanly,
        };

        // Helper for incoming offer side to set remote offer before flushing queued ICE
        (managed as ManagedRtcConn & {
          acceptRemoteOffer?: (sdp: RTCSessionDescriptionInit) => Promise<void>;
        }).acceptRemoteOffer = async (sdp: RTCSessionDescriptionInit) => {
          if (isClosed) return;
          await pc.setRemoteDescription(sdp);
          remoteDescSet = true;
          await flushPendingIce();
        };

        managedConns.set(connId, managed);

        const publicConn: PeerDataConnection = {
          get peerId() {
            return remotePeerId;
          },
          get open() {
            return isOpen && !isClosed;
          },
          send(data: unknown) {
            if (isClosed || destroyed) return;
            wire.send(data);
          },
          close() {
            closeCleanly();
          },
          onData(handler) {
            dataHandlers.add(handler);
            return () => dataHandlers.delete(handler);
          },
          onOpen(handler) {
            openHandlers.add(handler);
            if (isOpen && !isClosed) {
              queueMicrotask(() => {
                if (isOpen && !isClosed && openHandlers.has(handler)) {
                  handler();
                }
              });
            }
            return () => openHandlers.delete(handler);
          },
          onClose(handler) {
            closeHandlers.add(handler);
            return () => closeHandlers.delete(handler);
          },
          onError(handler) {
            connErrHandlers.add(handler);
            return () => connErrHandlers.delete(handler);
          },
        };

        return { managed, publicConn };
      };

      const handleSignal = (pkt: LocalWebRtcSignalPacket) => {
        if (destroyed || pkt.senderToken === token) return;

        if (pkt.kind === 'claim-probe' && pkt.peerId === requestedId) {
          sendSignal({
            kind: 'claim-conflict',
            peerId: requestedId,
            probeId: pkt.probeId,
          });
          return;
        }

        if (
          pkt.kind === 'webrtc-offer' &&
          pkt.toPeerId === requestedId &&
          pkt.connId &&
          pkt.fromPeerId &&
          pkt.sdp
        ) {
          const pc = new RTCPeerConnection({ iceServers: [] });
          const { managed, publicConn } = createManagedRtcConnection(
            pkt.connId,
            pkt.fromPeerId,
            pc
          );
          for (const h of incomingHandlers) {
            h(publicConn);
          }

          const acceptOffer = (
            managed as ManagedRtcConn & {
              acceptRemoteOffer: (sdp: RTCSessionDescriptionInit) => Promise<void>;
            }
          ).acceptRemoteOffer;

          void (async () => {
            try {
              await acceptOffer(pkt.sdp!);
              if (destroyed) return;
              const answer = await pc.createAnswer();
              await pc.setLocalDescription(answer);
              sendSignal({
                kind: 'webrtc-answer',
                connId: pkt.connId,
                fromPeerId: requestedId,
                toPeerId: pkt.fromPeerId,
                sdp: { type: answer.type, sdp: answer.sdp },
              });
            } catch {
              managed.closeCleanly();
            }
          })();
          return;
        }

        if (
          pkt.kind === 'webrtc-answer' &&
          pkt.toPeerId === requestedId &&
          pkt.connId &&
          pkt.sdp
        ) {
          const existing = managedConns.get(pkt.connId);
          if (existing) {
            void existing.applyAnswer(pkt.sdp).catch(() => {
              existing.closeCleanly();
            });
          }
          return;
        }

        if (
          pkt.kind === 'webrtc-ice' &&
          pkt.toPeerId === requestedId &&
          pkt.connId &&
          pkt.candidate
        ) {
          managedConns.get(pkt.connId)?.receiveIceCandidate(pkt.candidate);
          return;
        }

        if (pkt.kind === 'peer-destroyed' && pkt.peerId) {
          for (const c of Array.from(managedConns.values())) {
            if (c.remotePeerId === pkt.peerId) {
              c.closeCleanly();
            }
          }
        }
      };

      localWebRtcSignalListeners.add(handleSignal);

      const cleanupNode = () => {
        if (destroyed) return;
        destroyed = true;
        localClaimedWebRtcPeers.delete(requestedId);
        localWebRtcSignalListeners.delete(handleSignal);
        if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
          window.removeEventListener('beforeunload', cleanupNode);
        }
        sendSignal({
          kind: 'peer-destroyed',
          peerId: requestedId,
        });
        for (const c of Array.from(managedConns.values())) {
          c.closeCleanly();
        }
        managedConns.clear();
        if (bc) {
          bc.removeEventListener('message', onBcMessage);
          bc.close();
        }
      };

      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('beforeunload', cleanupNode);
      }

      return {
        get id() {
          return requestedId;
        },
        get destroyed() {
          return destroyed;
        },
        connect(targetPeerId: string): PeerDataConnection {
          const connId = `dc-${randomId(10)}`;
          const pc = new RTCPeerConnection({ iceServers: [] });
          const dc = pc.createDataChannel('nnc-p2p-room', { ordered: true });
          const { managed, publicConn } = createManagedRtcConnection(
            connId,
            targetPeerId,
            pc,
            dc
          );

          void (async () => {
            try {
              const offer = await pc.createOffer();
              if (destroyed) return;
              await pc.setLocalDescription(offer);
              sendSignal({
                kind: 'webrtc-offer',
                connId,
                fromPeerId: requestedId,
                toPeerId: targetPeerId,
                sdp: { type: offer.type, sdp: offer.sdp },
              });
            } catch {
              managed.closeCleanly();
            }
          })();

          return publicConn;
        },
        onIncomingConnection(handler) {
          incomingHandlers.add(handler);
          return () => incomingHandlers.delete(handler);
        },
        onDisconnected(handler) {
          disconnectedHandlers.add(handler);
          return () => disconnectedHandlers.delete(handler);
        },
        onError(handler) {
          errorHandlers.add(handler);
          return () => errorHandlers.delete(handler);
        },
        destroy() {
          cleanupNode();
        },
      };
    },
  };
}

let sharedBrowserLocalNetwork: InMemoryP2PNetwork | null = null;

export function createLocalBroadcastDriver(): PeerTransportDriver {
  if (
    typeof window !== 'undefined' &&
    typeof RTCPeerConnection === 'function' &&
    typeof RTCPeerConnection.prototype?.createDataChannel === 'function'
  ) {
    return createLocalWebRtcDataChannelDriver();
  }
  if (!sharedBrowserLocalNetwork) {
    sharedBrowserLocalNetwork = createInMemoryP2PNetwork({
      enableBroadcastChannel: true,
    });
  }
  return sharedBrowserLocalNetwork.createDriver();
}

// ============================================================================
// P2P Room Coordinator State Machine (Runs inside Host Peer)
// ============================================================================

const P2P_LOCKED_ROOM_ERROR = 'Phòng đang bật chế độ Chỉ Chủ phòng & DJ điều khiển.';

interface CoordinatorState {
  roomId: string;
  name: string;
  createdAt: number;
  controlMode: RoomControlMode;
  roomTheme: RoomTheme;
  videoState: RoomVideoState;
  participants: Map<string, Participant>;
  queue: RoomSnapshot['queue'];
  playback: PlaybackState;
  repeatOne: boolean;
  sharedFiles: SharedFileAttachment[];
  messages: ChatMessage[];
  activeTabStreamerSocketId: string | null;
  meetingNotes: RoomMeetingNotesState;
  whiteboard: RoomWhiteboardState;
}

export class P2PRoomCoordinator {
  private readonly state: CoordinatorState;
  private readonly nowFn: () => number;

  constructor(
    roomId: string,
    nowFn: () => number,
    seedSnapshot?: RoomSnapshot | null,
    roomName?: string
  ) {
    this.nowFn = nowFn;
    const now = this.nowFn();

    if (seedSnapshot) {
      const pMap = new Map<string, Participant>();
      for (const p of seedSnapshot.participants) {
        pMap.set(p.socketId, { ...p });
      }
      this.state = {
        roomId: seedSnapshot.roomId,
        name: seedSnapshot.name,
        createdAt: seedSnapshot.createdAt,
        controlMode: seedSnapshot.controlMode ?? 'open',
        roomTheme: { ...DEFAULT_ROOM_THEME, ...(seedSnapshot.roomTheme ?? {}) },
        participants: pMap,
        queue: seedSnapshot.queue.map((t) => ({ ...t })),
        playback: {
          ...seedSnapshot.playback,
          anchorPositionSec:
            seedSnapshot.playback.anchorPositionSec ?? seedSnapshot.playback.positionSec,
          anchorTimestampMs:
            seedSnapshot.playback.anchorTimestampMs ?? seedSnapshot.playback.updatedAtServerMs,
          currentTrack: seedSnapshot.playback.currentTrack
            ? { ...seedSnapshot.playback.currentTrack }
            : null,
        },
        repeatOne: seedSnapshot.repeatOne === true,
        sharedFiles: (seedSnapshot.sharedFiles ?? []).map(file => ({ ...file })),
        messages: seedSnapshot.messages.map(cloneChatMessage),
        activeTabStreamerSocketId: seedSnapshot.activeTabStreamerSocketId,
        meetingNotes: cloneRoomMeetingNotes(seedSnapshot.meetingNotes, seedSnapshot.name),
        videoState: seedSnapshot.videoState ?? emptyVideoState(now),
        whiteboard: cloneRoomWhiteboard(seedSnapshot.whiteboard, now),
      };
    } else {
      const resolvedRoomName = roomName?.trim().slice(0, 80) || `Phòng nghe chung #${roomId}`;
      this.state = {
        roomId,
        name: resolvedRoomName,
        createdAt: now,
        controlMode: 'open',
        roomTheme: { ...DEFAULT_ROOM_THEME },
        participants: new Map(),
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
        meetingNotes: createDefaultRoomMeetingNotes(resolvedRoomName),
        videoState: emptyVideoState(now),
        whiteboard: createDefaultRoomWhiteboard(now),
      };
    }
  }

  public videoCommand(participant: Participant, event: VideoCommand, payload: unknown) {
    return updateRoomVideo(this.state, participant, event, payload);
  }

  public getSnapshot(): RoomSnapshot {
    const participants = this.getParticipantsList();
    const hostSocketId = participants.find((p) => p.role === 'host')?.socketId ?? null;
    return {
      roomId: this.state.roomId,
      name: this.state.name,
      createdAt: this.state.createdAt,
      controlMode: this.state.controlMode,
      roomTheme: { ...this.state.roomTheme },
      hostSocketId,
      participants,
      queue: this.state.queue.map((t) => ({ ...t })),
      playback: this.clonePlayback(),
      repeatOne: this.state.repeatOne,
      sharedFiles: (this.state.sharedFiles ?? []).map(file => ({ ...file })),
      messages: this.state.messages.map(cloneChatMessage),
      activeTabStreamerSocketId: this.state.activeTabStreamerSocketId,
      meetingNotes: cloneRoomMeetingNotes(this.state.meetingNotes, this.state.name),
      videoState: this.state.videoState,
      whiteboard: cloneRoomWhiteboard(this.state.whiteboard, this.nowFn()),
    };
  }

  public hasParticipant(socketId: string): boolean {
    return this.state.participants.has(socketId);
  }

  public getParticipant(socketId: string): Participant | undefined {
    return this.state.participants.get(socketId);
  }

  public promoteSocketAsHost(hostSocketId: string): void {
    for (const [sockId, p] of this.state.participants.entries()) {
      if (sockId === hostSocketId) {
        p.role = 'host';
      } else if (p.role === 'host') {
        p.role = 'member';
      }
    }
  }

  public upsertRejoinedParticipant(participant: Participant): RoomSnapshot {
    const hasHostElsewhere = Array.from(this.state.participants.values()).some(
      (p) => p.socketId !== participant.socketId && p.role === 'host'
    );
    const nextRole: ParticipantRole =
      participant.role === 'host' && hasHostElsewhere
        ? 'member'
        : participant.role ?? (hasHostElsewhere ? 'member' : 'host');
    this.state.participants.set(participant.socketId, {
      ...participant,
      role: nextRole,
    });
    return this.getSnapshot();
  }

  public joinParticipant(params: {
    socketId: string;
    userId?: string;
    nickname: string;
  }): {
    room: RoomSnapshot;
    participant: Participant;
    systemMessage: ChatMessage;
    activeTabStreamerSocketId: string | null;
  } {
    const now = this.nowFn();
    const nickname = sanitizeNickname(params.nickname);
    const userId =
      typeof params.userId === 'string' && params.userId.trim()
        ? params.userId.trim().slice(0, 64)
        : createUuid();

    const existing = this.state.participants.get(params.socketId);
    const hasActiveHost = Array.from(this.state.participants.values()).some(
      (p) => p.socketId !== params.socketId && p.role === 'host'
    );
    const assignedRole: ParticipantRole =
      existing?.role && !(existing.role === 'host' && hasActiveHost)
        ? existing.role
        : hasActiveHost
          ? 'member'
          : 'host';

    const participant: Participant = {
      socketId: params.socketId,
      userId,
      nickname,
      joinedAt: existing?.joinedAt ?? now,
      role: assignedRole,
      inVoice: existing?.inVoice ?? false,
      isMuted: existing?.isMuted ?? false,
      isDeafened: existing?.isDeafened ?? false,
      isSharingTabAudio: existing?.isSharingTabAudio ?? false,
    };

    this.state.participants.set(params.socketId, participant);
    const systemMessage = this.appendMessage({
      senderId: 'system',
      senderName: 'Hệ thống',
      text: `${nickname} đã tham gia phòng nghe nhạc.`,
      kind: 'system',
    });

    return {
      room: this.getSnapshot(),
      participant: { ...participant },
      systemMessage,
      activeTabStreamerSocketId: this.state.activeTabStreamerSocketId,
    };
  }

  public removeParticipant(socketId: string): {
    participant: Participant;
    promotedHost: Participant | null;
    wasInVoice: boolean;
    wasTabStreamer: boolean;
    systemMessage: ChatMessage;
    participants: Participant[];
    playbackChanged: boolean;
    playback: PlaybackState;
    queue: RoomSnapshot['queue'];
  } | null {
    const participant = this.state.participants.get(socketId);
    if (!participant) return null;

    updateRoomVideo(this.state, participant, 'leave');
    this.state.participants.delete(socketId);

    let promotedHost: Participant | null = null;
    const remaining = Array.from(this.state.participants.values());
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
    const wasTabStreamer =
      this.state.activeTabStreamerSocketId === socketId || participant.isSharingTabAudio;
    let playbackChanged = false;

    if (this.state.activeTabStreamerSocketId === socketId) {
      this.state.activeTabStreamerSocketId = null;
      if (this.state.playback.currentTrack?.sourceType === 'tab-stream') {
        this.advanceToNext('Hệ thống', 'Luồng chia sẻ âm thanh Tab đã kết thúc');
        playbackChanged = true;
      }
    }

    const leaveNote = promotedHost
      ? `${participant.nickname} đã rời phòng. ${promotedHost.nickname} hiện là Chủ phòng.`
      : `${participant.nickname} đã rời phòng.`;

    const systemMessage = this.appendMessage({
      senderId: 'system',
      senderName: 'Hệ thống',
      text: leaveNote,
      kind: 'system',
    });

    return {
      participant,
      promotedHost,
      wasInVoice,
      wasTabStreamer,
      systemMessage,
      participants: this.getParticipantsList(),
      playbackChanged,
      playback: this.clonePlayback(),
      queue: this.state.queue.map((t) => ({ ...t })),
    };
  }

  public updateNickname(socketId: string, rawNickname: string) {
    const p = this.state.participants.get(socketId);
    if (!p) return null;
    p.nickname = sanitizeNickname(rawNickname);
    updateRoomVideo(this.state, p, 'rename');
    return {
      nickname: p.nickname,
      participants: this.getParticipantsList(),
    };
  }

  public canControlPlayback(
    socketId: string
  ): { ok: true } | { ok: false; error: string } {
    const p = this.state.participants.get(socketId);
    if (!p) {
      return { ok: false, error: 'Bạn chưa tham gia phòng.' };
    }
    if (this.state.controlMode === 'open') {
      return { ok: true };
    }
    if (p.role === 'host' || p.role === 'dj') {
      return { ok: true };
    }
    return { ok: false, error: P2P_LOCKED_ROOM_ERROR };
  }

  public setControlMode(
    socketId: string,
    nextMode: RoomControlMode
  ):
    | { ok: true; controlMode: RoomControlMode; updatedBy: string; room: RoomSnapshot }
    | { ok: false; error: string } {
    const caller = this.state.participants.get(socketId);
    if (!caller || caller.role !== 'host') {
      return {
        ok: false,
        error: 'Chỉ Chủ phòng mới có quyền thay đổi chế độ điều khiển phòng.',
      };
    }
    if (nextMode !== 'open' && nextMode !== 'host-dj-only') {
      return { ok: false, error: 'Chế độ phân quyền không hợp lệ.' };
    }
    this.state.controlMode = nextMode;
    return {
      ok: true,
      controlMode: this.state.controlMode,
      updatedBy: caller.nickname,
      room: this.getSnapshot(),
    };
  }

  public setRoomTheme(
    socketId: string,
    input: unknown
  ): { ok: true; roomTheme: RoomTheme } | { ok: false; error: string } {
    const caller = this.state.participants.get(socketId);
    if (!caller) {
      return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };
    }
    const res = applyRoomThemeChange(this.state.roomTheme, input, caller);
    if (!res.ok) return res;
    this.state.roomTheme = res.roomTheme;
    return { ok: true, roomTheme: { ...this.state.roomTheme } };
  }

  public setParticipantRole(
    socketId: string,
    target: { targetSocketId?: string; targetUserId?: string },
    nextRole: 'dj' | 'member'
  ): { ok: true; participants: Participant[]; room: RoomSnapshot } | { ok: false; error: string } {
    const caller = this.state.participants.get(socketId);
    if (!caller || caller.role !== 'host') {
      return { ok: false, error: 'Chỉ Chủ phòng mới có quyền phân quyền DJ.' };
    }
    if (nextRole !== 'dj' && nextRole !== 'member') {
      return { ok: false, error: 'Vai trò không hợp lệ.' };
    }

    let found: Participant | undefined;
    if (target.targetSocketId) {
      found = this.state.participants.get(target.targetSocketId);
    }
    if (!found && target.targetUserId) {
      for (const p of this.state.participants.values()) {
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
      participants: this.getParticipantsList(),
      room: this.getSnapshot(),
    };
  }

  public addTrack(
    socketId: string,
    resolved: ResolvedTrack,
    playNow: boolean
  ) {
    const p = this.state.participants.get(socketId);
    const addedBy = p?.nickname ?? 'Bạn nghe nhạc';
    const now = this.nowFn();

    const track = {
      ...resolved,
      id: createUuid(),
      addedBy,
      addedAt: now,
    };

    let stoppedTabStreamerSocketId: string | null = null;
    const shouldPlayImmediately = playNow || this.state.playback.currentTrack === null;

    if (shouldPlayImmediately) {
      if (this.state.activeTabStreamerSocketId) {
        stoppedTabStreamerSocketId = this.state.activeTabStreamerSocketId;
        const prev = this.state.participants.get(stoppedTabStreamerSocketId);
        if (prev) prev.isSharingTabAudio = false;
        this.state.activeTabStreamerSocketId = null;
      }

      this.state.playback = {
        currentTrack: track,
        isPlaying: true,
        positionSec: 0,
        updatedAtServerMs: trackStartsAtMs(track, now, this.state.playback.currentTrack),
        playbackRate: 1,
        controllerName: addedBy,
        lastAction: `${addedBy} đang phát "${track.title}"`,
      };
    } else {
      this.state.queue.push(track);
    }

    return {
      track: { ...track },
      startedImmediately: shouldPlayImmediately,
      playback: this.clonePlayback(),
      queue: this.state.queue.map((t) => ({ ...t })),
      stoppedTabStreamerSocketId,
    };
  }

  public removeTrack(trackId: string) {
    const idx = this.state.queue.findIndex((t) => t.id === trackId);
    if (idx !== -1) {
      this.state.queue.splice(idx, 1);
    }
    return {
      removed: idx !== -1,
      queue: this.state.queue.map((t) => ({ ...t })),
    };
  }

  public moveTrack(trackId: unknown, toIndex: unknown) {
    if (!moveQueuedTrack(this.state.queue, trackId, toIndex)) return null;
    return { queue: this.state.queue.map((t) => ({ ...t })) };
  }

  public playTrackFromQueue(socketId: string, trackId: string) {
    const idx = this.state.queue.findIndex((t) => t.id === trackId);
    if (idx === -1) return null;
    const [selected] = this.state.queue.splice(idx, 1);
    const actor = this.state.participants.get(socketId)?.nickname ?? 'Bạn nghe nhạc';
    const now = this.nowFn();

    if (this.state.activeTabStreamerSocketId) {
      const prev = this.state.participants.get(this.state.activeTabStreamerSocketId);
      if (prev) prev.isSharingTabAudio = false;
      this.state.activeTabStreamerSocketId = null;
    }

    this.state.playback = {
      currentTrack: selected,
      isPlaying: true,
      positionSec: 0,
      updatedAtServerMs: trackStartsAtMs(selected, now, this.state.playback.currentTrack),
      playbackRate: 1,
      controllerName: actor,
      lastAction: `${actor} đã chọn phát "${selected.title}"`,
    };

    return {
      playback: this.clonePlayback(),
      queue: this.state.queue.map((t) => ({ ...t })),
    };
  }

  public play(socketId: string, requestedPositionSec?: number) {
    const actor = this.state.participants.get(socketId)?.nickname ?? 'Bạn nghe nhạc';
    const now = this.nowFn();
    let queueChanged = false;

    if (!this.state.playback.currentTrack && this.state.queue.length > 0) {
      const next = this.state.queue.shift()!;
      queueChanged = true;
      this.state.playback = {
        currentTrack: next,
        isPlaying: true,
        positionSec: 0,
        updatedAtServerMs: trackStartsAtMs(next, now, this.state.playback.currentTrack),
        playbackRate: 1,
        controllerName: actor,
        lastAction: `${actor} bắt đầu phát "${next.title}"`,
      };
    } else if (this.state.playback.currentTrack) {
      const pos =
        typeof requestedPositionSec === 'number' && Number.isFinite(requestedPositionSec)
          ? Math.max(0, requestedPositionSec)
          : computeLivePositionSec(this.state.playback, now);
      this.state.playback = {
        ...this.state.playback,
        isPlaying: true,
        positionSec: pos,
        updatedAtServerMs: now,
        controllerName: actor,
        lastAction: `${actor} đã tiếp tục phát`,
      };
    }

    return {
      playback: this.clonePlayback(),
      queue: this.state.queue.map((t) => ({ ...t })),
      queueChanged,
    };
  }

  public pause(socketId: string, requestedPositionSec?: number) {
    const actor = this.state.participants.get(socketId)?.nickname ?? 'Bạn nghe nhạc';
    const now = this.nowFn();

    if (this.state.playback.currentTrack) {
      const pos =
        typeof requestedPositionSec === 'number' && Number.isFinite(requestedPositionSec)
          ? Math.max(0, requestedPositionSec)
          : computeLivePositionSec(this.state.playback, now);
      this.state.playback = {
        ...this.state.playback,
        isPlaying: false,
        positionSec: pos,
        updatedAtServerMs: now,
        controllerName: actor,
        lastAction: `${actor} đã tạm dừng tại ${formatMmSs(pos)}`,
      };
    }

    return {
      playback: this.clonePlayback(),
    };
  }

  public seek(socketId: string, positionSec: number) {
    const actor = this.state.participants.get(socketId)?.nickname ?? 'Bạn nghe nhạc';
    const now = this.nowFn();
    const safePos = Number.isFinite(positionSec) ? Math.max(0, positionSec) : 0;

    if (this.state.playback.currentTrack) {
      this.state.playback = {
        ...this.state.playback,
        positionSec: safePos,
        updatedAtServerMs: now,
        controllerName: actor,
        lastAction: `${actor} vừa tua đến ${formatMmSs(safePos)}`,
      };
    }

    return {
      playback: this.clonePlayback(),
    };
  }

  public skipNext(socketId: string) {
    const actor = this.state.participants.get(socketId)?.nickname ?? 'Bạn nghe nhạc';
    this.advanceToNext(actor, `${actor} đã chuyển sang bài tiếp theo`);
    return {
      playback: this.clonePlayback(),
      queue: this.state.queue.map((t) => ({ ...t })),
    };
  }

  public setRepeatOne(repeatOne: unknown): boolean {
    this.state.repeatOne = repeatOne === true;
    return this.state.repeatOne;
  }

  public handleTrackEnded(trackId: string) {
    if (
      !trackId ||
      !this.state.playback.currentTrack ||
      this.state.playback.currentTrack.id !== trackId
    ) {
      return {
        advanced: false,
        playback: this.clonePlayback(),
        queue: this.state.queue.map((t) => ({ ...t })),
      };
    }

    const now = this.nowFn();
    const again = this.state.repeatOne
      ? repeatCurrentTrack(this.state.playback, computeLivePositionSec(this.state.playback, now), now, createUuid())
      : null;
    if (again) this.state.playback = again;
    else this.advanceToNext('Hệ thống', 'Tự động chuyển bài tiếp theo');
    return {
      advanced: true,
      playback: this.clonePlayback(),
      queue: this.state.queue.map((t) => ({ ...t })),
    };
  }

  public shareFile(socketId: string, payload: unknown) {
    const room = this.state;
    const participant = room?.participants.get(socketId);
    if (!room || !participant) return null;
    const share = makeTeamShare(payload, participant, createUuid(), this.nowFn());
    if (!share) return null;
    const { file, text } = share;
    room.sharedFiles.push(file);
    if (room.sharedFiles.length > MAX_ROOM_SHARED_FILES) room.sharedFiles.shift();
    const message = this.appendMessage({
      senderId: participant.userId, senderName: participant.nickname, kind: 'user',
      text: text.slice(0, MAX_CHAT_TEXT_LENGTH), attachment: file,
    });
    return { roomId: room.roomId, file: { ...file }, message, sharedFiles: room.sharedFiles.map(item => ({ ...item })) };
  }

  public addChatMessage(socketId: string, rawText: string): ChatMessage | null {
    if (typeof rawText !== 'string') return null;
    const trimmed = rawText.trim().slice(0, MAX_CHAT_TEXT_LENGTH);
    if (!trimmed) return null;
    const p = this.state.participants.get(socketId);
    return this.appendMessage({
      senderId: p?.userId ?? socketId,
      senderName: p?.nickname ?? 'Bạn nghe nhạc',
      text: trimmed,
      kind: 'user',
    });
  }

  public createReaction(socketId: string, rawEmoji: string): ReactionEvent | null {
    if (typeof rawEmoji !== 'string') return null;
    const emoji = rawEmoji.trim().slice(0, 16);
    if (!emoji) return null;
    const p = this.state.participants.get(socketId);
    return {
      id: createUuid(),
      roomId: this.state.roomId,
      senderId: p?.userId ?? socketId,
      senderName: p?.nickname ?? 'Bạn nghe nhạc',
      emoji,
      createdAt: this.nowFn(),
    };
  }

  public joinVoice(socketId: string, initialState?: { isMuted?: boolean; isDeafened?: boolean }) {
    const p = this.state.participants.get(socketId);
    if (!p) return null;

    const existingPeers: VoicePeerSummary[] = [];
    for (const peer of this.state.participants.values()) {
      if (peer.socketId !== socketId && peer.inVoice) {
        existingPeers.push({
          socketId: peer.socketId,
          userId: peer.userId,
          nickname: peer.nickname,
          isMuted: peer.isMuted,
          isDeafened: peer.isDeafened,
        });
      }
    }

    p.inVoice = true;
    p.isMuted = Boolean(initialState?.isMuted);
    p.isDeafened = Boolean(initialState?.isDeafened);

    return {
      participant: { ...p },
      existingPeers,
      participants: this.getParticipantsList(),
    };
  }

  public leaveVoice(socketId: string) {
    const p = this.state.participants.get(socketId);
    if (!p) return null;
    const wasInVoice = p.inVoice;
    p.inVoice = false;
    p.isMuted = false;
    p.isDeafened = false;
    return {
      participant: { ...p },
      wasInVoice,
      participants: this.getParticipantsList(),
    };
  }

  public updateVoiceState(socketId: string, state: { isMuted: boolean; isDeafened: boolean }) {
    const p = this.state.participants.get(socketId);
    if (!p) return null;
    p.isMuted = Boolean(state.isMuted);
    p.isDeafened = Boolean(state.isDeafened);
    return {
      participant: { ...p },
      participants: this.getParticipantsList(),
    };
  }

  public startTabAudio(socketId: string, rawTitle?: string) {
    const p = this.state.participants.get(socketId);
    if (!p) return null;

    let previousStreamerSocketId: string | null = null;
    if (
      this.state.activeTabStreamerSocketId &&
      this.state.activeTabStreamerSocketId !== socketId
    ) {
      previousStreamerSocketId = this.state.activeTabStreamerSocketId;
      const prev = this.state.participants.get(previousStreamerSocketId);
      if (prev) prev.isSharingTabAudio = false;
    }

    p.isSharingTabAudio = true;
    this.state.activeTabStreamerSocketId = socketId;

    const title =
      typeof rawTitle === 'string' && rawTitle.trim()
        ? rawTitle.trim().slice(0, 120)
        : `Âm thanh Tab trực tiếp từ ${p.nickname}`;

    const now = this.nowFn();
    this.state.playback = {
      currentTrack: {
        id: `tab-${socketId}-${now}`,
        url: `tab-stream://${socketId}`,
        title,
        artist: p.nickname,
        sourceType: 'tab-stream',
        addedBy: p.nickname,
        addedAt: now,
      },
      isPlaying: true,
      positionSec: 0,
      updatedAtServerMs: now,
      playbackRate: 1,
      controllerName: p.nickname,
      lastAction: `${p.nickname} đang phát trực tiếp âm thanh Tab`,
    };

    const peerSocketIds: string[] = [];
    for (const peer of this.state.participants.values()) {
      if (peer.socketId !== socketId) {
        peerSocketIds.push(peer.socketId);
      }
    }

    return {
      streamer: { ...p },
      title,
      peerSocketIds,
      previousStreamerSocketId,
      participants: this.getParticipantsList(),
      playback: this.clonePlayback(),
    };
  }

  public stopTabAudio(socketId: string) {
    const p = this.state.participants.get(socketId);
    if (!p) return null;
    const wasStreaming = p.isSharingTabAudio || this.state.activeTabStreamerSocketId === socketId;
    p.isSharingTabAudio = false;

    if (this.state.activeTabStreamerSocketId === socketId) {
      this.state.activeTabStreamerSocketId = null;
      if (this.state.playback.currentTrack?.sourceType === 'tab-stream') {
        this.advanceToNext(p.nickname, 'Đã dừng chia sẻ âm thanh Tab');
      }
    }

    return {
      wasStreaming,
      participants: this.getParticipantsList(),
      playback: this.clonePlayback(),
      queue: this.state.queue.map((t) => ({ ...t })),
    };
  }

  public startMeeting(
    socketId: string,
    payload?: MeetingStartPayload
  ):
    | {
        ok: true;
        meetingNotes: RoomMeetingNotesState;
        systemMessage?: ChatMessage;
      }
    | { ok: false; error: string } {
    const caller = this.state.participants.get(socketId);
    if (!caller) return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };

    const res = applyMeetingStart(
      this.state.meetingNotes,
      { userId: caller.userId, nickname: caller.nickname },
      payload,
      this.nowFn()
    );
    this.state.meetingNotes = res.meetingNotes;

    let systemMessage: ChatMessage | undefined;
    if (res.transitioned) {
      systemMessage = this.appendMessage({
        senderId: 'system',
        senderName: 'Hệ thống',
        text: `🔴 ${caller.nickname} đã bắt đầu ghi biên bản cuộc họp.`,
        kind: 'system',
      });
    }

    return {
      ok: true,
      meetingNotes: cloneRoomMeetingNotes(this.state.meetingNotes, this.state.name),
      ...(systemMessage ? { systemMessage } : {}),
    };
  }

  public stopMeeting(
    socketId: string,
    payload?: MeetingStopPayload
  ):
    | {
        ok: true;
        meetingNotes: RoomMeetingNotesState;
        systemMessage?: ChatMessage;
      }
    | { ok: false; error: string } {
    const caller = this.state.participants.get(socketId);
    if (!caller) return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };

    const res = applyMeetingStop(
      this.state.meetingNotes,
      { userId: caller.userId, nickname: caller.nickname },
      this.getParticipantsList(),
      payload,
      this.nowFn()
    );
    this.state.meetingNotes = res.meetingNotes;

    let systemMessage: ChatMessage | undefined;
    if (res.transitioned) {
      systemMessage = this.appendMessage({
        senderId: 'system',
        senderName: 'Hệ thống',
        text: `📋 ${caller.nickname} đã dừng ghi và lập biên bản cuộc họp.`,
        kind: 'system',
      });
    }

    return {
      ok: true,
      meetingNotes: cloneRoomMeetingNotes(this.state.meetingNotes, this.state.name),
      ...(systemMessage ? { systemMessage } : {}),
    };
  }

  public addMeetingEntry(
    socketId: string,
    payload: unknown
  ):
    | {
        ok: true;
        meetingNotes: RoomMeetingNotesState;
        entry: MeetingTranscriptEntry;
        deduplicated: boolean;
      }
    | { ok: false; error: string } {
    const caller = this.state.participants.get(socketId);
    if (!caller) return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };

    const res = applyMeetingEntryAdd(
      this.state.meetingNotes,
      { userId: caller.userId, nickname: caller.nickname },
      payload,
      this.nowFn(),
      this.getParticipantsList()
    );
    if (!res.ok) return res;

    this.state.meetingNotes = res.meetingNotes;
    return {
      ok: true,
      meetingNotes: cloneRoomMeetingNotes(this.state.meetingNotes, this.state.name),
      entry: { ...res.entry },
      deduplicated: res.deduplicated,
    };
  }

  public generateMeetingMinutes(
    socketId: string
  ):
    | { ok: true; meetingNotes: RoomMeetingNotesState }
    | { ok: false; error: string } {
    const caller = this.state.participants.get(socketId);
    if (!caller) return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };

    const res = applyMeetingGenerate(
      this.state.meetingNotes,
      { nickname: caller.nickname },
      this.getParticipantsList(),
      this.nowFn()
    );
    if (!res.ok) return res;

    this.state.meetingNotes = res.meetingNotes;
    return {
      ok: true,
      meetingNotes: cloneRoomMeetingNotes(this.state.meetingNotes, this.state.name),
    };
  }

  public updateMeetingMinutes(
    socketId: string,
    patch: unknown
  ):
    | { ok: true; meetingNotes: RoomMeetingNotesState }
    | { ok: false; error: string } {
    const caller = this.state.participants.get(socketId);
    if (!caller) return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };

    const res = applyMeetingMinutesUpdate(
      this.state.meetingNotes,
      { nickname: caller.nickname },
      patch,
      this.nowFn()
    );
    if (!res.ok) return res;

    this.state.meetingNotes = res.meetingNotes;
    return {
      ok: true,
      meetingNotes: cloneRoomMeetingNotes(this.state.meetingNotes, this.state.name),
    };
  }

  public clearMeetingNotes(
    socketId: string
  ):
    | { ok: true; meetingNotes: RoomMeetingNotesState }
    | { ok: false; error: string } {
    const caller = this.state.participants.get(socketId);
    if (!caller) return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };

    const res = applyMeetingClear(
      this.state.meetingNotes,
      { nickname: caller.nickname },
      this.state.name
    );
    this.state.meetingNotes = res.meetingNotes;
    return {
      ok: true,
      meetingNotes: cloneRoomMeetingNotes(this.state.meetingNotes, this.state.name),
    };
  }

  private resolveWhiteboardCaller(
    socketId: string
  ): { caller: WhiteboardCaller; participant: Participant } | null {
    const participant = this.state.participants.get(socketId);
    if (!participant) return null;
    const role: ParticipantRole =
      participant.role === 'host' || participant.role === 'dj' ? participant.role : 'member';
    return {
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
    payload: unknown
  ):
    | ReturnType<typeof whiteboardUpsertResult>
    | { ok: false; error: string } {
    const ctx = this.resolveWhiteboardCaller(socketId);
    if (!ctx) return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };
    const now = this.nowFn();
    const res = applyWhiteboardElementUpsert(this.state.whiteboard, ctx.caller, payload, now);
    if (!res.ok) return res;
    this.state.whiteboard = res.whiteboard;
    return whiteboardUpsertResult(payload, res);
  }

  public deleteWhiteboardElement(
    socketId: string,
    payload: unknown
  ):
    | { ok: true; whiteboard: RoomWhiteboardState; removedElementId: string }
    | { ok: false; error: string } {
    const ctx = this.resolveWhiteboardCaller(socketId);
    if (!ctx) return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };
    const now = this.nowFn();
    const res = applyWhiteboardElementDelete(this.state.whiteboard, ctx.caller, payload, now);
    if (!res.ok) return res;
    this.state.whiteboard = res.whiteboard;
    return {
      ok: true,
      whiteboard: cloneRoomWhiteboard(this.state.whiteboard, now),
      removedElementId: res.removedElementId,
    };
  }

  public voteWhiteboardSticky(
    socketId: string,
    payload: unknown
  ):
    | { ok: true; whiteboard: RoomWhiteboardState; element: WhiteboardStickyElement }
    | { ok: false; error: string } {
    const ctx = this.resolveWhiteboardCaller(socketId);
    if (!ctx) return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };
    const now = this.nowFn();
    const res = applyWhiteboardStickyVote(this.state.whiteboard, ctx.caller, payload, now);
    if (!res.ok) return res;
    this.state.whiteboard = res.whiteboard;
    return {
      ok: true,
      whiteboard: cloneRoomWhiteboard(this.state.whiteboard, now),
      element: res.element,
    };
  }

  public resolveWhiteboardSticky(
    socketId: string,
    payload: unknown
  ):
    | { ok: true; whiteboard: RoomWhiteboardState; element: WhiteboardStickyElement }
    | { ok: false; error: string } {
    const ctx = this.resolveWhiteboardCaller(socketId);
    if (!ctx) return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };
    const now = this.nowFn();
    const res = applyWhiteboardStickyResolve(this.state.whiteboard, ctx.caller, payload, now);
    if (!res.ok) return res;
    this.state.whiteboard = res.whiteboard;
    return {
      ok: true,
      whiteboard: cloneRoomWhiteboard(this.state.whiteboard, now),
      element: res.element,
    };
  }

  public undoWhiteboard(
    socketId: string,
    payload?: unknown
  ):
    | { ok: true; whiteboard: RoomWhiteboardState; removedElementId: string }
    | { ok: false; error: string } {
    const ctx = this.resolveWhiteboardCaller(socketId);
    if (!ctx) return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };
    const now = this.nowFn();
    const res = applyWhiteboardUndo(this.state.whiteboard, ctx.caller, payload, now);
    if (!res.ok) return res;
    this.state.whiteboard = res.whiteboard;
    return {
      ok: true,
      whiteboard: cloneRoomWhiteboard(this.state.whiteboard, now),
      removedElementId: res.removedElementId,
    };
  }

  public addWhiteboardPage(
    socketId: string,
    payload?: unknown
  ):
    | { ok: true; whiteboard: RoomWhiteboardState; page: WhiteboardPage }
    | { ok: false; error: string } {
    const ctx = this.resolveWhiteboardCaller(socketId);
    if (!ctx) return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };
    const now = this.nowFn();
    const res = applyWhiteboardPageAdd(this.state.whiteboard, ctx.caller, payload, now);
    if (!res.ok) return res;
    this.state.whiteboard = res.whiteboard;
    return {
      ok: true,
      whiteboard: cloneRoomWhiteboard(this.state.whiteboard, now),
      page: res.page,
    };
  }

  public selectWhiteboardPage(
    socketId: string,
    payload: unknown
  ):
    | { ok: true; whiteboard: RoomWhiteboardState }
    | { ok: false; error: string } {
    const ctx = this.resolveWhiteboardCaller(socketId);
    if (!ctx) return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };
    const now = this.nowFn();
    const res = applyWhiteboardPageSelect(this.state.whiteboard, ctx.caller, payload, now);
    if (!res.ok) return res;
    this.state.whiteboard = res.whiteboard;
    return {
      ok: true,
      whiteboard: cloneRoomWhiteboard(this.state.whiteboard, now),
    };
  }

  public deleteWhiteboardPage(
    socketId: string,
    payload: unknown
  ):
    | { ok: true; whiteboard: RoomWhiteboardState }
    | { ok: false; error: string } {
    const ctx = this.resolveWhiteboardCaller(socketId);
    if (!ctx) return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };
    const now = this.nowFn();
    const res = applyWhiteboardPageDelete(this.state.whiteboard, ctx.caller, payload, now);
    if (!res.ok) return res;
    this.state.whiteboard = res.whiteboard;
    return {
      ok: true,
      whiteboard: cloneRoomWhiteboard(this.state.whiteboard, now),
    };
  }

  public clearWhiteboardPage(
    socketId: string,
    payload?: unknown
  ):
    | { ok: true; whiteboard: RoomWhiteboardState }
    | { ok: false; error: string } {
    const ctx = this.resolveWhiteboardCaller(socketId);
    if (!ctx) return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };
    const now = this.nowFn();
    const res = applyWhiteboardClearPage(this.state.whiteboard, ctx.caller, payload, now);
    if (!res.ok) return res;
    this.state.whiteboard = res.whiteboard;
    return {
      ok: true,
      whiteboard: cloneRoomWhiteboard(this.state.whiteboard, now),
    };
  }

  public setWhiteboardConfig(
    socketId: string,
    payload: unknown
  ):
    | { ok: true; whiteboard: RoomWhiteboardState; systemMessage?: ChatMessage }
    | { ok: false; error: string } {
    const ctx = this.resolveWhiteboardCaller(socketId);
    if (!ctx) return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };
    const now = this.nowFn();
    const res = applyWhiteboardSetConfig(this.state.whiteboard, ctx.caller, payload, now);
    if (!res.ok) return res;
    this.state.whiteboard = res.whiteboard;

    let systemMessage: ChatMessage | undefined;
    if (res.shareTransition === 'started' || res.shareTransition === 'stopped') {
      systemMessage = this.appendMessage({
        senderId: 'system',
        senderName: 'Hệ thống',
        text: formatWhiteboardShareSystemMessage(
          res.shareTransition,
          ctx.participant.nickname,
          this.state.whiteboard.locked
        ),
        kind: 'system',
      });
    }

    return {
      ok: true,
      whiteboard: cloneRoomWhiteboard(this.state.whiteboard, now),
      ...(systemMessage ? { systemMessage } : {}),
    };
  }

  public buildWhiteboardCursor(
    socketId: string,
    payload: unknown
  ): { cursor: WhiteboardCursorBroadcastPayload } | null {
    const ctx = this.resolveWhiteboardCaller(socketId);
    if (!ctx) return null;
    const cursor = sanitizeWhiteboardCursor(
      {
        socketId: ctx.participant.socketId,
        userId: ctx.participant.userId,
        nickname: ctx.participant.nickname,
      },
      payload,
      this.nowFn()
    );
    if (!cursor) return null;
    return { cursor };
  }

  private advanceToNext(controllerName: string, actionLabel: string): void {
    const now = this.nowFn();
    if (this.state.queue.length > 0) {
      const next = this.state.queue.shift()!;
      this.state.playback = {
        currentTrack: next,
        isPlaying: true,
        positionSec: 0,
        updatedAtServerMs: trackStartsAtMs(next, now, this.state.playback.currentTrack),
        playbackRate: 1,
        controllerName,
        lastAction: `${actionLabel}: "${next.title}"`,
      };
    } else {
      this.state.playback = {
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

  private appendMessage(input: {
    senderId: string;
    senderName: string;
    text: string;
    attachment?: SharedFileAttachment;
    kind: 'user' | 'system';
  }): ChatMessage {
    const msg: ChatMessage = {
      id: createUuid(),
      roomId: this.state.roomId,
      senderId: input.senderId,
      senderName: input.senderName,
      text: input.text,
      createdAt: this.nowFn(),
      kind: input.kind,
      ...(input.attachment && { attachment: input.attachment }),
    };
    this.state.messages.push(msg);
    if (this.state.messages.length > MAX_CHAT_HISTORY) {
      this.state.messages.splice(0, this.state.messages.length - MAX_CHAT_HISTORY);
    }
    return cloneChatMessage(msg);
  }

  private getParticipantsList(): Participant[] {
    return Array.from(this.state.participants.values()).map((p) => ({ ...p }));
  }

  private clonePlayback(): PlaybackState {
    return {
      ...this.state.playback,
      anchorPositionSec: this.state.playback.positionSec,
      anchorTimestampMs: this.state.playback.updatedAtServerMs,
      currentTrack: this.state.playback.currentTrack
        ? { ...this.state.playback.currentTrack }
        : null,
    };
  }
}

// ============================================================================
// P2PSocketAdapter — Full TypedClientSocket Implementation
// ============================================================================

export interface P2PSocketAdapterOptions {
  autoAdvanceGraceMs?: number;
  /** How long the signaling server or the host may take to answer. */
  connectTimeoutMs?: number;
  /** How long a new host keeps the seats of people who have not come back yet. */
  rejoinGraceMs?: number;
  driver?: PeerTransportDriver;
  socketId?: string;
  autoConnect?: boolean;
  nowFn?: () => number;
  fetchFn?: typeof fetch;
}

export interface P2PVirtualSocket extends TypedClientSocket {
  getRole: () => 'idle' | 'host' | 'guest';
  getFileShareController: () => P2PFileShareController;
}

type AnyListener = (...args: unknown[]) => void;

/** After these requests the guests need no new copy of the room. */
const SNAPSHOT_FREE_EVENTS: ReadonlySet<string> = new Set(['sync:ping', 'video:signal', 'room:set-avatar']);
const changesSnapshot = (event: string) => !event.startsWith('whiteboard:') && !SNAPSHOT_FREE_EVENTS.has(event);

const HOST_LOST_ERROR = 'Kết nối tới chủ phòng vừa bị ngắt. Vui lòng thử lại.';
/** Losing the host is usually over in under a second; only a longer wait is worth telling. */
const RECONNECT_NOTICE_MS = 1500;
const MAX_REJOIN_DELAY_MS = 5000;

export function createP2PSocketAdapter(
  options: P2PSocketAdapterOptions = {}
): P2PVirtualSocket {
  const driver = options.driver ?? createPeerJsDriver();
  const nowFn = options.nowFn ?? (() => Date.now());
  const socketId = options.socketId ?? `p2p-${randomId(8)}`;
  const connectTimeoutMs = options.connectTimeoutMs ?? 10_000;

  const listeners = new Map<string, Set<AnyListener>>();
  let isConnected = false;
  let role: 'idle' | 'host' | 'guest' = 'idle';
  let activeRoomId: string | null = null;
  let activeUserId = '';
  let activeNickname = 'Bạn nghe nhạc';

  let peerNode: PeerNode | null = null;
  let hostCoordinator: P2PRoomCoordinator | null = null;
  const guestConnectionsBySocketId = new Map<string, PeerDataConnection>();
  const socketIdByGuestConn = new Map<PeerDataConnection, string>();

  let hostConnection: PeerDataConnection | null = null;
  let currentHostSocketId: string | null = null;
  let lastKnownSnapshot: RoomSnapshot | null = null;
  let failoverInProgress = false;
  let IntentionalRoomClose = false;
  // Every join and leave starts a new session: work left over from an older one must not touch it.
  let session = 0;
  let joinedSession = -1;
  let absenceTimer: ReturnType<typeof setTimeout> | undefined;

  // Pictures stay out of the snapshot, which is sent again on every change. Everybody keeps a copy,
  // so whoever takes the room over can still give them to newcomers.
  const avatars = new Map<string, string>();

  const pendingAcks = new Map<
    string,
    { event: string; settle: (res: unknown) => void; resend?: unknown[] }
  >();
  const pendingRpcDuringFailover: Array<{
    reqId: string;
    event: keyof ClientToServerEvents;
    args: unknown[];
  }> = [];

  /** The host is gone: nobody will answer what was already sent to it. Chat goes to the next host. */
  const failSentRequests = () => {
    const queued = new Set(pendingRpcDuringFailover.map((item) => item.reqId));
    for (const [reqId, { event, settle, resend }] of Array.from(pendingAcks)) {
      if (queued.has(reqId)) continue;
      if (resend) {
        pendingRpcDuringFailover.push({ reqId, event: 'chat:send', args: resend });
        continue;
      }
      pendingAcks.delete(reqId);
      if (event !== 'sync:ping') settle({ ok: false, error: HOST_LOST_ERROR });
    }
  };

  const startSession = (): number => {
    failoverInProgress = false;
    pendingRpcDuringFailover.length = 0;
    pendingAcks.clear();
    avatars.clear();
    return ++session;
  };

  const acquirePeer = async (peerId: string, forSession: number): Promise<PeerNode> => {
    const pending = driver.acquirePeer(peerId);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const node = await Promise.race([
        pending,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('Máy chủ kết nối không phản hồi. Vui lòng kiểm tra mạng rồi thử lại.')),
            connectTimeoutMs
          );
        }),
      ]);
      if (forSession === session) return node;
    } catch (err) {
      void pending.then((late) => late.destroy(), () => {});
      throw err;
    } finally {
      clearTimeout(timer);
    }
    void pending.then((unwanted) => unwanted.destroy(), () => {});
    throw new Error('Đã rời phòng.');
  };

  const emitLocalEvent = (event: string, ...args: unknown[]) => {
    const set = listeners.get(event);
    if (!set || set.size === 0) return;
    for (const fn of Array.from(set)) {
      try {
        fn(...args);
      } catch (err) {
        console.error(`[P2PSocket] Listener error on "${event}":`, err);
      }
    }
  };

  const mapTrackForLocalClient = <T extends RoomSnapshot['queue'][number] | null | undefined>(
    track: T
  ): T => {
    if (!track) return track;
    const resolvedUrl = fileShare.resolveAudioUrl(track.url);
    if (resolvedUrl === track.url) return { ...track };
    return { ...track, url: resolvedUrl };
  };

  const mapPlaybackForLocalClient = (playback: PlaybackState): PlaybackState => ({
    ...playback,
    currentTrack: mapTrackForLocalClient(playback.currentTrack),
  });

  const mapSnapshotForLocalClient = (snapshot: RoomSnapshot): RoomSnapshot => ({
    ...cloneRoomSnapshot(snapshot),
    queue: snapshot.queue.map((t) => mapTrackForLocalClient(t)),
    playback: mapPlaybackForLocalClient(snapshot.playback),
  });

  const fileShare = new P2PFileShareController({
    getSocketId: () => socketId,
    getActiveRoomId: () => activeRoomId,
    sendProtocolMessage: (msg: P2PFileProtocolMessage, targetSocketId?: string) => {
      if (role === 'host') {
        if (targetSocketId) {
          if (targetSocketId === socketId) {
            fileShare.handleProtocolMessage(msg);
          } else {
            guestConnectionsBySocketId.get(targetSocketId)?.send(msg);
          }
          return;
        }
        for (const conn of guestConnectionsBySocketId.values()) {
          conn.send(msg);
        }
        return;
      }

      if (role === 'guest' && hostConnection) {
        hostConnection.send(msg);
      }
    },
    onFileReady: (stored: StoredP2PAudioFile) => {
      if (!lastKnownSnapshot) return;
      const touchesCurrent =
        lastKnownSnapshot.playback.currentTrack?.url === stored.canonicalUrl;
      const touchesQueue = lastKnownSnapshot.queue.some((t) => t.url === stored.canonicalUrl);
      if (touchesQueue) {
        emitLocalEvent(
          'queue:updated',
          lastKnownSnapshot.queue.map((t) => mapTrackForLocalClient(t))
        );
      }
      if (touchesCurrent) {
        emitLocalEvent('playback:updated', mapPlaybackForLocalClient(lastKnownSnapshot.playback));
      }
      if (touchesCurrent || touchesQueue) {
        emitLocalEvent('room:state', mapSnapshotForLocalClient(lastKnownSnapshot));
      }
    },
  });

  const deliverServerEventLocally = (event: keyof ServerToClientEvents, payload: unknown) => {
    if (event === 'room:avatars') applyAvatars(avatars, payload);
    if (event === 'room:state' && payload && typeof payload === 'object') {
      const snapshot = payload as RoomSnapshot;
      if (snapshot.videoState) emitLocalEvent('video:state-updated', snapshot.videoState);
      emitLocalEvent(event, mapSnapshotForLocalClient(snapshot));
      return;
    }
    if (event === 'playback:updated' && payload && typeof payload === 'object') {
      emitLocalEvent(event, mapPlaybackForLocalClient(payload as PlaybackState));
      return;
    }
    if (event === 'queue:updated' && Array.isArray(payload)) {
      emitLocalEvent(
        event,
        (payload as RoomSnapshot['queue']).map((t) => mapTrackForLocalClient(t))
      );
      return;
    }
    emitLocalEvent(event, payload);
  };

  let autoAdvanceTimer: ReturnType<typeof setTimeout> | undefined;

  const clearAutoAdvance = () => {
    clearTimeout(autoAdvanceTimer);
    autoAdvanceTimer = undefined;
  };

  const scheduleAutoAdvance = (playback: PlaybackState) => {
    clearAutoAdvance();
    const coordinator = hostCoordinator;
    const track = playback.currentTrack;
    const duration = track?.durationSec;
    if (role !== 'host' || !coordinator || !playback.isPlaying ||
        !track || track.sourceType === 'tab-stream' || !duration ||
        !Number.isFinite(duration) || duration < 0) return;

    const untilStart = Math.max(0, playback.updatedAtServerMs - nowFn()) / 1000;
    const remaining = Math.max(0, duration - computeLivePositionSec(playback, nowFn())) + untilStart;
    const rate = Math.max(0.25, playback.playbackRate || 1);
    const delay = Math.max(50, Math.round(remaining * 1000 / rate + (options.autoAdvanceGraceMs ?? 1500)));
    const timer = setTimeout(() => {
      if (autoAdvanceTimer !== timer || role !== 'host' || hostCoordinator !== coordinator) return;
      autoAdvanceTimer = undefined;
      const current = coordinator.getSnapshot().playback;
      if (!current.isPlaying || current.currentTrack?.id !== track.id) return;
      if (delay > 2_147_483_647) {
        scheduleAutoAdvance(current);
        return;
      }
      const result = coordinator.handleTrackEnded(track.id);
      broadcastFromHost('playback:updated', result.playback);
      broadcastFromHost('queue:updated', result.queue);
    }, Math.min(delay, 2_147_483_647));
    autoAdvanceTimer = timer;
    if (typeof timer !== 'number') timer.unref?.();
  };

  // Host broadcast helpers
  const broadcastFromHost = (
    event: keyof ServerToClientEvents,
    payload: unknown,
    options?: { excludeSocketId?: string; includeHost?: boolean; ephemeral?: boolean }
  ) => {
    if (!hostCoordinator) return;
    const includeHost = options?.includeHost ?? options?.excludeSocketId !== socketId;

    if (options?.ephemeral) {
      if (includeHost) {
        deliverServerEventLocally(event, payload);
      }
      const ephemeralMsg: P2PWireMessage = {
        kind: 'server:event',
        event,
        payload,
      };
      for (const [guestSockId, conn] of guestConnectionsBySocketId.entries()) {
        if (options.excludeSocketId && guestSockId === options.excludeSocketId) {
          continue;
        }
        conn.send(ephemeralMsg);
      }
      return;
    }

    const snap = hostCoordinator.getSnapshot();
    lastKnownSnapshot = cloneRoomSnapshot(snap);
    if (event === 'playback:updated') scheduleAutoAdvance(snap.playback);

    if (includeHost) {
      deliverServerEventLocally(event, payload);
    }

    const wireMsg: P2PWireMessage = {
      kind: 'server:event',
      event,
      payload,
      ...(event === 'whiteboard:updated' ? {} : { replicaSnapshot: snap }),
    };

    for (const [guestSockId, conn] of guestConnectionsBySocketId.entries()) {
      if (options?.excludeSocketId && guestSockId === options.excludeSocketId) {
        conn.send({
          kind: 'replica:sync',
          snapshot: snap,
          hostSocketId: socketId,
        } satisfies P2PWireMessage);
        continue;
      }
      conn.send(wireMsg);
    }
  };

  const sendTargetedFromHost = (
    targetSocketId: string,
    event: keyof ServerToClientEvents,
    payload: unknown
  ) => {
    const snap = event === 'video:signal' ? undefined : hostCoordinator?.getSnapshot();
    if (snap) {
      lastKnownSnapshot = cloneRoomSnapshot(snap);
    }
    if (targetSocketId === socketId) {
      deliverServerEventLocally(event, payload);
      return;
    }
    const targetConn = guestConnectionsBySocketId.get(targetSocketId);
    if (targetConn) {
      targetConn.send({
        kind: 'server:event',
        event,
        payload,
        replicaSnapshot: snap,
      } satisfies P2PWireMessage);
    }
  };

  const sendAvatarsFromHost = (targetSocketId: string) => {
    const conn = guestConnectionsBySocketId.get(targetSocketId);
    for (const [ownerSocketId, avatar] of avatars) {
      if (!hostCoordinator?.hasParticipant(ownerSocketId)) avatars.delete(ownerSocketId);
      else if (ownerSocketId !== targetSocketId) {
        conn?.send({
          kind: 'server:event',
          event: 'room:avatars',
          payload: { [ownerSocketId]: avatar },
        } satisfies P2PWireMessage);
      }
    }
  };

  const syncReplicaToAllGuests = () => {
    if (!hostCoordinator) return;
    const snap = hostCoordinator.getSnapshot();
    lastKnownSnapshot = cloneRoomSnapshot(snap);
    const syncMsg: P2PWireMessage = {
      kind: 'replica:sync',
      snapshot: snap,
      hostSocketId: socketId,
    };
    for (const conn of guestConnectionsBySocketId.values()) {
      conn.send(syncMsg);
    }
  };

  // Process any ClientToServer event on the authoritative Host Coordinator
  const executeCoordinatorAction = async (
    senderSocketId: string,
    event: keyof ClientToServerEvents,
    args: unknown[]
  ): Promise<unknown> => {
    if (!hostCoordinator) {
      return { ok: false, error: 'Phòng chưa sẵn sàng.' };
    }

    switch (event) {
      case 'room:join': {
        const payload = (args[0] ?? {}) as RoomJoinPayload;
        const joined = hostCoordinator.joinParticipant({
          socketId: senderSocketId,
          userId: payload.userId,
          nickname: payload.nickname,
        });

        // Push any cached P2P audio files to the newly joined Guest BEFORE room:state arrives
        if (senderSocketId !== socketId) {
          fileShare.sendAllCachedFilesToPeer(senderSocketId);
        }

        sendTargetedFromHost(senderSocketId, 'room:state', joined.room);
        sendAvatarsFromHost(senderSocketId);
        broadcastFromHost('room:participants', joined.room.participants, {
          excludeSocketId: senderSocketId,
        });
        broadcastFromHost('chat:message', joined.systemMessage, {
          excludeSocketId: senderSocketId,
        });

        if (
          joined.activeTabStreamerSocketId &&
          joined.activeTabStreamerSocketId !== senderSocketId
        ) {
          sendTargetedFromHost(joined.activeTabStreamerSocketId, 'tab-audio:peer-joined', {
            listenerSocketId: senderSocketId,
            listenerNickname: joined.participant.nickname,
          });
        }

        return {
          ok: true,
          room: joined.room,
          userId: joined.participant.userId,
          socketId: senderSocketId,
        } satisfies RoomJoinAck;
      }

      case 'room:leave': {
        const removed = hostCoordinator.removeParticipant(senderSocketId);
        if (removed) {
          if (removed.wasInVoice) {
            broadcastFromHost(
              'voice:peer-left',
              {
                socketId: senderSocketId,
                userId: removed.participant.userId,
                nickname: removed.participant.nickname,
              },
              { excludeSocketId: senderSocketId }
            );
          }
          if (removed.wasTabStreamer) {
            broadcastFromHost(
              'tab-audio:stopped',
              { streamerSocketId: senderSocketId },
              { excludeSocketId: senderSocketId }
            );
          }
          if (removed.playbackChanged) {
            broadcastFromHost('queue:updated', removed.queue, {
              excludeSocketId: senderSocketId,
            });
            broadcastFromHost('playback:updated', removed.playback, {
              excludeSocketId: senderSocketId,
            });
          }
          broadcastFromHost('video:state-updated', hostCoordinator.getSnapshot().videoState);
          broadcastFromHost('room:participants', removed.participants, {
            excludeSocketId: senderSocketId,
          });
          broadcastFromHost('chat:message', removed.systemMessage, {
            excludeSocketId: senderSocketId,
          });
        }
        return { ok: true };
      }

      case 'room:nickname': {
        const payload = (args[0] ?? {}) as { nickname?: string };
        const updated = hostCoordinator.updateNickname(senderSocketId, payload.nickname ?? '');
        if (!updated) {
          return { ok: false, error: 'Bạn chưa ở trong phòng nào.' };
        }
        broadcastFromHost('video:state-updated', hostCoordinator.getSnapshot().videoState);
        broadcastFromHost('room:participants', updated.participants);
        return { ok: true, nickname: updated.nickname };
      }

      case 'room:set-control-mode': {
        const payload = (args[0] ?? {}) as RoomSetControlModePayload;
        const res = hostCoordinator.setControlMode(senderSocketId, payload.controlMode);
        if (!res.ok) {
          return { ok: false, error: res.error } satisfies RoomSetControlModeAck;
        }
        broadcastFromHost('room:control-mode', {
          controlMode: res.controlMode,
          updatedBy: res.updatedBy,
        });
        broadcastFromHost('room:state', res.room);
        return { ok: true, controlMode: res.controlMode } satisfies RoomSetControlModeAck;
      }

      case 'room:set-theme': {
        const res = hostCoordinator.setRoomTheme(senderSocketId, args[0]);
        if (!res.ok) {
          return { ok: false, error: res.error } satisfies RoomSetThemeAck;
        }
        broadcastFromHost('room:theme', { roomTheme: res.roomTheme });
        return { ok: true, roomTheme: res.roomTheme } satisfies RoomSetThemeAck;
      }

      case 'room:set-avatar': {
        const input = (args[0] as { avatar?: unknown } | undefined)?.avatar;
        const avatar = cleanAvatar(input);
        if (!hostCoordinator.hasParticipant(senderSocketId) || (input !== null && !avatar)) {
          return { ok: false, error: 'Không dùng được hình này.' };
        }
        broadcastFromHost('room:avatars', { [senderSocketId]: avatar }, { ephemeral: true });
        return { ok: true };
      }

      case 'room:set-role': {
        const payload = (args[0] ?? {}) as RoomSetRolePayload;
        const res = hostCoordinator.setParticipantRole(
          senderSocketId,
          {
            targetSocketId: payload.targetSocketId,
            targetUserId: payload.targetUserId,
          },
          payload.role
        );
        if (!res.ok) {
          return { ok: false, error: res.error } satisfies RoomSetRoleAck;
        }
        broadcastFromHost('room:participants', res.participants);
        return { ok: true, participants: res.participants } satisfies RoomSetRoleAck;
      }

      case 'sync:ping': {
        const payload = (args[0] ?? {}) as SyncPingPayload;
        const clientSendMs =
          typeof payload.clientSendMs === 'number' && Number.isFinite(payload.clientSendMs)
            ? payload.clientSendMs
            : nowFn();
        const pong: SyncPongPayload = {
          clientSendMs,
          serverNowMs: nowFn(),
        };
        sendTargetedFromHost(senderSocketId, 'sync:pong', pong);
        return pong;
      }

      case 'queue:add': {
        if (!hostCoordinator.hasParticipant(senderSocketId)) {
          return { ok: false, error: 'Bạn cần vào phòng trước khi thêm nhạc.' } satisfies QueueAddAck;
        }
        const perm = hostCoordinator.canControlPlayback(senderSocketId);
        if (!perm.ok) {
          return { ok: false, error: perm.error } satisfies QueueAddAck;
        }
        const payload = (args[0] ?? {}) as QueueAddPayload;
        try {
          const canonicalInputUrl = fileShare.toCanonicalUrl(payload.url ?? '');
          const resolved = await resolveTrackForP2PCoordinator(canonicalInputUrl, options.fetchFn);

          if (typeof payload.title === 'string' && payload.title.trim()) {
            resolved.title = payload.title.trim().slice(0, 160);
          }
          if (typeof payload.artist === 'string' && payload.artist.trim()) {
            resolved.artist = payload.artist.trim().slice(0, 100);
          }
          if (typeof payload.thumbnailUrl === 'string' && payload.thumbnailUrl.trim()) {
            resolved.thumbnailUrl = payload.thumbnailUrl.trim();
          }
          if (
            typeof payload.durationSec === 'number' &&
            Number.isFinite(payload.durationSec) &&
            payload.durationSec > 0
          ) {
            resolved.durationSec = payload.durationSec;
          }
          if (payload.sourceType === 'upload' && canonicalInputUrl.startsWith(P2P_AUDIO_SCHEME)) {
            resolved.sourceType = 'upload';
          }

          const added = hostCoordinator.addTrack(
            senderSocketId,
            resolved,
            Boolean(payload.playNow)
          );

          if (added.stoppedTabStreamerSocketId) {
            broadcastFromHost('tab-audio:stopped', {
              streamerSocketId: added.stoppedTabStreamerSocketId,
            });
            broadcastFromHost('room:participants', hostCoordinator.getSnapshot().participants);
          }

          broadcastFromHost('queue:updated', added.queue);
          if (added.startedImmediately) {
            broadcastFromHost('playback:updated', added.playback);
          }

          return {
            ok: true,
            track: added.track,
            playback: added.playback,
            queue: added.queue,
          } satisfies QueueAddAck;
        } catch (err) {
          const message =
            err instanceof Error ? err.message : 'Đường dẫn nhạc không hợp lệ.';
          return { ok: false, error: message } satisfies QueueAddAck;
        }
      }

      case 'queue:remove': {
        const perm = hostCoordinator.canControlPlayback(senderSocketId);
        if (!perm.ok) {
          return { ok: false, error: perm.error };
        }
        const payload = (args[0] ?? {}) as QueueTrackActionPayload;
        const res = hostCoordinator.removeTrack(payload.trackId ?? '');
        broadcastFromHost('queue:updated', res.queue);
        return { ok: true };
      }

      case 'queue:move': {
        const perm = hostCoordinator.canControlPlayback(senderSocketId);
        if (!perm.ok) {
          return { ok: false, error: perm.error };
        }
        const payload = (args[0] ?? {}) as Partial<QueueMovePayload>;
        const res = hostCoordinator.moveTrack(payload.trackId, payload.toIndex);
        if (!res) {
          return { ok: false, error: 'Không tìm thấy bài nhạc trong hàng chờ.' };
        }
        broadcastFromHost('queue:updated', res.queue);
        return { ok: true };
      }

      case 'queue:play-track': {
        const perm = hostCoordinator.canControlPlayback(senderSocketId);
        if (!perm.ok) {
          return { ok: false, error: perm.error };
        }
        const payload = (args[0] ?? {}) as QueueTrackActionPayload;
        const res = hostCoordinator.playTrackFromQueue(senderSocketId, payload.trackId ?? '');
        if (!res) {
          return { ok: false, error: 'Không tìm thấy bài nhạc trong hàng chờ.' };
        }
        broadcastFromHost('queue:updated', res.queue);
        broadcastFromHost('playback:updated', res.playback);
        return { ok: true, playback: res.playback };
      }

      case 'playback:play': {
        const perm = hostCoordinator.canControlPlayback(senderSocketId);
        if (!perm.ok) {
          return { ok: false, error: perm.error };
        }
        const arg0 = args[0];
        const pos =
          arg0 && typeof arg0 === 'object' && 'positionSec' in arg0
            ? (arg0 as { positionSec?: number }).positionSec
            : undefined;
        const res = hostCoordinator.play(senderSocketId, pos);
        if (res.queueChanged) {
          broadcastFromHost('queue:updated', res.queue);
        }
        broadcastFromHost('playback:updated', res.playback);
        return { ok: true, playback: res.playback };
      }

      case 'playback:pause': {
        const perm = hostCoordinator.canControlPlayback(senderSocketId);
        if (!perm.ok) {
          return { ok: false, error: perm.error };
        }
        const arg0 = args[0];
        const pos =
          arg0 && typeof arg0 === 'object' && 'positionSec' in arg0
            ? (arg0 as { positionSec?: number }).positionSec
            : undefined;
        const res = hostCoordinator.pause(senderSocketId, pos);
        broadcastFromHost('playback:updated', res.playback);
        return { ok: true, playback: res.playback };
      }

      case 'playback:seek': {
        const perm = hostCoordinator.canControlPlayback(senderSocketId);
        if (!perm.ok) {
          return { ok: false, error: perm.error };
        }
        const payload = (args[0] ?? {}) as PlaybackSeekPayload;
        const res = hostCoordinator.seek(senderSocketId, Number(payload.positionSec ?? 0));
        broadcastFromHost('playback:updated', res.playback);
        return { ok: true, playback: res.playback };
      }

      case 'playback:next': {
        const perm = hostCoordinator.canControlPlayback(senderSocketId);
        if (!perm.ok) {
          return { ok: false, error: perm.error };
        }
        const res = hostCoordinator.skipNext(senderSocketId);
        broadcastFromHost('queue:updated', res.queue);
        broadcastFromHost('playback:updated', res.playback);
        return { ok: true, playback: res.playback };
      }

      case 'playback:set-repeat': {
        const perm = hostCoordinator.canControlPlayback(senderSocketId);
        if (!perm.ok) {
          return { ok: false, error: perm.error };
        }
        const payload = (args[0] ?? {}) as Partial<PlaybackRepeatPayload>;
        const repeatOne = hostCoordinator.setRepeatOne(payload.repeatOne);
        broadcastFromHost('playback:repeat', { repeatOne });
        return { ok: true, repeatOne };
      }

      case 'playback:ended': {
        const payload = (args[0] ?? {}) as PlaybackEndedPayload;
        const res = hostCoordinator.handleTrackEnded(payload.trackId ?? '');
        if (res.advanced) {
          broadcastFromHost('queue:updated', res.queue);
          broadcastFromHost('playback:updated', res.playback);
        }
        return {
          ok: true,
          advanced: res.advanced,
          playback: res.playback,
        } satisfies PlaybackEndedAck;
      }

      case 'library:sync': {
        const payload = args[0];
        broadcastFromHost('library:sync', payload, {
          excludeSocketId: senderSocketId,
        });
        return { ok: true };
      }

      case 'file:share': {
        const res = hostCoordinator.shareFile(senderSocketId, args[0]);
        if (!res) return { ok: false, error: 'Không thể chia sẻ tệp.' };
        const { file, message, sharedFiles } = res;
        broadcastFromHost('chat:message', message);
        broadcastFromHost('file:shared', { file, message, sharedFiles });
        return { ok: true, file, message, sharedFiles };
      }

      case 'chat:send': {
        const payload = (args[0] ?? {}) as ChatSendPayload;
        const msg = hostCoordinator.addChatMessage(senderSocketId, payload.text ?? '');
        if (!msg) {
          return {
            ok: false,
            error: 'Tin nhắn trống hoặc chưa tham gia phòng.',
          } satisfies ChatSendAck;
        }
        broadcastFromHost('chat:message', msg);
        return { ok: true, message: msg } satisfies ChatSendAck;
      }

      case 'chat:react': {
        const payload = (args[0] ?? {}) as ChatReactPayload;
        const reaction = hostCoordinator.createReaction(senderSocketId, payload.emoji ?? '');
        if (!reaction) {
          return { ok: false };
        }
        broadcastFromHost('chat:reaction', reaction);
        return { ok: true, reaction };
      }

      case 'voice:join': {
        const arg0 = args[0];
        const initial =
          arg0 && typeof arg0 === 'object'
            ? (arg0 as { isMuted?: boolean; isDeafened?: boolean })
            : undefined;
        const res = hostCoordinator.joinVoice(senderSocketId, initial);
        if (!res) {
          return {
            ok: false,
            peerSocketIds: [],
            peers: [],
            error: 'Bạn chưa tham gia phòng.',
          } satisfies VoiceJoinAck;
        }
        broadcastFromHost(
          'voice:peer-joined',
          {
            socketId: senderSocketId,
            userId: res.participant.userId,
            nickname: res.participant.nickname,
          },
          { excludeSocketId: senderSocketId }
        );
        broadcastFromHost('room:participants', res.participants);
        return {
          ok: true,
          peerSocketIds: res.existingPeers.map((p) => p.socketId),
          peers: res.existingPeers,
        } satisfies VoiceJoinAck;
      }

      case 'voice:leave': {
        const res = hostCoordinator.leaveVoice(senderSocketId);
        if (!res) return { ok: false };
        if (res.wasInVoice) {
          broadcastFromHost(
            'voice:peer-left',
            {
              socketId: senderSocketId,
              userId: res.participant.userId,
              nickname: res.participant.nickname,
            },
            { excludeSocketId: senderSocketId }
          );
        }
        broadcastFromHost('room:participants', res.participants);
        return { ok: true };
      }

      case 'voice:state': {
        const payload = (args[0] ?? {}) as VoiceStatePayload;
        const res = hostCoordinator.updateVoiceState(senderSocketId, {
          isMuted: Boolean(payload.isMuted),
          isDeafened: Boolean(payload.isDeafened),
        });
        if (!res) return { ok: false };
        broadcastFromHost(
          'voice:peer-state',
          {
            socketId: senderSocketId,
            isMuted: res.participant.isMuted,
            isDeafened: res.participant.isDeafened,
          },
          { excludeSocketId: senderSocketId }
        );
        broadcastFromHost('room:participants', res.participants);
        return { ok: true };
      }

      case 'video:camera-set':
      case 'video:screen-start':
      case 'video:screen-mode':
      case 'video:screen-stop': {
        const sender = hostCoordinator.getParticipant(senderSocketId);
        if (!sender) return { ok: false };
        const result = hostCoordinator.videoCommand(sender, event, args[0]);
        if (result.replacedSocketId) broadcastFromHost('video:screen-replaced', {
          previousPresenterSocketId: result.replacedSocketId,
          newPresenterSocketId: senderSocketId, newPresenterName: sender.nickname,
        });
        if (result.videoState) broadcastFromHost('video:state-updated', result.videoState);
        return result;
      }
      case 'video:signal':
      case 'voice:signal': {
        const payload = (args[0] ?? {}) as VideoSignalSendPayload;
        const targetSocketId = payload.targetSocketId;
        if (!targetSocketId || !hostCoordinator.hasParticipant(targetSocketId)) {
          return { ok: false, error: 'Người này không còn trong phòng.' };
        }
        const sender = hostCoordinator.getParticipant(senderSocketId);
        const normalized = normalizeSignalData(payload);
        if (!sender || !normalized) {
          return { ok: false, error: 'Dữ liệu tín hiệu WebRTC không hợp lệ.' };
        }
        const outbound: VoiceSignalReceivePayload = {
          fromSocketId: senderSocketId,
          fromNickname: sender.nickname,
          signal: normalized,
          type: normalized.type,
          sdp: normalized.sdp,
          candidate: normalized.candidate,
        };
        if (event === 'video:signal') {
          sendTargetedFromHost(targetSocketId, event, { ...outbound,
            cameraStreamId: payload.cameraStreamId, screenStreamId: payload.screenStreamId });
        } else sendTargetedFromHost(targetSocketId, event, outbound);
        return { ok: true };
      }

      case 'tab-audio:start': {
        const perm = hostCoordinator.canControlPlayback(senderSocketId);
        if (!perm.ok) {
          return {
            ok: false,
            peerSocketIds: [],
            error: perm.error,
          } satisfies TabAudioStartAck;
        }
        const arg0 = args[0];
        const title =
          arg0 && typeof arg0 === 'object' && 'title' in arg0
            ? (arg0 as { title?: string }).title
            : undefined;
        const res = hostCoordinator.startTabAudio(senderSocketId, title);
        if (!res) {
          return {
            ok: false,
            peerSocketIds: [],
            error: 'Bạn chưa tham gia phòng.',
          } satisfies TabAudioStartAck;
        }
        if (res.previousStreamerSocketId) {
          broadcastFromHost('tab-audio:stopped', {
            streamerSocketId: res.previousStreamerSocketId,
          });
        }
        broadcastFromHost('tab-audio:started', {
          streamerSocketId: senderSocketId,
          streamerName: res.streamer.nickname,
          title: res.title,
        });
        broadcastFromHost('room:participants', res.participants);
        broadcastFromHost('playback:updated', res.playback);
        return {
          ok: true,
          peerSocketIds: res.peerSocketIds,
        } satisfies TabAudioStartAck;
      }

      case 'tab-audio:stop': {
        const res = hostCoordinator.stopTabAudio(senderSocketId);
        if (!res) return { ok: false };
        if (res.wasStreaming) {
          broadcastFromHost('tab-audio:stopped', {
            streamerSocketId: senderSocketId,
          });
          broadcastFromHost('room:participants', res.participants);
          broadcastFromHost('queue:updated', res.queue);
          broadcastFromHost('playback:updated', res.playback);
        }
        return { ok: true };
      }

      case 'tab-audio:signal': {
        const payload = (args[0] ?? {}) as VoiceSignalSendPayload;
        const targetSocketId = payload.targetSocketId;
        if (!targetSocketId || !hostCoordinator.hasParticipant(targetSocketId)) {
          return { ok: false, error: 'Người này không còn trong phòng.' };
        }
        const sender = hostCoordinator.getParticipant(senderSocketId);
        const normalized = normalizeSignalData(payload);
        if (!sender || !normalized) {
          return { ok: false, error: 'Dữ liệu tín hiệu Tab Audio không hợp lệ.' };
        }
        const outbound: VoiceSignalReceivePayload = {
          fromSocketId: senderSocketId,
          fromNickname: sender.nickname,
          signal: normalized,
          type: normalized.type,
          sdp: normalized.sdp,
          candidate: normalized.candidate,
        };
        sendTargetedFromHost(targetSocketId, 'tab-audio:signal', outbound);
        return { ok: true };
      }

      case 'meeting:start': {
        const arg0 = args[0];
        const payload =
          arg0 && typeof arg0 === 'object' ? (arg0 as MeetingStartPayload) : undefined;
        const res = hostCoordinator.startMeeting(senderSocketId, payload);
        if (!res.ok) {
          return buildMeetingActionAck(res);
        }
        broadcastFromHost('meeting:updated', res.meetingNotes);
        if (res.systemMessage) {
          broadcastFromHost('chat:message', res.systemMessage);
        }
        return buildMeetingActionAck(res);
      }

      case 'meeting:stop': {
        const arg0 = args[0];
        const payload =
          arg0 && typeof arg0 === 'object' ? (arg0 as MeetingStopPayload) : undefined;
        const res = hostCoordinator.stopMeeting(senderSocketId, payload);
        if (!res.ok) {
          return buildMeetingActionAck(res);
        }
        broadcastFromHost('meeting:updated', res.meetingNotes);
        if (res.systemMessage) {
          broadcastFromHost('chat:message', res.systemMessage);
        }
        return buildMeetingActionAck(res);
      }

      case 'meeting:entry-add': {
        const res = hostCoordinator.addMeetingEntry(senderSocketId, args[0]);
        if (!res.ok) {
          return buildMeetingActionAck(res);
        }
        if (!res.deduplicated) {
          broadcastFromHost('meeting:updated', res.meetingNotes);
        }
        return buildMeetingActionAck(res);
      }

      case 'meeting:generate': {
        const res = hostCoordinator.generateMeetingMinutes(senderSocketId);
        if (!res.ok) {
          return buildMeetingActionAck(res);
        }
        broadcastFromHost('meeting:updated', res.meetingNotes);
        return buildMeetingActionAck(res);
      }

      case 'meeting:minutes-update': {
        const res = hostCoordinator.updateMeetingMinutes(senderSocketId, args[0]);
        if (!res.ok) {
          return buildMeetingActionAck(res);
        }
        broadcastFromHost('meeting:updated', res.meetingNotes);
        return buildMeetingActionAck(res);
      }

      case 'meeting:clear': {
        const res = hostCoordinator.clearMeetingNotes(senderSocketId);
        if (!res.ok) {
          return buildMeetingActionAck(res);
        }
        broadcastFromHost('meeting:updated', res.meetingNotes);
        return buildMeetingActionAck(res);
      }

      case 'whiteboard:sync-state':
        return { ok: true, whiteboard: hostCoordinator.getSnapshot().whiteboard };

      case 'whiteboard:element-upsert': {
        const res = hostCoordinator.upsertWhiteboardElement(senderSocketId, args[0]);
        if (!res.ok) {
          return buildWhiteboardActionAck(res);
        }
        if (res.patch) {
          broadcastFromHost('whiteboard:element-patch', res.patch, {
            excludeSocketId: senderSocketId,
            ephemeral: true,
          });
          return { ok: true, element: res.patch.element };
        }
        broadcastFromHost('whiteboard:updated', res.whiteboard);
        return buildWhiteboardActionAck(res);
      }

      case 'whiteboard:element-delete': {
        const res = hostCoordinator.deleteWhiteboardElement(senderSocketId, args[0]);
        if (!res.ok) {
          return buildWhiteboardActionAck(res);
        }
        broadcastFromHost('whiteboard:updated', res.whiteboard);
        return buildWhiteboardActionAck(res);
      }

      case 'whiteboard:sticky-vote': {
        const res = hostCoordinator.voteWhiteboardSticky(senderSocketId, args[0]);
        if (!res.ok) {
          return buildWhiteboardActionAck(res);
        }
        broadcastFromHost('whiteboard:updated', res.whiteboard);
        return buildWhiteboardActionAck(res);
      }

      case 'whiteboard:sticky-resolve': {
        const res = hostCoordinator.resolveWhiteboardSticky(senderSocketId, args[0]);
        if (!res.ok) {
          return buildWhiteboardActionAck(res);
        }
        broadcastFromHost('whiteboard:updated', res.whiteboard);
        return buildWhiteboardActionAck(res);
      }

      case 'whiteboard:undo': {
        const res = hostCoordinator.undoWhiteboard(senderSocketId, args[0]);
        if (!res.ok) {
          return buildWhiteboardActionAck(res);
        }
        broadcastFromHost('whiteboard:updated', res.whiteboard);
        return buildWhiteboardActionAck(res);
      }

      case 'whiteboard:page-add': {
        const res = hostCoordinator.addWhiteboardPage(senderSocketId, args[0]);
        if (!res.ok) {
          return buildWhiteboardActionAck(res);
        }
        broadcastFromHost('whiteboard:updated', res.whiteboard);
        return buildWhiteboardActionAck(res);
      }

      case 'whiteboard:page-select': {
        const res = hostCoordinator.selectWhiteboardPage(senderSocketId, args[0]);
        if (!res.ok) {
          return buildWhiteboardActionAck(res);
        }
        broadcastFromHost('whiteboard:updated', res.whiteboard);
        return buildWhiteboardActionAck(res);
      }

      case 'whiteboard:page-delete': {
        const res = hostCoordinator.deleteWhiteboardPage(senderSocketId, args[0]);
        if (!res.ok) {
          return buildWhiteboardActionAck(res);
        }
        broadcastFromHost('whiteboard:updated', res.whiteboard);
        return buildWhiteboardActionAck(res);
      }

      case 'whiteboard:clear-page': {
        const res = hostCoordinator.clearWhiteboardPage(senderSocketId, args[0]);
        if (!res.ok) {
          return buildWhiteboardActionAck(res);
        }
        broadcastFromHost('whiteboard:updated', res.whiteboard);
        return buildWhiteboardActionAck(res);
      }

      case 'whiteboard:set-config': {
        const res = hostCoordinator.setWhiteboardConfig(senderSocketId, args[0]);
        if (!res.ok) {
          return buildWhiteboardActionAck(res);
        }
        broadcastFromHost('whiteboard:updated', res.whiteboard);
        if (res.systemMessage) {
          broadcastFromHost('chat:message', res.systemMessage);
        }
        return buildWhiteboardActionAck(res);
      }

      case 'whiteboard:cursor': {
        const res = hostCoordinator.buildWhiteboardCursor(senderSocketId, args[0]);
        if (!res) {
          return { ok: false };
        }
        broadcastFromHost('whiteboard:cursor', res.cursor, {
          excludeSocketId: senderSocketId,
          ephemeral: true,
        });
        return { ok: true };
      }

      default:
        return { ok: false };
    }
  };

  const mapRpcAckForLocalClient = (
    event: keyof ClientToServerEvents,
    rawAck: unknown
  ): unknown => {
    if (!rawAck || typeof rawAck !== 'object') return rawAck;
    if (event === 'room:join') {
      const ack = rawAck as RoomJoinAck;
      return ack.room ? { ...ack, room: mapSnapshotForLocalClient(ack.room) } : ack;
    }
    if (event === 'queue:add') {
      const ack = rawAck as QueueAddAck;
      return {
        ...ack,
        track: ack.track ? mapTrackForLocalClient(ack.track) : undefined,
        playback: ack.playback ? mapPlaybackForLocalClient(ack.playback) : undefined,
        queue: ack.queue ? ack.queue.map((t) => mapTrackForLocalClient(t)) : undefined,
      } satisfies QueueAddAck;
    }
    return rawAck;
  };

  const attachIncomingGuestConnection = (conn: PeerDataConnection) => {
    conn.onData((raw) => {
      if (!raw || typeof raw !== 'object') return;
      const msg = raw as P2PWireMessage;

      if (
        msg.kind === 'file:meta' ||
        msg.kind === 'file:chunk' ||
        msg.kind === 'file:complete' ||
        msg.kind === 'file:request-all'
      ) {
        const senderSockId = socketIdByGuestConn.get(conn);
        if (!senderSockId || (msg.kind === 'file:request-all' && msg.requesterSocketId !== senderSockId)) return;
        fileShare.handleProtocolMessage(msg);
        if (msg.kind !== 'file:request-all') {
          for (const [otherSockId, otherConn] of guestConnectionsBySocketId.entries()) {
            if (otherConn !== conn && otherSockId !== senderSockId) {
              otherConn.send(msg);
            }
          }
        }
        return;
      }

      if (msg.kind === 'room:rejoin' && hostCoordinator) {
        const guestSockId = msg.participant.socketId;
        if (guestSockId === socketId) return;
        guestConnectionsBySocketId.set(guestSockId, conn);
        socketIdByGuestConn.set(conn, guestSockId);
        const snap = hostCoordinator.upsertRejoinedParticipant(msg.participant);
        lastKnownSnapshot = cloneRoomSnapshot(snap);
        fileShare.sendAllCachedFilesToPeer(guestSockId);
        conn.send({
          kind: 'rpc:ack',
          reqId: msg.reqId,
          response: { ok: true, room: snap },
        } satisfies P2PWireMessage);
        sendAvatarsFromHost(guestSockId);
        broadcastFromHost('room:participants', snap.participants);
        return;
      }

      if (msg.kind === 'rpc:request') {
        // Nobody may act as the host or as somebody else: a connection keeps the identity it joined with.
        const knownAs = socketIdByGuestConn.get(conn);
        if (msg.fromSocketId === socketId ||
            (knownAs ? knownAs !== msg.fromSocketId : msg.event.startsWith('video:'))) {
          conn.send({ kind: 'rpc:ack', reqId: msg.reqId, response: { ok: false } } satisfies P2PWireMessage);
          return;
        }
        if (msg.fromSocketId) {
          guestConnectionsBySocketId.set(msg.fromSocketId, conn);
          socketIdByGuestConn.set(conn, msg.fromSocketId);
        }
        void executeCoordinatorAction(msg.fromSocketId, msg.event, msg.args).then((response) => {
          if (conn.open) {
            conn.send({
              kind: 'rpc:ack',
              reqId: msg.reqId,
              response,
            } satisfies P2PWireMessage);
          }
          if (changesSnapshot(msg.event)) {
            syncReplicaToAllGuests();
          }
        });
      }
    });

    conn.onClose(() => {
      const departedSocketId = socketIdByGuestConn.get(conn);
      socketIdByGuestConn.delete(conn);
      if (departedSocketId && guestConnectionsBySocketId.get(departedSocketId) === conn) {
        guestConnectionsBySocketId.delete(departedSocketId);
        if (hostCoordinator && role === 'host') {
          void executeCoordinatorAction(departedSocketId, 'room:leave', []);
        }
      }
    });
  };

  const destroyActivePeerResources = () => {
    clearAutoAdvance();
    clearTimeout(absenceTimer);
    if (hostConnection) {
      const hc = hostConnection;
      hostConnection = null;
      hc.close();
    }
    for (const c of Array.from(guestConnectionsBySocketId.values())) {
      c.close();
    }
    guestConnectionsBySocketId.clear();
    socketIdByGuestConn.clear();
    if (peerNode) {
      const pn = peerNode;
      peerNode = null;
      pn.destroy();
    }
    hostCoordinator = null;
  };

  /** While this host was away, somebody else may have opened the room under the same code. */
  const watchHostId = (node: PeerNode) => {
    node.onError((err) => {
      if (err.type !== 'unavailable-id' || peerNode !== node || role !== 'host' || !activeRoomId) return;
      void handleHostDisconnectedFailover(activeRoomId, true);
    });
  };

  const dropAbsentParticipantsLater = () => {
    const coordinator = hostCoordinator;
    clearTimeout(absenceTimer);
    const timer = setTimeout(() => {
      if (!coordinator || hostCoordinator !== coordinator || role !== 'host') return;
      for (const { socketId: id } of coordinator.getSnapshot().participants) {
        if (id !== socketId && !guestConnectionsBySocketId.has(id)) {
          void executeCoordinatorAction(id, 'room:leave', []);
        }
      }
    }, options.rejoinGraceMs ?? 60_000);
    absenceTimer = timer;
    if (typeof timer !== 'number') timer.unref?.();
  };

  const promoteSelfToHost = async (
    sanitizedRoomId: string,
    seedSnapshot: RoomSnapshot,
    departedHostSocketId: string | null
  ): Promise<boolean> => {
    const node = await acquirePeer(buildHostPeerId(sanitizedRoomId), session);

    destroyActivePeerResources();
    peerNode = node;
    role = 'host';
    watchHostId(node);
    currentHostSocketId = socketId;

    hostCoordinator = new P2PRoomCoordinator(sanitizedRoomId, nowFn, seedSnapshot);
    if (!hostCoordinator.hasParticipant(socketId)) {
      hostCoordinator.upsertRejoinedParticipant({
        socketId,
        userId: activeUserId || createUuid(),
        nickname: activeNickname,
        joinedAt: nowFn(),
        role: 'host',
        inVoice: false,
        isMuted: false,
        isDeafened: false,
        isSharingTabAudio: false,
      });
    }

    if (departedHostSocketId && departedHostSocketId !== socketId) {
      const removed = hostCoordinator.removeParticipant(departedHostSocketId);
      if (removed) {
        if (removed.wasInVoice) {
          deliverServerEventLocally('voice:peer-left', {
            socketId: departedHostSocketId,
            userId: removed.participant.userId,
            nickname: removed.participant.nickname,
          });
        }
        if (removed.wasTabStreamer) {
          deliverServerEventLocally('tab-audio:stopped', {
            streamerSocketId: departedHostSocketId,
          });
        }
        deliverServerEventLocally('chat:message', removed.systemMessage);
      }
    }

    hostCoordinator.promoteSocketAsHost(socketId);

    const freshSnap = hostCoordinator.getSnapshot();
    lastKnownSnapshot = cloneRoomSnapshot(freshSnap);

    node.onIncomingConnection((conn) => {
      attachIncomingGuestConnection(conn);
    });

    scheduleAutoAdvance(freshSnap.playback);
    dropAbsentParticipantsLater();
    deliverServerEventLocally('room:state', freshSnap);
    deliverServerEventLocally('room:participants', freshSnap.participants);
    return true;
  };

  const connectAsGuestToHost = async (
    sanitizedRoomId: string,
    mode: 'initial-join' | 'failover-rejoin'
  ): Promise<RoomJoinAck> => {
    const hostPeerId = buildHostPeerId(sanitizedRoomId);
    const guestPeerId = buildGuestPeerId(sanitizedRoomId);
    const mySession = session;
    const node = await acquirePeer(guestPeerId, mySession);

    destroyActivePeerResources();
    peerNode = node;
    role = 'guest';

    const conn = node.connect(hostPeerId);
    hostConnection = conn;

    conn.onData((raw) => {
      if (!raw || typeof raw !== 'object') return;
      const msg = raw as P2PWireMessage;

      if (
        msg.kind === 'file:meta' ||
        msg.kind === 'file:chunk' ||
        msg.kind === 'file:complete' ||
        msg.kind === 'file:request-all'
      ) {
        fileShare.handleProtocolMessage(msg);
        return;
      }

      if (msg.kind === 'replica:sync') {
        currentHostSocketId = msg.hostSocketId;
        lastKnownSnapshot = cloneRoomSnapshot(msg.snapshot);
        return;
      }

      if (msg.kind === 'host:stepping-down') {
        lastKnownSnapshot = cloneRoomSnapshot(msg.snapshot);
        currentHostSocketId = msg.formerHostSocketId;
        return;
      }

      if (msg.kind === 'server:event') {
        if (msg.replicaSnapshot) {
          lastKnownSnapshot = cloneRoomSnapshot(msg.replicaSnapshot);
        }
        if (lastKnownSnapshot && msg.event === 'whiteboard:updated') {
          lastKnownSnapshot.whiteboard = cloneRoomWhiteboard(msg.payload as RoomWhiteboardState);
        }
        if (lastKnownSnapshot?.whiteboard && msg.event === 'whiteboard:element-patch') {
          lastKnownSnapshot.whiteboard = mergeBoardPatch(lastKnownSnapshot.whiteboard,
            msg.payload as Parameters<ServerToClientEvents['whiteboard:element-patch']>[0]);
        }
        deliverServerEventLocally(msg.event, msg.payload);
        return;
      }

      if (msg.kind === 'rpc:ack') {
        const pending = pendingAcks.get(msg.reqId);
        if (pending) {
          pendingAcks.delete(msg.reqId);
          pending.settle(msg.response);
        }
      }
    });

    conn.onClose(() => {
      if (hostConnection !== conn) return;
      hostConnection = null;
      failSentRequests();
      if (!IntentionalRoomClose && isConnected && activeRoomId && joinedSession === session) {
        void handleHostDisconnectedFailover(activeRoomId);
      }
    });

    await new Promise<void>((resolve, reject) => {
      const finish = (err?: Error) => {
        clearTimeout(timer);
        for (const unsubscribe of subscriptions) unsubscribe();
        if (err) reject(err);
        else resolve();
      };
      const timer = setTimeout(() => finish(new Error('The host did not answer in time.')), connectTimeoutMs);
      const subscriptions = [
        conn.onOpen(() => finish()),
        conn.onError(finish),
        conn.onClose(() => finish(new Error('Host connection closed before opening.'))),
        // PeerJS reports a host that is gone on the peer, never on the connection.
        node.onError((err) => {
          if (err.type === 'peer-unavailable') finish(err);
        }),
      ];
    });

    const askHost = (event: string, build: (reqId: string) => P2PWireMessage) =>
      new Promise<RoomJoinAck>((resolve) => {
        const reqId = `req-${randomId(10)}`;
        const settle = (res: unknown) => {
          clearTimeout(timer);
          pendingAcks.delete(reqId);
          resolve((res ?? { ok: false }) as RoomJoinAck);
        };
        const timer = setTimeout(() => settle({ ok: false, error: HOST_LOST_ERROR }), connectTimeoutMs);
        pendingAcks.set(reqId, { event, settle });
        conn.send(build(reqId));
      });
    const acceptRoom = (ack: RoomJoinAck) => {
      if (mySession !== session) throw new Error('Đã rời phòng.');
      if (!ack.ok || !ack.room) throw new Error(ack.error ?? HOST_LOST_ERROR);
      lastKnownSnapshot = cloneRoomSnapshot(ack.room);
      currentHostSocketId = ack.room.hostSocketId ?? ack.room.participants[0]?.socketId ?? null;
      joinedSession = mySession;
    };

    if (mode === 'failover-rejoin') {
      const existingSelf = lastKnownSnapshot?.participants.find((p) => p.socketId === socketId);
      const selfParticipant: Participant = existingSelf
        ? { ...existingSelf, nickname: activeNickname }
        : {
            socketId,
            userId: activeUserId || createUuid(),
            nickname: activeNickname,
            joinedAt: nowFn(),
            inVoice: false,
            isMuted: false,
            isDeafened: false,
            isSharingTabAudio: false,
          };

      const ack = await askHost('room:rejoin', (reqId) => ({
        kind: 'room:rejoin',
        reqId,
        participant: selfParticipant,
      }));
      acceptRoom(ack);
      deliverServerEventLocally('room:state', ack.room);
      return ack;
    }

    const joinPayload: RoomJoinPayload = {
      roomId: sanitizedRoomId,
      userId: activeUserId,
      nickname: activeNickname,
    };

    const ack = await askHost('room:join', (reqId) => ({
      kind: 'rpc:request',
      reqId,
      fromSocketId: socketId,
      event: 'room:join',
      args: [joinPayload],
    }));
    acceptRoom(ack);
    return ack;
  };

  const flushPendingFailoverRpcs = () => {
    const queued = pendingRpcDuringFailover.splice(0, pendingRpcDuringFailover.length);
    for (const item of queued) {
      if (role === 'host' && hostCoordinator) {
        void executeCoordinatorAction(socketId, item.event, item.args).then((res) => {
          const pending = pendingAcks.get(item.reqId);
          if (pending) {
            pendingAcks.delete(item.reqId);
            pending.settle(res);
          }
          syncReplicaToAllGuests();
        });
      } else if (role === 'guest' && hostConnection) {
        hostConnection.send({
          kind: 'rpc:request',
          reqId: item.reqId,
          fromSocketId: socketId,
          event: item.event,
          args: item.args,
        } satisfies P2PWireMessage);
      }
    }
  };

  /** The person who opened the room again first may have nothing playing: bring the music along. */
  const bringMusicAlong = (old: RoomSnapshot) => {
    const room = lastKnownSnapshot;
    if (!room || !hostConnection || room.playback.currentTrack || room.queue.length > 0) return;
    for (const file of fileShare.getAllStoredFiles()) fileShare.transmitStoredFile(file);
    for (const track of [old.playback.currentTrack, ...old.queue]) {
      if (!track || track.sourceType === 'tab-stream') continue;
      const { url, title, artist, thumbnailUrl, durationSec, sourceType } = track;
      hostConnection.send({
        kind: 'rpc:request',
        reqId: `req-${randomId(10)}`,
        fromSocketId: socketId,
        event: 'queue:add',
        args: [{ url, title, artist, thumbnailUrl, durationSec, sourceType } satisfies QueueAddPayload],
      } satisfies P2PWireMessage);
    }
  };

  /**
   * Finds the way back into the room until it works or the person leaves: as its new host, or as a
   * guest of whoever became the host. `replaced` means this host itself lost the room code.
   */
  const handleHostDisconnectedFailover = async (
    sanitizedRoomId: string,
    replaced = false
  ): Promise<void> => {
    if (failoverInProgress || IntentionalRoomClose || !isConnected || activeRoomId !== sanitizedRoomId) {
      return;
    }
    failoverInProgress = true;
    const mySession = session;
    let noticeShown = false;
    const noticeTimer = setTimeout(() => {
      if (mySession !== session) return;
      noticeShown = true;
      emitLocalEvent('room:reconnecting', { reconnecting: true });
    }, RECONNECT_NOTICE_MS);
    if (replaced && hostCoordinator) lastKnownSnapshot = hostCoordinator.getSnapshot();

    const snapshotAtDisconnect = lastKnownSnapshot
      ? cloneRoomSnapshot(lastKnownSnapshot)
      : {
          roomId: sanitizedRoomId,
          name: `Phòng nghe chung #${sanitizedRoomId}`,
          createdAt: nowFn(),
          participants: [],
          queue: [],
          playback: {
            currentTrack: null,
            isPlaying: false,
            positionSec: 0,
            updatedAtServerMs: nowFn(),
            playbackRate: 1,
          },
          messages: [],
          activeTabStreamerSocketId: null,
          meetingNotes: createDefaultRoomMeetingNotes(`Phòng nghe chung #${sanitizedRoomId}`),
          whiteboard: createDefaultRoomWhiteboard(nowFn()),
        };

    const departedHostId = replaced
      ? null
      : currentHostSocketId ??
        snapshotAtDisconnect.participants.find((p) => p.socketId !== socketId)?.socketId ??
        null;

    const remainingCandidates = snapshotAtDisconnect.participants
      .filter((p) => p.socketId !== departedHostId)
      .sort((a, b) => {
        const rankOf = (r?: ParticipantRole) => (r === 'host' ? 0 : r === 'dj' ? 1 : 2);
        const diff = rankOf(a.role) - rankOf(b.role);
        if (diff !== 0) return diff;
        return a.joinedAt - b.joinedAt;
      });

    const myRank = Math.max(
      replaced ? 1 : 0,
      remainingCandidates.findIndex((p) => p.socketId === socketId)
    );

    try {
      // Earliest-joined remaining peer attempts immediate promotion; others wait briefly then reconnect or promote
      if (myRank > 0) {
        await new Promise((r) => setTimeout(r, myRank * 45));
      }

      for (let attempt = 0; ; attempt++) {
        if (mySession !== session || IntentionalRoomClose || !isConnected) {
          return;
        }

        if (myRank === 0 || attempt >= 2) {
          try {
            await promoteSelfToHost(sanitizedRoomId, snapshotAtDisconnect, departedHostId);
            flushPendingFailoverRpcs();
            return;
          } catch {
            // Somebody else has the room code: go in as a guest
          }
        }

        try {
          await connectAsGuestToHost(sanitizedRoomId, 'failover-rejoin');
          if (replaced) bringMusicAlong(snapshotAtDisconnect);
          flushPendingFailoverRpcs();
          return;
        } catch {
          // Retry the election or the way back in
        }

        // The signaling server can hold a lost host's code for a minute, so slow down after the first tries.
        const delay = attempt < 5
          ? 35 * (attempt + 1)
          : Math.min(MAX_REJOIN_DELAY_MS, 500 * 2 ** (attempt - 5)) * (0.75 + Math.random() / 2);
        await new Promise((r) => setTimeout(r, delay));
      }
    } finally {
      clearTimeout(noticeTimer);
      if (mySession === session) {
        failoverInProgress = false;
        if (noticeShown) emitLocalEvent('room:reconnecting', { reconnecting: false });
      }
    }
  };

  const giveUpJoining = (forSession: number) => {
    if (forSession !== session) return;
    destroyActivePeerResources();
    role = 'idle';
    activeRoomId = null;
  };

  const joinRoomP2P = async (
    payload: RoomJoinPayload,
    ack?: (res: RoomJoinAck) => void
  ): Promise<void> => {
    if (!payload || typeof payload.roomId !== 'string' || !payload.roomId.trim()) {
      ack?.({ ok: false, error: 'Mã phòng không hợp lệ.' });
      return;
    }

    const sanitizedRoomId = sanitizeP2PRoomId(payload.roomId);
    if (activeRoomId && activeRoomId !== sanitizedRoomId) {
      fileShare.clearRoomFiles();
    }

    IntentionalRoomClose = true;
    destroyActivePeerResources();
    IntentionalRoomClose = false;
    const mySession = startSession();

    activeRoomId = sanitizedRoomId;
    activeNickname = sanitizeNickname(payload.nickname);
    activeUserId =
      typeof payload.userId === 'string' && payload.userId.trim()
        ? payload.userId.trim().slice(0, 64)
        : activeUserId || createUuid();

    const hostPeerId = buildHostPeerId(sanitizedRoomId);

    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const claimedHostNode = await acquirePeer(hostPeerId, mySession);
        destroyActivePeerResources();
        peerNode = claimedHostNode;
        role = 'host';
        joinedSession = mySession;
        watchHostId(claimedHostNode);
        currentHostSocketId = socketId;
        hostCoordinator = new P2PRoomCoordinator(sanitizedRoomId, nowFn);

        claimedHostNode.onIncomingConnection((conn) => {
          attachIncomingGuestConnection(conn);
        });

        const rawJoinAck = (await executeCoordinatorAction(socketId, 'room:join', [
          {
            roomId: sanitizedRoomId,
            userId: activeUserId,
            nickname: activeNickname,
          },
        ])) as RoomJoinAck;

        ack?.(mapRpcAckForLocalClient('room:join', rawJoinAck) as RoomJoinAck);
        return;
      } catch (err) {
        const driverErr = err as PeerDriverError;
        if (driverErr?.type === 'unavailable-id') {
          try {
            const guestAck = await connectAsGuestToHost(sanitizedRoomId, 'initial-join');
            ack?.(mapRpcAckForLocalClient('room:join', guestAck) as RoomJoinAck);
            return;
          } catch {
            // Host may have been mid-failover; retry loop will re-attempt claiming host or rejoining
            await new Promise((r) => setTimeout(r, [25, 300, 1000, 0][attempt]));
            if (mySession === session) continue;
          }
        }
        if (mySession === session) console.warn('[P2PSocket] Could not join the room:', err);
        giveUpJoining(mySession);
        ack?.({ ok: false, error: 'Không kết nối được vào phòng. Vui lòng kiểm tra mạng rồi thử lại.' });
        return;
      }
    }

    giveUpJoining(mySession);
    ack?.({ ok: false, error: 'Chủ phòng đang mất kết nối. Vui lòng thử lại sau khoảng một phút.' });
  };

  const leaveCurrentRoomCleanly = async (): Promise<void> => {
    IntentionalRoomClose = true;
    startSession();
    const prevRole = role;
    clearAutoAdvance();
    role = 'idle';
    const prevRoomId = activeRoomId;
    activeRoomId = null;

    if (prevRole === 'host' && hostCoordinator && prevRoomId) {
      const removed = hostCoordinator.removeParticipant(socketId);
      const snapAfterLeave = hostCoordinator.getSnapshot();
      if (removed) broadcastFromHost('video:state-updated', snapAfterLeave.videoState);
      for (const conn of guestConnectionsBySocketId.values()) {
        if (removed) {
          if (removed.wasInVoice) {
            conn.send({
              kind: 'server:event',
              event: 'voice:peer-left',
              payload: {
                socketId,
                userId: removed.participant.userId,
                nickname: removed.participant.nickname,
              },
              replicaSnapshot: snapAfterLeave,
            } satisfies P2PWireMessage);
          }
          if (removed.wasTabStreamer) {
            conn.send({
              kind: 'server:event',
              event: 'tab-audio:stopped',
              payload: { streamerSocketId: socketId },
              replicaSnapshot: snapAfterLeave,
            } satisfies P2PWireMessage);
          }
          conn.send({
            kind: 'server:event',
            event: 'chat:message',
            payload: removed.systemMessage,
            replicaSnapshot: snapAfterLeave,
          } satisfies P2PWireMessage);
        }
        conn.send({
          kind: 'host:stepping-down',
          formerHostSocketId: socketId,
          snapshot: snapAfterLeave,
        } satisfies P2PWireMessage);
      }
    } else if (prevRole === 'guest' && hostConnection && hostConnection.open) {
      const reqId = `leave-${randomId(8)}`;
      hostConnection.send({
        kind: 'rpc:request',
        reqId,
        fromSocketId: socketId,
        event: 'room:leave',
        args: [],
      } satisfies P2PWireMessage);
    }

    lastKnownSnapshot = null;
    currentHostSocketId = null;
    destroyActivePeerResources();
    fileShare.clearRoomFiles();
  };

  const socketObj = {
    get id() {
      return socketId;
    },
    get connected() {
      return isConnected;
    },
    get disconnected() {
      return !isConnected;
    },
    getRole() {
      return role;
    },
    getFileShareController() {
      return fileShare;
    },
    on(event: string, listener: AnyListener) {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(listener);
      return socketObj;
    },
    once(event: string, listener: AnyListener) {
      const wrapper: AnyListener = (...args: unknown[]) => {
        socketObj.off(event, wrapper);
        listener(...args);
      };
      return socketObj.on(event, wrapper);
    },
    off(event: string, listener?: AnyListener) {
      if (!listener) {
        listeners.delete(event);
        return socketObj;
      }
      listeners.get(event)?.delete(listener);
      return socketObj;
    },
    removeListener(event: string, listener?: AnyListener) {
      return socketObj.off(event, listener);
    },
    removeAllListeners(event?: string) {
      if (event) {
        listeners.delete(event);
      } else {
        listeners.clear();
      }
      return socketObj;
    },
    connect() {
      if (!isConnected) {
        isConnected = true;
        IntentionalRoomClose = false;
        queueMicrotask(() => {
          if (isConnected) {
            emitLocalEvent('connect');
          }
        });
      }
      return socketObj;
    },
    disconnect() {
      const wasConnected = isConnected;
      isConnected = false;
      void leaveCurrentRoomCleanly();
      fileShare.destroy();
      if (wasConnected) {
        emitLocalEvent('disconnect', 'io client disconnect');
      }
      return socketObj;
    },
    close() {
      return socketObj.disconnect();
    },
    emit(event: keyof ClientToServerEvents, ...rawArgs: unknown[]) {
      const maybeAck = extractAck<unknown>(rawArgs[0], rawArgs[1]);
      const serializableArgs = rawArgs.filter((a) => typeof a !== 'function');

      if (event === 'room:join') {
        void joinRoomP2P(
          (serializableArgs[0] ?? {}) as RoomJoinPayload,
          maybeAck as ((res: RoomJoinAck) => void) | undefined
        );
        return socketObj;
      }

      if (event === 'room:leave') {
        void leaveCurrentRoomCleanly().then(() => {
          maybeAck?.({ ok: true });
        });
        return socketObj;
      }

      // Before joining any room, answer sync:ping directly with local clock
      if (event === 'sync:ping' && role === 'idle') {
        const payload = (serializableArgs[0] ?? {}) as SyncPingPayload;
        const clientSendMs =
          typeof payload.clientSendMs === 'number' && Number.isFinite(payload.clientSendMs)
            ? payload.clientSendMs
            : nowFn();
        const pong: SyncPongPayload = { clientSendMs, serverNowMs: nowFn() };
        queueMicrotask(() => {
          maybeAck?.(pong);
          emitLocalEvent('sync:pong', pong);
        });
        return socketObj;
      }

      if (role === 'host' && hostCoordinator) {
        void executeCoordinatorAction(socketId, event, serializableArgs).then((rawRes) => {
          const mappedAck = mapRpcAckForLocalClient(event, rawRes);
          maybeAck?.(mappedAck);
          if (changesSnapshot(event)) {
            syncReplicaToAllGuests();
          }
        });
        return socketObj;
      }

      // Normalize local blob URLs in queue:add before sending over wire from Guest to Host
      if (event === 'queue:add' && serializableArgs[0] && typeof serializableArgs[0] === 'object') {
        const qPayload = serializableArgs[0] as QueueAddPayload;
        serializableArgs[0] = {
          ...qPayload,
          url: fileShare.toCanonicalUrl(qPayload.url),
        };
      }

      const reqId = `req-${randomId(10)}`;
      const isChat = event === 'chat:send';
      if (maybeAck || isChat) {
        pendingAcks.set(reqId, { event, resend: isChat ? serializableArgs : undefined, settle: (rawRes) => {
          if (event.startsWith('whiteboard:') && lastKnownSnapshot) {
            const ack = rawRes as WhiteboardActionAck;
            if (ack?.whiteboard && ack.whiteboard.updatedAt >= (lastKnownSnapshot.whiteboard?.updatedAt ?? 0)) {
              lastKnownSnapshot.whiteboard = cloneRoomWhiteboard(ack.whiteboard);
            }
          }
          maybeAck?.(mapRpcAckForLocalClient(event, rawRes));
        } });
      }

      if (role === 'guest' && hostConnection && !failoverInProgress) {
        hostConnection.send({
          kind: 'rpc:request',
          reqId,
          fromSocketId: socketId,
          event,
          args: serializableArgs,
        } satisfies P2PWireMessage);
        return socketObj;
      }

      if (failoverInProgress || (role === 'guest' && activeRoomId)) {
        // Answered late, a clock sample or a cursor position would only mislead.
        if (event === 'sync:ping' || event === 'whiteboard:cursor') {
          pendingAcks.delete(reqId);
          return socketObj;
        }
        pendingRpcDuringFailover.push({
          reqId,
          event,
          args: serializableArgs,
        });
        return socketObj;
      }

      maybeAck?.({ ok: false, error: 'Chưa tham gia phòng nghe nhạc.' });
      return socketObj;
    },
  };

  if (options.autoConnect !== false) {
    socketObj.connect();
  }

  return socketObj as unknown as P2PVirtualSocket;
}
