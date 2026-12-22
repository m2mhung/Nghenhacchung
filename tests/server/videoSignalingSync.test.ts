import { expect, it, vi } from 'vitest';
import { io } from 'socket.io-client';
import { createAppServer } from '../../src/server/index.js';
import { createInMemoryP2PNetwork, createP2PSocketAdapter } from '../../src/client/transport/p2pSocketAdapter.js';
import type { VideoResult } from '../../src/shared/types.js';

it.each(['socket', 'p2p'])('%s enforces room video membership, capacity, replacement and cleanup', async transport => {
  const server = transport === 'socket' ? createAppServer() : null;
  const url = (await server?.start(0, '127.0.0.1'))?.url;
  const net = createInMemoryP2PNetwork();
  const clients = Array.from({ length: 8 }, () => url
    ? io(url, { transports: ['websocket'], forceNew: true })
    : createP2PSocketAdapter({ driver: net.createDriver() }));
  const send = (index: number, event: string, payload = {}) => new Promise<VideoResult>(resolve => {
    const client = clients[index] as { emit(event: string, payload: object, ack: typeof resolve): void };
    client.emit(event, payload, resolve);
  });
  try {
    for (let i = 0; i < clients.length; i++)
      expect((await send(i, 'room:join', { roomId: i === 7 ? 'r-x99' : 'r-v57', nickname: 'Peer' + i })).ok).toBe(true);
    const camera = (i: number, enabled = true) => send(i, 'video:camera-set', { enabled });
    for (let i = 0; i < 6; i++) expect((await camera(i)).ok).toBe(true);
    expect(await camera(6)).toMatchObject({ ok: false, error: expect.stringContaining('6 webcam') });
    await camera(1, false);
    expect(Object.keys((await camera(6)).videoState!.cameras)).toHaveLength(6);
    const replaced = vi.fn(), received = vi.fn(), other = vi.fn(), state = vi.fn();
    clients[0].on('video:screen-replaced', replaced);
    clients[0].on('video:state-updated', state);
    clients[1].on('video:signal', received);
    clients[2].on('video:signal', other);
    await send(0, 'video:screen-start');
    expect((await send(6, 'video:screen-start')).replacedSocketId).toBe(clients[0].id);
    await vi.waitFor(() => expect(replaced).toHaveBeenCalledWith(expect.objectContaining({ newPresenterSocketId: clients[6].id })));
    await send(0, 'video:screen-stop');
    expect((await send(0, 'video:screen-mode', { mode: 'motion' })).ok).toBe(false);
    expect((await send(6, 'video:screen-mode', { mode: 'motion' })).videoState?.screenShare?.mode).toBe('motion');
    await send(6, 'room:nickname', { nickname: 'New' });
    const id = clients[6].id!;
    await vi.waitFor(() => expect(state.mock.lastCall?.[0]).toMatchObject({
      cameras: { [id]: { nickname: 'New' } }, screenShare: { presenterName: 'New' },
    }));
    const signal = { signal: { type: 'offer', sdp: { type: 'offer', sdp: 'test' } }, cameraStreamId: 'cam', screenStreamId: 'desk' };
    expect((await send(6, 'video:signal', { ...signal, targetSocketId: clients[7].id })).ok).toBe(false);
    expect((await send(6, 'video:signal', { ...signal, targetSocketId: clients[1].id })).ok).toBe(true);
    await vi.waitFor(() => expect(received).toHaveBeenCalledWith(expect.objectContaining({ ...signal, fromSocketId: id })));
    expect(other).not.toHaveBeenCalled();
    clients[6].disconnect();
    await vi.waitFor(() => {
      expect(state.mock.lastCall?.[0].screenShare).toBeNull();
      expect(state.mock.lastCall?.[0].cameras[id]).toBeUndefined();
    });
  } finally {
    for (const client of clients.reverse()) client.disconnect();
    await server?.close();
  }
});

it('keeps the surviving camera and drops the presenter on P2P host failover', async () => {
  const net = createInMemoryP2PNetwork();
  const [host, guest] = Array.from({ length: 2 }, () => createP2PSocketAdapter({ driver: net.createDriver() }));
  const state = vi.fn();
  try {
    for (const client of [host, guest]) {
      await new Promise(resolve => client.emit('room:join', { roomId: 'r-f57', nickname: 'Peer' }, resolve));
      await new Promise(resolve => client.emit('video:camera-set', { enabled: true }, resolve));
    }
    await new Promise(resolve => host.emit('video:screen-start', {}, resolve));
    guest.on('video:state-updated', state);
    host.disconnect();
    await vi.waitFor(() => {
      expect(guest.getRole()).toBe('host');
      expect(Object.keys(state.mock.lastCall?.[0].cameras)).toEqual([guest.id]);
      expect(state.mock.lastCall?.[0].screenShare).toBeNull();
    }, { timeout: 3000 });
  } finally {
    guest.disconnect();
    host.disconnect();
  }
});
