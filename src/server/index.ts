import { TEAM_FILE_MAX_BYTES, validateTeamFileMeta } from '../shared/teamFileValidation.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { Server as SocketIOServer } from 'socket.io';
import { buildMeetingActionAck } from '../shared/meetingMinutesEngine.js';
import { buildWhiteboardActionAck } from '../shared/whiteboardEngine.js';
import type {
  ClientToServerEvents,
  MeetingActionAck,
  MeetingStartPayload,
  MeetingStopPayload,
  ServerToClientEvents,
  VoiceSignalReceivePayload,
  VoiceSignalSendPayload,
  WebRTCSignalData,
  WhiteboardActionAck,
} from '../shared/types.js';
import { type AudioProxyOptions, createAudioProxyHandler } from './audioProxy.js';
import { ensureDemoTracks } from './demoTracks.js';
import {
  type LinkResolverOptions,
  LinkResolutionError,
  resolveMusicLink,
} from './linkResolver.js';
import {
  type PlaylistResolverOptions,
  resolvePlaylistOrLinks,
} from './playlistResolver.js';
import {
  createSoundCloudAudioStreamHandler,
  type SoundCloudAudioStreamOptions,
} from './soundCloudAudioStream.js';
import { RoomStore } from './roomStore.js';
import {
  createYouTubeAudioStreamHandler,
  type YouTubeAudioStreamOptions,
} from './youtubeAudioStream.js';

export interface AppServerOptions {
  demoTracksDir?: string;
  uploadsDir?: string;
  clientDistDir?: string;
  dev?: boolean;
  linkResolverOptions?: LinkResolverOptions;
  playlistResolverOptions?: PlaylistResolverOptions;
  audioProxyOptions?: AudioProxyOptions;
  autoAdvanceGraceMs?: number;
  soundCloudAudioOptions?: SoundCloudAudioStreamOptions;
  youtubeAudioOptions?: YouTubeAudioStreamOptions;
}

export interface AppServerInstance {
  app: Express;
  httpServer: http.Server;
  io: SocketIOServer<ClientToServerEvents, ServerToClientEvents>;
  roomStore: RoomStore;
  start: (port?: number, host?: string) => Promise<{ port: number; url: string }>;
  close: () => Promise<void>;
}

const ALLOWED_UPLOAD_EXTENSIONS = new Set([
  '.mp3',
  '.wav',
  '.m4a',
  '.ogg',
  '.aac',
  '.flac',
  '.opus',
  '.weba',
  '.webm',
]);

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

function sanitizeUploadTitle(originalName: string): string {
  const base = path.basename(originalName, path.extname(originalName));
  const cleaned = base.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned.slice(0, 120) || 'Tệp nhạc tải lên';
}

