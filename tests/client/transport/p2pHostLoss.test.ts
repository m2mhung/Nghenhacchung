import { afterEach, describe, expect, it } from 'vitest';
import {
  buildHostPeerId,
  createInMemoryP2PNetwork,
  createP2PSocketAdapter,
  createPeerJsDriver,
  type P2PSocketAdapterOptions,
  type P2PVirtualSocket,
} from '../../../src/client/transport/p2pSocketAdapter.js';
import type {
  PeerDataConnection,
  PeerDriverError,
  PeerNode,
  PeerTransportDriver,
} from '../../../src/client/transport/types.js';
import type { QueueAddAck, RoomJoinAck, RoomSnapshot } from '../../../src/shared/types.js';

const ROOM = 'r-7k2';
const HOST_ID = buildHostPeerId(ROOM);
const peerError = (type: string): PeerDriverError => Object.assign(new Error(type), { type });

/** Behaves like the PeerJS cloud: it holds a lost host's code, and connecting to a dead host never opens. */
class Broker {
  private readonly net = createInMemoryP2PNetwork();
  private readonly holders = new Map<string, { inner: string; raise: (err: PeerDriverError) => void }>();
  private serial = 0;
  heldUntil = 0;
  /** Whether connecting to nobody is reported; otherwise it just stays silent. */
  tellsUnavailable = false;
  silent = false;
  /** Swallows what is sent to the host, like the seconds before a lost connection is noticed. */
  hostIsDead = false;

  driver(): PeerTransportDriver {
    const inner = this.net.createDriver();
    return {
      name: 'peerjs',
      acquirePeer: async (id) => {
        if (this.silent) return new Promise<PeerNode>(() => {});
        if (this.holders.has(id) || (id === HOST_ID && Date.now() < this.heldUntil)) throw peerError('unavailable-id');
        const innerId = `${id}#${++this.serial}`;
        const node = await inner.acquirePeer(innerId);
        const handlers = new Set<(err: PeerDriverError) => void>();
        const raise = (err: PeerDriverError) => { for (const handler of [...handlers]) handler(err); };
        this.holders.set(id, { inner: innerId, raise });
        return {
          id,
          get destroyed() { return node.destroyed; },
          connect: (target) => {
            const holder = this.holders.get(target);
            if (holder) {
              const conn = node.connect(holder.inner);
              const send = conn.send.bind(conn);
              conn.send = (data) => { if (!this.hostIsDead) send(data); };
              return conn;
            }
            if (this.tellsUnavailable) queueMicrotask(() => raise(peerError('peer-unavailable')));
            return deadConnection(target);
          },
          onIncomingConnection: (handler) => node.onIncomingConnection(handler),
          onDisconnected: (handler) => node.onDisconnected(handler),
          onError: (handler) => { handlers.add(handler); return () => handlers.delete(handler); },
          destroy: () => {
            if (this.holders.get(id)?.inner === innerId) this.holders.delete(id);
            node.destroy();
          },
        };
      },
    };
  }

  /** The host's line to the broker drops while it sleeps; it learns later that its code is taken. */
  forgetHost(): () => void {
    const holder = this.holders.get(HOST_ID)!;
    this.holders.delete(HOST_ID);
    return () => holder.raise(peerError('unavailable-id'));
  }
}

function deadConnection(peerId: string): PeerDataConnection {
  const never = () => () => {};
  return { peerId, open: false, send() {}, close() {}, onData: never, onOpen: never, onClose: never, onError: never };
}

const sockets: P2PVirtualSocket[] = [];
const ask = <T>(socket: P2PVirtualSocket, event: string, payload: unknown) =>
  new Promise<T>((resolve) => {
    (socket as unknown as { emit: (...args: unknown[]) => void }).emit(event, payload, resolve);
  });
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function person(broker: Broker, options: P2PSocketAdapterOptions = {}) {
  const socket = createP2PSocketAdapter({ driver: broker.driver(), connectTimeoutMs: 200, ...options });
  sockets.push(socket);
  const seen = { room: null as RoomSnapshot | null, notices: [] as boolean[], people: [] as string[] };
  socket.on('room:state', (room) => { seen.room = room; seen.people = room.participants.map((p) => p.nickname); });
  socket.on('room:participants', (people) => { seen.people = people.map((p) => p.nickname); });
  socket.on('queue:updated', (queue) => { if (seen.room) seen.room = { ...seen.room, queue }; });
  socket.on('playback:updated', (playback) => { if (seen.room) seen.room = { ...seen.room, playback }; });
  socket.on('room:reconnecting', ({ reconnecting }) => { seen.notices.push(reconnecting); });
  return { socket, seen, join: (nickname: string) => ask<RoomJoinAck>(socket, 'room:join', { roomId: ROOM, nickname }) };
}

