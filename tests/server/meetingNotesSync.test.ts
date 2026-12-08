// @vitest-environment jsdom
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
import type {
  ChatMessage,
  ClientToServerEvents,
  MeetingActionAck,
  RoomJoinAck,
  RoomMeetingNotesState,
  RoomSnapshot,
  ServerToClientEvents,
} from '../../src/shared/types.js';

type TypedTestSocket = ClientSocket<ServerToClientEvents, ClientToServerEvents>;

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

describe('Dual-Transport Meeting Notes & Minutes Synchronization (Socket.IO + P2P + RoomContext)', () => {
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
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nnc-meeting-sync-'));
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

  it('synchronizes meeting:start, entry-add (privacy + 2.5s dedupe), late-joiner snapshot, stop (auto-minutes + system chat), generate, minutes-update, and clear over Socket.IO', async () => {
    const minhSock = await connectIoClient();
    const hungSock = await connectIoClient();
    const roomId = 'r-m27';

    const hungMeetingEvents: RoomMeetingNotesState[] = [];
    const hungChatMessages: ChatMessage[] = [];
    hungSock.on('meeting:updated', (notes) => hungMeetingEvents.push(notes));
    hungSock.on('chat:message', (msg) => hungChatMessages.push(msg));

    const minhJoin = await new Promise<RoomJoinAck>((resolve) => {
      minhSock.emit('room:join', { roomId, userId: 'u-minh', nickname: 'Minh' }, resolve);
    });
    expect(minhJoin.ok).toBe(true);
    expect(minhJoin.room?.meetingNotes?.isRecording).toBe(false);

    const hungJoin = await new Promise<RoomJoinAck>((resolve) => {
      hungSock.emit('room:join', { roomId, userId: 'u-hung', nickname: 'Hùng' }, resolve);
    });
    expect(hungJoin.ok).toBe(true);

    // 1. Speech entry before meeting:start is rejected for privacy
    const preStartSpeech = await new Promise<MeetingActionAck>((resolve) => {
      hungSock.emit(
        'meeting:entry-add',
        { text: 'Thử mic khi chưa ghi biên bản', source: 'speech' },
        resolve
      );
    });
    expect(preStartSpeech.ok).toBe(false);

    // 2. Minh starts recording -> broadcasts meeting:updated + system chat notice once
    const startAck = await new Promise<MeetingActionAck>((resolve) => {
      minhSock.emit('meeting:start', { lang: 'vi-VN' }, resolve);
    });
    expect(startAck.ok).toBe(true);
    expect(startAck.meetingNotes?.isRecording).toBe(true);
    expect(startAck.meetingNotes?.startedBy).toBe('Minh');

    await waitFor(() => {
      expect(hungMeetingEvents.some((s) => s.isRecording === true)).toBe(true);
      expect(
        hungChatMessages.some(
          (m) => m.kind === 'system' && m.text === '🔴 Minh đã bắt đầu ghi biên bản cuộc họp.'
        )
      ).toBe(true);
    });

    // Duplicate meeting:start while already recording must NOT emit a second system chat notice
    const countBeforeDupStart = hungChatMessages.filter((m) =>
      m.text.includes('đã bắt đầu ghi biên bản cuộc họp')
    ).length;
    await new Promise<MeetingActionAck>((resolve) => {
      minhSock.emit('meeting:start', { lang: 'vi-VN' }, resolve);
    });
    expect(
      hungChatMessages.filter((m) => m.text.includes('đã bắt đầu ghi biên bản cuộc họp')).length
    ).toBe(countBeforeDupStart);

    // 3. Minh and Hùng add speech entries (plus duplicate final within 2.5s)
    const nowBase = Date.now();
    const entry1 = await new Promise<MeetingActionAck>((resolve) => {
      minhSock.emit(
        'meeting:entry-add',
        {
          text: 'Thống nhất phát hành tính năng biên bản họp trong tuần này. Giao cho hung hoàn thành bộ trích xuất nhiệm vụ trước thứ 6.',
          source: 'speech',
          createdAt: nowBase,
        },
        resolve
      );
    });
    expect(entry1.ok).toBe(true);
    expect(entry1.deduplicated).toBe(false);

    const dupEntry1 = await new Promise<MeetingActionAck>((resolve) => {
      minhSock.emit(
        'meeting:entry-add',
        {
          text: 'thống nhất phát hành tính năng biên bản họp trong tuần này. giao cho hung hoàn thành bộ trích xuất nhiệm vụ trước thứ 6',
          source: 'speech',
          createdAt: nowBase + 1200,
        },
        resolve
      );
    });
    expect(dupEntry1.ok).toBe(true);
    expect(dupEntry1.deduplicated).toBe(true);

    // 4. Late-joiner Lan joins mid-meeting and receives active meetingNotes in RoomSnapshot
    const lanSock = await connectIoClient();
    const lanJoin = await new Promise<RoomJoinAck>((resolve) => {
      lanSock.emit('room:join', { roomId, userId: 'u-lan', nickname: 'Lan' }, resolve);
    });
    expect(lanJoin.ok).toBe(true);
    expect(lanJoin.room?.meetingNotes?.isRecording).toBe(true);
    expect(lanJoin.room?.meetingNotes?.entries).toHaveLength(1);

    const restSnapRes = await fetch(`${baseUrl}/api/rooms/${roomId}`);
    const restSnapJson = (await restSnapRes.json()) as { ok: boolean; room: RoomSnapshot };
    expect(restSnapJson.room.meetingNotes?.isRecording).toBe(true);
    expect(restSnapJson.room.meetingNotes?.entries).toHaveLength(1);

    // Lan speaks a first-person commitment
    const lanEntry = await new Promise<MeetingActionAck>((resolve) => {
      lanSock.emit(
        'meeting:entry-add',
        {
          text: 'Mình sẽ kiểm thử đồng bộ P2P và Socket trên mobile hạn 15/12.',
          source: 'speech',
          createdAt: nowBase + 3000,
        },
        resolve
      );
    });
    expect(lanEntry.ok).toBe(true);

    // 5. Minh stops recording -> auto-generates minutes & broadcasts system chat notice
    const stopAck = await new Promise<MeetingActionAck>((resolve) => {
      minhSock.emit('meeting:stop', { autoGenerate: true }, resolve);
    });
    expect(stopAck.ok).toBe(true);
    expect(stopAck.meetingNotes?.isRecording).toBe(false);
    expect(stopAck.meetingNotes?.stoppedBy).toBe('Minh');
    expect(stopAck.meetingNotes?.minutes.decisions.length).toBeGreaterThanOrEqual(1);
    expect(stopAck.meetingNotes?.minutes.tasks).toHaveLength(2);

    const tasks = stopAck.meetingNotes!.minutes.tasks;
    expect(tasks.find((t) => t.assignee === 'Hùng')?.dueDate).toBe('thứ 6');
    expect(tasks.find((t) => t.assignee === 'Lan')?.dueDate).toBe('15/12');

    await waitFor(() => {
      expect(
        hungChatMessages.some(
          (m) => m.kind === 'system' && m.text === '📋 Minh đã dừng ghi và lập biên bản cuộc họp.'
        )
      ).toBe(true);
      const latest = hungMeetingEvents[hungMeetingEvents.length - 1];
      expect(latest?.isRecording).toBe(false);
      expect(latest?.minutes.tasks).toHaveLength(2);
    });

    // 6. Hùng appends a manual note after stop and calls meeting:generate
    const manualAfterStop = await new Promise<MeetingActionAck>((resolve) => {
      hungSock.emit(
        'meeting:entry-add',
        {
          text: 'Nhiệm vụ: chuẩn bị tài liệu hướng dẫn người dùng trước ngày mai.',
          source: 'manual',
        },
        resolve
      );
    });
    expect(manualAfterStop.ok).toBe(true);

    const regenAck = await new Promise<MeetingActionAck>((resolve) => {
      hungSock.emit('meeting:generate', {}, resolve);
    });
    expect(regenAck.ok).toBe(true);
    expect(regenAck.meetingNotes?.minutes.tasks).toHaveLength(3);
    expect(
      regenAck.meetingNotes?.minutes.tasks.some((t) => t.assignee === 'Chưa phân công')
    ).toBe(true);

    // 7. Lan updates task status & reassigns unassigned task via meeting:minutes-update
    const patchedTasks = regenAck.meetingNotes!.minutes.tasks.map((t) =>
      t.assignee === 'Chưa phân công'
        ? { ...t, assignee: 'Minh', status: 'in-progress' as const }
        : { ...t, status: 'done' as const }
    );
    const updateAck = await new Promise<MeetingActionAck>((resolve) => {
      lanSock.emit(
        'meeting:minutes-update',
        {
          title: 'Biên bản chốt Sprint 27',
          tasks: patchedTasks,
        },
        resolve
      );
    });
    expect(updateAck.ok).toBe(true);
    expect(updateAck.meetingNotes?.minutes.title).toBe('Biên bản chốt Sprint 27');
    expect(updateAck.meetingNotes?.minutes.updatedBy).toBe('Lan');

    await waitFor(() => {
      const latest = hungMeetingEvents[hungMeetingEvents.length - 1];
      expect(latest?.minutes.title).toBe('Biên bản chốt Sprint 27');
      expect(latest?.minutes.tasks.find((t) => t.assignee === 'Minh')?.status).toBe('in-progress');
    });

    // 8. Clear meeting notes resets state across all clients
    const clearAck = await new Promise<MeetingActionAck>((resolve) => {
      minhSock.emit('meeting:clear', {}, resolve);
    });
    expect(clearAck.ok).toBe(true);
    expect(clearAck.meetingNotes?.entries).toHaveLength(0);
    expect(clearAck.meetingNotes?.minutes.tasks).toHaveLength(0);

    await waitFor(() => {
      const latest = hungMeetingEvents[hungMeetingEvents.length - 1];
      expect(latest?.entries).toHaveLength(0);
      expect(latest?.minutes.tasks).toHaveLength(0);
    });
  });

  it('synchronizes all meeting:* actions over Vercel WebRTC P2P and preserves meetingNotes across late joiners and Host Failover', async () => {
    const net = createInMemoryP2PNetwork();
    let clock = 1_765_000_000_000;

    const host = createP2PSocketAdapter({
      driver: net.createDriver(),
      socketId: 'p2p-host-minh',
      nowFn: () => (clock += 50),
    });
    const guestHung = createP2PSocketAdapter({
      driver: net.createDriver(),
      socketId: 'p2p-guest-hung',
      nowFn: () => (clock += 50),
    });
    const guestLan = createP2PSocketAdapter({
      driver: net.createDriver(),
      socketId: 'p2p-guest-lan',
      nowFn: () => (clock += 50),
    });
    openP2PSockets.push(host, guestHung, guestLan);

    const lanMeetingUpdates: RoomMeetingNotesState[] = [];
    const lanChatMessages: ChatMessage[] = [];
    const lanRoomStates: RoomSnapshot[] = [];

    guestLan.on('meeting:updated', (m) => lanMeetingUpdates.push(m));
    guestLan.on('chat:message', (msg) => lanChatMessages.push(msg));
    guestLan.on('room:state', (snap) => lanRoomStates.push(snap));

    await emitP2PAsync<RoomJoinAck>(host, 'room:join', {
      roomId: 'r-p2p',
      userId: 'u-minh',
      nickname: 'Minh Host',
    });
    await emitP2PAsync<RoomJoinAck>(guestHung, 'room:join', {
      roomId: 'r-p2p',
      userId: 'u-hung',
      nickname: 'Hùng',
    });
    await emitP2PAsync<RoomJoinAck>(guestLan, 'room:join', {
      roomId: 'r-p2p',
      userId: 'u-lan',
      nickname: 'Lan',
    });

    // Privacy guard when not recording on P2P
    const rejectedP2PSpeech = await emitP2PAsync<MeetingActionAck>(
      guestHung,
      'meeting:entry-add',
      { text: 'Chưa bật ghi', source: 'speech' }
    );
    expect(rejectedP2PSpeech.ok).toBe(false);

    // Guest Hùng starts meeting recording
    const p2pStart = await emitP2PAsync<MeetingActionAck>(guestHung, 'meeting:start', {
      lang: 'vi-VN',
    });
    expect(p2pStart.ok).toBe(true);
    expect(p2pStart.meetingNotes?.isRecording).toBe(true);

    await waitFor(() => {
      expect(lanMeetingUpdates.some((m) => m.isRecording === true)).toBe(true);
      expect(
        lanChatMessages.some((m) => m.text === '🔴 Hùng đã bắt đầu ghi biên bản cuộc họp.')
      ).toBe(true);
    });

    // Host and Guests add entries
    await emitP2PAsync<MeetingActionAck>(host, 'meeting:entry-add', {
      text: 'Chốt phương án lưu biên bản ngay trong RoomSnapshot P2P. Giao cho hung viết bài kiểm thử failover trước thứ 5.',
      source: 'speech',
      createdAt: 1_765_000_010_000,
    });
    await emitP2PAsync<MeetingActionAck>(guestLan, 'meeting:entry-add', {
      text: 'Mình sẽ thiết kế giao diện bảng phân công hạn 20/12.',
      source: 'speech',
      createdAt: 1_765_000_015_000,
    });

    // Stop recording -> auto-generates minutes across all P2P peers
    const p2pStop = await emitP2PAsync<MeetingActionAck>(host, 'meeting:stop', {
      autoGenerate: true,
    });
    expect(p2pStop.ok).toBe(true);
    expect(p2pStop.meetingNotes?.minutes.tasks).toHaveLength(2);

    // Hùng marks his task as 'in-progress'
    const updatedTasks = p2pStop.meetingNotes!.minutes.tasks.map((t) =>
      t.assignee === 'Hùng' ? { ...t, status: 'in-progress' as const } : t
    );
    const p2pUpdate = await emitP2PAsync<MeetingActionAck>(guestHung, 'meeting:minutes-update', {
      title: 'Biên bản P2P Failover',
      tasks: updatedTasks,
    });
    expect(p2pUpdate.ok).toBe(true);

    await waitFor(() => {
      const latest = lanMeetingUpdates[lanMeetingUpdates.length - 1];
      expect(latest?.minutes.title).toBe('Biên bản P2P Failover');
      expect(latest?.minutes.tasks.find((t) => t.assignee === 'Hùng')?.status).toBe('in-progress');
    });

    // Late joiner joins P2P room and receives full meetingNotes snapshot
    const latePeer = createP2PSocketAdapter({
      driver: net.createDriver(),
      socketId: 'p2p-guest-phuong',
      nowFn: () => (clock += 50),
    });
    openP2PSockets.push(latePeer);

    const lateJoin = await emitP2PAsync<RoomJoinAck>(latePeer, 'room:join', {
      roomId: 'r-p2p',
      userId: 'u-phuong',
      nickname: 'Phương',
    });
    expect(lateJoin.ok).toBe(true);
    expect(lateJoin.room?.meetingNotes?.minutes.title).toBe('Biên bản P2P Failover');
    expect(lateJoin.room?.meetingNotes?.entries).toHaveLength(2);
    expect(lateJoin.room?.meetingNotes?.minutes.tasks).toHaveLength(2);

    // Abruptly disconnect original Host Minh -> Hùng promotes to Host and preserves meetingNotes!
    host.disconnect();

    await waitFor(
      () => {
        expect(guestHung.getRole()).toBe('host');
        expect(guestLan.getRole()).toBe('guest');
        expect(latePeer.getRole()).toBe('guest');
      },
      { timeout: 3500 }
    );

    await waitFor(() => {
      const latestSnap = lanRoomStates[lanRoomStates.length - 1];
      expect(latestSnap?.meetingNotes?.minutes.title).toBe('Biên bản P2P Failover');
      expect(latestSnap?.meetingNotes?.entries).toHaveLength(2);
      expect(
        latestSnap?.meetingNotes?.minutes.tasks.find((t) => t.assignee === 'Hùng')?.status
      ).toBe('in-progress');
    });

    // Guest Lan can continue adding manual notes & regenerating minutes through new Host Hùng!
    const postFailoverEntry = await emitP2PAsync<MeetingActionAck>(
      guestLan,
      'meeting:entry-add',
      {
        text: 'Phương sẽ kiểm tra xuất file Markdown vào ngày mai.',
        source: 'manual',
      }
    );
    expect(postFailoverEntry.ok).toBe(true);

    const postFailoverGen = await emitP2PAsync<MeetingActionAck>(guestLan, 'meeting:generate', {});
    expect(postFailoverGen.ok).toBe(true);
    expect(postFailoverGen.meetingNotes?.minutes.tasks).toHaveLength(3);
    // Preserved 'in-progress' status for Hùng's task even after host failover + regeneration!
    expect(
      postFailoverGen.meetingNotes?.minutes.tasks.find((t) => t.assignee === 'Hùng')?.status
    ).toBe('in-progress');
    expect(
      postFailoverGen.meetingNotes?.minutes.tasks.find((t) => t.assignee === 'Phương')?.dueDate
    ).toBe('ngày mai');

    net.destroyAll();
  });

  it('exposes reactive RoomContext meeting convenience methods and syncs room.meetingNotes across RoomProviders', async () => {
    const net = createInMemoryP2PNetwork();
    const sockA = createP2PSocketAdapter({
      driver: net.createDriver(),
      socketId: 'ctx-peer-a',
    });
    const sockB = createP2PSocketAdapter({
      driver: net.createDriver(),
      socketId: 'ctx-peer-b',
    });
    openP2PSockets.push(sockA, sockB);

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
      await captured.a!.joinRoom('r-ctx', 'Minh');
      await captured.b!.joinRoom('r-ctx', 'Hùng');
    });

    expect(captured.a?.room?.meetingNotes?.isRecording).toBe(false);
    expect(captured.b?.room?.meetingNotes?.isRecording).toBe(false);

    await act(async () => {
      const started = await captured.a!.startMeetingRecording!('vi-VN');
      expect(started.ok).toBe(true);
    });

    await waitFor(() => {
      expect(captured.b?.room?.meetingNotes?.isRecording).toBe(true);
    });

    await act(async () => {
      const added = await captured.b!.addMeetingTranscriptEntry!({
        text: 'Chốt giao cho Hùng chuẩn bị demo trước thứ 6.',
        source: 'speech',
      });
      expect(added.ok).toBe(true);
    });

    await act(async () => {
      const stopped = await captured.a!.stopMeetingRecording!(true);
      expect(stopped.ok).toBe(true);
    });

    await waitFor(() => {
      expect(captured.b?.room?.meetingNotes?.isRecording).toBe(false);
      expect(captured.b?.room?.meetingNotes?.minutes.tasks).toHaveLength(1);
      expect(captured.b?.room?.meetingNotes?.minutes.tasks[0].assignee).toBe('Hùng');
    });

    await act(async () => {
      const updated = await captured.b!.updateMeetingMinutes!({
        title: 'Biên bản qua RoomContext',
      });
      expect(updated.ok).toBe(true);
    });

    await waitFor(() => {
      expect(captured.a?.room?.meetingNotes?.minutes.title).toBe('Biên bản qua RoomContext');
    });

    await act(async () => {
      const cleared = await captured.a!.clearMeetingNotes!();
      expect(cleared.ok).toBe(true);
    });

    await waitFor(() => {
      expect(captured.b?.room?.meetingNotes?.entries).toHaveLength(0);
      expect(captured.b?.room?.meetingNotes?.minutes.tasks).toHaveLength(0);
    });

    viewA.unmount();
    viewB.unmount();
    net.destroyAll();
  });
});
