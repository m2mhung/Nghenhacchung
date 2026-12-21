import { expect, it } from 'vitest';
import { io } from 'socket.io-client';
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { createAppServer } from '../../src/server/index.js';
import {
  validateTeamFileMeta, TEAM_FILE_MAX_BYTES, formatFileSizeHuman, isInlinePreviewableImage,
} from '../../src/shared/teamFileValidation.js';

it('normalizes Vietnamese filenames, MIME and inclusive limits', () => {
  for (const ext of ['docx', 'xlsx', 'pptx', 'pdf', 'png', 'txt', 'zip', 'mp3', 'mp4']) {
    expect(validateTeamFileMeta({ fileName: '../Báo<> cáo.' + ext, sizeBytes: TEAM_FILE_MAX_BYTES }))
      .toMatchObject({ ok: true, sanitizedFileName: 'Báo cáo.' + ext });
  }
  for (const ext of ['exe', 'bat', 'js', 'HTML', 'ps1', 'unknown']) {
    expect(validateTeamFileMeta({ fileName: 'x.' + ext, sizeBytes: 1 })).toMatchObject({ ok: false, statusCode: 400 });
  }
  expect(validateTeamFileMeta({ fileName: 'x.pdf', sizeBytes: 0 })).toMatchObject({ statusCode: 400, error: 'Tệp đính kèm trống.' });
  expect(validateTeamFileMeta({ fileName: 'x.pdf', sizeBytes: TEAM_FILE_MAX_BYTES + 1 })).toMatchObject({ statusCode: 413 });
  expect(formatFileSizeHuman(14541)).toBe('14.2 KB');
  expect(isInlinePreviewableImage({ fileName: 'x.svg', fileKind: 'image', mimeType: 'image/svg+xml' })).toBe(false);
});

it('uploads, shares and retrieves attachments over live Express and Socket.IO', async () => {
  const dir = mkdtempSync(path.resolve('.team-test-'));
  const server = createAppServer({ uploadsDir: dir, demoTracksDir: dir, clientDistDir: dir });
  const { url } = await server.start(0, '127.0.0.1');
  const roomId = 'phong-team-40';
  const connect = () => io(url, { transports: ['websocket'], forceNew: true });
  const sender = connect();
  const peer = connect();
  const late = connect();
  async function upload(name: string, size = 3) {
    const body = new FormData();
    body.append('file', new Blob([new Uint8Array(size)], { type: 'text/html' }), name);
    return fetch(url + '/api/rooms/' + roomId + '/share-file', { method: 'POST', body });
  }
  try {
    await sender.emitWithAck('room:join', { roomId, nickname: 'Hùng' });
    await peer.emitWithAck('room:join', { roomId, nickname: 'An' });
    expect((await upload('x.html')).status).toBe(400);
    expect((await upload('x.txt', 0)).status).toBe(400);
    expect((await upload('x.txt', TEAM_FILE_MAX_BYTES)).status).toBe(201);
    expect((await upload('x.txt', TEAM_FILE_MAX_BYTES + 1)).status).toBe(413);
    const result = await upload('Biên bản.pdf');
    expect(result.status).toBe(201);
    const data = await result.json();
    expect(data).toMatchObject({ fileName: 'Biên bản.pdf', mimeType: 'application/pdf', sizeBytes: 3 });
    for (const bad of ['javascript:alert(1)', 'https://example.org/x.pdf', '/uploads/../x.pdf']) {
      expect((await sender.emitWithAck('file:share', { ...data, url: bad })).ok).toBe(false);
    }
    const chat = new Promise(resolve => peer.once('chat:message', resolve));
    const shared = new Promise(resolve => peer.once('file:shared', resolve));
    const ack = await sender.emitWithAck('file:share', data);
    expect(ack.ok).toBe(true);
    expect(await chat).toMatchObject({ attachment: ack.file, text: '📎 Đã chia sẻ tệp: Biên bản.pdf' });
    expect(await shared).toMatchObject({ sharedFiles: [ack.file], message: ack.message });
    const { room } = await late.emitWithAck('room:join', { roomId, nickname: 'Lan' });
    expect(room.sharedFiles).toEqual([ack.file]);
    expect(room.messages).toContainEqual(ack.message);
    const download = await fetch(url + data.url);
    expect(download.headers.get('x-content-type-options')).toBe('nosniff');
    expect(download.headers.get('content-security-policy')).toContain('sandbox');
    expect((await download.arrayBuffer()).byteLength).toBe(3);
    const svg = await (await upload('hình.svg')).json();
    for (const route of [svg.url, data.url + '?download=1']) {
      expect((await fetch(url + route)).headers.get('content-disposition')).toBe('attachment');
    }
  } finally {
    for (const socket of [sender, peer, late]) socket.disconnect();
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);
