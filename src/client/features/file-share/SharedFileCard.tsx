import type { SharedFileAttachment } from '../../../shared/types.js';
import { formatFileSizeHuman, isInlinePreviewableImage } from '../../../shared/teamFileValidation.js';
import { t } from '../../i18n/index.js';
import { useResolvedSharedFileUrl } from './useResolvedSharedFileUrl.js';

const labels = {
  image: '🖼 Ảnh', document: '📄 Tài liệu', spreadsheet: '📊 Bảng tính',
  presentation: '📽 Slide', archive: '🗜 Nén', audio: '🎵 Âm thanh',
  video: '🎬 Video', 'code-text': '📝 Ghi chú',
};

export function SharedFileCard({ file, onPinToWhiteboard }: {
  file: SharedFileAttachment;
  onPinToWhiteboard?: (file: SharedFileAttachment) => void;
}) {
  const { resolvedUrl } = useResolvedSharedFileUrl(file.url);
  return <article data-testid="shared-file-card" className="min-w-0 rounded-xl border border-slate-700 bg-slate-950 p-3 text-xs text-slate-100">
    <div className="text-indigo-200">{t(labels[file.fileKind])} · {formatFileSizeHuman(file.sizeBytes)}</div>
    <div data-testid="shared-file-name" className="my-1 truncate text-sm font-semibold" title={file.fileName}>{file.fileName}</div>
    <div className="truncate text-slate-300">{file.uploadedBy} · {new Date(file.uploadedAt).toLocaleString()}</div>
    {resolvedUrl && isInlinePreviewableImage(file) && <a href={resolvedUrl} download={file.fileName} className="mt-2 block">
      <img src={resolvedUrl} data-testid="shared-file-image-preview" alt={file.fileName} className="h-36 w-full rounded-lg bg-slate-900 object-contain" />
    </a>}
    <div className="mt-2 flex flex-wrap items-center gap-2">
      {resolvedUrl ? <a className="inline-flex min-h-11 items-center rounded-lg bg-indigo-600 px-3 font-semibold text-white hover:bg-indigo-700" href={resolvedUrl} download={file.fileName} data-testid="shared-file-download-btn">⬇ {t('Tải về')}</a>
        : <span role="status">⏳ {t('Đang đồng bộ P2P...')}</span>}
      {onPinToWhiteboard && <button type="button" className="min-h-11 rounded-lg px-2 hover:bg-slate-800" data-testid="shared-file-pin-whiteboard-btn" onClick={() => onPinToWhiteboard(file)}>📌 {t('Ghim thẻ vào Bảng trắng')}</button>}
    </div>
  </article>;
}
