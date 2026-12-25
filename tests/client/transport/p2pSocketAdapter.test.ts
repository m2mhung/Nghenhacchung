import { afterEach, describe, expect, it, vi } from 'vitest';
import { waitFor } from '@testing-library/react';
import {
  createAdaptiveSocket,
  detectExplicitTransportFromSearch,
} from '../../../src/client/transport/createAdaptiveSocket.js';
import { P2P_FILE_CHUNK_BYTES } from '../../../src/client/transport/p2pFileShare.js';
import {
  buildGuestPeerId,
  buildHostPeerId,
  createInMemoryP2PNetwork,
  createLocalWebRtcDataChannelDriver,
  createP2PSocketAdapter,
  sanitizeP2PRoomId,
  type P2PVirtualSocket,
} from '../../../src/client/transport/p2pSocketAdapter.js';
import { ROOM_CODE_REGEX } from '../../../src/shared/roomCode.js';
import type {
  ChatMessage,
  ChatSendAck,
  PlaybackEndedAck,
  PlaybackState,
  QueueAddAck,
  ReactionEvent,
  RoomJoinAck,
  RoomSnapshot,
  SyncPongPayload,
  UploadAudioResponse,
  VoiceJoinAck,
  VoiceSignalReceivePayload,
} from '../../../src/shared/types.js';

function emitAsync<Res>(
  socket: P2PVirtualSocket,
  event: string,
  payload?: unknown
): Promise<Res> {
  return new Promise<Res>((resolve) => {
    const raw = socket as unknown as {
      emit: (ev: string, ...args: unknown[]) => void;
    };
    if (payload === undefined) {
      raw.emit(event, (ack: Res) => resolve(ack));
    } else {
      raw.emit(event, payload, (ack: Res) => resolve(ack));
    }
  });
}