afterEach(() => {
  for (const socket of sockets.splice(0)) socket.disconnect();
});

describe('losing the host of a P2P room', () => {
  it.each([true, false])('keeps trying while the broker holds the code (broker reports a dead host: %s)', async (tells) => {
    const broker = new Broker();
    broker.tellsUnavailable = tells;
    const host = person(broker);
    const guest = person(broker);
    await host.join('Host');
    await guest.join('Guest');
    await ask(host.socket, 'queue:add', { url: '/demo-tracks/dem-mua-sai-gon.wav' });

    broker.heldUntil = Date.now() + 2500;
    host.socket.disconnect();
    await expect.poll(() => guest.seen.notices, { timeout: 2400 }).toEqual([true]);
    const chat = ask(guest.socket, 'chat:send', { text: 'Còn ai không?' });

    await expect.poll(() => guest.socket.getRole(), { timeout: 6000 }).toBe('host');
    expect(await chat).toMatchObject({ ok: true });
    expect(guest.seen.notices).toEqual([true, false]);
    expect(guest.seen.people).toEqual(['Guest']);
    expect(guest.seen.room?.playback.currentTrack?.url).toContain('dem-mua-sai-gon');
  }, 12_000);

  it('answers what was already sent to the lost host instead of leaving it open', async () => {
    const broker = new Broker();
    const host = person(broker, { fetchFn: () => new Promise(() => {}) });
    const guest = person(broker);
    await host.join('Host');
    await guest.join('Guest');
    const adding = ask<QueueAddAck>(guest.socket, 'queue:add', { url: 'https://example.com/a.mp3' });
    await wait(50);
    host.socket.disconnect();
    expect(await adding).toMatchObject({ ok: false, error: expect.stringContaining('chủ phòng') });
  });

  it('delivers a chat message sent in the seconds before the loss was noticed, once', async () => {
    const broker = new Broker();
    const host = person(broker);
    const guest = person(broker);
    const other = person(broker);
    await host.join('Host');
    await guest.join('Guest');
    await other.join('Other');
    const texts: string[] = [];
    other.socket.on('chat:message', (message) => { texts.push(message.text); });
    guest.socket.emit('chat:send', { text: 'trước' });
    await expect.poll(() => texts).toEqual(['trước']);

    broker.hostIsDead = true;
    guest.socket.emit('chat:send', { text: 'trong lúc mất' });
    await wait(50);
    broker.hostIsDead = false;
    host.socket.disconnect();
    await expect.poll(() => [guest.socket.getRole(), other.socket.getRole()].sort()).toEqual(['guest', 'host']);
    await expect.poll(() => [...(other.seen.room?.messages.map((m) => m.text) ?? []), ...texts].includes('trong lúc mất')).toBe(true);
    await wait(200);
    expect(texts.filter((text) => text === 'trong lúc mất').length).toBeLessThanOrEqual(1);
    expect(texts.filter((text) => text === 'trước')).toHaveLength(1);
  });

  it('leads a host back into the room somebody else opened meanwhile, with its music', async () => {
    const broker = new Broker();
    const first = person(broker);
    await first.join('Lan');
    await ask(first.socket, 'queue:add', { url: '/demo-tracks/dem-mua-sai-gon.wav' });
    await ask(first.socket, 'queue:add', { url: '/demo-tracks/lofi-chieu-cuoi-tuan.wav' });

    const wakeUp = broker.forgetHost();
    const second = person(broker);
    await second.join('Minh');
    expect(second.seen.people).toEqual(['Minh']);
    wakeUp();

    await expect.poll(() => second.seen.people).toEqual(['Minh', 'Lan']);
    await expect.poll(() => first.seen.people).toEqual(['Minh', 'Lan']);
    expect([first.socket.getRole(), second.socket.getRole()]).toEqual(['guest', 'host']);
    await expect.poll(() => second.seen.room?.playback.currentTrack?.url).toContain('dem-mua-sai-gon');
    await expect.poll(() => second.seen.room?.queue.length).toBe(1);
  });

  it('gives up the seats of people who never came back', async () => {
    const broker = new Broker();
    const host = person(broker);
    const guest = person(broker, { rejoinGraceMs: 300 });
    const gone = person(broker);
    await host.join('Host');
    await guest.join('Guest');
    await gone.join('Gone');
    await expect.poll(() => guest.seen.people).toHaveLength(3);
    // The third person closes the app in the same moment as the host.
    gone.socket.disconnect();
    host.socket.disconnect();
    await expect.poll(() => guest.socket.getRole()).toBe('host');
    await expect.poll(() => guest.seen.people, { timeout: 2000 }).toEqual(['Guest']);
  });
});

