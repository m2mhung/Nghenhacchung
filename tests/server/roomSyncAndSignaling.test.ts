import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { io as createClient, type Socket as ClientSocket } from 'socket.io-client';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createAppServer, type AppServerInstance } from '../../src/server/index.js';
import {
  sanitizeRoomId,
} from '../../src/server/roomStore.js';
import { generateRoomCode, ROOM_CODE_REGEX } from '../../src/shared/roomCode.js';
import type {
  ChatMessage,
  ClientToServerEvents,
  Participant,
  PlaybackState,
  PlaybackEndedAck,
  QueueAddAck,
  ReactionEvent,
  RoomJoinAck,
  ServerToClientEvents,
  VoicePeerEventPayload,
  VoiceSignalReceivePayload,
} from '../../src/shared/types.js';

type TypedTestSocket = ClientSocket<ServerToClientEvents, ClientToServerEvents>;

function waitForEvent<T>(socket: TypedTestSocket, event: keyof ServerToClientEvents, timeoutMs = 4000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for Socket.IO event "${String(event)}"`));
    }, timeoutMs);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    socket.once(event as any, (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

describe('Room Sync Engine, REST API, Demo WAVs, File Upload & WebRTC Signaling', () => {
  let tempDir: string;
  let server: AppServerInstance;
  let baseUrl: string;
  const openSockets: TypedTestSocket[] = [];

  const connectClient = async (): Promise<TypedTestSocket> => {
    const sock: TypedTestSocket = createClient(baseUrl, {
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
    });
    openSockets.push(sock);
    await new Promise<void>((resolve, reject) => {
      sock.once('connect', () => resolve());
      sock.once('connect_error', (err) => reject(err));
    });
    return sock;
  };

  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nnc-room-test-'));
    const clientDistDir = path.join(tempDir, 'client-dist');
    fs.mkdirSync(path.join(clientDistDir, 'assets'), { recursive: true });
    fs.mkdirSync(path.join(clientDistDir, 'icons'), { recursive: true });
    fs.writeFileSync(
      path.join(clientDistDir, 'index.html'),
      '<!doctype html><html><body><div id="root">SPA Shell</div></body></html>',
      'utf8'
    );
    fs.writeFileSync(path.join(clientDistDir, 'sw.js'), '/* test sw */', 'utf8');
    fs.writeFileSync(
      path.join(clientDistDir, 'manifest.webmanifest'),
      JSON.stringify({ short_name: 'NgheNhacChung' }),
      'utf8'
    );
    fs.writeFileSync(path.join(clientDistDir, 'assets', 'app.js'), 'console.log("ok");', 'utf8');
    fs.writeFileSync(path.join(clientDistDir, 'icons', 'icon-192.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    server = createAppServer({
      autoAdvanceGraceMs: 80,
      demoTracksDir: path.join(tempDir, 'demo-tracks'),
      uploadsDir: path.join(tempDir, 'uploads'),
      clientDistDir,
      linkResolverOptions: {
        // Offline deterministic mock oEmbed in tests
        fetchFn: async () =>
          new Response(
            JSON.stringify({
              title: 'Bản Nhạc Chill Cuối Tuần',
              author_name: 'NgheNhacChung Studio',
            }),
            { status: 200 }
          ),
      },
    });
    const started = await server.start(0, '127.0.0.1');
    baseUrl = started.url;
  });

  afterEach(() => {
    while (openSockets.length > 0) {
      const s = openSockets.pop();
      s?.disconnect();
    }
  });

  afterAll(async () => {
    await server.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('serves /api/health, 3 melodic WAV /api/demo-tracks with Range support, room CRUD, and local audio upload', async () => {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as { ok: boolean; rooms: number; uptimeSec: number };
    expect(health.ok).toBe(true);
    expect(typeof health.uptimeSec).toBe('number');

    const demoRes = await fetch(`${baseUrl}/api/demo-tracks`);
    expect(demoRes.status).toBe(200);
    const demoBody = (await demoRes.json()) as {
      ok: boolean;
      tracks: Array<{ url: string; title: string; durationSec: number }>;
    };
    expect(demoBody.ok).toBe(true);
    expect(demoBody.tracks).toHaveLength(3);
    expect(demoBody.tracks.map((t) => t.url)).toContain('/demo-tracks/dem-mua-sai-gon.wav');

    // Verify full 200 WAV and 206 Range WAV response with valid RIFF WAVE header
    const wavRes = await fetch(`${baseUrl}/demo-tracks/dem-mua-sai-gon.wav`);
    expect(wavRes.status).toBe(200);
    expect(wavRes.headers.get('content-type')).toContain('audio/wav');
    const wavBytes = Buffer.from(await wavRes.arrayBuffer());
    expect(wavBytes.length).toBeGreaterThan(100_000);
    expect(wavBytes.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(wavBytes.subarray(8, 12).toString('ascii')).toBe('WAVE');

    const wavRangeRes = await fetch(`${baseUrl}/demo-tracks/dem-mua-sai-gon.wav`, {
      headers: { Range: 'bytes=0-43' },
    });
    expect(wavRangeRes.status).toBe(206);
    expect(wavRangeRes.headers.get('content-type')).toContain('audio/wav');
    const headerBytes = Buffer.from(await wavRangeRes.arrayBuffer());
    expect(headerBytes.length).toBe(44);
    expect(headerBytes.subarray(0, 4).toString('ascii')).toBe('RIFF');

    // Create room via POST /api/rooms & fetch via GET /api/rooms/:roomId
    for (let i = 0; i < 64; i += 1) {
      const sampleId = generateRoomCode();
      expect(sampleId).toMatch(ROOM_CODE_REGEX);
      expect(sampleId).not.toMatch(/[0o1il]/);
    }
    expect(sanitizeRoomId()).toMatch(ROOM_CODE_REGEX);
    expect(sanitizeRoomId('!')).toMatch(ROOM_CODE_REGEX);
    expect(sanitizeRoomId('phong-ab12cd')).toBe('phong-ab12cd');
    expect(sanitizeRoomId('r-7k2')).toBe('r-7k2');

    const createRes = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nickname: 'Minh' }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { ok: boolean; roomId: string };
    expect(created.ok).toBe(true);
    expect(created.roomId).toMatch(ROOM_CODE_REGEX);

    const legacyCreateRes = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roomId: 'phong-legacy-99', nickname: 'Lan' }),
    });
    expect(legacyCreateRes.status).toBe(201);
    const legacyCreated = (await legacyCreateRes.json()) as { ok: boolean; roomId: string };
    expect(legacyCreated.roomId).toBe('phong-legacy-99');

    const getRoomRes = await fetch(`${baseUrl}/api/rooms/${created.roomId}`);
    expect(getRoomRes.status).toBe(200);

    const notFoundRes = await fetch(`${baseUrl}/api/rooms/khong-ton-tai-999`);
    expect(notFoundRes.status).toBe(404);

    // Safe SPA fallback: GET /r-7k2 and GET /phong-ab12cd serve index.html while static/API/wav paths never get rewritten to HTML
    const shortSpaRes = await fetch(`${baseUrl}/r-7k2`);
    expect(shortSpaRes.status).toBe(200);
    expect(shortSpaRes.headers.get('content-type')).toContain('text/html');
    expect(await shortSpaRes.text()).toContain('SPA Shell');

    const legacySpaRes = await fetch(`${baseUrl}/phong-ab12cd`);
    expect(legacySpaRes.status).toBe(200);
    expect(legacySpaRes.headers.get('content-type')).toContain('text/html');

    const swRes = await fetch(`${baseUrl}/sw.js`);
    expect(swRes.status).toBe(200);
    expect(await swRes.text()).toBe('/* test sw */');

    const manifestRes = await fetch(`${baseUrl}/manifest.webmanifest`);
    expect(manifestRes.status).toBe(200);
    expect(await manifestRes.text()).toContain('NgheNhacChung');

    for (const missingPath of [
      '/api/does-not-exist',
      '/demo-tracks/missing.wav',
      '/uploads/missing.mp3',
      '/assets/missing-chunk.js',
      '/icons/missing-icon.png',
      '/custom-track.wav',
    ]) {
      const res404 = await fetch(`${baseUrl}${missingPath}`);
      expect(res404.status, `Expected 404 for ${missingPath}`).toBe(404);
      const body404 = await res404.text();
      expect(body404).not.toContain('SPA Shell');
    }

    // Upload local WAV file via POST /api/rooms/:roomId/upload
    const form = new FormData();
    form.append(
      'file',
      new Blob([wavBytes.subarray(0, 4096)], { type: 'audio/wav' }),
      'ban-thu-guitar.wav'
    );
    const uploadRes = await fetch(`${baseUrl}/api/rooms/${created.roomId}/upload`, {
      method: 'POST',
      body: form,
    });
    expect(uploadRes.status).toBe(201);
    const uploadJson = (await uploadRes.json()) as { ok: boolean; url: string; title: string };
    expect(uploadJson.ok).toBe(true);
    expect(uploadJson.url).toMatch(/^\/uploads\/.+\.wav$/);
    expect(uploadJson.title).toBe('ban thu guitar');

    const uploadedFileRes = await fetch(`${baseUrl}${uploadJson.url}`, {
      headers: { Range: 'bytes=0-11' },
    });
    expect(uploadedFileRes.status).toBe(206);
    const uploadedSlice = Buffer.from(await uploadedFileRes.arrayBuffer());
    expect(uploadedSlice.subarray(0, 4).toString('ascii')).toBe('RIFF');
  });

  it('advances from the room clock, cancels on pause, and ignores old ended events', async () => {
    const host = await connectClient();
    const guest = await connectClient();
    const roomId = 'watchdog-room';
    for (const socket of [host, guest]) {
      await new Promise<RoomJoinAck>((resolve) => socket.emit('room:join', { roomId, nickname: socket === host ? 'Host' : 'Guest' }, resolve));
    }
    const add = (url: string) => new Promise<QueueAddAck>((resolve) => host.emit('queue:add', { url }, resolve));
    const first = (await add('/demo-tracks/dem-mua-sai-gon.wav')).track!;
    const second = (await add('/demo-tracks/lofi-chieu-cuoi-tuan.wav')).track!;
    const third = (await add('/demo-tracks/song-bien-hoang-hon.wav')).track!;
    const ended = (trackId: string) =>
      new Promise<PlaybackEndedAck>((resolve) => guest.emit('playback:ended', { trackId }, resolve));

    const paused = waitForEvent<PlaybackState>(host, 'playback:updated');
    host.emit('playback:pause', { positionSec: first.durationSec! });
    expect((await paused).isPlaying).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 140));
    expect(server.roomStore.getRoomSnapshot(roomId)?.playback.currentTrack?.id).toBe(first.id);

    const resumed = waitForEvent<PlaybackState>(guest, 'playback:updated');
    host.emit('playback:play', { positionSec: 0 });
    await resumed;
    const seeked = waitForEvent<PlaybackState>(guest, 'playback:updated');
    host.emit('playback:seek', { positionSec: first.durationSec! });
    expect((await seeked).currentTrack?.id).toBe(first.id);
    const next = waitForEvent<PlaybackState>(guest, 'playback:updated');
    const queue = waitForEvent<Array<{ id: string }>>(guest, 'queue:updated');
    expect(await next).toMatchObject({
      currentTrack: { id: second.id },
      controllerName: 'Hệ thống',
      lastAction: `Tự động chuyển bài tiếp theo: "${second.title}"`,
    });
    expect(await queue).toMatchObject([{ id: third.id }]);
    expect(await ended(first.id)).toMatchObject({ ok: true, advanced: false });

    const secondSeek = waitForEvent<PlaybackState>(guest, 'playback:updated');
    host.emit('playback:seek', { positionSec: second.durationSec! - 0.2 });
    await secondSeek;
    expect(await ended(second.id)).toMatchObject({ ok: true, advanced: true });
    await new Promise((resolve) => setTimeout(resolve, 330));
    expect(server.roomStore.getRoomSnapshot(roomId)?.playback.currentTrack?.id).toBe(third.id);
  });

  it('synchronizes playback, queue, idempotent playback:ended, NTP ping, chat/reactions, and WebRTC signaling across 2 clients', async () => {
    const clientA = await connectClient();
    const clientB = await connectClient();
    const sharedRoomId = 'phong-sync-hai-dau';

    // 1. Both clients join the same room (auto-created on join!)
    const joinAckA = await new Promise<RoomJoinAck>((resolve) => {
      clientA.emit('room:join', { roomId: sharedRoomId, nickname: 'Minh' }, resolve);
    });
    expect(joinAckA.ok).toBe(true);
    expect(joinAckA.room?.participants).toHaveLength(1);

    const participantsSeenByA = waitForEvent<Participant[]>(clientA, 'room:participants');
    const joinAckB = await new Promise<RoomJoinAck>((resolve) => {
      clientB.emit('room:join', { roomId: sharedRoomId, nickname: 'Lan' }, resolve);
    });
    expect(joinAckB.ok).toBe(true);
    expect(joinAckB.room?.participants).toHaveLength(2);
    expect(await participantsSeenByA).toHaveLength(2);

    // 2. NTP Clock Sync ping
    const beforePing = Date.now();
    const pong = await new Promise<{ clientSendMs: number; serverNowMs: number }>((resolve) => {
      clientA.emit('sync:ping', { clientSendMs: beforePing }, resolve);
    });
    const afterPing = Date.now();
    expect(pong.clientSendMs).toBe(beforePing);
    expect(pong.serverNowMs).toBeGreaterThanOrEqual(beforePing - 5);
    expect(pong.serverNowMs).toBeLessThanOrEqual(afterPing + 5);

    // 3. Client A adds Track 1 -> auto-starts playing on both Client A & Client B
    const pbStartA = waitForEvent<PlaybackState>(clientA, 'playback:updated');
    const pbStartB = waitForEvent<PlaybackState>(clientB, 'playback:updated');

    const add1Ack = await new Promise<{ ok: boolean; track?: { id: string; title: string } }>(
      (resolve) => {
        clientA.emit(
          'queue:add',
          { url: '/demo-tracks/dem-mua-sai-gon.wav' },
          resolve
        );
      }
    );
    expect(add1Ack.ok).toBe(true);
    const track1Id = add1Ack.track!.id;

    const [startedA, startedB] = await Promise.all([pbStartA, pbStartB]);
    expect(startedA.isPlaying).toBe(true);
    expect(startedB.isPlaying).toBe(true);
    expect(startedA.currentTrack?.id).toBe(track1Id);
    expect(startedB.currentTrack?.title).toBe('Đêm Mưa Sài Gòn');

    // Add Track 2 and Track 3 to queue (playNow: false)
    const add2Ack = await new Promise<{ ok: boolean; track?: { id: string } }>((resolve) => {
      clientB.emit(
        'queue:add',
        { url: '/demo-tracks/lofi-chieu-cuoi-tuan.wav', playNow: false },
        resolve
      );
    });
    const add3Ack = await new Promise<{ ok: boolean; track?: { id: string } }>((resolve) => {
      clientA.emit(
        'queue:add',
        { url: 'https://youtu.be/jfKfPfyJRdk', playNow: false },
        resolve
      );
    });
    const track2Id = add2Ack.track!.id;
    const track3Id = add3Ack.track!.id;

    // 4. Pause & Seek sync across both clients
    const pauseSeenByA = waitForEvent<PlaybackState>(clientA, 'playback:updated');
    const pauseSeenByB = waitForEvent<PlaybackState>(clientB, 'playback:updated');
    clientA.emit('playback:pause', { positionSec: 4.2 });
    const [, pausedB] = await Promise.all([pauseSeenByA, pauseSeenByB]);
    expect(pausedB.isPlaying).toBe(false);
    expect(pausedB.positionSec).toBeCloseTo(4.2, 2);

    const seekSeenByA = waitForEvent<PlaybackState>(clientA, 'playback:updated');
    const seekSeenByB = waitForEvent<PlaybackState>(clientB, 'playback:updated');
    clientB.emit('playback:seek', { positionSec: 9.75 });
    const [seekedA] = await Promise.all([seekSeenByA, seekSeenByB]);
    expect(seekedA.positionSec).toBeCloseTo(9.75, 2);

    const resumeSeenByA = waitForEvent<PlaybackState>(clientA, 'playback:updated');
    const resumeSeenByB = waitForEvent<PlaybackState>(clientB, 'playback:updated');
    clientA.emit('playback:play');
    const [, resumedB] = await Promise.all([resumeSeenByA, resumeSeenByB]);
    expect(resumedB.isPlaying).toBe(true);
    expect(resumedB.positionSec).toBeCloseTo(9.75, 1);

    // 5. Idempotent playback:ended — sending twice with track1Id ONLY advances ONCE to Track 2!
    const nextTrackSeenByB = waitForEvent<PlaybackState>(clientB, 'playback:updated');
    const [endAck1, endAck2] = await Promise.all([
      new Promise<{ ok: boolean; advanced: boolean }>((resolve) => {
        clientA.emit('playback:ended', { trackId: track1Id }, resolve);
      }),
      new Promise<{ ok: boolean; advanced: boolean }>((resolve) => {
        clientB.emit('playback:ended', { trackId: track1Id }, resolve);
      }),
    ]);

    expect([endAck1.advanced, endAck2.advanced].filter(Boolean)).toHaveLength(1);
    const afterEndedB = await nextTrackSeenByB;
    expect(afterEndedB.currentTrack?.id).toBe(track2Id);
    expect(afterEndedB.isPlaying).toBe(true);

    // Verify Track 3 is still waiting in the room queue (was NOT skipped by the duplicate ended event!)
    const snapRes = await fetch(`${baseUrl}/api/rooms/${sharedRoomId}`);
    const snapJson = (await snapRes.json()) as {
      room: { queue: Array<{ id: string }>; playback: PlaybackState };
    };
    expect(snapJson.room.playback.currentTrack?.id).toBe(track2Id);
    expect(snapJson.room.queue.map((t) => t.id)).toEqual([track3Id]);

    // 6. Real-time Chat & Emoji Reactions
    const msgPromiseA = waitForEvent<ChatMessage>(clientA, 'chat:message');
    const msgPromiseB = waitForEvent<ChatMessage>(clientB, 'chat:message');
    clientA.emit('chat:send', { text: '  Bài này nghe buổi tối chill thật sự!  ' });
    const [msgA, msgB] = await Promise.all([msgPromiseA, msgPromiseB]);
    expect(msgA.text).toBe('Bài này nghe buổi tối chill thật sự!');
    expect(msgB.senderName).toBe('Minh');
    expect(msgB.kind).toBe('user');

    const reactPromiseA = waitForEvent<ReactionEvent>(clientA, 'chat:reaction');
    clientB.emit('chat:react', { emoji: '❤️' });
    const reactionA = await reactPromiseA;
    expect(reactionA.emoji).toBe('❤️');
    expect(reactionA.senderName).toBe('Lan');

    // 7. WebRTC Voice Mesh Signaling & Peer Disconnect Cleanup
    const voiceJoinA = await new Promise<{ ok: boolean; peerSocketIds: string[] }>((resolve) => {
      clientA.emit('voice:join', resolve);
    });
    expect(voiceJoinA.ok).toBe(true);
    expect(voiceJoinA.peerSocketIds).toEqual([]);

    const peerJoinedSeenByA = waitForEvent<VoicePeerEventPayload>(clientA, 'voice:peer-joined');
    const voiceJoinB = await new Promise<{ ok: boolean; peerSocketIds: string[] }>((resolve) => {
      clientB.emit('voice:join', resolve);
    });
    expect(voiceJoinB.ok).toBe(true);
    expect(voiceJoinB.peerSocketIds).toEqual([clientA.id]);
    const joinedPeer = await peerJoinedSeenByA;
    expect(joinedPeer.socketId).toBe(clientB.id);
    expect(joinedPeer.nickname).toBe('Lan');

    // Relay SDP Offer B -> A
    const offerSeenByA = waitForEvent<VoiceSignalReceivePayload>(clientA, 'voice:signal');
    clientB.emit('voice:signal', {
      targetSocketId: clientA.id!,
      signal: {
        type: 'offer',
        sdp: { type: 'offer', sdp: 'v=0\r\no=- 123 2 IN IP4 127.0.0.1\r\n' },
      },
    });
    const receivedOffer = await offerSeenByA;
    expect(receivedOffer.fromSocketId).toBe(clientB.id);
    expect(receivedOffer.fromNickname).toBe('Lan');
    expect(receivedOffer.signal.type).toBe('offer');

    // Relay ICE Candidate A -> B
    const iceSeenByB = waitForEvent<VoiceSignalReceivePayload>(clientB, 'voice:signal');
    clientA.emit('voice:signal', {
      targetSocketId: clientB.id!,
      signal: {
        type: 'ice-candidate',
        candidate: { candidate: 'candidate:1 1 UDP 2122252543 192.0.2.1 54321 typ host', sdpMid: '0' },
      },
    });
    const receivedIce = await iceSeenByB;
    expect(receivedIce.fromSocketId).toBe(clientA.id);
    expect(receivedIce.signal.type).toBe('ice-candidate');

    // Disconnect Client B -> Client A receives voice:peer-left!
    const clientBSocketId = clientB.id!;
    const peerLeftSeenByA = waitForEvent<VoicePeerEventPayload>(clientA, 'voice:peer-left');
    clientB.disconnect();
    const leftPeer = await peerLeftSeenByA;
    expect(leftPeer.socketId).toBe(clientBSocketId);
    expect(leftPeer.nickname).toBe('Lan');
  });

  it('handles live tab-audio signaling, disconnect cleanup, and 100-message chat history cap', async () => {
    const streamer = await connectClient();
    const listener = await connectClient();
    const streamerSocketId = streamer.id!;
    const roomId = 'phong-tab-audio-test';

    await new Promise<RoomJoinAck>((resolve) => {
      streamer.emit('room:join', { roomId, nickname: 'Streamer' }, resolve);
    });
    await new Promise<RoomJoinAck>((resolve) => {
      listener.emit('room:join', { roomId, nickname: 'Listener' }, resolve);
    });

    const tabStartedPromise = waitForEvent<{ streamerSocketId: string; title: string }>(
      listener,
      'tab-audio:started'
    );
    const pbUpdatedPromise = waitForEvent<PlaybackState>(listener, 'playback:updated');

    const startAck = await new Promise<{ ok: boolean; peerSocketIds: string[] }>((resolve) => {
      streamer.emit('tab-audio:start', { title: 'Spotify Web Tab' }, resolve);
    });
    expect(startAck.ok).toBe(true);
    expect(startAck.peerSocketIds).toEqual([listener.id]);

    const [startedPayload, pbUpdated] = await Promise.all([tabStartedPromise, pbUpdatedPromise]);
    expect(startedPayload.streamerSocketId).toBe(streamerSocketId);
    expect(pbUpdated.currentTrack?.sourceType).toBe('tab-stream');

    // Relay tab-audio WebRTC SDP offer from streamer to listener
    const tabSignalPromise = waitForEvent<VoiceSignalReceivePayload>(listener, 'tab-audio:signal');
    streamer.emit('tab-audio:signal', {
      targetSocketId: listener.id!,
      signal: { type: 'offer', sdp: { type: 'offer', sdp: 'v=0\r\n' } },
    });
    const tabSignal = await tabSignalPromise;
    expect(tabSignal.fromSocketId).toBe(streamerSocketId);
    expect(tabSignal.signal.type).toBe('offer');

    // Cap chat history at 100 messages
    for (let i = 1; i <= 105; i++) {
      await new Promise((resolve) => {
        listener.emit('chat:send', { text: `Tin nhắn thứ ${i}` }, resolve);
      });
    }
    const roomRes = await fetch(`${baseUrl}/api/rooms/${roomId}`);
    const roomJson = (await roomRes.json()) as {
      room: { messages: ChatMessage[]; activeTabStreamerSocketId: string | null };
    };
    expect(roomJson.room.messages).toHaveLength(100);
    expect(roomJson.room.messages[99].text).toBe('Tin nhắn thứ 105');
    expect(roomJson.room.activeTabStreamerSocketId).toBe(streamerSocketId);

    // When streamer disconnects unexpectedly, tab-audio:stopped fires and activeTabStreamerSocketId clears
    const tabStoppedPromise = waitForEvent<{ streamerSocketId: string }>(
      listener,
      'tab-audio:stopped'
    );
    streamer.disconnect();
    const stopped = await tabStoppedPromise;
    expect(stopped.streamerSocketId).toBe(streamerSocketId);

    const afterDisconnectRes = await fetch(`${baseUrl}/api/rooms/${roomId}`);
    const afterDisconnectJson = (await afterDisconnectRes.json()) as {
      room: { activeTabStreamerSocketId: string | null; playback: PlaybackState };
    };
    expect(afterDisconnectJson.room.activeTabStreamerSocketId).toBeNull();
    expect(afterDisconnectJson.room.playback.currentTrack).toBeNull();
  });

  it('enforces Host/DJ/Member roles, controlMode lock toggle, auto-host promotion on leave, POST /api/resolve-playlist, and library:sync', async () => {
    // 1. POST /api/resolve-playlist resolves multi-line batch links via Express
    const batchRes = await fetch(`${baseUrl}/api/resolve-playlist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        input: '/demo-tracks/dem-mua-sai-gon.wav\n/demo-tracks/lofi-chieu-cuoi-tuan.wav',
      }),
    });
    expect(batchRes.status).toBe(200);
    const batchJson = (await batchRes.json()) as {
      ok: boolean;
      tracks: Array<{ title: string; url: string }>;
    };
    expect(batchJson.ok).toBe(true);
    expect(batchJson.tracks).toHaveLength(2);

    // 2. N=3 participants join: Minh ('host'), Lan ('member'), Hùng ('member')
    const minh = await connectClient();
    const lan = await connectClient();
    const hung = await connectClient();
    const roomId = 'phong-m5-phan-quyen';

    const joinMinh = await new Promise<RoomJoinAck>((r) =>
      minh.emit('room:join', { roomId, nickname: 'Minh' }, r)
    );
    const joinLan = await new Promise<RoomJoinAck>((r) =>
      lan.emit('room:join', { roomId, nickname: 'Lan' }, r)
    );
    const joinHung = await new Promise<RoomJoinAck>((r) =>
      hung.emit('room:join', { roomId, nickname: 'Hùng' }, r)
    );

    expect(joinMinh.room?.controlMode).toBe('open');
    expect(joinHung.room?.participants.map((p) => ({ name: p.nickname, role: p.role }))).toEqual([
      { name: 'Minh', role: 'host' },
      { name: 'Lan', role: 'member' },
      { name: 'Hùng', role: 'member' },
    ]);

    // Non-host cannot toggle room lock
    const badLockAck = await new Promise<{ ok: boolean; error?: string }>((r) =>
      hung.emit('room:set-control-mode', { controlMode: 'host-dj-only' }, r)
    );
    expect(badLockAck.ok).toBe(false);

    // Host Minh locks room ('host-dj-only')
    const modeSeenByHung = waitForEvent<{ controlMode: string }>(hung, 'room:control-mode');
    const lockAck = await new Promise<{ ok: boolean; controlMode?: string }>((r) =>
      minh.emit('room:set-control-mode', { controlMode: 'host-dj-only' }, r)
    );
    expect(lockAck.ok).toBe(true);
    expect(lockAck.controlMode).toBe('host-dj-only');
    expect((await modeSeenByHung).controlMode).toBe('host-dj-only');

    // Member Hùng is blocked from adding songs or seeking while locked
    const hungAddBlocked = await new Promise<{ ok: boolean; error?: string }>((r) =>
      hung.emit('queue:add', { url: '/demo-tracks/dem-mua-sai-gon.wav' }, r)
    );
    expect(hungAddBlocked.ok).toBe(false);
    expect(hungAddBlocked.error).toContain('Chỉ Chủ phòng & DJ');

    // Host Minh promotes Lan to DJ
    const promoteAck = await new Promise<{ ok: boolean; participants?: Participant[] }>((r) =>
      minh.emit('room:set-role', { targetSocketId: lan.id, role: 'dj' }, r)
    );
    expect(promoteAck.ok).toBe(true);
    expect(promoteAck.participants?.find((p) => p.nickname === 'Lan')?.role).toBe('dj');

    // DJ Lan CAN add tracks and seek even when controlMode === 'host-dj-only'
    const lanAddAck = await new Promise<{
      ok: boolean;
      track?: { addedBy: string };
      playback?: PlaybackState;
    }>((r) => lan.emit('queue:add', { url: '/demo-tracks/dem-mua-sai-gon.wav', playNow: true }, r));
    expect(lanAddAck.ok).toBe(true);
    expect(lanAddAck.track?.addedBy).toBe('Lan');
    expect(lanAddAck.playback?.anchorPositionSec).toBe(0);
    expect(typeof lanAddAck.playback?.anchorTimestampMs).toBe('number');

    // library:sync relays peer playlist sync payloads across the room
    const syncSeenByHung = waitForEvent<{ sender: string }>(hung, 'library:sync');
    await new Promise<{ ok: boolean }>((r) =>
      minh.emit('library:sync', { sender: 'Minh', playlists: [] }, r)
    );
    expect((await syncSeenByHung).sender).toBe('Minh');

    // When Host Minh leaves, earliest DJ (Lan) auto-promotes to 'host'!
    const participantsAfterMinhLeave = waitForEvent<Participant[]>(hung, 'room:participants');
    minh.disconnect();
    const updatedList = await participantsAfterMinhLeave;
    expect(updatedList.find((p) => p.nickname === 'Lan')?.role).toBe('host');
    expect(updatedList.find((p) => p.nickname === 'Hùng')?.role).toBe('member');
  });
});