describe('WebRTC P2P Virtual Socket, Failover & 64KB Chunked File Share', () => {
  const activeSockets: P2PVirtualSocket[] = [];

  afterEach(() => {
    for (const s of activeSockets.splice(0, activeSockets.length)) {
      s.disconnect();
    }
    vi.restoreAllMocks();
  });

  it('advances on the host clock and broadcasts to guests without an ended event', async () => {
    const net = createInMemoryP2PNetwork();
    const host = createP2PSocketAdapter({ driver: net.createDriver(), autoAdvanceGraceMs: 80 });
    const guest = createP2PSocketAdapter({ driver: net.createDriver() });
    activeSockets.push(host, guest);
    for (const [socket, nickname] of [[host, 'Host'], [guest, 'Guest']] as const) {
      expect(await emitAsync<RoomJoinAck>(socket, 'room:join', { roomId: 'r-7k2', nickname }))
        .toMatchObject({ ok: true });
    }

    const add = (url: string) => emitAsync<QueueAddAck>(host, 'queue:add', { url });
    const first = (await add('/demo-tracks/dem-mua-sai-gon.wav')).track!;
    const second = (await add('/demo-tracks/lofi-chieu-cuoi-tuan.wav')).track!;
    const third = (await add('/demo-tracks/song-bien-hoang-hon.wav')).track!;
    const playback = vi.fn<(state: PlaybackState) => void>();
    const queue = vi.fn();
    guest.on('playback:updated', playback);
    guest.on('queue:updated', queue);

    await emitAsync(host, 'playback:pause', { positionSec: first.durationSec! });
    await new Promise((resolve) => setTimeout(resolve, 140));
    expect(playback).toHaveBeenLastCalledWith(expect.objectContaining({
      isPlaying: false, currentTrack: expect.objectContaining({ id: first.id }),
    }));

    await emitAsync(host, 'playback:play', { positionSec: 0 });
    await emitAsync(host, 'playback:seek', { positionSec: first.durationSec! });
    await waitFor(() => expect(playback).toHaveBeenLastCalledWith(expect.objectContaining({
      isPlaying: true, currentTrack: expect.objectContaining({ id: second.id }),
    })));
    expect(queue).toHaveBeenLastCalledWith([expect.objectContaining({ id: third.id })]);
    expect(await emitAsync(guest, 'playback:ended', { trackId: first.id }))
      .toMatchObject({ ok: true, advanced: false });

    await emitAsync(host, 'playback:seek', { positionSec: second.durationSec! - 0.2 });
    expect(await emitAsync(guest, 'playback:ended', { trackId: second.id }))
      .toMatchObject({ ok: true, advanced: true });
    await new Promise((resolve) => setTimeout(resolve, 330));
    expect(playback).toHaveBeenLastCalledWith(expect.objectContaining({
      isPlaying: true, currentTrack: expect.objectContaining({ id: third.id }),
    }));
  });

  it('preserves resolver validation errors and rejects reserved SoundCloud paths offline', async () => {
    const net = createInMemoryP2PNetwork();
    const fetchFn = vi.fn<typeof fetch>();
    const hostSocket = createP2PSocketAdapter({ driver: net.createDriver(), fetchFn });
    activeSockets.push(hostSocket);
    expect((await emitAsync<RoomJoinAck>(hostSocket, 'room:join', {
      roomId: 'r-7k2', userId: 'minh', nickname: 'Minh',
    })).ok).toBe(true);
    for (const status of [400, 403, 404, 422]) {
      fetchFn.mockResolvedValueOnce(Response.json({ ok: false, error: 'SoundCloud unavailable' }, { status }));
      await expect(emitAsync(hostSocket, 'queue:add', { url: 'https://soundcloud.com/forss/flickermood' }))
        .resolves.toMatchObject({ ok: false, error: 'SoundCloud unavailable' });
    }
    fetchFn.mockRejectedValue(new TypeError('Offline'));
    await expect(emitAsync(hostSocket, 'queue:add', { url: 'https://soundcloud.com/you/likes' }))
      .resolves.toMatchObject({ ok: false, error: expect.stringContaining('danh sách cá nhân hoá') });
    await expect(emitAsync(hostSocket, 'queue:add', { url: 'https://soundcloud.com/forss/flickermood' }))
      .resolves.toMatchObject({ ok: true, track: { title: 'Flickermood' } });
  });

  it('generates unambiguous, hard-to-guess room codes in sanitizeP2PRoomId while supporting r-xxx and legacy phong-xxxx peer IDs', () => {
    for (let i = 0; i < 64; i += 1) {
      const id = sanitizeP2PRoomId();
      expect(id).toMatch(ROOM_CODE_REGEX);
      expect(id).not.toMatch(/[0o1il]/);
    }
    expect(sanitizeP2PRoomId('!')).toMatch(ROOM_CODE_REGEX);
    expect(sanitizeP2PRoomId('r-7k2')).toBe('r-7k2');
    expect(sanitizeP2PRoomId('phong-ab12cd')).toBe('phong-ab12cd');
    expect(buildHostPeerId('r-7k2')).toBe('nnc-v1-r-7k2-host');
    expect(buildHostPeerId('phong-ab12cd')).toBe('nnc-v1-phong-ab12cd-host');
    expect(buildGuestPeerId('r-7k2')).toMatch(/^nnc-v1-r-7k2-[a-z0-9]{6}$/);
  });

  it('auto-selects P2P on Vercel serverless /api/health and respects ?transport= query overrides', async () => {
    expect(detectExplicitTransportFromSearch('?transport=p2p')).toBe('p2p');
    expect(detectExplicitTransportFromSearch('?room=abc&transport=p2p-local')).toBe('p2p-local');
    expect(detectExplicitTransportFromSearch('?transport=socketio')).toBe('socketio');
    expect(detectExplicitTransportFromSearch('?room=abc')).toBe('auto');

    const net = createInMemoryP2PNetwork();

    const serverlessFetch = vi.fn().mockResolvedValue(
      Response.json({
        ok: true,
        mode: 'serverless',
        transport: 'p2p',
        rooms: 0,
        uptimeSec: 12,
      })
    );

    const adaptiveServerless = createAdaptiveSocket({
      serverUrl: 'https://nghenhac.vercel.app',
      search: '',
      fetchFn: serverlessFetch,
      p2pDriver: net.createDriver(),
    });

    const resolvedKind = await adaptiveServerless.waitUntilTransportResolved();
    expect(resolvedKind).toBe('p2p');
    expect(adaptiveServerless.getResolvedTransport()).toBe('p2p');
    adaptiveServerless.disconnect();
    net.destroyAll();
  });

  it('synchronizes room join, NTP clock offset, queue (/api/resolve-link & demo WAV), play/pause/seek/ended, chat, reactions, and WebRTC voice signals across Host + Guest', async () => {
    const net = createInMemoryP2PNetwork();
    let simulatedHostNow = 1_750_000_005_000;

    const mockResolveFetch: typeof fetch = vi.fn(async (input, init) => {
      const urlStr = typeof input === 'string' ? input : input.toString();
      if (urlStr.endsWith('/api/resolve-link')) {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as { url?: string };
        return Response.json({
          ok: true,
          track: {
            url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
            title: 'Bản Tình Ca Đêm Mưa (YouTube)',
            artist: 'Acoustic Band',
            thumbnailUrl: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
            sourceType: 'youtube',
            externalId: 'dQw4w9WgXcQ',
            durationSec: 215,
          },
        });
      }
      return new Response('Not found', { status: 404 });
    });

    const hostSocket = createP2PSocketAdapter({
      driver: net.createDriver(),
      socketId: 'p2p-host-sock',
      nowFn: () => simulatedHostNow,
      fetchFn: mockResolveFetch,
    });
    const guestSocket = createP2PSocketAdapter({
      driver: net.createDriver(),
      socketId: 'p2p-guest-sock',
      nowFn: () => 1_750_000_000_000,
      fetchFn: mockResolveFetch,
    });
    activeSockets.push(hostSocket, guestSocket);

    const guestPlaybackEvents: PlaybackState[] = [];
    const hostMessages: ChatMessage[] = [];
    const guestReactions: ReactionEvent[] = [];
    const hostVoiceSignals: VoiceSignalReceivePayload[] = [];
    const guestVoiceSignals: VoiceSignalReceivePayload[] = [];

    guestSocket.on('playback:updated', (pb) => guestPlaybackEvents.push(pb));
    hostSocket.on('chat:message', (msg) => hostMessages.push(msg));
    guestSocket.on('chat:reaction', (r) => guestReactions.push(r));
    hostSocket.on('voice:signal', (sig) => hostVoiceSignals.push(sig));
    guestSocket.on('voice:signal', (sig) => guestVoiceSignals.push(sig));

    // 1. Host joins first -> claims nnc-v1-phong-chill-01-host
    const hostJoin = await emitAsync<RoomJoinAck>(hostSocket, 'room:join', {
      roomId: 'phong-chill-01',
      userId: 'u-minh',
      nickname: 'Minh Host',
    });
    expect(hostJoin.ok).toBe(true);
    expect(hostSocket.getRole()).toBe('host');

    // 2. Guest joins same room -> receives unavailable-id on host ID and connects to Host
    const guestJoin = await emitAsync<RoomJoinAck>(guestSocket, 'room:join', {
      roomId: 'phong-chill-01',
      userId: 'u-lan',
      nickname: 'Lan Guest',
    });
    expect(guestJoin.ok).toBe(true);
    expect(guestSocket.getRole()).toBe('guest');
    expect(guestJoin.room?.participants.map((p) => p.nickname)).toEqual([
      'Minh Host',
      'Lan Guest',
    ]);

    // 3. NTP clock sync ping/pong reflects Host authoritative clock
    const pong = await emitAsync<SyncPongPayload>(guestSocket, 'sync:ping', {
      clientSendMs: 1_750_000_000_100,
    });
    expect(pong.clientSendMs).toBe(1_750_000_000_100);
    expect(pong.serverNowMs).toBe(simulatedHostNow);

    // 4. Guest adds YouTube link (resolving via /api/resolve-link on Coordinator) -> starts playing immediately
    const addFirst = await emitAsync<QueueAddAck>(guestSocket, 'queue:add', {
      url: 'https://youtu.be/dQw4w9WgXcQ',
      playNow: true,
    });
    expect(addFirst.ok).toBe(true);
    expect(mockResolveFetch).toHaveBeenCalled();
    expect(addFirst.playback?.currentTrack?.title).toBe('Bản Tình Ca Đêm Mưa (YouTube)');
    expect(addFirst.playback?.isPlaying).toBe(true);

    // 5. Host queues a static demo WAV track as Up Next
    const addSecond = await emitAsync<QueueAddAck>(hostSocket, 'queue:add', {
      url: '/demo-tracks/dem-mua-sai-gon.wav',
      playNow: false,
    });
    expect(addSecond.ok).toBe(true);
    expect(addSecond.queue).toHaveLength(1);
    expect(addSecond.queue?.[0]?.title).toBe('Đêm Mưa Sài Gòn');

    // 6. Synced seek, pause, play & idempotent playback:ended advancement
    simulatedHostNow += 2_000;
    const seekAck = await emitAsync<{ ok: boolean; playback?: PlaybackState }>(
      guestSocket,
      'playback:seek',
      { positionSec: 48.5 }
    );
    expect(seekAck.ok).toBe(true);
    expect(seekAck.playback?.positionSec).toBe(48.5);

    await waitFor(() => {
      expect(guestPlaybackEvents.some((p) => p.positionSec === 48.5)).toBe(true);
    });

    const pauseAck = await emitAsync<{ ok: boolean; playback?: PlaybackState }>(
      hostSocket,
      'playback:pause',
      { positionSec: 50 }
    );
    expect(pauseAck.playback?.isPlaying).toBe(false);
    expect(pauseAck.playback?.positionSec).toBe(50);

    const playAck = await emitAsync<{ ok: boolean; playback?: PlaybackState }>(
      guestSocket,
      'playback:play'
    );
    expect(playAck.playback?.isPlaying).toBe(true);

    const firstTrackId = addFirst.track!.id;
    const [endedByHost, endedByGuest] = await Promise.all([
      emitAsync<PlaybackEndedAck>(hostSocket, 'playback:ended', { trackId: firstTrackId }),
      emitAsync<PlaybackEndedAck>(guestSocket, 'playback:ended', { trackId: firstTrackId }),
    ]);
    // Exactly one advances to 'Đêm Mưa Sài Gòn'
    expect([endedByHost.advanced, endedByGuest.advanced].filter(Boolean)).toHaveLength(1);
    expect(endedByHost.playback?.currentTrack?.title).toBe('Đêm Mưa Sài Gòn');

    // 7. Real-time Chat & Floating Reactions
    const chatAck = await emitAsync<ChatSendAck>(guestSocket, 'chat:send', {
      text: 'Nhạc nghe êm quá Minh ơi!',
    });
    expect(chatAck.ok).toBe(true);
    await waitFor(() => {
      expect(hostMessages.some((m) => m.text === 'Nhạc nghe êm quá Minh ơi!')).toBe(true);
    });

    await emitAsync<{ ok: boolean }>(hostSocket, 'chat:react', { emoji: '🔥' });
    await waitFor(() => {
      expect(guestReactions.some((r) => r.emoji === '🔥' && r.senderName === 'Minh Host')).toBe(
        true
      );
    });

    // 8. WebRTC Voice join & targeted SDP/ICE signal relay over P2P DataChannel
    const hostVoiceJoin = await emitAsync<VoiceJoinAck>(hostSocket, 'voice:join');
    expect(hostVoiceJoin.ok).toBe(true);
    expect(hostVoiceJoin.peerSocketIds).toEqual([]);

    const guestVoiceJoin = await emitAsync<VoiceJoinAck>(guestSocket, 'voice:join');
    expect(guestVoiceJoin.ok).toBe(true);
    expect(guestVoiceJoin.peerSocketIds).toEqual(['p2p-host-sock']);

    const offerSignal = await emitAsync<{ ok: boolean }>(guestSocket, 'voice:signal', {
      targetSocketId: 'p2p-host-sock',
      signal: { type: 'offer', sdp: { type: 'offer', sdp: 'v=0-mock-offer' } },
    });
    expect(offerSignal.ok).toBe(true);

    await waitFor(() => {
      expect(hostVoiceSignals).toHaveLength(1);
      expect(hostVoiceSignals[0].fromSocketId).toBe('p2p-guest-sock');
      expect(hostVoiceSignals[0].signal.type).toBe('offer');
    });

    const answerSignal = await emitAsync<{ ok: boolean }>(hostSocket, 'voice:signal', {
      targetSocketId: 'p2p-guest-sock',
      signal: { type: 'answer', sdp: { type: 'answer', sdp: 'v=0-mock-answer' } },
    });
    expect(answerSignal.ok).toBe(true);

    await waitFor(() => {
      expect(guestVoiceSignals).toHaveLength(1);
      expect(guestVoiceSignals[0].fromSocketId).toBe('p2p-host-sock');
      expect(guestVoiceSignals[0].signal.type).toBe('answer');
    });

    net.destroyAll();
  });

  it('performs automatic Host Failover when the Host disconnects, preserving RoomSnapshot across remaining peers', async () => {
    const net = createInMemoryP2PNetwork();
    let clock = 1_750_100_000_000;

    const host = createP2PSocketAdapter({
      driver: net.createDriver(),
      socketId: 'peer-host-1',
      nowFn: () => (clock += 10),
    });
    const guestA = createP2PSocketAdapter({
      driver: net.createDriver(),
      socketId: 'peer-guest-2',
      nowFn: () => (clock += 10),
    });
    const guestB = createP2PSocketAdapter({
      driver: net.createDriver(),
      socketId: 'peer-guest-3',
      nowFn: () => (clock += 10),
    });
    activeSockets.push(host, guestA, guestB);

    const stateTracker: {
      guestARoom: RoomSnapshot | null;
      guestBRoom: RoomSnapshot | null;
      guestBPlayback: PlaybackState | null;
    } = {
      guestARoom: null,
      guestBRoom: null,
      guestBPlayback: null,
    };
    const guestBMessages: ChatMessage[] = [];

    guestA.on('room:state', (r) => {
      stateTracker.guestARoom = r;
    });
    guestB.on('room:state', (r) => {
      stateTracker.guestBRoom = r;
    });
    guestB.on('playback:updated', (pb) => {
      stateTracker.guestBPlayback = pb;
    });
    guestB.on('chat:message', (m) => {
      guestBMessages.push(m);
    });

    await emitAsync<RoomJoinAck>(host, 'room:join', {
      roomId: 'phong-failover-99',
      nickname: 'Host Đầu Tiên',
    });
    await emitAsync<RoomJoinAck>(guestA, 'room:join', {
      roomId: 'phong-failover-99',
      nickname: 'Khách A (Kế nhiệm)',
    });
    await emitAsync<RoomJoinAck>(guestB, 'room:join', {
      roomId: 'phong-failover-99',
      nickname: 'Khách B',
    });

    await emitAsync<QueueAddAck>(host, 'queue:add', {
      url: '/demo-tracks/lofi-chieu-cuoi-tuan.wav',
      playNow: true,
    });
    await emitAsync(host, 'playback:seek', { positionSec: 9.2 });

    await waitFor(() => {
      expect(stateTracker.guestBPlayback?.currentTrack?.title).toBe('Lofi Chiều Cuối Tuần');
      expect(stateTracker.guestBPlayback?.positionSec).toBe(9.2);
    });

    // Abruptly disconnect Host -> Guest A (earliest-joined remaining peer) promotes to Host, Guest B reconnects
    host.disconnect();

    await waitFor(
      () => {
        expect(guestA.getRole()).toBe('host');
        expect(guestB.getRole()).toBe('guest');
      },
      { timeout: 3000 }
    );

    await waitFor(() => {
      expect(stateTracker.guestARoom?.playback.currentTrack?.title).toBe('Lofi Chiều Cuối Tuần');
      expect(stateTracker.guestARoom?.participants.map((p) => p.socketId)).toEqual([
        'peer-guest-2',
        'peer-guest-3',
      ]);
      expect(stateTracker.guestBRoom?.playback.currentTrack?.title).toBe('Lofi Chiều Cuối Tuần');
    });

    // Verify Guest B can send chat messages through the newly promoted Host (Guest A)
    const afterFailoverChat = await emitAsync<ChatSendAck>(guestB, 'chat:send', {
      text: 'Phòng vẫn chạy mượt sau khi Host cũ thoát!',
    });
    expect(afterFailoverChat.ok).toBe(true);
    expect(guestBMessages.some((m) => m.text.includes('Phòng vẫn chạy mượt'))).toBe(true);
    expect(stateTracker.guestBRoom?.playback.currentTrack?.title).toBe('Lofi Chiều Cuối Tuần');

    net.destroyAll();
  });

  it('streams local uploaded audio files in 64KB chunks via intercepted POST /api/rooms/:roomId/upload to all peers and late joiners, capping at 25MB', async () => {
    const net = createInMemoryP2PNetwork();

    const host = createP2PSocketAdapter({
      driver: net.createDriver(),
      socketId: 'uploader-host',
    });
    const guest = createP2PSocketAdapter({
      driver: net.createDriver(),
      socketId: 'listener-guest',
    });
    activeSockets.push(host, guest);

    await emitAsync<RoomJoinAck>(host, 'room:join', {
      roomId: 'phong-upload-p2p',
      nickname: 'Minh Upload',
    });
    await emitAsync<RoomJoinAck>(guest, 'room:join', {
      roomId: 'phong-upload-p2p',
      nickname: 'Lan Nghe',
    });

    // Create a 150 KB binary WAV payload (> 2 * 64KB => 3 chunks over P2P!)
    const totalLength = P2P_FILE_CHUNK_BYTES * 2 + 18_944; // ~150 KB
    const rawBytes = new Uint8Array(totalLength);
    rawBytes.set([0x52, 0x49, 0x46, 0x46], 0); // "RIFF"
    for (let i = 4; i < rawBytes.length; i++) {
      rawBytes[i] = (i * 13 + 7) & 0xff;
    }

    const audioFile = new File([rawBytes], 'ban-thu-acoustic-moi.wav', {
      type: 'audio/wav',
    });
    const formData = new FormData();
    formData.append('file', audioFile);

    const uploadRes = await fetch('/api/rooms/phong-upload-p2p/upload', {
      method: 'POST',
      headers: { 'x-nnc-socket-id': 'uploader-host' },
      body: formData,
    });
    expect(uploadRes.status).toBe(201);
    const uploadJson = (await uploadRes.json()) as UploadAudioResponse;
    expect(uploadJson.ok).toBe(true);
    expect(uploadJson.title).toBe('ban thu acoustic moi');
    expect(uploadJson.url).toMatch(/^p2p-audio:\/\//);

    const canonicalP2pUrl = uploadJson.url!;

    // Wait for Guest's isolated P2PFileShareController to reassemble all 3 chunks
    await waitFor(() => {
      const guestStored = guest.getFileShareController().getStoredFile(canonicalP2pUrl);
      expect(guestStored).toBeDefined();
      expect(guestStored!.bytes.byteLength).toBe(totalLength);
    });

    const guestStored = guest.getFileShareController().getStoredFile(canonicalP2pUrl)!;
    // Verify byte-for-byte integrity across all 3 chunks
    expect(Buffer.from(guestStored.bytes).equals(Buffer.from(rawBytes))).toBe(true);
    expect(guestStored.blobUrl).toMatch(/^blob:/);
    expect(window.__nncResolveP2PAudioUrl?.(canonicalP2pUrl)).toMatch(/^blob:/);

    // Add uploaded track to room playback and verify Guest receives its own local Blob URL
    let guestReceivedPlayback: PlaybackState | null = null;
    guest.on('playback:updated', (pb) => {
      guestReceivedPlayback = pb;
    });

    const queueAck = await emitAsync<QueueAddAck>(host, 'queue:add', {
      url: canonicalP2pUrl,
      title: uploadJson.title,
      sourceType: 'upload',
      playNow: true,
    });
    expect(queueAck.ok).toBe(true);
    expect(queueAck.playback?.currentTrack?.url).toMatch(/^blob:/);

    await waitFor(() => {
      expect(guestReceivedPlayback?.currentTrack?.url).toBe(guestStored.blobUrl);
      expect(guestReceivedPlayback?.currentTrack?.sourceType).toBe('upload');
    });

    // Late joiner joining AFTER upload also receives all 64KB chunks and resolves its own Blob URL!
    const lateGuest = createP2PSocketAdapter({
      driver: net.createDriver(),
      socketId: 'late-joiner-peer',
    });
    activeSockets.push(lateGuest);

    const lateJoinAck = await emitAsync<RoomJoinAck>(lateGuest, 'room:join', {
      roomId: 'phong-upload-p2p',
      nickname: 'Hải Vào Sau',
    });
    expect(lateJoinAck.ok).toBe(true);

    await waitFor(() => {
      const lateStored = lateGuest.getFileShareController().getStoredFile(canonicalP2pUrl);
      expect(lateStored).toBeDefined();
      expect(lateStored!.bytes.byteLength).toBe(totalLength);
      expect(lateJoinAck.room?.playback.currentTrack?.url).toBe(lateStored!.blobUrl);
    });

    // Verify > 25 MB upload is rejected cleanly with 413 friendly error
    const oversizedFile = {
      name: 'oversized-mix.wav',
      type: 'audio/wav',
      size: 26 * 1024 * 1024,
      arrayBuffer: async () => new ArrayBuffer(0),
    } as unknown as Blob;
    const rejectResult = await host
      .getFileShareController()
      .registerAndBroadcastFile(oversizedFile, 'oversized-mix.wav');
    expect(rejectResult.ok).toBe(false);
    if (!rejectResult.ok) {
      expect(rejectResult.statusCode).toBe(413);
      expect(rejectResult.error).toContain('25MB');
    }

    net.destroyAll();
  });

  it('establishes RTCDataChannel over createLocalWebRtcDataChannelDriver and records DataChannel telemetry', async () => {
    class PairableDataChannel {
      public readyState: RTCDataChannelState = 'connecting';
      public bufferedAmount = 0;
      public bufferedAmountLowThreshold = 0;
      public onopen: (() => void) | null = null;
      public onmessage: ((ev: MessageEvent) => void) | null = null;
      public onclose: (() => void) | null = null;
      public onerror: (() => void) | null = null;
      public onbufferedamountlow: (() => void) | null = null;
      public remotePeerChannel: PairableDataChannel | null = null;

      public send(data: string): void {
        const peer = this.remotePeerChannel;
        if (!peer || peer.readyState !== 'open') return;
        queueMicrotask(() => {
          peer.onmessage?.({ data } as MessageEvent);
        });
      }

      public close(): void {
        if (this.readyState === 'closed') return;
        this.readyState = 'closed';
        this.onclose?.();
        if (this.remotePeerChannel && this.remotePeerChannel.readyState !== 'closed') {
          this.remotePeerChannel.close();
        }
      }
    }

    const offerRegistry = new Map<string, PairableMockPeerConnection>();
    let offerCounter = 0;

    class PairableMockPeerConnection {
      public connectionState: RTCPeerConnectionState = 'new';
      public onicecandidate: ((ev: RTCPeerConnectionIceEvent) => void) | null = null;
      public ondatachannel: ((ev: RTCDataChannelEvent) => void) | null = null;
      public onconnectionstatechange: (() => void) | null = null;
      public createdChannel: PairableDataChannel | null = null;
      private offerId = '';
      private pairedPeer: PairableMockPeerConnection | null = null;

      public createDataChannel(): RTCDataChannel {
        const ch = new PairableDataChannel();
        this.createdChannel = ch;
        return ch as unknown as RTCDataChannel;
      }

      public async createOffer(): Promise<RTCSessionDescriptionInit> {
        this.offerId = `offer-${++offerCounter}`;
        offerRegistry.set(this.offerId, this);
        return { type: 'offer', sdp: this.offerId };
      }

      public async setLocalDescription(_desc: RTCSessionDescriptionInit): Promise<void> {
        queueMicrotask(() => {
          this.onicecandidate?.({
            candidate: {
              candidate: 'candidate:1 1 udp 2122260223 127.0.0.1 50000 typ host',
              sdpMid: '0',
              sdpMLineIndex: 0,
              toJSON: () => ({
                candidate: 'candidate:1 1 udp 2122260223 127.0.0.1 50000 typ host',
                sdpMid: '0',
                sdpMLineIndex: 0,
              }),
            },
          } as unknown as RTCPeerConnectionIceEvent);
        });
      }

      public async setRemoteDescription(desc: RTCSessionDescriptionInit): Promise<void> {
        if (desc.type === 'offer' && desc.sdp) {
          const initiator = offerRegistry.get(desc.sdp);
          if (initiator && initiator.createdChannel) {
            this.pairedPeer = initiator;
            initiator.pairedPeer = this;
            const responderChannel = new PairableDataChannel();
            initiator.createdChannel.remotePeerChannel = responderChannel;
            responderChannel.remotePeerChannel = initiator.createdChannel;
            this.ondatachannel?.({
              channel: responderChannel as unknown as RTCDataChannel,
            } as RTCDataChannelEvent);
          }
        } else if (desc.type === 'answer' && this.pairedPeer && this.createdChannel) {
          const responderCh = this.createdChannel.remotePeerChannel!;
          this.connectionState = 'connected';
          this.pairedPeer.connectionState = 'connected';
          this.createdChannel.readyState = 'open';
          responderCh.readyState = 'open';
          queueMicrotask(() => {
            this.createdChannel?.onopen?.();
            responderCh.onopen?.();
          });
        }
      }

      public async createAnswer(): Promise<RTCSessionDescriptionInit> {
        return { type: 'answer', sdp: `answer-for-${this.pairedPeer?.offerId ?? ''}` };
      }

      public async addIceCandidate(): Promise<void> {}

      public close(): void {
        this.connectionState = 'closed';
        this.createdChannel?.close();
      }
    }

    vi.stubGlobal('RTCPeerConnection', PairableMockPeerConnection);
    delete window.__nncP2PDataChannelStats;

    const hostSock = createP2PSocketAdapter({
      driver: createLocalWebRtcDataChannelDriver('test-webrtc-dc-bus'),
      socketId: 'dc-host',
    });
    const guestSock = createP2PSocketAdapter({
      driver: createLocalWebRtcDataChannelDriver('test-webrtc-dc-bus'),
      socketId: 'dc-guest',
    });
    activeSockets.push(hostSock, guestSock);

    const hostJoin = await emitAsync<RoomJoinAck>(hostSock, 'room:join', {
      roomId: 'phong-webrtc-dc',
      nickname: 'Minh DC',
    });
    expect(hostJoin.ok).toBe(true);
    expect(hostSock.getRole()).toBe('host');

    const guestJoin = await emitAsync<RoomJoinAck>(guestSock, 'room:join', {
      roomId: 'phong-webrtc-dc',
      nickname: 'Lan DC',
    });
    expect(guestJoin.ok).toBe(true);
    expect(guestSock.getRole()).toBe('guest');
    expect(guestJoin.room?.participants).toHaveLength(2);

    const chatRes = await emitAsync<ChatSendAck>(guestSock, 'chat:send', {
      text: 'Kết nối thẳng qua RTCDataChannel!',
    });
    expect(chatRes.ok).toBe(true);
    const dcStats = (window as Window).__nncP2PDataChannelStats;
    expect(dcStats?.messagesSent).toBeGreaterThan(0);
    expect(dcStats?.bytesReceived).toBeGreaterThan(50);

    vi.unstubAllGlobals();
  });

  it('enforces P2P room roles (host/dj/member), controlMode lock toggle, library:sync, and DJ-first host promotion', async () => {
    const net = createInMemoryP2PNetwork();
    let now = 1_760_000_000_000;

    const minh = createP2PSocketAdapter({
      driver: net.createDriver(),
      socketId: 'p2p-minh',
      nowFn: () => (now += 10),
    });
    const hung = createP2PSocketAdapter({
      driver: net.createDriver(),
      socketId: 'p2p-hung',
      nowFn: () => (now += 10),
    });
    const lan = createP2PSocketAdapter({
      driver: net.createDriver(),
      socketId: 'p2p-lan',
      nowFn: () => (now += 10),
    });
    activeSockets.push(minh, hung, lan);

    await emitAsync<RoomJoinAck>(minh, 'room:join', {
      roomId: 'phong-p2p-roles',
      nickname: 'Minh',
    });
    await emitAsync<RoomJoinAck>(hung, 'room:join', {
      roomId: 'phong-p2p-roles',
      nickname: 'Hùng',
    });
    const lanJoin = await emitAsync<RoomJoinAck>(lan, 'room:join', {
      roomId: 'phong-p2p-roles',
      nickname: 'Lan',
    });

    expect(lanJoin.room?.participants.map((p) => ({ n: p.nickname, r: p.role }))).toEqual([
      { n: 'Minh', r: 'host' },
      { n: 'Hùng', r: 'member' },
      { n: 'Lan', r: 'member' },
    ]);

    // Host Minh locks room and promotes Lan (who joined AFTER Hùng!) to DJ
    const lockRes = await emitAsync<{ ok: boolean; controlMode?: string }>(
      minh,
      'room:set-control-mode',
      { controlMode: 'host-dj-only' }
    );
    expect(lockRes.ok).toBe(true);
    expect(lockRes.controlMode).toBe('host-dj-only');

    const promoteRes = await emitAsync<{ ok: boolean }>(minh, 'room:set-role', {
      targetSocketId: 'p2p-lan',
      role: 'dj',
    });
    expect(promoteRes.ok).toBe(true);

    // Member Hùng is blocked while DJ Lan is allowed
    const hungBlocked = await emitAsync<QueueAddAck>(hung, 'queue:add', {
      url: '/demo-tracks/dem-mua-sai-gon.wav',
      playNow: true,
    });
    expect(hungBlocked.ok).toBe(false);

    const lanAllowed = await emitAsync<QueueAddAck>(lan, 'queue:add', {
      url: '/demo-tracks/dem-mua-sai-gon.wav',
      playNow: true,
    });
    expect(lanAllowed.ok).toBe(true);
    expect(lanAllowed.track?.addedBy).toBe('Lan');
    expect(lanAllowed.playback?.anchorPositionSec).toBe(0);

    // library:sync relays over P2P
    let receivedSync: unknown = null;
    hung.on('library:sync', (payload) => {
      receivedSync = payload;
    });
    await emitAsync(lan, 'library:sync', { version: 1, senderName: 'Lan' });
    await waitFor(() => {
      expect(receivedSync).toEqual({ version: 1, senderName: 'Lan' });
    });

    // When Host Minh disconnects, DJ Lan promotes to Host ahead of Member Hùng!
    minh.disconnect();
    await waitFor(
      () => {
        expect(lan.getRole()).toBe('host');
        expect(hung.getRole()).toBe('guest');
      },
      { timeout: 3000 }
    );

    net.destroyAll();
  });
});