it('notices a vanished host although PeerJS keeps the connection open', async () => {
  class Emitter {
    private readonly handlers = new Map<string, ((...args: unknown[]) => void)[]>();
    on(event: string, handler: (...args: unknown[]) => void) {
      this.handlers.set(event, [...(this.handlers.get(event) ?? []), handler]);
    }
    fire(event: string, ...args: unknown[]) { for (const handler of this.handlers.get(event) ?? []) handler(...args); }
  }
  // What Chrome does: iceConnectionState stays "disconnected", only connectionState says "failed".
  const pc = Object.assign(new EventTarget(), { connectionState: 'connected', iceConnectionState: 'connected' });
  class Connection extends Emitter {
    peer = 'host';
    open = true;
    peerConnection = pc;
    send() {}
    close() { this.fire('close'); }
  }
  class FakePeer extends Emitter {
    destroyed = false;
    constructor(id: string) { super(); queueMicrotask(() => this.fire('open', id)); }
    connect() { return new Connection(); }
    destroy() { this.destroyed = true; }
  }
  const node = await createPeerJsDriver({ peerCtor: FakePeer as never }).acquirePeer('guest');
  const conn = node.connect('host');
  let closed = 0;
  conn.onClose(() => { closed += 1; });
  Object.assign(pc, { connectionState: 'disconnected', iceConnectionState: 'disconnected' });
  pc.dispatchEvent(new Event('connectionstatechange'));
  expect(closed).toBe(0); // A short dropout often heals by itself.
  pc.connectionState = 'failed';
  pc.dispatchEvent(new Event('connectionstatechange'));
  expect(closed).toBe(1);
  expect(conn.open).toBe(false);
});

describe('joining a P2P room', () => {
  it('answers when the signaling server is silent, and never enters a room that was left', async () => {
    const broker = new Broker();
    broker.silent = true;
    const { socket, join } = person(broker);
    expect(await join('Lan')).toMatchObject({ ok: false, error: expect.stringContaining('kiểm tra mạng') });
    expect(socket.getRole()).toBe('idle');

    broker.silent = false;
    broker.heldUntil = Date.now() + 400;
    void join('Lan');
    await wait(50);
    await new Promise((resolve) => { socket.emit('room:leave', resolve as never); });
    await wait(900);
    expect(socket.getRole()).toBe('idle');
  });

  it('refuses a guest who claims to be the host or somebody else', async () => {
    const broker = new Broker();
    const host = person(broker, { socketId: 'p2p-host' });
    const guest = person(broker, { socketId: 'p2p-guest' });
    await host.join('Host');
    await guest.join('Guest');
    await ask(host.socket, 'room:set-control-mode', { controlMode: 'host-dj-only' });

    const node = await broker.driver().acquirePeer('stranger');
    const conn = node.connect(HOST_ID);
    const answers: Array<{ reqId: string; response: { ok: boolean } }> = [];
    conn.onData((data) => { if ((data as { kind: string }).kind === 'rpc:ack') answers.push(data as never); });
    const send = (reqId: string, fromSocketId: string, event: string, payload: unknown) =>
      conn.send({ kind: 'rpc:request', reqId, fromSocketId, event, args: [payload] });
    send('1', 'p2p-host', 'room:set-control-mode', { controlMode: 'open' });
    send('2', 'p2p-stranger', 'room:join', { roomId: ROOM, nickname: 'Stranger' });
    send('3', 'p2p-host', 'room:set-control-mode', { controlMode: 'open' });
    send('4', 'p2p-guest', 'chat:send', { text: 'Tôi là Guest' });
    await expect.poll(() => answers.length).toBe(4);
    expect(Object.fromEntries(answers.map((a) => [a.reqId, a.response.ok])))
      .toEqual({ 1: false, 2: true, 3: false, 4: false });
    node.destroy();
  });
});
