import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useRoom } from '../../context/RoomContext.js';
import { t } from '../../i18n/index.js';
import { formatFileSizeHuman } from '../../../shared/teamFileValidation.js';
import { createDefaultRoomWhiteboard } from '../../../shared/whiteboardEngine.js';
import type { SharedFileAttachment } from '../../../shared/types.js';
import { base } from '../whiteboard/Board.js';
import { Caption } from '../whiteboard/collaboration.js';
import { SharedFileCard } from './SharedFileCard.js';
import { useFileSender } from './useFileSender.js';

export function VaultButton({ board = false }: { board?: boolean }) {
  const { room } = useRoom();
  const count = room?.sharedFiles?.length ?? 0;
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="wb-launch" title={t('Kho file')} data-testid={board ? 'whiteboard-open-vault-btn' : 'open-team-files-btn'} onClick={() => setOpen(true)}>
      {board ? <><Caption rank={2} text={'📁 ' + t('Kho file')} />{count > 0 && ' · ' + count}</> : <>
        <span aria-hidden="true">📁</span><span>{t('Kho file')}</span>
        {count > 0 && <strong><span className="sr-only"> · </span>{count}</strong>}
      </>}
    </button>
    {open && <TeamFilesVaultModal onClose={() => setOpen(false)} />}
  </>;
}

export function TeamFilesVaultModal({ onClose }: { onClose: () => void }) {
  const r = useRoom();
  const sender = useFileSender('vault', r.shareTeamFile);
  const dialog = useRef<HTMLDialogElement>(null);
  const [filter, setFilter] = useState('Tất cả');
  const [notice, setNotice] = useState('');
  const files = [...(r.room?.sharedFiles ?? [])]
    .filter(f => filter === 'Tất cả' || (filter === 'Ảnh' ? f.fileKind === 'image' :
      ['document', 'presentation', 'spreadsheet', 'code-text'].includes(f.fileKind)))
    .sort((a,b) => b.uploadedAt - a.uploadedAt);

  useEffect(() => {
    const node = dialog.current!;
    if (node.showModal) node.showModal();
    else node.open = true;
    return () => node.close?.();
  }, []);

  async function pin(file: SharedFileAttachment) {
    const board = r.room?.whiteboard ?? createDefaultRoomWhiteboard();
    const page = board.pages.find(p => p.id === board.activePageId) ?? board.pages[0];
    const n = page.elements.filter(e => e.kind === 'sticky').length;
    try {
      const ack = await r.upsertWhiteboardElement?.({
        pageId: page.id,
        element: {
          ...base(r), kind: 'sticky', category: 'idea', votes: [], resolved: false,
          width: 264, height: 240, x: 28 + (n % 3) * 280, y: 28 + Math.floor(n / 3) * 252,
          text: '📎 ' + t('Tệp đính kèm') + ': ' + file.fileName + ' (' + formatFileSizeHuman(file.sizeBytes) + ')',
        },
      });
      setNotice(ack?.ok ? 'Đã ghim vào Bảng trắng' : ack?.error || 'Không thể ghim tệp.');
    } catch {
      setNotice('Không thể ghim tệp.');
    }
  }

  return createPortal(<dialog ref={dialog} role="dialog" aria-modal="true" aria-labelledby="vault-title"
    onCancel={onClose} data-testid="team-files-vault-modal"
    className="fixed inset-0 m-auto max-h-[90dvh] w-[min(28rem,94vw)] rounded-2xl border border-slate-700 bg-slate-900 text-sm text-white backdrop:bg-black/65">
    <div className="sticky top-0 space-y-2 bg-slate-900 p-4">
      <div className="flex items-center justify-between">
        <h2 id="vault-title" className="text-lg font-bold">📁 {t('Kho file team')}</h2>
        <button className="size-11 rounded-lg hover:bg-slate-800" aria-label={t('Đóng')} onClick={onClose}>✕</button>
      </div>
      {sender.picker}
      <button data-testid="vault-upload-file-btn" disabled={sender.busy} onClick={sender.pick} className="min-h-11 w-full rounded-xl bg-indigo-600 font-semibold hover:bg-indigo-700">📎 {t('Gửi file mới cho team')}</button>
      {sender.feedback}
      <div className="flex gap-1">
        {['Tất cả','Ảnh','Tài liệu'].map(label => <button key={label} aria-pressed={filter === label} onClick={() => setFilter(label)}
          className="min-h-11 rounded-full px-3 text-slate-200 aria-pressed:bg-slate-700 aria-pressed:text-white">{t(label)}</button>)}
      </div>
      {notice && <p role="status">{t(notice)}</p>}
    </div>
    <div className="space-y-3 px-4 pb-4">
      {files.map(file => <SharedFileCard key={file.id} file={file} onPinToWhiteboard={pin} />)}
      {!files.length && <p className="py-6 text-center text-slate-300">{t('Chưa có tệp nào.')}</p>}
    </div>
  </dialog>, document.body);
}
