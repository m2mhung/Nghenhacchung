import { afterEach, describe, expect, it } from 'vitest';
import { io as createClient, type Socket } from 'socket.io-client';
import { createAppServer, type AppServerInstance } from '../../src/server/index.js';
import {
  createInMemoryP2PNetwork,
  createP2PSocketAdapter,
} from '../../src/client/transport/p2pSocketAdapter.js';
import { repeatCurrentTrack } from '../../src/shared/repeatOne.js';
import type {
  PlaybackEndedAck,
  PlaybackState,
  QueueAddAck,
  RoomJoinAck,
  RoomSnapshot,
  TrackItem,
} from '../../src/shared/types.js';

interface TestSocket {
  emit: (event: string, ...args: unknown[]) => unknown;
  on: (event: string, listener: (...args: never[]) => void) => unknown;
  disconnect: () => unknown;
}
let server: AppServerInstance | null = null;
const sockets: TestSocket[] = [];
const ask = <T>(socket: TestSocket, event: string, payload: unknown) =>
  new Promise<T>((resolve) => { socket.emit(event, payload, resolve); });

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.disconnect();
  await server?.close();
  server = null;
});

it('starts no new round for a broken song or a live tab', () => {
  const track: TrackItem = { id: 'a', url: 'x', title: 'Bài A', artist: '', sourceType: 'audio', addedBy: 'Lan', addedAt: 1 };
  const playback: PlaybackState = { currentTrack: track, isPlaying: true, positionSec: 0, updatedAtServerMs: 0, playbackRate: 1 };
  expect(repeatCurrentTrack(playback, 200, 5000, 'b')).toMatchObject({
    currentTrack: { id: 'b', title: 'Bài A', addedBy: 'Lan' }, isPlaying: true, positionSec: 0, updatedAtServerMs: 5000,
  });
  expect(repeatCurrentTrack(playback, 0.2, 5000, 'b')).toBeNull();
  expect(repeatCurrentTrack({ ...playback, currentTrack: { ...track, sourceType: 'tab-stream' } }, 200, 5000, 'b')).toBeNull();
  expect(repeatCurrentTrack({ ...playback, currentTrack: null }, 200, 5000, 'b')).toBeNull();
});

describe.each(['server', 'p2p'] as const)('repeating one song in %s mode', (mode) => {
  async function openRoom() {
    const net = createInMemoryP2PNetwork();
    const url = mode === 'server' ? (await (server = createAppServer({})).start(0, '127.0.0.1')).url : '';
    const open = async (nickname: string) => {
      const socket = (mode === 'server'
        ? createClient(url, { transports: ['websocket'], forceNew: true, reconnection: false }) as Socket
        : createP2PSocketAdapter({ driver: net.createDriver() })) as unknown as TestSocket;
      sockets.push(socket);
      const ack = await ask<RoomJoinAck>(socket, 'room:join', { roomId: 'r-7k2', userId: nickname, nickname });
      expect(ack).toMatchObject({ ok: true });
      return { socket, room: ack.room! };
    };
    const { socket: host } = await open('Host');
    const { socket: guest } = await open('Guest');
    const add = async (name: string) =>
      (await ask<QueueAddAck>(host, 'queue:add', { url: `/demo-tracks/${name}.wav` })).track!;
    const song = await add('dem-mua-sai-gon');
    const queued = await add('lofi-chieu-cuoi-tuan');
    const plays: PlaybackState[] = [];
    guest.on('playback:updated', ((playback: PlaybackState) => { plays.push(playback); }) as never);
    const endSong = async (trackId: string) => {
      await ask(host, 'playback:seek', { positionSec: song.durationSec! - 1 });
      return Promise.all([host, guest].map((s) => ask<PlaybackEndedAck>(s, 'playback:ended', { trackId })));
    };
    return { host, guest, open, song, queued, plays, endSong };
  }

  it('plays the song again once per round, keeps the queue, and goes on when turned off', async () => {
    const { host, guest, open, song, queued, plays, endSong } = await openRoom();
    const told: boolean[] = [];
    host.on('playback:repeat', ((p: { repeatOne: boolean }) => { told.push(p.repeatOne); }) as never);

    expect(await ask(guest, 'playback:set-repeat', { repeatOne: true })).toEqual({ ok: true, repeatOne: true });
    await expect.poll(() => told).toEqual([true]);

    // Two listeners report the same end: only one of them starts the next round.
    const acks = await endSong(song.id);
    expect(acks.filter((ack) => ack.advanced)).toHaveLength(1);
    await expect.poll(() => plays.at(-1)?.currentTrack?.id).not.toBe(song.id);
    const round2 = plays.at(-1)!;
    expect(round2).toMatchObject({ isPlaying: true, positionSec: 0, currentTrack: { url: song.url, title: song.title } });

    const { room } = await open('Late');
    expect(room).toMatchObject({ repeatOne: true, queue: [{ id: queued.id }] });

    expect(await ask(host, 'playback:set-repeat', { repeatOne: false })).toEqual({ ok: true, repeatOne: false });
    await new Promise((resolve) => setTimeout(resolve, 850)); // The server ignores an end right after a start.
    await endSong(round2.currentTrack!.id);
    await expect.poll(() => plays.at(-1)?.currentTrack?.id).toBe(queued.id);
  });

  it('still skips to the next song, and only for people who may control the room', async () => {
    const { host, guest, queued, plays } = await openRoom();
    expect(await ask(host, 'room:set-control-mode', { controlMode: 'host-dj-only' })).toMatchObject({ ok: true });
    expect(await ask(guest, 'playback:set-repeat', { repeatOne: true })).toMatchObject({ ok: false, error: expect.any(String) });
    expect(await ask(host, 'playback:set-repeat', { repeatOne: true })).toMatchObject({ ok: true });
    await ask(host, 'playback:next', {});
    await expect.poll(() => plays.at(-1)?.currentTrack?.id).toBe(queued.id);
  });
});

it('stays on when the P2P host leaves and somebody else takes over', async () => {
  const net = createInMemoryP2PNetwork();
  const [host, guest] = [0, 1].map(() => createP2PSocketAdapter({ driver: net.createDriver() }) as unknown as TestSocket);
  sockets.push(host, guest);
  for (const [socket, nickname] of [[host, 'Host'], [guest, 'Guest']] as const) {
    await ask(socket, 'room:join', { roomId: 'r-7k2', userId: nickname, nickname });
  }
  await ask(host, 'playback:set-repeat', { repeatOne: true });
  const states: RoomSnapshot[] = [];
  guest.on('room:state', ((room: RoomSnapshot) => { states.push(room); }) as never);
  host.disconnect();
  await expect.poll(() => states.at(-1)?.participants.length).toBe(1);
  expect(states.at(-1)).toMatchObject({ repeatOne: true });
});
