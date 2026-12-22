// @vitest-environment jsdom
import { vi } from 'vitest';
import { WhiteboardRoom } from '../../src/client/features/whiteboard/WhiteboardModal.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { act, render, waitFor } from '@testing-library/react';
import { io as createClient, type Socket as ClientSocket } from 'socket.io-client';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  RoomProvider,
  useRoom,
  type RoomContextValue,
} from '../../src/client/context/RoomContext.js';
import {
  createInMemoryP2PNetwork,
  createP2PSocketAdapter,
  type P2PVirtualSocket,
} from '../../src/client/transport/p2pSocketAdapter.js';
import { createAppServer, type AppServerInstance } from '../../src/server/index.js';
import {
  formatWhiteboardIdeasForMeetingNotes,
  LOCKED_WHITEBOARD_PERMISSION_ERROR,
  WHITEBOARD_LOCK_CONFIG_PERMISSION_ERROR,
  WHITEBOARD_OWNERSHIP_PERMISSION_ERROR,
} from '../../src/shared/whiteboardEngine.js';
import type {
  ChatMessage,
  ClientToServerEvents,
  RoomJoinAck,
  RoomSetRoleAck,
  RoomSnapshot,
  RoomWhiteboardState,
  ServerToClientEvents,
  WhiteboardActionAck,
  WhiteboardCursorBroadcastPayload,
  WhiteboardShapeElement,
  WhiteboardStickyElement,
  WhiteboardStrokeElement,
  WhiteboardTextElement,
} from '../../src/shared/types.js';

type TypedTestSocket = ClientSocket<ServerToClientEvents, ClientToServerEvents>;

const DRAFT_META = {
  authorId: '',
  authorName: '',
  createdAt: 0,
  updatedAt: 0,
};

function emitP2PAsync<Res>(
  socket: P2PVirtualSocket,
  event: keyof ClientToServerEvents,
  payload: unknown = {}
): Promise<Res> {
  return new Promise<Res>((resolve) => {
    const raw = socket as unknown as {
      emit: (ev: string, arg: unknown, ack: (res: Res) => void) => void;
    };
    raw.emit(event, payload, (ack: Res) => resolve(ack));
  });
}

function emitIoAsync<Res>(
  socket: TypedTestSocket,
  event: keyof ClientToServerEvents,
  payload: unknown = {}
): Promise<Res> {
  return new Promise<Res>((resolve) => {
    const raw = socket as unknown as {
      emit: (ev: string, arg: unknown, ack: (res: Res) => void) => void;
    };
    raw.emit(event, payload, (ack: Res) => resolve(ack));
  });
}

