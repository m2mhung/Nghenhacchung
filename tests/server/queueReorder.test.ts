import { afterEach, describe, expect, it } from 'vitest';
import { io as createClient, type Socket } from 'socket.io-client';
import { createAppServer, type AppServerInstance } from '../../src/server/index.js';
import {
  createInMemoryP2PNetwork,
  createP2PSocketAdapter,
} from '../../src/client/transport/p2pSocketAdapter.js';
import { moveQueuedTrack } from '../../src/shared/queueOrder.js';
import type { QueueAddAck, TrackItem } from '../../src/shared/types.js';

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

it('moves inside the list only', () => {
  const list = () => ['a', 'b', 'c'].map((id) => ({ id }));
  const moved = (id: unknown, to: unknown) => {
    const queue = list();
    return moveQueuedTrack(queue, id, to) ? queue.map((t) => t.id).join('') : null;
  };
  expect(moved('a', 2)).toBe('bca');
  expect(moved('c', 0)).toBe('cab');
  expect(moved('b', 99)).toBe('acb');
  expect(moved('b', -4)).toBe('bac');
  expect(moved('b', 1)).toBe('abc');
  for (const [id, to] of [['x', 0], ['a', '1'], ['a', NaN], [undefined, 0], ['a', undefined]]) expect(moved(id, to)).toBeNull();
});

describe.each(['server', 'p2p'] as const)('queue:move in %s mode', (mode) => {
  async function openRoom() {
    const net = createInMemoryP2PNetwork();
    const url = mode === 'server' ? (await (server = createAppServer({})).start(0, '127.0.0.1')).url : '';
    const open = async (nickname: string) => {
      const socket = (mode === 'server'
        ? createClient(url, { transports: ['websocket'], forceNew: true, reconnection: false }) as Socket
        : createP2PSocketAdapter({ driver: net.createDriver() })) as unknown as TestSocket;
      sockets.push(socket);
      expect(await ask(socket, 'room:join', { roomId: 'r-7k2', userId: nickname, nickname })).toMatchObject({ ok: true });
      return socket;
    };
    const host = await open('Host');
    const guest = await open('Guest');
    const names = ['dem-mua-sai-gon', 'lofi-chieu-cuoi-tuan', 'song-bien-hoang-hon', 'dem-mua-sai-gon'];
    const tracks: TrackItem[] = [];
    for (const name of names) {
      tracks.push((await ask<QueueAddAck>(host, 'queue:add', { url: `/demo-tracks/${name}.wav` })).track!);
    }
    const seen: string[][] = [];
    guest.on('queue:updated', ((queue: TrackItem[]) => { seen.push(queue.map((t) => t.id)); }) as never);
    return { host, guest, ids: tracks.slice(1).map((t) => t.id), seen };
  }

  it('gives everybody the new order, whoever moved the song', async () => {
    const { host, guest, ids: [a, b, c], seen } = await openRoom();
    expect(await ask(guest, 'queue:move', { trackId: c, toIndex: 0 })).toEqual({ ok: true });
    await expect.poll(() => seen.at(-1)).toEqual([c, a, b]);
    expect(await ask(host, 'queue:move', { trackId: c, toIndex: 1 })).toEqual({ ok: true });
    await expect.poll(() => seen.at(-1)).toEqual([a, c, b]);
    expect(await ask(host, 'queue:move', { trackId: 'gone', toIndex: 1 })).toMatchObject({ ok: false, error: expect.any(String) });
    expect(await ask(host, 'queue:move', null)).toMatchObject({ ok: false });
  });

  it('refuses a listener of a room that only its host controls', async () => {
    const { host, guest, ids: [a, , c], seen } = await openRoom();
    expect(await ask(host, 'room:set-control-mode', { controlMode: 'host-dj-only' })).toMatchObject({ ok: true });
    expect(await ask(guest, 'queue:move', { trackId: c, toIndex: 0 })).toMatchObject({ ok: false, error: expect.any(String) });
    expect(await ask(host, 'queue:move', { trackId: a, toIndex: 2 })).toEqual({ ok: true });
    await expect.poll(() => seen.at(-1)?.at(-1)).toBe(a);
  });
});
