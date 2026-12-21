import { useRef, useState, type DragEvent, type ClipboardEvent } from 'react';
import { validateTeamFileMeta } from '../../../shared/teamFileValidation.js';
import type { FileShareSendAck } from '../../../shared/types.js';
import { t } from '../../i18n/index.js';

export type SendFile = (file: File, comment?: string) => Promise<FileShareSendAck>;

export function useFileSender(surface: 'chat' | 'vault' | 'whiteboard', send?: SendFile) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [dragging, setDragging] = useState(false);

  async function upload(file?: File) {
    if (!file || busy) return;
    const meta = validateTeamFileMeta({ fileName: file.name, sizeBytes: file.size });
    if (!meta.ok) return setError(meta.error);
    setBusy(true);
    setError('');
    try {
      const ack = await send?.(file);
      if (!ack?.ok) setError(ack?.error || 'Không thể chia sẻ tệp.');
    } catch {
      setError('Không thể tải tệp lên.');
    } finally {
      setBusy(false);
    }
  }

  return {
    busy, pick: () => input.current?.click(),
    picker: <input hidden type="file" ref={input} data-testid={surface + '-file-input'}
      onChange={e => { void upload(e.target.files?.[0]); e.target.value = ''; }} />,
    feedback: dragging ? <div role="status" className="rounded-lg bg-indigo-700 p-2 text-sm text-white">{t('Thả tệp vào đây để gửi cho cả phòng')}</div>
      : error ? <div role="alert" className="rounded-lg bg-rose-950 p-2 text-sm text-rose-100" data-testid={surface + '-file-error'}>{t(error)}</div>
      : busy ? <div role="status">⏳ {t('Đang gửi tệp...')}</div> : null,
    events: {
      onDragOver(e: DragEvent) {
        if (!e.dataTransfer.types?.includes('Files') && !e.dataTransfer.files.length) return;
        e.preventDefault();
        setDragging(true);
      },
      onDragLeave(e: DragEvent) {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      },
      onDrop(e: DragEvent) {
        e.preventDefault();
        setDragging(false);
        void upload(e.dataTransfer.files[0]);
      },
      onPaste(e: ClipboardEvent) {
        if (!e.clipboardData.files?.length) return;
        e.preventDefault();
        void upload(e.clipboardData.files[0]);
      },
    },
  };
}
