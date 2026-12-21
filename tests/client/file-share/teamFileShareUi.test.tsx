import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ChatBox } from '../../../src/client/features/comms/ChatBox';
import { VaultButton } from '../../../src/client/features/file-share/TeamFilesVaultModal';
import { WhiteboardModal } from '../../../src/client/features/whiteboard/WhiteboardModal';
import { createDefaultRoomWhiteboard } from '../../../src/shared/whiteboardEngine';
import type { SharedFileAttachment } from '../../../src/shared/types';

const image: SharedFileAttachment = {
  id: 'img', url: '/uploads/photo.png', fileName: 'photo.png', fileKind: 'image',
  mimeType: 'image/png', sizeBytes: 2048, uploadedBy: 'Lan', uploadedByUserId: 'u', uploadedAt: 1,
};
const pdf = { ...image, id: 'doc', fileKind: 'document', mimeType: 'application/pdf',
  fileName: 'notes.pdf', url: '/uploads/notes.pdf', uploadedAt: 2 };
const send = vi.fn().mockResolvedValue({ ok: true });
const pin = vi.fn().mockResolvedValue({ ok: true });
const room = { sharedFiles: [image, pdf], whiteboard: createDefaultRoomWhiteboard(), participants: [] };
vi.mock('../../../src/client/context/RoomContext.js', () => ({
  useRoom: () => ({ room, userId: 'u', nickname: 'Lan', shareTeamFile: send, upsertWhiteboardElement: pin }),
}));
const id = screen.getByTestId;
const file = new File(['photo'], 'photo.png', { type: 'image/png' });
const chat = (attachment = image) => <ChatBox currentUserId="u" shareTeamFile={send}
  onSendMessage={vi.fn()} onSendReaction={vi.fn()} messages={[{
    id: 'm', roomId: 'r', senderId: 'u', senderName: 'Lan', kind: 'user', createdAt: 1, text: '', attachment,
  }]} />;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  delete window.__nncResolveP2PFileUrl;
  delete window.__nncResolveP2PAudioUrl;
});

it('sends from picker, drop and paste and displays a downloadable preview in chat', async () => {
  render(chat());
  fireEvent.change(id('chat-input'), { target: { value: ' Team ' } });
  fireEvent.change(id('chat-file-input'), { target: { files: [file] } });
  expect(send).toHaveBeenCalledWith(file, 'Team');
  await waitFor(() => expect((id('chat-input') as HTMLInputElement).value).toBe(''));
  const dataTransfer = { files: [file], types: ['Files'] };
  fireEvent.dragOver(id('chat-message-list'), { dataTransfer });
  screen.getByText('Thả tệp vào đây để gửi cho cả phòng');
  await act(async () => { fireEvent.drop(id('chat-message-list'), { dataTransfer }); });
  await act(async () => { fireEvent.paste(id('chat-input'), { clipboardData: dataTransfer }); });
  expect(send).toHaveBeenCalledTimes(3);
  expect(id('chat-message-list').textContent).toContain('2 KB');
  expect(id('shared-file-name').textContent).toBe(file.name);
  expect(id('shared-file-image-preview').getAttribute('src')).toBe(image.url);
  expect(id('shared-file-download-btn').getAttribute('download')).toBe(file.name);
});

it('rejects unsafe and oversized files locally', () => {
  render(chat());
  for (const [name, size, error] of [['bad.exe', 1, 'an toàn'], ['big.zip', 26214401, '25MB']] as const) {
    fireEvent.change(id('chat-file-input'), { target: { files: [{ name, size }] } });
    expect(id('chat-file-error').textContent).toContain(error);
  }
  expect(send).not.toHaveBeenCalled();
});

it.each(['file', 'audio'])('waits for P2P %s chunks before enabling preview and download', kind => {
  let url: string | null = null;
  window.__nncResolveP2PFileUrl = () => url;
  window.__nncResolveP2PAudioUrl = canonical => canonical;
  render(chat({ ...image, url: 'p2p-' + kind + '://r/photo.png' }));
  screen.getByText(/Đang đồng bộ P2P/);
  expect(screen.queryByTestId('shared-file-download-btn')).toBeNull();
  url = 'blob:photo';
  act(() => { window.dispatchEvent(new Event('nnc:p2p-file-ready')); });
  expect(id('shared-file-download-btn').getAttribute('href')).toBe(url);
  expect(id('shared-file-image-preview').getAttribute('src')).toBe(url);
});

it('sorts and filters room files, pins an idea and uploads in the vault', async () => {
  render(<VaultButton />);
  fireEvent.click(id('open-team-files-btn'));
  expect(screen.getAllByTestId('shared-file-name')[0].textContent).toBe(pdf.fileName);
  fireEvent.click(screen.getByText('Ảnh'));
  expect(id('shared-file-name').textContent).toBe(file.name);
  fireEvent.click(screen.getByText('Tài liệu'));
  fireEvent.click(id('shared-file-pin-whiteboard-btn'));
  await screen.findByText('Đã ghim vào Bảng trắng');
  expect(pin.mock.calls[0][0].element.text).toContain('notes.pdf (2 KB)');
  await act(async () => { fireEvent.change(id('vault-file-input'), { target: { files: [file] } }); });
  expect(send).toHaveBeenCalledWith(file);
});

it('keeps the studio mounted during picker, drop and paste', async () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    new Proxy({}, { get: () => vi.fn() }) as CanvasRenderingContext2D,
  );
  render(<WhiteboardModal open onClose={vi.fn()} />);
  const studio = id('whiteboard-modal');
  const click = vi.spyOn(id('whiteboard-file-input'), 'click');
  fireEvent.click(id('whiteboard-send-file-btn'));
  expect(click).toHaveBeenCalled();
  const data = { files: [file] };
  await act(async () => { fireEvent.change(id('whiteboard-file-input'), { target: data }); });
  await act(async () => { fireEvent.drop(studio, { dataTransfer: data }); });
  await act(async () => { fireEvent.paste(studio, { clipboardData: data }); });
  expect(send).toHaveBeenCalledTimes(3);
  expect(id('whiteboard-modal')).toBe(studio);
});