describe('Dual-Transport Collaborative Whiteboard Synchronization (Socket.IO + Vercel P2P + RoomContext)', () => {
  let tempDir: string;
  let server: AppServerInstance;
  let baseUrl: string;
  const openIoSockets: TypedTestSocket[] = [];
  const openP2PSockets: P2PVirtualSocket[] = [];

  const connectIoClient = async (): Promise<TypedTestSocket> => {
    const sock: TypedTestSocket = createClient(baseUrl, {
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
    });
    openIoSockets.push(sock);
    await new Promise<void>((resolve, reject) => {
      sock.once('connect', () => resolve());
      sock.once('connect_error', (err) => reject(err));
    });
    return sock;
  };

  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nnc-whiteboard-sync-'));
    const clientDistDir = path.join(tempDir, 'client-dist');
    fs.mkdirSync(clientDistDir, { recursive: true });
    fs.writeFileSync(
      path.join(clientDistDir, 'index.html'),
      '<!doctype html><html><body><div id="root"></div></body></html>',
      'utf8'
    );

    server = createAppServer({
      demoTracksDir: path.join(tempDir, 'demo-tracks'),
      uploadsDir: path.join(tempDir, 'uploads'),
      clientDistDir,
    });
    const started = await server.start(0, '127.0.0.1');
    baseUrl = started.url;
  });

  afterEach(() => {
    while (openIoSockets.length > 0) {
      openIoSockets.pop()?.disconnect();
    }
    while (openP2PSockets.length > 0) {
      openP2PSockets.pop()?.disconnect();
    }
  });

  afterAll(async () => {
    await server.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it.each(['io', 'p2p'])('%s preserves concurrent ink and repairs a missed share from a closed board', async transport => {
    const net = createInMemoryP2PNetwork();
    async function connect(id: string): Promise<TypedTestSocket> {
      if (transport === 'io') return connectIoClient();
      const socket = createP2PSocketAdapter({ driver: net.createDriver(), socketId: id });
      openP2PSockets.push(socket);
      return socket;
    }
    const host = await connect('ink-host');
    const guest = await connect('ink-guest');
    const roomId = transport === 'io' ? 'r-hio' : 'r-hpp';
    await emitIoAsync(host, 'room:join', { roomId, userId: 'host', nickname: 'Host' });
    let context!: RoomContextValue;
    function Probe() {
      context = useRoom();
      return React.createElement(WhiteboardRoom, {});
    }
    const canvas = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      new Proxy({}, { get: () => vi.fn() }) as CanvasRenderingContext2D
    );
    const view = render(React.createElement(RoomProvider, {
      socketFactory: () => guest, children: React.createElement(Probe),
    }));
    try {
      await waitFor(() => expect(context.connected).toBe(true));
      await act(async () => { await context.joinRoom(roomId, 'Guest'); });
      const stroke: WhiteboardStrokeElement = {
        ...DRAFT_META, id: 'ink-a', kind: 'stroke', mode: 'pen', color: '#123456',
        width: 4, opacity: 1, points: [{ x: 1, y: 2 }, { x: 22, y: 33 }],
      };
      const patches = vi.fn();
      const snapshots = vi.fn();
      guest.on('whiteboard:element-patch', patches);
      guest.on('whiteboard:updated', snapshots);
      await act(async () => {
        const preview = await emitIoAsync<WhiteboardActionAck>(host, 'whiteboard:element-upsert',
          { stream: true, element: stroke });
        expect(preview.ok).toBe(true);
        expect(preview.whiteboard).toBeUndefined();
      });
      await waitFor(() => expect(context.room?.whiteboard?.pages[0].elements).toHaveLength(1));
      expect(patches).toHaveBeenCalledTimes(1);
      expect(snapshots).not.toHaveBeenCalled();

      // Hold an old full acknowledgement until after both writers finish.
      const original = guest.emit.bind(guest);
      let release!: () => void;
      const delayed = new Promise<void>(resolve => {
        vi.spyOn(guest, 'emit').mockImplementationOnce(((event: 'whiteboard:sync-state',
          payload: Record<string, never>, ack: (reply: WhiteboardActionAck) => void) =>
          original(event, payload, reply => {
            release = () => ack(reply);
            resolve();
          })) as TypedTestSocket['emit']);
      });
      const stale = context.requestWhiteboardSync!();
      await delayed;
      const points = [...stroke.points, { x: 45, y: 80 }];
      await act(async () => {
        await Promise.all([
          context.upsertWhiteboardElement!({ element: { ...stroke, id: 'ink-b' } }),
          emitIoAsync(host, 'whiteboard:element-upsert', { element: { ...stroke, points } }),
        ]);
      });
      await waitFor(() => expect(context.room?.whiteboard?.pages[0].elements).toHaveLength(2));
      await act(async () => { release(); await stale; });
      const elements = context.room!.whiteboard!.pages[0].elements;
      expect(elements).toHaveLength(2);
      expect(elements.find(el => el.id === stroke.id)).toMatchObject({ points });

      guest.off('whiteboard:updated');
      const share = await emitIoAsync<WhiteboardActionAck>(host, 'whiteboard:set-config', { isShared: true });
      expect(context.room?.whiteboard?.isShared).toBe(false);
      const start = Date.now();
      host.emit('whiteboard:cursor', {
        pageId: 'page-1', x: 0, y: 0, wbUpdatedAt: share.whiteboard!.updatedAt,
        wbIsShared: true, wbActivePageId: 'page-1', wbElementCount: 2,
      });
      await waitFor(() => {
        expect(context.room?.whiteboard?.isShared).toBe(true);
        expect(document.querySelector('[role="dialog"]')).toBeTruthy();
      }, { timeout: 1490 });
      expect(Date.now() - start).toBeLessThan(1500);
    } finally {
      view.unmount();
      canvas.mockRestore();
      vi.restoreAllMocks();
    }
  });

  it('synchronizes all 11 whiteboard:* events, role/lock permissions, ephemeral cursors, and late-joiner snapshots over Socket.IO', async () => {
    const minhSock = await connectIoClient();
    const hungSock = await connectIoClient();
    const lanSock = await connectIoClient();
    const roomId = 'r-wb1';

    const hungBoards: RoomWhiteboardState[] = [];
    const lanBoards: RoomWhiteboardState[] = [];
    const hungChatMessages: ChatMessage[] = [];
    const minhCursors: WhiteboardCursorBroadcastPayload[] = [];
    const hungCursors: WhiteboardCursorBroadcastPayload[] = [];
    const lanCursors: WhiteboardCursorBroadcastPayload[] = [];

    hungSock.on('whiteboard:updated', (wb) => hungBoards.push(wb));
    lanSock.on('whiteboard:updated', (wb) => lanBoards.push(wb));
    hungSock.on('chat:message', (msg) => hungChatMessages.push(msg));
    minhSock.on('whiteboard:cursor', (c) => minhCursors.push(c));
    hungSock.on('whiteboard:cursor', (c) => hungCursors.push(c));
    lanSock.on('whiteboard:cursor', (c) => lanCursors.push(c));

    const minhJoin = await emitIoAsync<RoomJoinAck>(minhSock, 'room:join', {
      roomId,
      userId: 'u-minh',
      nickname: 'Minh',
    });
    expect(minhJoin.ok).toBe(true);
    expect(minhJoin.room?.whiteboard?.activePageId).toBe('page-1');
    expect(minhJoin.room?.whiteboard?.pages[0]?.title).toBe('Trang 1');
    expect(minhJoin.room?.whiteboard?.isShared).toBe(false);
    expect(minhJoin.room?.whiteboard?.locked).toBe(false);

    const hungJoin = await emitIoAsync<RoomJoinAck>(hungSock, 'room:join', {
      roomId,
      userId: 'u-hung',
      nickname: 'Hùng',
    });
    expect(hungJoin.ok).toBe(true);

    const lanJoin = await emitIoAsync<RoomJoinAck>(lanSock, 'room:join', {
      roomId,
      userId: 'u-lan',
      nickname: 'Lan',
    });
    expect(lanJoin.ok).toBe(true);

    // Promote Hùng to DJ
    const promoteHung = await emitIoAsync<RoomSetRoleAck>(minhSock, 'room:set-role', {
      targetSocketId: hungJoin.socketId,
      role: 'dj',
    });
    expect(promoteHung.ok).toBe(true);

    // 1. whiteboard:element-upsert (stroke + shape + text + sticky)
    const strokeAck = await emitIoAsync<WhiteboardActionAck>(minhSock, 'whiteboard:element-upsert', {
      element: {
        id: 'stroke-minh-1',
        kind: 'stroke',
        mode: 'pen',
        points: [
          { x: 100, y: 120, p: 0.45 },
          { x: 160, y: 180, p: 0.85 },
        ],
        color: '#38bdf8',
        width: 4,
        opacity: 1,
      } as WhiteboardStrokeElement,
    });
    expect(strokeAck.ok).toBe(true);

    const stickyAck = await emitIoAsync<WhiteboardActionAck>(lanSock, 'whiteboard:element-upsert', {
      element: {
        ...DRAFT_META,
        id: 'sticky-lan-q1',
        kind: 'sticky',
        category: 'question',
        x: 320,
        y: 240,
        width: 260,
        height: 170,
        text: 'Dùng giao thức nào cho bảng trắng trên Vercel?',
        votes: [],
        resolved: false,
      },
    });
    expect(stickyAck.ok).toBe(true);

    const lanTempStroke = await emitIoAsync<WhiteboardActionAck>(
      lanSock,
      'whiteboard:element-upsert',
      {
        element: {
          id: 'stroke-lan-temp',
          kind: 'stroke',
          mode: 'highlighter',
          points: [{ x: 250, y: 250, p: 0.6 }],
          color: '#fde047',
          width: 18,
          opacity: 0.35,
        } as WhiteboardStrokeElement,
      }
    );
    expect(lanTempStroke.ok).toBe(true);

    // 2. whiteboard:undo — Lan undoes her highlighter stroke without removing Minh's stroke or her earlier sticky?
    // Note: stroke-lan-temp was created AFTER sticky-lan-q1, so undo removes stroke-lan-temp!
    const undoAck = await emitIoAsync<WhiteboardActionAck>(lanSock, 'whiteboard:undo', {});
    expect(undoAck.ok).toBe(true);
    expect(undoAck.removedElementId).toBe('stroke-lan-temp');
    expect(undoAck.whiteboard?.pages[0].elements.map((e) => e.id)).toEqual([
      'stroke-minh-1',
      'sticky-lan-q1',
    ]);

    // 3. Ownership check on whiteboard:element-delete (Member Lan cannot delete Minh's stroke)
    const forbiddenDel = await emitIoAsync<WhiteboardActionAck>(
      lanSock,
      'whiteboard:element-delete',
      { elementId: 'stroke-minh-1' }
    );
    expect(forbiddenDel.ok).toBe(false);
    expect(forbiddenDel.error).toBe(WHITEBOARD_OWNERSHIP_PERMISSION_ERROR);

    // 4. whiteboard:set-config — Member Lan cannot lock board; DJ Hùng locks board & changes background
    const lanLockFail = await emitIoAsync<WhiteboardActionAck>(lanSock, 'whiteboard:set-config', {
      locked: true,
    });
    expect(lanLockFail.ok).toBe(false);
    expect(lanLockFail.error).toBe(WHITEBOARD_LOCK_CONFIG_PERMISSION_ERROR);

    const djLockOk = await emitIoAsync<WhiteboardActionAck>(hungSock, 'whiteboard:set-config', {
      locked: true,
      background: 'light-grid',
      presenterName: 'Hùng',
    });
    expect(djLockOk.ok).toBe(true);
    expect(djLockOk.whiteboard?.locked).toBe(true);
    expect(djLockOk.whiteboard?.background).toBe('light-grid');

    // Member Lan is blocked from drawing while locked
    const lanDrawLocked = await emitIoAsync<WhiteboardActionAck>(
      lanSock,
      'whiteboard:element-upsert',
      {
        element: {
          id: 'blocked-text',
          kind: 'text',
          x: 100,
          y: 100,
          text: 'Thử viết khi đang khoá',
          color: '#111827',
          fontSize: 20,
        } as WhiteboardTextElement,
      }
    );
    expect(lanDrawLocked.ok).toBe(false);
    expect(lanDrawLocked.error).toBe(LOCKED_WHITEBOARD_PERMISSION_ERROR);

    // 5. whiteboard:sticky-vote — Member Lan CAN still upvote while board is locked!
    const lanVoteLocked = await emitIoAsync<WhiteboardActionAck>(
      lanSock,
      'whiteboard:sticky-vote',
      { elementId: 'sticky-lan-q1' }
    );
    expect(lanVoteLocked.ok).toBe(true);
    expect((lanVoteLocked.element as WhiteboardStickyElement).votes).toEqual(['u-lan']);

    // 6. whiteboard:sticky-resolve — Host Minh answers and resolves Lan's question
    const resolveAck = await emitIoAsync<WhiteboardActionAck>(
      minhSock,
      'whiteboard:sticky-resolve',
      {
        elementId: 'sticky-lan-q1',
        resolved: true,
        answer: 'Đồng bộ kép qua Socket.IO và WebRTC DataChannel P2P.',
      }
    );
    expect(resolveAck.ok).toBe(true);
    expect((resolveAck.element as WhiteboardStickyElement).resolved).toBe(true);
    expect((resolveAck.element as WhiteboardStickyElement).answeredBy).toBe('Minh');

    // 7. Multi-page actions: whiteboard:page-add, page-select, clear-page, page-delete
    const addPageAck = await emitIoAsync<WhiteboardActionAck>(minhSock, 'whiteboard:page-add', {
      title: 'Sơ đồ Kiến trúc',
    });
    expect(addPageAck.ok).toBe(true);
    expect(addPageAck.whiteboard?.pages).toHaveLength(2);
    expect(addPageAck.whiteboard?.activePageId).toBe('page-2');

    // DJ Hùng draws a shape on page-2, then clears page-2, selects page-1, and deletes page-2
    const djShapeAck = await emitIoAsync<WhiteboardActionAck>(
      hungSock,
      'whiteboard:element-upsert',
      {
        pageId: 'page-2',
        element: {
          id: 'rect-p2',
          kind: 'shape',
          shape: 'rect',
          x1: 50,
          y1: 50,
          x2: 300,
          y2: 200,
          color: '#10b981',
          width: 3,
          fill: 'rgba(16, 185, 129, 0.15)',
        } as WhiteboardShapeElement,
      }
    );
    expect(djShapeAck.ok).toBe(true);

    const clearP2Ack = await emitIoAsync<WhiteboardActionAck>(hungSock, 'whiteboard:clear-page', {
      pageId: 'page-2',
    });
    expect(clearP2Ack.ok).toBe(true);
    expect(clearP2Ack.whiteboard?.pages[1].elements).toHaveLength(0);

    const selectP1Ack = await emitIoAsync<WhiteboardActionAck>(minhSock, 'whiteboard:page-select', {
      pageId: 'page-1',
    });
    expect(selectP1Ack.ok).toBe(true);
    expect(selectP1Ack.whiteboard?.activePageId).toBe('page-1');

    const delP2Ack = await emitIoAsync<WhiteboardActionAck>(minhSock, 'whiteboard:page-delete', {
      pageId: 'page-2',
    });
    expect(delP2Ack.ok).toBe(true);
    expect(delP2Ack.whiteboard?.pages).toHaveLength(1);

    // Unlock board, start room-wide share as Member Lan (false -> true broadcasts collaborative system ChatMessage), then stop share (true -> false)
    await emitIoAsync<WhiteboardActionAck>(minhSock, 'whiteboard:set-config', { locked: false });

    const lanShareStartAck = await emitIoAsync<WhiteboardActionAck>(
      lanSock,
      'whiteboard:set-config',
      { isShared: true }
    );
    expect(lanShareStartAck.ok).toBe(true);
    expect(lanShareStartAck.whiteboard?.isShared).toBe(true);
    expect(lanShareStartAck.whiteboard?.sharedBy).toBe('Lan');
    expect(lanShareStartAck.whiteboard?.sharedByUserId).toBe('u-lan');

    await waitFor(() => {
      expect(
        hungChatMessages.some(
          (m) =>
            m.kind === 'system' &&
            m.text ===
              '🎨 Lan đang chia sẻ Bảng trắng tương tác — mọi người đều thấy và có thể cùng tham gia vẽ, trao đổi ngay trên bảng!'
        )
      ).toBe(true);
    });

    const addTempShape = await emitIoAsync<WhiteboardActionAck>(
      lanSock,
      'whiteboard:element-upsert',
      {
        element: {
          id: 'shape-to-delete',
          kind: 'shape',
          shape: 'ellipse',
          x1: 10,
          y1: 10,
          x2: 80,
          y2: 80,
          color: '#f43f5e',
          width: 2,
        } as WhiteboardShapeElement,
      }
    );
    expect(addTempShape.ok).toBe(true);

    const delShapeAck = await emitIoAsync<WhiteboardActionAck>(
      lanSock,
      'whiteboard:element-delete',
      { elementId: 'shape-to-delete' }
    );
    expect(delShapeAck.ok).toBe(true);
    expect(delShapeAck.removedElementId).toBe('shape-to-delete');

    const lanShareStopAck = await emitIoAsync<WhiteboardActionAck>(
      lanSock,
      'whiteboard:set-config',
      { isShared: false }
    );
    expect(lanShareStopAck.ok).toBe(true);
    expect(lanShareStopAck.whiteboard?.isShared).toBe(false);

    await waitFor(() => {
      expect(
        hungChatMessages.some(
          (m) => m.kind === 'system' && m.text === '📋 Lan đã kết thúc phiên chia sẻ Bảng trắng.'
        )
      ).toBe(true);
    });

    await waitFor(() => {
      const latestLan = lanBoards[lanBoards.length - 1];
      const latestHung = hungBoards[hungBoards.length - 1];
      expect(latestLan?.pages[0].elements.map((e) => e.id)).toEqual([
        'stroke-minh-1',
        'sticky-lan-q1',
      ]);
      expect(latestHung?.pages[0].elements.map((e) => e.id)).toEqual([
        'stroke-minh-1',
        'sticky-lan-q1',
      ]);
    });

    // 8. whiteboard:cursor — ephemeral laser pointer broadcasts to teammates without echoing to sender
    const cursorAck = await emitIoAsync<{ ok: boolean }>(lanSock, 'whiteboard:cursor', {
      pageId: 'page-1',
      x: 412.64,
      y: 288.19,
      tool: 'laser',
      pointerType: 'pen',
      isDrawing: false,
      color: '#ef4444',
    });
    expect(cursorAck.ok).toBe(true);

    await waitFor(() => {
      expect(minhCursors).toHaveLength(1);
      expect(hungCursors).toHaveLength(1);
    });
    expect(lanCursors).toHaveLength(0);
    expect(minhCursors[0]).toMatchObject({
      userId: 'u-lan',
      nickname: 'Lan',
      pageId: 'page-1',
      x: 412.6,
      y: 288.2,
      tool: 'laser',
      pointerType: 'pen',
      color: '#ef4444',
    });

    // 9. Late-joiner Phương & GET /api/rooms/:roomId receive full hydrated whiteboard state
    const phuongSock = await connectIoClient();
    const phuongJoin = await emitIoAsync<RoomJoinAck>(phuongSock, 'room:join', {
      roomId,
      userId: 'u-phuong',
      nickname: 'Phương',
    });
    expect(phuongJoin.ok).toBe(true);
    expect(phuongJoin.room?.whiteboard?.background).toBe('light-grid');
    expect(phuongJoin.room?.whiteboard?.pages[0].elements).toHaveLength(2);

    const restRes = await fetch(`${baseUrl}/api/rooms/${roomId}`);
    const restJson = (await restRes.json()) as { ok: boolean; room: RoomSnapshot };
    expect(restJson.ok).toBe(true);
    const restSticky = restJson.room.whiteboard?.pages[0].elements.find(
      (e) => e.id === 'sticky-lan-q1'
    ) as WhiteboardStickyElement;
    expect(restSticky.resolved).toBe(true);
    expect(restSticky.votes).toEqual(['u-lan']);
    expect(restSticky.answer).toBe('Đồng bộ kép qua Socket.IO và WebRTC DataChannel P2P.');
  });

  it('synchronizes all 11 whiteboard:* events over Vercel WebRTC P2P and preserves multi-page whiteboard state across late joiners & Host Failover', async () => {
    const net = createInMemoryP2PNetwork();
    let clock = 1_766_000_000_000;

    const hostMinh = createP2PSocketAdapter({
      driver: net.createDriver(),
      socketId: 'p2p-wb-host-minh',
      nowFn: () => (clock += 40),
    });
    const guestHung = createP2PSocketAdapter({
      driver: net.createDriver(),
      socketId: 'p2p-wb-guest-hung',
      nowFn: () => (clock += 40),
    });
    const guestLan = createP2PSocketAdapter({
      driver: net.createDriver(),
      socketId: 'p2p-wb-guest-lan',
      nowFn: () => (clock += 40),
    });
    openP2PSockets.push(hostMinh, guestHung, guestLan);

    const lanBoards: RoomWhiteboardState[] = [];
    const lanRoomStates: RoomSnapshot[] = [];
    const lanChatMessages: ChatMessage[] = [];
    const hostCursors: WhiteboardCursorBroadcastPayload[] = [];
    const hungCursors: WhiteboardCursorBroadcastPayload[] = [];
    const lanCursors: WhiteboardCursorBroadcastPayload[] = [];

    guestLan.on('whiteboard:updated', (wb) => lanBoards.push(wb));
    guestLan.on('room:state', (snap) => lanRoomStates.push(snap));
    guestLan.on('chat:message', (msg) => lanChatMessages.push(msg));
    hostMinh.on('whiteboard:cursor', (c) => hostCursors.push(c));
    guestHung.on('whiteboard:cursor', (c) => hungCursors.push(c));
    guestLan.on('whiteboard:cursor', (c) => lanCursors.push(c));

    await emitP2PAsync<RoomJoinAck>(hostMinh, 'room:join', {
      roomId: 'r-wbp',
      userId: 'u-minh',
      nickname: 'Minh Host',
    });
    await emitP2PAsync<RoomJoinAck>(guestHung, 'room:join', {
      roomId: 'r-wbp',
      userId: 'u-hung',
      nickname: 'Hùng',
    });
    await emitP2PAsync<RoomJoinAck>(guestLan, 'room:join', {
      roomId: 'r-wbp',
      userId: 'u-lan',
      nickname: 'Lan',
    });

    // Promote Hùng to DJ on P2P
    const roleAck = await emitP2PAsync<RoomSetRoleAck>(hostMinh, 'room:set-role', {
      targetSocketId: 'p2p-wb-guest-hung',
      role: 'dj',
    });
    expect(roleAck.ok).toBe(true);

    // Upsert idea sticky on page-1, vote, add page-2, draw stroke + text + temp shape, undo & delete
    const ideaAck = await emitP2PAsync<WhiteboardActionAck>(
      guestLan,
      'whiteboard:element-upsert',
      {
        element: {
          ...DRAFT_META,
          id: 'p2p-idea-1',
          kind: 'sticky',
          category: 'idea',
          x: 200,
          y: 160,
          width: 240,
          height: 160,
          text: 'Hỗ trợ chuyển trang thuyết trình theo thời gian thực',
          votes: [],
          resolved: false,
        },
      }
    );
    expect(ideaAck.ok).toBe(true);

    await emitP2PAsync<WhiteboardActionAck>(hostMinh, 'whiteboard:sticky-vote', {
      elementId: 'p2p-idea-1',
    });
    await emitP2PAsync<WhiteboardActionAck>(guestHung, 'whiteboard:sticky-vote', {
      elementId: 'p2p-idea-1',
    });

    const page2Ack = await emitP2PAsync<WhiteboardActionAck>(hostMinh, 'whiteboard:page-add', {
      title: 'Trang Thuyết Trình 2',
    });
    expect(page2Ack.ok).toBe(true);
    expect(page2Ack.whiteboard?.activePageId).toBe('page-2');

    // Draw 2 elements by Hùng on page-2, undo the 2nd, keep the 1st
    await emitP2PAsync<WhiteboardActionAck>(guestHung, 'whiteboard:element-upsert', {
      pageId: 'page-2',
      element: {
        id: 'p2p-stroke-keep',
        kind: 'stroke',
        mode: 'pen',
        points: [
          { x: 50, y: 80, p: 0.5 },
          { x: 240, y: 180, p: 0.9 },
        ],
        color: '#22d3ee',
        width: 5,
        opacity: 1,
      } as WhiteboardStrokeElement,
    });
    await emitP2PAsync<WhiteboardActionAck>(guestHung, 'whiteboard:element-upsert', {
      pageId: 'page-2',
      element: {
        id: 'p2p-stroke-undo',
        kind: 'stroke',
        mode: 'pen',
        points: [{ x: 400, y: 400 }],
        color: '#fff',
        width: 3,
        opacity: 1,
      } as WhiteboardStrokeElement,
    });

    const p2pUndo = await emitP2PAsync<WhiteboardActionAck>(guestHung, 'whiteboard:undo', {
      pageId: 'page-2',
    });
    expect(p2pUndo.ok).toBe(true);
    expect(p2pUndo.removedElementId).toBe('p2p-stroke-undo');

    // Add page-3, clear it, select page-2, delete page-3
    await emitP2PAsync<WhiteboardActionAck>(hostMinh, 'whiteboard:page-add', { title: 'Nháp' });
    await emitP2PAsync<WhiteboardActionAck>(hostMinh, 'whiteboard:clear-page', {
      pageId: 'page-3',
    });
    await emitP2PAsync<WhiteboardActionAck>(hostMinh, 'whiteboard:page-select', {
      pageId: 'page-2',
    });
    const delP3 = await emitP2PAsync<WhiteboardActionAck>(hostMinh, 'whiteboard:page-delete', {
      pageId: 'page-3',
    });
    expect(delP3.ok).toBe(true);
    expect(delP3.whiteboard?.pages.map((p) => p.id)).toEqual(['page-1', 'page-2']);

    // Host shares & locks whiteboard (view-only presentation) -> broadcasts locked share system ChatMessage!
    const lockCfg = await emitP2PAsync<WhiteboardActionAck>(hostMinh, 'whiteboard:set-config', {
      isShared: true,
      locked: true,
      background: 'plain-dark',
      presenterName: 'Minh Host',
    });
    expect(lockCfg.ok).toBe(true);
    expect(lockCfg.whiteboard?.isShared).toBe(true);

    await waitFor(() => {
      expect(
        lanChatMessages.some(
          (m) =>
            m.kind === 'system' &&
            m.text === '🎨 Minh Host đang chia sẻ Bảng trắng tương tác cho cả phòng cùng xem.'
        )
      ).toBe(true);
    });

    // Ephemeral cursor over P2P from Guest Lan -> received by Host Minh & Guest Hùng, NOT echoed to Lan
    const guestCursorAck = await emitP2PAsync<{ ok: boolean }>(guestLan, 'whiteboard:cursor', {
      pageId: 'page-2',
      x: 512,
      y: 334,
      tool: 'cursor',
      pointerType: 'mouse',
    });
    expect(guestCursorAck.ok).toBe(true);

    // Ephemeral cursor from Host Minh -> received by Guest Hùng & Guest Lan, NOT echoed to Host Minh
    const hostCursorAck = await emitP2PAsync<{ ok: boolean }>(hostMinh, 'whiteboard:cursor', {
      pageId: 'page-2',
      x: 900,
      y: 420,
      tool: 'laser',
      pointerType: 'pen',
    });
    expect(hostCursorAck.ok).toBe(true);

    await waitFor(() => {
      expect(hostCursors).toHaveLength(1);
      expect(hostCursors[0].userId).toBe('u-lan');
      expect(lanCursors).toHaveLength(1);
      expect(lanCursors[0].userId).toBe('u-minh');
      expect(hungCursors).toHaveLength(2);
    });

    // Late joiner Phương joins P2P room and receives full multi-page whiteboard snapshot
    const latePhuong = createP2PSocketAdapter({
      driver: net.createDriver(),
      socketId: 'p2p-wb-guest-phuong',
      nowFn: () => (clock += 40),
    });
    openP2PSockets.push(latePhuong);

    const lateJoin = await emitP2PAsync<RoomJoinAck>(latePhuong, 'room:join', {
      roomId: 'r-wbp',
      userId: 'u-phuong',
      nickname: 'Phương',
    });
    expect(lateJoin.ok).toBe(true);
    expect(lateJoin.room?.whiteboard?.locked).toBe(true);
    expect(lateJoin.room?.whiteboard?.background).toBe('plain-dark');
    expect(lateJoin.room?.whiteboard?.activePageId).toBe('page-2');
    expect(lateJoin.room?.whiteboard?.pages).toHaveLength(2);

    // Abruptly disconnect original Host Minh -> DJ Hùng promotes to Host and preserves full whiteboard!
    hostMinh.disconnect();

    await waitFor(
      () => {
        expect(guestHung.getRole()).toBe('host');
        expect(guestLan.getRole()).toBe('guest');
        expect(latePhuong.getRole()).toBe('guest');
      },
      { timeout: 3500 }
    );

    await waitFor(() => {
      const latestSnap = lanRoomStates[lanRoomStates.length - 1];
      expect(latestSnap?.whiteboard?.isShared).toBe(true);
      expect(latestSnap?.whiteboard?.locked).toBe(true);
      expect(latestSnap?.whiteboard?.activePageId).toBe('page-2');
      expect(latestSnap?.whiteboard?.pages).toHaveLength(2);
      expect(latestSnap?.whiteboard?.pages[1].elements[0]?.id).toBe('p2p-stroke-keep');
    });

    // While still locked after failover, Member Phương can still vote on Lan's sticky on page-1!
    const postFailoverVote = await emitP2PAsync<WhiteboardActionAck>(
      latePhuong,
      'whiteboard:sticky-vote',
      { pageId: 'page-1', elementId: 'p2p-idea-1' }
    );
    expect(postFailoverVote.ok).toBe(true);
    expect((postFailoverVote.element as WhiteboardStickyElement).votes).toEqual([
      'u-minh',
      'u-hung',
      'u-phuong',
    ]);

    // New Host Hùng unlocks board & resolves sticky, and Lan deletes an element
    const unlockPostFailover = await emitP2PAsync<WhiteboardActionAck>(
      guestHung,
      'whiteboard:set-config',
      { locked: false, presenterName: 'Hùng' }
    );
    expect(unlockPostFailover.ok).toBe(true);

    const resolvePostFailover = await emitP2PAsync<WhiteboardActionAck>(
      guestHung,
      'whiteboard:sticky-resolve',
      {
        pageId: 'page-1',
        elementId: 'p2p-idea-1',
        resolved: true,
        answer: 'Đã nghiệm thu giữ nguyên trạng thái khi đổi Host P2P.',
      }
    );
    expect(resolvePostFailover.ok).toBe(true);

    const delPostFailover = await emitP2PAsync<WhiteboardActionAck>(
      guestHung,
      'whiteboard:element-delete',
      { pageId: 'page-2', elementId: 'p2p-stroke-keep' }
    );
    expect(delPostFailover.ok).toBe(true);

    await waitFor(() => {
      const latestBoard = lanBoards[lanBoards.length - 1];
      expect(latestBoard?.locked).toBe(false);
      expect(latestBoard?.presenterName).toBe('Hùng');
      expect(latestBoard?.pages[1].elements).toHaveLength(0);
      const idea = latestBoard?.pages[0].elements[0] as WhiteboardStickyElement;
      expect(idea.resolved).toBe(true);
      expect(idea.votes).toHaveLength(3);
    });

    net.destroyAll();
  });

  it('exposes all 11 optional RoomContext whiteboard convenience methods and syncs room.whiteboard + meeting note export across RoomProviders', async () => {
    const net = createInMemoryP2PNetwork();
    const sockA = createP2PSocketAdapter({
      driver: net.createDriver(),
      socketId: 'wb-ctx-a',
    });
    const sockB = createP2PSocketAdapter({
      driver: net.createDriver(),
      socketId: 'wb-ctx-b',
    });
    openP2PSockets.push(sockA, sockB);

    const receivedCursorsOnB: WhiteboardCursorBroadcastPayload[] = [];
    sockB.on('whiteboard:cursor', (c) => receivedCursorsOnB.push(c));

    const captured: { a: RoomContextValue | null; b: RoomContextValue | null } = {
      a: null,
      b: null,
    };

    function ProbeA(): React.ReactElement | null {
      captured.a = useRoom();
      return null;
    }
    function ProbeB(): React.ReactElement | null {
      captured.b = useRoom();
      return null;
    }

    const viewA = render(
      React.createElement(RoomProvider, {
        socketFactory: () => sockA,
        children: React.createElement(ProbeA),
      })
    );
    const viewB = render(
      React.createElement(RoomProvider, {
        socketFactory: () => sockB,
        children: React.createElement(ProbeB),
      })
    );

    await waitFor(() => {
      expect(captured.a?.connected).toBe(true);
      expect(captured.b?.connected).toBe(true);
    });

    await act(async () => {
      await captured.a!.joinRoom('r-wbc', 'Minh');
      await captured.b!.joinRoom('r-wbc', 'Lan');
    });

    expect(captured.a?.room?.whiteboard?.activePageId).toBe('page-1');
    expect(captured.b?.room?.whiteboard?.activePageId).toBe('page-1');

    // Upsert sticky via RoomContext
    await act(async () => {
      const res = await captured.b!.upsertWhiteboardElement!({
        element: {
          ...DRAFT_META,
          id: 'ctx-sticky-1',
          kind: 'sticky',
          category: 'question',
          x: 180,
          y: 220,
          width: 240,
          height: 160,
          text: 'Có đẩy thẻ ý tưởng sang biên bản họp được không?',
          votes: [],
          resolved: false,
        },
      });
      expect(res.ok).toBe(true);
    });

    await waitFor(() => {
      expect(captured.a?.room?.whiteboard?.pages[0].elements).toHaveLength(1);
    });

    // Vote & resolve via RoomContext
    await act(async () => {
      const v = await captured.a!.voteWhiteboardSticky!({ elementId: 'ctx-sticky-1' });
      expect(v.ok).toBe(true);
      const r = await captured.a!.resolveWhiteboardSticky!({
        elementId: 'ctx-sticky-1',
        resolved: true,
        answer: 'Đẩy trực tiếp qua formatWhiteboardIdeasForMeetingNotes.',
      });
      expect(r.ok).toBe(true);
    });

    // Add page, draw, undo, clear, select, delete, setConfig, sendCursor
    await act(async () => {
      const addedPage = await captured.a!.addWhiteboardPage!({ title: 'Trang 2 Demo' });
      expect(addedPage.ok).toBe(true);

      await captured.b!.upsertWhiteboardElement!({
        element: {
          id: 'ctx-stroke-b',
          kind: 'stroke',
          mode: 'pen',
          points: [{ x: 20, y: 30, p: 0.7 }],
          color: '#38bdf8',
          width: 3,
          opacity: 1,
        } as WhiteboardStrokeElement,
      });
      const undone = await captured.b!.undoWhiteboard!();
      expect(undone.ok).toBe(true);
      expect(undone.removedElementId).toBe('ctx-stroke-b');

      await captured.a!.upsertWhiteboardElement!({
        element: {
          id: 'ctx-text-a',
          kind: 'text',
          x: 50,
          y: 50,
          text: 'Ghi chú tạm',
          color: '#fff',
          fontSize: 18,
        } as WhiteboardTextElement,
      });
      const deletedEl = await captured.a!.deleteWhiteboardElement!({ elementId: 'ctx-text-a' });
      expect(deletedEl.ok).toBe(true);

      await captured.a!.clearWhiteboardPage!('page-2');
      await captured.a!.selectWhiteboardPage!('page-1');
      await captured.a!.deleteWhiteboardPage!('page-2');
      await captured.a!.setWhiteboardConfig!({
        background: 'light-grid',
        presenterName: 'Minh',
      });
      captured.a!.sendWhiteboardCursor!({
        pageId: 'page-1',
        x: 333,
        y: 444,
        tool: 'laser',
      });
    });

    await waitFor(() => {
      expect(captured.b?.room?.whiteboard?.background).toBe('light-grid');
      expect(captured.b?.room?.whiteboard?.presenterName).toBe('Minh');
      expect(captured.b?.room?.whiteboard?.pages).toHaveLength(1);
      expect(receivedCursorsOnB).toHaveLength(1);
      expect(receivedCursorsOnB[0]).toMatchObject({
        nickname: 'Minh',
        x: 333,
        y: 444,
        tool: 'laser',
      });
    });

    // Export whiteboard stickies straight into RoomContext meeting notes
    const summaryText = formatWhiteboardIdeasForMeetingNotes(captured.a!.room!.whiteboard!);
    await act(async () => {
      const noteAck = await captured.a!.addMeetingTranscriptEntry!({
        text: summaryText,
        source: 'manual',
      });
      expect(noteAck.ok).toBe(true);
    });

    await waitFor(() => {
      expect(captured.b?.room?.meetingNotes?.entries).toHaveLength(1);
      expect(captured.b?.room?.meetingNotes?.entries[0].text).toContain(
        '[Thắc mắc - Đã giải đáp] (+1)'
      );
    });

    viewA.unmount();
    viewB.unmount();
    net.destroyAll();
  });
});
