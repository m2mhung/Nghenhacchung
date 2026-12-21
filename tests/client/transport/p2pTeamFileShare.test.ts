import { expect, it, vi } from 'vitest';
import { waitFor } from '@testing-library/react';
import { createInMemoryP2PNetwork, createP2PSocketAdapter } from '../../../src/client/transport/p2pSocketAdapter.js';
import { P2P_FILE_READY_EVENT, P2P_FILE_CHUNK_BYTES } from '../../../src/client/transport/p2pFileShare.js';
import type { RoomJoinAck, FileShareSendAck } from '../../../src/shared/types.js';

it.each(['pdf', 'png', 'xlsx', 'txt'])('reassembles %s on live, late and promoted peers', async ext => {
  const network = createInMemoryP2PNetwork();
  const roomId = 'phong-team-' + ext;
  const create = (socketId: string) => createP2PSocketAdapter({ driver: network.createDriver(), socketId });
  const host = create('host');
  const guest = create('guest');
  const late = create('late');
  const join = (socket: typeof host, nickname: string) => new Promise<RoomJoinAck>(resolve =>
    socket.emit('room:join', { roomId, nickname }, resolve));
  const ready = vi.fn();
  window.addEventListener(P2P_FILE_READY_EVENT, ready);
  try {
    await join(host, 'Hùng');
    await join(guest, 'Lan');
    const bytes = Uint8Array.from({ length: 180 * 1024 }, (_, i) => (i * 13 + (i >> 12)) % 256);
    expect(Math.ceil(bytes.length / P2P_FILE_CHUNK_BYTES)).toBe(3);
    const body = new FormData();
    body.append('file', new File([bytes], 'Báo cáo.' + ext, { type: 'text/html' }));
    const response = await fetch('/api/rooms/' + roomId + '/share-file', {
      method: 'POST', headers: { 'x-nnc-socket-id': 'guest' }, body,
    });
    expect(response.status).toBe(201);
    const data = await response.json();
    expect(data.url).toMatch(/^p2p-file:/);
    expect(data.fileName).toBe('Báo cáo.' + ext);
    expect(window.__nncResolveP2PFileUrl?.(data.url)).toMatch(/^blob:/);
    const ack = await new Promise<FileShareSendAck>(resolve => guest.emit('file:share', data, resolve));
    expect(ack.file?.uploadedBy).toBe('Lan');
    const snapshot = (await join(late, 'Nam')).room;
    expect(snapshot?.sharedFiles).toEqual([ack.file]);
    await waitFor(() => expect(ready).toHaveBeenCalledTimes(3));
    const urls = new Set();
    for (const socket of [host, guest, late]) {
      const stored = socket.getFileShareController().getStoredFile(data.url)!;
      expect(Buffer.from(stored.bytes).equals(Buffer.from(bytes))).toBe(true);
      urls.add(stored.blobUrl);
    }
    expect(urls.size).toBe(3);
    // Exercise the explicit request-all path independently of join-time push.
    late.getFileShareController().clearRoomFiles();
    host.getFileShareController().handleProtocolMessage({ kind: 'file:request-all', requesterSocketId: 'late' });
    await waitFor(() => expect(ready).toHaveBeenCalledTimes(4));
    const replay = late.getFileShareController().getStoredFile(data.url)!;
    expect(Buffer.from(replay.bytes).equals(Buffer.from(bytes))).toBe(true);
    host.disconnect();
    await waitFor(() => expect(guest.getRole()).toBe('host'), { timeout: 3000 });
    const newcomer = create('newcomer');
    try {
      const after = (await join(newcomer, 'Minh')).room;
      expect(after?.sharedFiles).toEqual([ack.file]);
      expect(after?.messages).toContainEqual(ack.message);
      await waitFor(() => expect(newcomer.getFileShareController().getStoredFile(data.url)?.bytes.length).toBe(bytes.length));
    } finally {
      newcomer.disconnect();
    }
  } finally {
    window.removeEventListener(P2P_FILE_READY_EVENT, ready);
    for (const socket of [host, guest, late]) socket.disconnect();
  }
});