export function createAppServer(options: AppServerOptions = {}): AppServerInstance {
  const startedAtMs = Date.now();
  const demoTracksDir =
    options.demoTracksDir ?? path.resolve(process.cwd(), 'public', 'demo-tracks');
  const uploadsDir = options.uploadsDir ?? path.resolve(process.cwd(), 'uploads');
  const clientDistDir = options.clientDistDir ?? path.resolve(process.cwd(), 'dist', 'client');

  fs.mkdirSync(uploadsDir, { recursive: true });
  const demoTracks = ensureDemoTracks(demoTracksDir);

  const app = express();
  const httpServer = http.createServer(app);

  const io = new SocketIOServer<ClientToServerEvents, ServerToClientEvents>(httpServer, {
    cors: {
      origin: '*',
      methods: ['GET', 'POST'],
    },
  });

  const roomStore = new RoomStore({
    autoAdvanceGraceMs: options.autoAdvanceGraceMs,
    onAutoAdvance: ({ roomId, playback, queue }) => {
      io.to(roomId).emit('playback:updated', playback);
      io.to(roomId).emit('queue:updated', queue);
    },
  });

  app.use(cors());
  app.use(express.json({ limit: '1mb' }));

  // Static melodic demo WAV tracks with HTTP Range support
  app.use(
    '/demo-tracks',
    express.static(demoTracksDir, {
      acceptRanges: true,
      setHeaders: (res, filePath) => {
        if (filePath.toLowerCase().endsWith('.wav')) {
          res.setHeader('Content-Type', 'audio/wav');
        }
        res.setHeader('Access-Control-Allow-Origin', '*');
      },
    })
  );

  // Uploaded local audio files with HTTP Range support
  app.use(
    '/uploads',
    (req, res, next) => {
      res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox");
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (req.query.download === '1' || !/\.(png|jpe?g|gif|webp|bmp|pdf|mp3|wav|m4a|ogg|aac|flac|opus|weba|mp4|webm|mov)$/i.test(req.path)) {
        res.setHeader('Content-Disposition', 'attachment');
      }
      next();
    },
    express.static(uploadsDir, {
      acceptRanges: true,
      setHeaders: (res) => {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('X-Content-Type-Options', 'nosniff');
      },
    })
  );

  const teamUpload = multer({
    defParamCharset: 'utf8',
    storage: multer.diskStorage({
      destination: uploadsDir,
      filename: (_req, file, cb) => cb(null, crypto.randomUUID() + path.extname(file.originalname)),
    }),
    // Busboy signals the limit at equality. Validate the inclusive maximum below.
    limits: { fileSize: TEAM_FILE_MAX_BYTES + 1, files: 1 },
    fileFilter: (_req, file, cb) => {
      const meta = validateTeamFileMeta({ fileName: file.originalname, sizeBytes: 1 });
      if (!meta.ok) return cb(new Error(meta.error));
      file.originalname = meta.sanitizedFileName;
      cb(null, true);
    },
  }).single('file');

  app.post('/api/rooms/:roomId/share-file', (req, res) => {
    teamUpload(req, res, (err) => {
      if (err || !req.file) {
        const large = err?.code === 'LIMIT_FILE_SIZE';
        return res.status(large ? 413 : 400).json({
          ok: false, error: large ? 'Tệp vượt quá dung lượng tối đa 25MB.' : 'Tệp không hợp lệ.',
        });
      }
      const meta = validateTeamFileMeta({ fileName: req.file.originalname, sizeBytes: req.file.size });
      if (!meta.ok) {
        fs.unlink(req.file.path, () => {});
        return res.status(meta.statusCode).json({ ok: false, error: meta.error });
      }
      return res.status(201).json({
        ok: true, url: '/uploads/' + req.file.filename, fileName: meta.sanitizedFileName,
        mimeType: meta.mimeType, sizeBytes: req.file.size, fileKind: meta.fileKind,
      });
    });
  });

  // Configure multer for local audio uploads (max 30MB)
  const storage = multer.diskStorage({
    destination: (_req, _file, cb) => {
      cb(null, uploadsDir);
    },
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase();
      const safeExt = ALLOWED_UPLOAD_EXTENSIONS.has(ext) ? ext : '.mp3';
      const safeSlug =
        path
          .basename(file.originalname, path.extname(file.originalname))
          .toLowerCase()
          .replace(/[^a-z0-9-_]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 48) || 'audio';
      const uniquePrefix = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
      cb(null, `${uniquePrefix}-${safeSlug}${safeExt}`);
    },
  });

  const uploadMiddleware = multer({
    storage,
    limits: {
      fileSize: 30 * 1024 * 1024,
      files: 1,
    },
    fileFilter: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase();
      const mimeOk = typeof file.mimetype === 'string' && file.mimetype.toLowerCase().startsWith('audio/');
      const extOk = ALLOWED_UPLOAD_EXTENSIONS.has(ext);
      if (mimeOk || extOk) {
        cb(null, true);
      } else {
        cb(new Error('Định dạng tệp không hợp lệ. Chỉ chấp nhận các tệp âm thanh (.mp3, .wav, .m4a, .ogg, .aac, .flac).'));
      }
    },
  });

  // REST Endpoints
  app.get('/api/health', (_req: Request, res: Response) => {
    res.status(200).json({
      ok: true,
      rooms: roomStore.getRoomCount(),
      uptimeSec: Math.floor((Date.now() - startedAtMs) / 1000),
    });
  });

  app.get('/api/demo-tracks', (_req: Request, res: Response) => {
    res.status(200).json({
      ok: true,
      tracks: demoTracks,
    });
  });

  app.post('/api/rooms', (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { roomId?: string; name?: string; nickname?: string };
    const defaultName =
      typeof body.name === 'string' && body.name.trim()
        ? body.name.trim()
        : typeof body.nickname === 'string' && body.nickname.trim()
          ? `Phòng của ${body.nickname.trim().slice(0, 32)}`
          : undefined;
    const room = roomStore.createRoom({
      roomId: body.roomId,
      name: defaultName,
    });
    res.status(201).json({
      ok: true,
      roomId: room.roomId,
      room,
    });
  });

  app.get('/api/rooms/:roomId', (req: Request, res: Response) => {
    const room = roomStore.getRoomSnapshot(String(req.params.roomId ?? ''));
    if (!room) {
      res.status(404).json({ ok: false, error: 'Không tìm thấy phòng nghe nhạc.' });
      return;
    }
    res.status(200).json({ ok: true, room });
  });

  app.post('/api/resolve-link', async (req: Request, res: Response) => {
    const url = typeof req.body?.url === 'string' ? req.body.url : '';
    try {
      const track = await resolveMusicLink(url, options.linkResolverOptions);
      res.status(200).json({ ok: true, track });
    } catch (err) {
      if (err instanceof LinkResolutionError) {
        res.status(err.statusCode).json({ ok: false, error: err.message });
        return;
      }
      res.status(400).json({ ok: false, error: 'Không thể phân tích đường dẫn nhạc.' });
    }
  });

  app.post('/api/resolve-playlist', async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as {
      input?: unknown;
      url?: unknown;
      urls?: unknown;
      text?: unknown;
    };
    const rawInput = Array.isArray(body.urls)
      ? body.urls.filter((item): item is string => typeof item === 'string').join('\n')
      : typeof body.input === 'string'
        ? body.input
        : typeof body.url === 'string'
          ? body.url
          : typeof body.text === 'string'
            ? body.text
            : '';

    try {
      const result = await resolvePlaylistOrLinks(rawInput, {
        fetchFn: options.playlistResolverOptions?.fetchFn ?? options.linkResolverOptions?.fetchFn,
        ...options.playlistResolverOptions,
      });
      res.status(200).json(result);
    } catch (err) {
      if (err instanceof LinkResolutionError) {
        res.status(err.statusCode || 400).json({ ok: false, error: err.message });
        return;
      }
      res.status(400).json({ ok: false, error: 'Không thể giải mã danh sách nhạc.' });
    }
  });

  app.get('/api/proxy-audio', createAudioProxyHandler(options.audioProxyOptions));
  app.get('/api/soundcloud-audio', createSoundCloudAudioStreamHandler(options.soundCloudAudioOptions));
  app.get('/api/youtube-audio', createYouTubeAudioStreamHandler(options.youtubeAudioOptions));

  app.post('/api/rooms/:roomId/upload', (req: Request, res: Response) => {
    const roomId = String(req.params.roomId ?? '');
    roomStore.createRoom({ roomId });

    uploadMiddleware.single('file')(req, res, (err: unknown) => {
      if (err) {
        if (err instanceof multer.MulterError) {
          const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
          const msg =
            err.code === 'LIMIT_FILE_SIZE'
              ? 'Tệp tải lên vượt quá dung lượng tối đa 30MB.'
              : `Lỗi tải tệp: ${err.message}`;
          res.status(status).json({ ok: false, error: msg });
          return;
        }
        const message = err instanceof Error ? err.message : 'Không thể tải tệp âm thanh lên.';
        res.status(400).json({ ok: false, error: message });
        return;
      }

      if (!req.file) {
        res.status(400).json({ ok: false, error: 'Vui lòng đính kèm tệp âm thanh.' });
        return;
      }

      const url = `/uploads/${req.file.filename}`;
      const title = sanitizeUploadTitle(req.file.originalname);
      res.status(201).json({
        ok: true,
        url,
        title,
      });
    });
  });

  // Socket.IO Real-Time Sync, Chat & WebRTC Signaling
  const roomQueueAddLocks = new Map<string, Promise<void>>();
  const roomAutoAdvanceGuard = new Map<string, { trackId: string; advancedAtMs: number }>();

  io.on('connection', (socket) => {
    const cleanupSocketMembership = () => {
      const removed = roomStore.removeSocket(socket.id);
      if (!removed) return;

      void socket.leave(removed.roomId);
      const video = roomStore.getRoomSnapshot(removed.roomId)?.videoState;
      if (video) socket.to(removed.roomId).emit('video:state-updated', video);

      if (removed.wasInVoice) {
        socket.to(removed.roomId).emit('voice:peer-left', {
          socketId: socket.id,
          userId: removed.participant.userId,
          nickname: removed.participant.nickname,
        });
      }

      if (removed.wasTabStreamer) {
        io.to(removed.roomId).emit('tab-audio:stopped', {
          streamerSocketId: socket.id,
        });
      }

      if (removed.playbackChanged) {
        io.to(removed.roomId).emit('queue:updated', removed.queue);
        io.to(removed.roomId).emit('playback:updated', removed.playback);
      }

      io.to(removed.roomId).emit('room:participants', removed.participants);
      io.to(removed.roomId).emit('chat:message', removed.systemMessage);
    };

    socket.on('room:join', (payload, ack) => {
      try {
        if (!payload || typeof payload.roomId !== 'string' || !payload.roomId.trim()) {
          ack?.({ ok: false, error: 'Mã phòng không hợp lệ.' });
          return;
        }

        const existingRoomId = roomStore.getSocketRoomId(socket.id);
        if (existingRoomId) {
          cleanupSocketMembership();
        }

        const joined = roomStore.joinRoom({
          socketId: socket.id,
          roomId: payload.roomId,
          userId: payload.userId,
          nickname: payload.nickname,
        });

        void socket.join(joined.room.roomId);

        socket.emit('room:state', joined.room);
        const avatars = roomStore.getAvatars(joined.room.roomId);
        if (Object.keys(avatars).length > 0) socket.emit('room:avatars', avatars);
        socket.to(joined.room.roomId).emit('room:participants', joined.room.participants);
        socket.to(joined.room.roomId).emit('chat:message', joined.systemMessage);

        if (
          joined.activeTabStreamerSocketId &&
          joined.activeTabStreamerSocketId !== socket.id
        ) {
          io.to(joined.activeTabStreamerSocketId).emit('tab-audio:peer-joined', {
            listenerSocketId: socket.id,
            listenerNickname: joined.participant.nickname,
          });
        }

        ack?.({
          ok: true,
          room: joined.room,
          userId: joined.participant.userId,
          socketId: socket.id,
        });
      } catch {
        ack?.({ ok: false, error: 'Không thể tham gia phòng nghe nhạc.' });
      }
    });

    socket.on('room:leave', (maybeAck?: unknown) => {
      const ack = extractAck<{ ok: boolean }>(maybeAck);
      cleanupSocketMembership();
      ack?.({ ok: true });
    });

    socket.on('room:nickname', (payload, ack) => {
      const updated = roomStore.updateNickname(socket.id, payload?.nickname);
      if (!updated) {
        ack?.({ ok: false, error: 'Bạn chưa ở trong phòng nào.' });
        return;
      }
      const video = roomStore.getRoomSnapshot(updated.roomId)?.videoState;
      if (video) io.to(updated.roomId).emit('video:state-updated', video);
      io.to(updated.roomId).emit('room:participants', updated.participants);
      ack?.({ ok: true, nickname: updated.nickname });
    });

    socket.on('room:set-control-mode', (payload, ack) => {
      const res = roomStore.setControlMode(socket.id, payload?.controlMode);
      if (!res.ok) {
        ack?.({ ok: false, error: res.error });
        return;
      }
      io.to(res.roomId).emit('room:control-mode', {
        controlMode: res.controlMode,
        updatedBy: res.updatedBy,
      });
      io.to(res.roomId).emit('room:state', res.room);
      ack?.({ ok: true, controlMode: res.controlMode });
    });

    socket.on('room:set-theme', (payload, ack) => {
      const res = roomStore.setRoomTheme(socket.id, payload);
      if (!res.ok) {
        ack?.({ ok: false, error: res.error });
        return;
      }
      io.to(res.roomId).emit('room:theme', { roomTheme: res.roomTheme });
      ack?.({ ok: true, roomTheme: res.roomTheme });
    });

    socket.on('room:set-avatar', (payload, ack) => {
      const res = roomStore.setAvatar(socket.id, payload?.avatar);
      if (!res.ok) {
        ack?.({ ok: false, error: res.error });
        return;
      }
      io.to(res.roomId).emit('room:avatars', { [socket.id]: res.avatar });
      ack?.({ ok: true });
    });

    socket.on('room:set-role', (payload, ack) => {
      const res = roomStore.setParticipantRole(
        socket.id,
        {
          targetSocketId: payload?.targetSocketId,
          targetUserId: payload?.targetUserId,
        },
        payload?.role
      );
      if (!res.ok) {
        ack?.({ ok: false, error: res.error });
        return;
      }
      io.to(res.roomId).emit('room:participants', res.participants);
      ack?.({ ok: true, participants: res.participants });
    });

    socket.on('sync:ping', (payload, ack) => {
      const clientSendMs =
        typeof payload?.clientSendMs === 'number' && Number.isFinite(payload.clientSendMs)
          ? payload.clientSendMs
          : Date.now();
      const pong = {
        clientSendMs,
        serverNowMs: Date.now(),
      };
      ack?.(pong);
      socket.emit('sync:pong', pong);
    });

    socket.on('queue:add', (payload, ack) => {
      const roomId = roomStore.getSocketRoomId(socket.id);
      if (!roomId) {
        ack?.({ ok: false, error: 'Bạn cần vào phòng trước khi thêm nhạc.' });
        return;
      }

      const perm = roomStore.canControlPlayback(socket.id);
      if (!perm.ok) {
        ack?.({ ok: false, error: perm.error });
        return;
      }

      const prevLock = roomQueueAddLocks.get(roomId) ?? Promise.resolve();
      const nextLock = prevLock
        .catch(() => {})
        .then(async () => {
          try {
            const currentRoomId = roomStore.getSocketRoomId(socket.id);
            if (!currentRoomId || currentRoomId !== roomId) {
              ack?.({ ok: false, error: 'Bạn cần vào phòng trước khi thêm nhạc.' });
              return;
            }
            const currentPerm = roomStore.canControlPlayback(socket.id);
            if (!currentPerm.ok) {
              ack?.({ ok: false, error: currentPerm.error });
              return;
            }

            const resolved = await resolveMusicLink(
              payload?.url ?? '',
              options.linkResolverOptions
            );
            if (typeof payload?.title === 'string' && payload.title.trim()) {
              resolved.title = payload.title.trim().slice(0, 160);
            }
            if (typeof payload?.artist === 'string' && payload.artist.trim()) {
              resolved.artist = payload.artist.trim().slice(0, 100);
            }
            if (typeof payload?.thumbnailUrl === 'string' && payload.thumbnailUrl.trim()) {
              resolved.thumbnailUrl = payload.thumbnailUrl.trim();
            }
            if (
              typeof payload?.durationSec === 'number' &&
              Number.isFinite(payload.durationSec) &&
              payload.durationSec > 0
            ) {
              resolved.durationSec = payload.durationSec;
            }

            const result = roomStore.addTrack(socket.id, resolved, {
              playNow: Boolean(payload?.playNow),
            });

            if (!result) {
              ack?.({ ok: false, error: 'Không thể thêm bài nhạc vào phòng.' });
              return;
            }

            if (result.stoppedTabStreamerSocketId) {
              io.to(result.roomId).emit('tab-audio:stopped', {
                streamerSocketId: result.stoppedTabStreamerSocketId,
              });
              const snap = roomStore.getRoomSnapshot(result.roomId);
              if (snap) {
                io.to(result.roomId).emit('room:participants', snap.participants);
              }
            }

            io.to(result.roomId).emit('queue:updated', result.queue);
            if (result.startedImmediately) {
              io.to(result.roomId).emit('playback:updated', result.playback);
            }

            ack?.({
              ok: true,
              track: result.track,
              playback: result.playback,
              queue: result.queue,
            });
          } catch (err) {
            const message =
              err instanceof LinkResolutionError
                ? err.message
                : 'Đường dẫn nhạc không hợp lệ.';
            ack?.({ ok: false, error: message });
          }
        })
        .finally(() => {
          if (roomQueueAddLocks.get(roomId) === nextLock) {
            roomQueueAddLocks.delete(roomId);
          }
        });

      roomQueueAddLocks.set(roomId, nextLock);
    });

    socket.on('queue:remove', (payload, ack) => {
      const perm = roomStore.canControlPlayback(socket.id);
      if (!perm.ok) {
        ack?.({ ok: false, error: perm.error });
        return;
      }
      const res = roomStore.removeTrack(socket.id, payload?.trackId ?? '');
      if (!res) {
        ack?.({ ok: false });
        return;
      }
      io.to(res.roomId).emit('queue:updated', res.queue);
      ack?.({ ok: true });
    });

    socket.on('queue:move', (payload, ack) => {
      const perm = roomStore.canControlPlayback(socket.id);
      if (!perm.ok) {
        ack?.({ ok: false, error: perm.error });
        return;
      }
      const res = roomStore.moveTrack(socket.id, payload?.trackId, payload?.toIndex);
      if (!res) {
        ack?.({ ok: false, error: 'Không tìm thấy bài nhạc trong hàng chờ.' });
        return;
      }
      io.to(res.roomId).emit('queue:updated', res.queue);
      ack?.({ ok: true });
    });

    socket.on('queue:play-track', (payload, ack) => {
      const perm = roomStore.canControlPlayback(socket.id);
      if (!perm.ok) {
        ack?.({ ok: false, error: perm.error });
        return;
      }
      const res = roomStore.playTrackFromQueue(socket.id, payload?.trackId ?? '');
      if (!res) {
        ack?.({ ok: false, error: 'Không tìm thấy bài nhạc trong hàng chờ.' });
        return;
      }
      io.to(res.roomId).emit('queue:updated', res.queue);
      io.to(res.roomId).emit('playback:updated', res.playback);
      ack?.({ ok: true, playback: res.playback });
    });

    socket.on('playback:play', (arg1?: unknown, arg2?: unknown) => {
      const ack = extractAck<{
        ok: boolean;
        playback?: import('../shared/types.js').PlaybackState;
        error?: string;
      }>(arg1, arg2);
      const perm = roomStore.canControlPlayback(socket.id);
      if (!perm.ok) {
        ack?.({ ok: false, error: perm.error });
        return;
      }
      const pos =
        arg1 && typeof arg1 === 'object' && 'positionSec' in arg1
          ? (arg1 as { positionSec?: number }).positionSec
          : undefined;
      const res = roomStore.play(socket.id, pos);
      if (!res) {
        ack?.({ ok: false });
        return;
      }
      if (res.queueChanged) {
        io.to(res.roomId).emit('queue:updated', res.queue);
      }
      io.to(res.roomId).emit('playback:updated', res.playback);
      ack?.({ ok: true, playback: res.playback });
    });

    socket.on('playback:pause', (arg1?: unknown, arg2?: unknown) => {
      const ack = extractAck<{
        ok: boolean;
        playback?: import('../shared/types.js').PlaybackState;
        error?: string;
      }>(arg1, arg2);
      const perm = roomStore.canControlPlayback(socket.id);
      if (!perm.ok) {
        ack?.({ ok: false, error: perm.error });
        return;
      }
      const pos =
        arg1 && typeof arg1 === 'object' && 'positionSec' in arg1
          ? (arg1 as { positionSec?: number }).positionSec
          : undefined;
      const res = roomStore.pause(socket.id, pos);
      if (!res) {
        ack?.({ ok: false });
        return;
      }
      io.to(res.roomId).emit('playback:updated', res.playback);
      ack?.({ ok: true, playback: res.playback });
    });

    socket.on('playback:seek', (payload, ack) => {
      const perm = roomStore.canControlPlayback(socket.id);
      if (!perm.ok) {
        ack?.({ ok: false, error: perm.error });
        return;
      }
      const res = roomStore.seek(socket.id, Number(payload?.positionSec ?? 0));
      if (!res) {
        ack?.({ ok: false });
        return;
      }
      io.to(res.roomId).emit('playback:updated', res.playback);
      ack?.({ ok: true, playback: res.playback });
    });

    socket.on('playback:next', (arg1?: unknown, arg2?: unknown) => {
      const ack = extractAck<{
        ok: boolean;
        playback?: import('../shared/types.js').PlaybackState;
        error?: string;
      }>(arg1, arg2);
      const perm = roomStore.canControlPlayback(socket.id);
      if (!perm.ok) {
        ack?.({ ok: false, error: perm.error });
        return;
      }
      const res = roomStore.skipNext(socket.id);
      if (!res) {
        ack?.({ ok: false });
        return;
      }
      io.to(res.roomId).emit('queue:updated', res.queue);
      io.to(res.roomId).emit('playback:updated', res.playback);
      ack?.({ ok: true, playback: res.playback });
    });

    socket.on('playback:set-repeat', (payload, ack) => {
      const perm = roomStore.canControlPlayback(socket.id);
      if (!perm.ok) {
        ack?.({ ok: false, error: perm.error });
        return;
      }
      const res = roomStore.setRepeatOne(socket.id, payload?.repeatOne);
      if (!res) {
        ack?.({ ok: false });
        return;
      }
      io.to(res.roomId).emit('playback:repeat', { repeatOne: res.repeatOne });
      ack?.({ ok: true, repeatOne: res.repeatOne });
    });

    socket.on('playback:ended', (payload, ack) => {
      const requestedTrackId = payload?.trackId ?? '';
      const roomId = roomStore.getSocketRoomId(socket.id);
      if (roomId && requestedTrackId) {
        const guard = roomAutoAdvanceGuard.get(roomId);
        if (
          guard &&
          guard.trackId === requestedTrackId &&
          Date.now() - guard.advancedAtMs < 800
        ) {
          const snap = roomStore.getRoomSnapshot(roomId);
          const curDur = snap?.playback.currentTrack?.durationSec;
          if (
            snap &&
            snap.playback.positionSec < 1 &&
            (typeof curDur !== 'number' || curDur <= 0 || curDur > 1.5)
          ) {
            ack?.({ ok: true, advanced: false, playback: snap.playback });
            return;
          }
        }
      }

      const res = roomStore.handleTrackEnded(socket.id, requestedTrackId);
      if (!res) {
        ack?.({ ok: false, advanced: false });
        return;
      }
      if (res.advanced) {
        if (res.playback.currentTrack) {
          roomAutoAdvanceGuard.set(res.roomId, {
            trackId: res.playback.currentTrack.id,
            advancedAtMs: Date.now(),
          });
        } else {
          roomAutoAdvanceGuard.delete(res.roomId);
        }
        io.to(res.roomId).emit('queue:updated', res.queue);
        io.to(res.roomId).emit('playback:updated', res.playback);
      }
      ack?.({ ok: true, advanced: res.advanced, playback: res.playback });
    });

    socket.on('library:sync', (payload, ack) => {
      const roomId = roomStore.getSocketRoomId(socket.id);
      if (!roomId) {
        ack?.({ ok: false });
        return;
      }
      socket.to(roomId).emit('library:sync', payload);
      ack?.({ ok: true });
    });

    socket.on('file:share', (payload, ack) => {
      const res = roomStore.shareFile(socket.id, payload);
      if (!res) return ack?.({ ok: false, error: 'Không thể chia sẻ tệp.' });
      const { file, message, sharedFiles } = res;
      io.to(res.roomId).emit('chat:message', message);
      io.to(res.roomId).emit('file:shared', { file, message, sharedFiles });
      ack?.({ ok: true, file, message, sharedFiles });
    });

    socket.on('chat:send', (payload, ack) => {
      const res = roomStore.addChatMessage(socket.id, payload?.text ?? '');
      if (!res) {
        ack?.({ ok: false, error: 'Tin nhắn trống hoặc chưa tham gia phòng.' });
        return;
      }
      io.to(res.roomId).emit('chat:message', res.message);
      ack?.({ ok: true, message: res.message });
    });

    socket.on('chat:react', (payload, ack) => {
      const res = roomStore.createReaction(socket.id, payload?.emoji ?? '');
      if (!res) {
        ack?.({ ok: false });
        return;
      }
      io.to(res.roomId).emit('chat:reaction', res.reaction);
      ack?.({ ok: true, reaction: res.reaction });
    });

    socket.on('voice:join', (arg1?: unknown, arg2?: unknown) => {
      const ack = extractAck<import('../shared/types.js').VoiceJoinAck>(arg1, arg2);
      const initialState =
        arg1 && typeof arg1 === 'object'
          ? (arg1 as { isMuted?: boolean; isDeafened?: boolean })
          : undefined;
      const res = roomStore.joinVoice(socket.id, initialState);
      if (!res) {
        ack?.({ ok: false, peerSocketIds: [], peers: [], error: 'Bạn chưa tham gia phòng.' });
        return;
      }

      socket.to(res.roomId).emit('voice:peer-joined', {
        socketId: socket.id,
        userId: res.participant.userId,
        nickname: res.participant.nickname,
      });
      io.to(res.roomId).emit('room:participants', res.participants);

      ack?.({
        ok: true,
        peerSocketIds: res.existingPeers.map((p) => p.socketId),
        peers: res.existingPeers,
      });
    });

    socket.on('voice:leave', (arg1?: unknown, arg2?: unknown) => {
      const ack = extractAck<{ ok: boolean }>(arg1, arg2);
      const res = roomStore.leaveVoice(socket.id);
      if (!res) {
        ack?.({ ok: false });
        return;
      }
      if (res.wasInVoice) {
        socket.to(res.roomId).emit('voice:peer-left', {
          socketId: socket.id,
          userId: res.participant.userId,
          nickname: res.participant.nickname,
        });
      }
      io.to(res.roomId).emit('room:participants', res.participants);
      ack?.({ ok: true });
    });

    socket.on('voice:state', (payload, ack) => {
      const res = roomStore.updateVoiceState(socket.id, {
        isMuted: Boolean(payload?.isMuted),
        isDeafened: Boolean(payload?.isDeafened),
      });
      if (!res) {
        ack?.({ ok: false });
        return;
      }
      socket.to(res.roomId).emit('voice:peer-state', {
        socketId: socket.id,
        isMuted: res.participant.isMuted,
        isDeafened: res.participant.isDeafened,
      });
      io.to(res.roomId).emit('room:participants', res.participants);
      ack?.({ ok: true });
    });

    for (const event of ['video:camera-set', 'video:screen-start', 'video:screen-mode', 'video:screen-stop'] as const) {
      socket.on(event, (payload: unknown, ack?: (result: import('../shared/types.js').VideoResult) => void) => {
        const reply = typeof payload === 'function' ? payload : ack;
        const change = roomStore.videoCommand(socket.id, event, payload);
        if (!change) return reply?.({ ok: false });
        const { result, roomId, participant } = change;
        if (result.replacedSocketId) io.to(roomId).emit('video:screen-replaced', {
          previousPresenterSocketId: result.replacedSocketId,
          newPresenterSocketId: socket.id, newPresenterName: participant.nickname,
        });
        if (result.videoState) io.to(roomId).emit('video:state-updated', result.videoState);
        reply?.(result);
      });
    }

    socket.on('video:signal', (payload, ack) => {
      const targetSocketId = payload?.targetSocketId;
      if (typeof targetSocketId !== 'string' || !targetSocketId) {
        ack?.({ ok: false, error: 'Không rõ cần kết nối tới ai.' });
        return;
      }
      const sender = roomStore.canRelayInSameRoom(socket.id, targetSocketId);
      if (!sender) {
        ack?.({ ok: false, error: 'Người này không còn trong phòng.' });
        return;
      }
      const normalized = normalizeSignalData(payload);
      if (!normalized) {
        ack?.({ ok: false, error: 'Dữ liệu tín hiệu WebRTC không hợp lệ.' });
        return;
      }
      const outbound = {
        cameraStreamId: payload.cameraStreamId, screenStreamId: payload.screenStreamId,
        fromSocketId: socket.id,
        fromNickname: sender.nickname,
        signal: normalized,
        type: normalized.type,
        sdp: normalized.sdp,
        candidate: normalized.candidate,
      };
      io.to(targetSocketId).emit('video:signal', outbound);
      ack?.({ ok: true });
    });

    socket.on('voice:signal', (payload, ack) => {
      const targetSocketId = payload?.targetSocketId;
      if (typeof targetSocketId !== 'string' || !targetSocketId) {
        ack?.({ ok: false, error: 'Không rõ cần kết nối tới ai.' });
        return;
      }
      const sender = roomStore.canRelayInSameRoom(socket.id, targetSocketId);
      if (!sender) {
        ack?.({ ok: false, error: 'Người này không còn trong phòng.' });
        return;
      }
      const normalized = normalizeSignalData(payload);
      if (!normalized) {
        ack?.({ ok: false, error: 'Dữ liệu tín hiệu WebRTC không hợp lệ.' });
        return;
      }
      const outbound: VoiceSignalReceivePayload = {
        fromSocketId: socket.id,
        fromNickname: sender.nickname,
        signal: normalized,
        type: normalized.type,
        sdp: normalized.sdp,
        candidate: normalized.candidate,
      };
      io.to(targetSocketId).emit('voice:signal', outbound);
      ack?.({ ok: true });
    });

    socket.on('tab-audio:start', (arg1?: unknown, arg2?: unknown) => {
      const ack = extractAck<import('../shared/types.js').TabAudioStartAck>(arg1, arg2);
      const perm = roomStore.canControlPlayback(socket.id);
      if (!perm.ok) {
        ack?.({ ok: false, peerSocketIds: [], error: perm.error });
        return;
      }
      const title =
        arg1 && typeof arg1 === 'object' && 'title' in arg1
          ? (arg1 as { title?: string }).title
          : undefined;
      const res = roomStore.startTabAudio(socket.id, title);
      if (!res) {
        ack?.({ ok: false, peerSocketIds: [], error: 'Bạn chưa tham gia phòng.' });
        return;
      }

      if (res.previousStreamerSocketId) {
        io.to(res.roomId).emit('tab-audio:stopped', {
          streamerSocketId: res.previousStreamerSocketId,
        });
      }

      io.to(res.roomId).emit('tab-audio:started', {
        streamerSocketId: socket.id,
        streamerName: res.streamer.nickname,
        title: res.title,
      });
      io.to(res.roomId).emit('room:participants', res.participants);
      io.to(res.roomId).emit('playback:updated', res.playback);

      ack?.({
        ok: true,
        peerSocketIds: res.peerSocketIds,
      });
    });

    socket.on('tab-audio:stop', (arg1?: unknown, arg2?: unknown) => {
      const ack = extractAck<{ ok: boolean }>(arg1, arg2);
      const res = roomStore.stopTabAudio(socket.id);
      if (!res) {
        ack?.({ ok: false });
        return;
      }
      if (res.wasStreaming) {
        io.to(res.roomId).emit('tab-audio:stopped', {
          streamerSocketId: socket.id,
        });
        io.to(res.roomId).emit('room:participants', res.participants);
        io.to(res.roomId).emit('queue:updated', res.queue);
        io.to(res.roomId).emit('playback:updated', res.playback);
      }
      ack?.({ ok: true });
    });

    socket.on('tab-audio:signal', (payload, ack) => {
      const targetSocketId = payload?.targetSocketId;
      if (typeof targetSocketId !== 'string' || !targetSocketId) {
        ack?.({ ok: false, error: 'Không rõ cần kết nối tới ai.' });
        return;
      }
      const sender = roomStore.canRelayInSameRoom(socket.id, targetSocketId);
      if (!sender) {
        ack?.({ ok: false, error: 'Người này không còn trong phòng.' });
        return;
      }
      const normalized = normalizeSignalData(payload);
      if (!normalized) {
        ack?.({ ok: false, error: 'Dữ liệu tín hiệu Tab Audio không hợp lệ.' });
        return;
      }
      const outbound: VoiceSignalReceivePayload = {
        fromSocketId: socket.id,
        fromNickname: sender.nickname,
        signal: normalized,
        type: normalized.type,
        sdp: normalized.sdp,
        candidate: normalized.candidate,
      };
      io.to(targetSocketId).emit('tab-audio:signal', outbound);
      ack?.({ ok: true });
    });

    socket.on('meeting:start', (arg1?: unknown, arg2?: unknown) => {
      const ack = extractAck<MeetingActionAck>(arg1, arg2);
      const payload =
        arg1 && typeof arg1 === 'object' ? (arg1 as MeetingStartPayload) : undefined;
      const res = roomStore.startMeeting(socket.id, payload);
      if (!res.ok) {
        ack?.(buildMeetingActionAck(res));
        return;
      }
      io.to(res.roomId).emit('meeting:updated', res.meetingNotes);
      if (res.systemMessage) {
        io.to(res.roomId).emit('chat:message', res.systemMessage);
      }
      ack?.(buildMeetingActionAck(res));
    });

    socket.on('meeting:stop', (arg1?: unknown, arg2?: unknown) => {
      const ack = extractAck<MeetingActionAck>(arg1, arg2);
      const payload =
        arg1 && typeof arg1 === 'object' ? (arg1 as MeetingStopPayload) : undefined;
      const res = roomStore.stopMeeting(socket.id, payload);
      if (!res.ok) {
        ack?.(buildMeetingActionAck(res));
        return;
      }
      io.to(res.roomId).emit('meeting:updated', res.meetingNotes);
      if (res.systemMessage) {
        io.to(res.roomId).emit('chat:message', res.systemMessage);
      }
      ack?.(buildMeetingActionAck(res));
    });

    socket.on('meeting:entry-add', (arg1?: unknown, arg2?: unknown) => {
      const ack = extractAck<MeetingActionAck>(arg1, arg2);
      const res = roomStore.addMeetingEntry(socket.id, arg1);
      if (!res.ok) {
        ack?.(buildMeetingActionAck(res));
        return;
      }
      if (!res.deduplicated) {
        io.to(res.roomId).emit('meeting:updated', res.meetingNotes);
      }
      ack?.(buildMeetingActionAck(res));
    });

    socket.on('meeting:generate', (arg1?: unknown, arg2?: unknown) => {
      const ack = extractAck<MeetingActionAck>(arg1, arg2);
      const res = roomStore.generateMeetingMinutes(socket.id);
      if (!res.ok) {
        ack?.(buildMeetingActionAck(res));
        return;
      }
      io.to(res.roomId).emit('meeting:updated', res.meetingNotes);
      ack?.(buildMeetingActionAck(res));
    });

    socket.on('meeting:minutes-update', (arg1?: unknown, arg2?: unknown) => {
      const ack = extractAck<MeetingActionAck>(arg1, arg2);
      const res = roomStore.updateMeetingMinutes(socket.id, arg1);
      if (!res.ok) {
        ack?.(buildMeetingActionAck(res));
        return;
      }
      io.to(res.roomId).emit('meeting:updated', res.meetingNotes);
      ack?.(buildMeetingActionAck(res));
    });

    socket.on('meeting:clear', (arg1?: unknown, arg2?: unknown) => {
      const ack = extractAck<MeetingActionAck>(arg1, arg2);
      const res = roomStore.clearMeetingNotes(socket.id);
      if (!res.ok) {
        ack?.(buildMeetingActionAck(res));
        return;
      }
      io.to(res.roomId).emit('meeting:updated', res.meetingNotes);
      ack?.(buildMeetingActionAck(res));
    });

    socket.on('whiteboard:sync-state', (arg1?: unknown, arg2?: unknown) => {
      const ack = extractAck<WhiteboardActionAck>(arg1, arg2);
      const id = roomStore.getSocketRoomId(socket.id);
      const whiteboard = id && roomStore.getRoomSnapshot(id)?.whiteboard;
      ack?.(whiteboard ? { ok: true, whiteboard } : { ok: false });
    });

    socket.on('whiteboard:element-upsert', (arg1?: unknown, arg2?: unknown) => {
      const ack = extractAck<WhiteboardActionAck>(arg1, arg2);
      const payload = typeof arg1 === 'function' ? undefined : arg1;
      const res = roomStore.upsertWhiteboardElement(socket.id, payload);
      if (!res.ok) {
        ack?.(buildWhiteboardActionAck(res));
        return;
      }
      if (res.patch) {
        socket.to(res.roomId).emit('whiteboard:element-patch', res.patch);
        ack?.({ ok: true, element: res.patch.element });
        return;
      }
      io.to(res.roomId).emit('whiteboard:updated', res.whiteboard);
      ack?.(buildWhiteboardActionAck(res));
    });

    socket.on('whiteboard:element-delete', (arg1?: unknown, arg2?: unknown) => {
      const ack = extractAck<WhiteboardActionAck>(arg1, arg2);
      const payload = typeof arg1 === 'function' ? undefined : arg1;
      const res = roomStore.deleteWhiteboardElement(socket.id, payload);
      if (!res.ok) {
        ack?.(buildWhiteboardActionAck(res));
        return;
      }
      io.to(res.roomId).emit('whiteboard:updated', res.whiteboard);
      ack?.(buildWhiteboardActionAck(res));
    });

    socket.on('whiteboard:sticky-vote', (arg1?: unknown, arg2?: unknown) => {
      const ack = extractAck<WhiteboardActionAck>(arg1, arg2);
      const payload = typeof arg1 === 'function' ? undefined : arg1;
      const res = roomStore.voteWhiteboardSticky(socket.id, payload);
      if (!res.ok) {
        ack?.(buildWhiteboardActionAck(res));
        return;
      }
      io.to(res.roomId).emit('whiteboard:updated', res.whiteboard);
      ack?.(buildWhiteboardActionAck(res));
    });

    socket.on('whiteboard:sticky-resolve', (arg1?: unknown, arg2?: unknown) => {
      const ack = extractAck<WhiteboardActionAck>(arg1, arg2);
      const payload = typeof arg1 === 'function' ? undefined : arg1;
      const res = roomStore.resolveWhiteboardSticky(socket.id, payload);
      if (!res.ok) {
        ack?.(buildWhiteboardActionAck(res));
        return;
      }
      io.to(res.roomId).emit('whiteboard:updated', res.whiteboard);
      ack?.(buildWhiteboardActionAck(res));
    });

    socket.on('whiteboard:undo', (arg1?: unknown, arg2?: unknown) => {
      const ack = extractAck<WhiteboardActionAck>(arg1, arg2);
      const payload = typeof arg1 === 'function' ? undefined : arg1;
      const res = roomStore.undoWhiteboard(socket.id, payload);
      if (!res.ok) {
        ack?.(buildWhiteboardActionAck(res));
        return;
      }
      io.to(res.roomId).emit('whiteboard:updated', res.whiteboard);
      ack?.(buildWhiteboardActionAck(res));
    });

    socket.on('whiteboard:page-add', (arg1?: unknown, arg2?: unknown) => {
      const ack = extractAck<WhiteboardActionAck>(arg1, arg2);
      const payload = typeof arg1 === 'function' ? undefined : arg1;
      const res = roomStore.addWhiteboardPage(socket.id, payload);
      if (!res.ok) {
        ack?.(buildWhiteboardActionAck(res));
        return;
      }
      io.to(res.roomId).emit('whiteboard:updated', res.whiteboard);
      ack?.(buildWhiteboardActionAck(res));
    });

    socket.on('whiteboard:page-select', (arg1?: unknown, arg2?: unknown) => {
      const ack = extractAck<WhiteboardActionAck>(arg1, arg2);
      const payload = typeof arg1 === 'function' ? undefined : arg1;
      const res = roomStore.selectWhiteboardPage(socket.id, payload);
      if (!res.ok) {
        ack?.(buildWhiteboardActionAck(res));
        return;
      }
      io.to(res.roomId).emit('whiteboard:updated', res.whiteboard);
      ack?.(buildWhiteboardActionAck(res));
    });

    socket.on('whiteboard:page-delete', (arg1?: unknown, arg2?: unknown) => {
      const ack = extractAck<WhiteboardActionAck>(arg1, arg2);
      const payload = typeof arg1 === 'function' ? undefined : arg1;
      const res = roomStore.deleteWhiteboardPage(socket.id, payload);
      if (!res.ok) {
        ack?.(buildWhiteboardActionAck(res));
        return;
      }
      io.to(res.roomId).emit('whiteboard:updated', res.whiteboard);
      ack?.(buildWhiteboardActionAck(res));
    });

    socket.on('whiteboard:clear-page', (arg1?: unknown, arg2?: unknown) => {
      const ack = extractAck<WhiteboardActionAck>(arg1, arg2);
      const payload = typeof arg1 === 'function' ? undefined : arg1;
      const res = roomStore.clearWhiteboardPage(socket.id, payload);
      if (!res.ok) {
        ack?.(buildWhiteboardActionAck(res));
        return;
      }
      io.to(res.roomId).emit('whiteboard:updated', res.whiteboard);
      ack?.(buildWhiteboardActionAck(res));
    });

    socket.on('whiteboard:set-config', (arg1?: unknown, arg2?: unknown) => {
      const ack = extractAck<WhiteboardActionAck>(arg1, arg2);
      const payload = typeof arg1 === 'function' ? undefined : arg1;
      const res = roomStore.setWhiteboardConfig(socket.id, payload);
      if (!res.ok) {
        ack?.(buildWhiteboardActionAck(res));
        return;
      }
      io.to(res.roomId).emit('whiteboard:updated', res.whiteboard);
      if (res.systemMessage) {
        io.to(res.roomId).emit('chat:message', res.systemMessage);
      }
      ack?.(buildWhiteboardActionAck(res));
    });

    socket.on('whiteboard:cursor', (arg1?: unknown, arg2?: unknown) => {
      const ack = extractAck<{ ok: boolean }>(arg1, arg2);
      const payload = typeof arg1 === 'function' ? undefined : arg1;
      const res = roomStore.buildWhiteboardCursor(socket.id, payload);
      if (!res) {
        ack?.({ ok: false });
        return;
      }
      socket.to(res.roomId).emit('whiteboard:cursor', res.cursor);
      ack?.({ ok: true });
    });

    socket.on('disconnect', () => {
      cleanupSocketMembership();
    });
  });

  let viteDevServerClose: (() => Promise<void>) | null = null;
  let frontendMounted = false;

  const shouldServeSpaFallback = (reqPath: string): boolean => {
    const lower = reqPath.toLowerCase();
    if (
      lower === '/api' ||
      lower.startsWith('/api/') ||
      lower === '/socket.io' ||
      lower.startsWith('/socket.io/') ||
      lower === '/demo-tracks' ||
      lower.startsWith('/demo-tracks/') ||
      lower === '/uploads' ||
      lower.startsWith('/uploads/') ||
      lower === '/assets' ||
      lower.startsWith('/assets/') ||
      lower === '/icons' ||
      lower.startsWith('/icons/') ||
      lower === '/sw.js' ||
      lower === '/manifest.webmanifest' ||
      lower.endsWith('.wav')
    ) {
      return false;
    }
    return true;
  };

  const mountStaticSpaClient = () => {
    app.use(express.static(clientDistDir));
    app.get('*', (req: Request, res: Response, next: NextFunction) => {
      if (!shouldServeSpaFallback(req.path)) {
        next();
        return;
      }
      res.sendFile(path.join(clientDistDir, 'index.html'));
    });
  };

  const mountFrontendIfNeeded = async () => {
    if (frontendMounted) return;
    frontendMounted = true;

    if (options.dev) {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: { middlewareMode: true, hmr: { server: httpServer } },
        appType: 'spa',
      });
      viteDevServerClose = () => vite.close();
      app.use(vite.middlewares);
      return;
    }

    if (fs.existsSync(path.join(clientDistDir, 'index.html'))) {
      mountStaticSpaClient();
    }
  };

  // Mount static client synchronously if not in Vite dev mode so programmatic `httpServer.listen(0)` works immediately
  if (!options.dev && fs.existsSync(path.join(clientDistDir, 'index.html'))) {
    frontendMounted = true;
    mountStaticSpaClient();
  }

  const start = async (port = 0, host = '0.0.0.0'): Promise<{ port: number; url: string }> => {
    await mountFrontendIfNeeded();
    if (!httpServer.listening) {
      await new Promise<void>((resolve, reject) => {
        httpServer.once('error', reject);
        httpServer.listen(port, host, () => {
          httpServer.off('error', reject);
          resolve();
        });
      });
    }
    const addr = httpServer.address() as AddressInfo;
    const boundPort = addr.port;
    const displayHost = host === '0.0.0.0' ? '127.0.0.1' : host;
    return {
      port: boundPort,
      url: `http://${displayHost}:${boundPort}`,
    };
  };

  const close = async (): Promise<void> => {
    roomStore.dispose();
    if (viteDevServerClose) {
      await viteDevServerClose();
      viteDevServerClose = null;
    }
    await new Promise<void>((resolve) => {
      io.close(() => resolve());
    });
    if (httpServer.listening) {
      await new Promise<void>((resolve) => {
        httpServer.close(() => resolve());
      });
    }
  };

  return {
    app,
    httpServer,
    io,
    roomStore,
    start,
    close,
  };
}

const currentFilePath = path.resolve(fileURLToPath(import.meta.url));
const entryFilePath = process.argv[1] ? path.resolve(process.argv[1]) : '';

if (currentFilePath === entryFilePath) {
  const port = process.env.PORT ? Number(process.env.PORT) : 3000;
  const isDev = process.argv.includes('--dev');
  const server = createAppServer({ dev: isDev });

  server
    .start(port)
    .then(({ port: boundPort }) => {
      console.log(
        `[NgheNhacChung] Server đang chạy tại http://localhost:${boundPort} (${isDev ? 'dev' : 'production'})`
      );
    })
    .catch((err) => {
      console.error('[NgheNhacChung] Không thể khởi động server:', err);
      process.exit(1);
    });

  const gracefulShutdown = () => {
    server.close().finally(() => process.exit(0));
  };
  process.on('SIGINT', gracefulShutdown);
  process.on('SIGTERM', gracefulShutdown);
}
