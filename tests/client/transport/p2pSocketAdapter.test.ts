import { afterEach, describe, expect, it, vi } from 'vitest';
import { waitFor } from '@testing-library/react';
import {
  createAdaptiveSocket,
  detectExplicitTransportFromSearch,
} from '../../../src/client/transport/createAdaptiveSocket.js';
import { P2P_FILE_CHUNK_BYTES } from '../../../src/client/transport/p2pFileShare.js';
import {
  createInMemoryP2PNetwork,
  createP2PSocketAdapter,
  type P2PVirtualSocket,
} from '../../../src/client/transport/p2pSocketAdapter.js';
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
});
