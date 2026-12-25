import { afterEach, describe, expect, it } from 'vitest';
import { io as createClient, type Socket } from 'socket.io-client';
import { createAppServer, type AppServerInstance } from '../../src/server/index.js';
import {
  createInMemoryP2PNetwork,
  createP2PSocketAdapter,
} from '../../src/client/transport/p2pSocketAdapter.js';
import { AVATAR_ICON_IDS, MAX_AVATAR_CHARS, applyAvatars, avatarIconId, cleanAvatar } from '../../src/shared/avatar.js';
import type { Participant, RoomJoinAck } from '../../src/shared/types.js';

interface TestSocket {
  id?: string;
  emit: (event: string, ...args: unknown[]) => unknown;
  on: (event: string, listener: (...args: never[]) => void) => unknown;
  disconnect: () => unknown;
}
let server: AppServerInstance | null = null;
const sockets: TestSocket[] = [];
const ask = <T>(socket: TestSocket, event: string, payload: unknown) =>
  new Promise<T>((resolve) => { socket.emit(event, payload, resolve); });
const PHOTO = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.disconnect();
  await server?.close();
  server = null;
});

describe('what may be somebody’s picture', () => {
  it('accepts the app’s own pictures and small photos', () => {
    for (const id of AVATAR_ICON_IDS) expect(cleanAvatar(`icon:${id}`)).toBe(`icon:${id}`);
    for (const type of ['jpeg', 'png', 'webp']) {
      expect(cleanAvatar(`data:image/${type};base64,AAAA`)).toBe(`data:image/${type};base64,AAAA`);
    }
    expect(avatarIconId('icon:cat')).toBe('cat');
  });

  it.each([
    ['a web address, which would tell its server who is in the room', 'https://example.com/me.png'],
    ['an SVG, which can hold a script', 'data:image/svg+xml;base64,PHN2Zz4='],
    ['a page', 'data:text/html;base64,PGI+'],
    ['text behind the picture', 'data:image/png;base64,AAAA" onerror="x'],
    ['a picture that is too big', `data:image/png;base64,${'A'.repeat(MAX_AVATAR_CHARS)}`],
    ['an unknown icon', 'icon:constructor'],
    ['something that is no text', ['icon:cat']],
    ['nothing', null],
  ])('refuses %s', (_, value) => {
    expect(cleanAvatar(value)).toBeNull();
  });

  it('keeps what it had when a message makes no sense', () => {
    const kept = new Map([['a', 'icon:cat']]);
    for (const nonsense of [null, undefined, 'x', 7]) applyAvatars(kept, nonsense);
    expect([...kept]).toEqual([['a', 'icon:cat']]);
    applyAvatars(kept, { b: 'icon:dog', a: null });
    expect([...kept]).toEqual([['b', 'icon:dog']]);
  });
});

/** Opens a socket and collects every picture it is told about. */
function watch(socket: TestSocket) {
  sockets.push(socket);
  const seen = new Map<string, string>();
  const snapshots: string[] = [];
  const names: string[][] = [];
  socket.on('room:avatars', ((changes: unknown) => applyAvatars(seen, changes)) as never);
  for (const event of ['room:state', 'room:participants']) {
    socket.on(event, ((payload: unknown) => { snapshots.push(JSON.stringify(payload)); }) as never);
  }
  socket.on('room:participants', ((people: Participant[]) => { names.push(people.map((p) => p.nickname)); }) as never);
  const join = (nickname: string) => ask<RoomJoinAck>(socket, 'room:join', { roomId: 'r-7k2', userId: nickname, nickname });
  return { socket, seen, snapshots, names, join };
}

describe.each(['server', 'p2p'] as const)('pictures in %s mode', (mode) => {
  async function openRoom() {
    const net = createInMemoryP2PNetwork();
    const url = mode === 'server' ? (await (server = createAppServer({})).start(0, '127.0.0.1')).url : '';
    return async (nickname: string) => {
      const person = watch((mode === 'server'
        ? createClient(url, { transports: ['websocket'], forceNew: true, reconnection: false }) as Socket
        : createP2PSocketAdapter({ driver: net.createDriver() })) as unknown as TestSocket);
      const ack = await person.join(nickname);
      expect(ack).toMatchObject({ ok: true });
      return { ...person, id: person.socket.id!, ack };
    };
  }

  it('shows a picture to everybody, and to people who come later', async () => {
    const open = await openRoom();
    const [host, guest] = [await open('Host'), await open('Guest')];
    expect(await ask(guest.socket, 'room:set-avatar', { avatar: PHOTO })).toEqual({ ok: true });
    expect(await ask(host.socket, 'room:set-avatar', { avatar: 'icon:cat' })).toEqual({ ok: true });
    const both = [[guest.id, PHOTO], [host.id, 'icon:cat']];
    await expect.poll(() => [...host.seen]).toEqual(both);
    await expect.poll(() => [...guest.seen]).toEqual(both);

    const late = await open('Late');
    await expect.poll(() => [...late.seen]).toEqual(both);

    expect(await ask(guest.socket, 'room:set-avatar', { avatar: null })).toEqual({ ok: true });
    await expect.poll(() => [...late.seen]).toEqual([[host.id, 'icon:cat']]);

    // The room is sent again on every change: with photos in it, 60 people would send 60 photos each time.
    for (const person of [host, guest, late]) {
      expect([JSON.stringify(person.ack), ...person.snapshots].join()).not.toMatch(/base64|icon:/);
    }
  });

  it('refuses anything that is not a small picture', async () => {
    const open = await openRoom();
    const [host, guest] = [await open('Host'), await open('Guest')];
    for (const avatar of ['https://example.com/me.png', 'icon:nobody', undefined]) {
      expect(await ask(guest.socket, 'room:set-avatar', { avatar })).toMatchObject({ ok: false });
    }
    expect(host.seen.size).toBe(0);
  });

  it('does not hand out the picture of somebody who left', async () => {
    const open = await openRoom();
    const [host, guest] = [await open('Host'), await open('Guest')];
    await ask(guest.socket, 'room:set-avatar', { avatar: PHOTO });
    await ask(host.socket, 'room:set-avatar', { avatar: 'icon:dog' });
    await new Promise((resolve) => { guest.socket.emit('room:leave', resolve); });
    const late = await open('Late');
    await expect.poll(() => [...late.seen]).toEqual([[host.id, 'icon:dog']]);
  });
});

it('keeps the pictures when the P2P host leaves and somebody else takes over', async () => {
  const net = createInMemoryP2PNetwork();
  const open = () => watch(createP2PSocketAdapter({ driver: net.createDriver() }) as unknown as TestSocket);
  const [host, first, second] = [open(), open(), open()];
  for (const [person, name] of [[host, 'Host'], [first, 'First'], [second, 'Second']] as const) await person.join(name);
  await ask(host.socket, 'room:set-avatar', { avatar: 'icon:lion' });
  await ask(first.socket, 'room:set-avatar', { avatar: 'icon:cat' });
  await ask(second.socket, 'room:set-avatar', { avatar: 'icon:dog' });
  host.socket.disconnect();
  for (const person of [first, second]) {
    await expect.poll(() => person.names.at(-1)?.slice().sort()).toEqual(['First', 'Second']);
  }

  const late = open();
  await late.join('Late');
  await expect.poll(() => [...late.seen].sort()).toEqual(
    [[first.socket.id!, 'icon:cat'], [second.socket.id!, 'icon:dog']].sort()
  );
});
