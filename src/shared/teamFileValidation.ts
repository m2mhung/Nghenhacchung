import type { ChatMessage, FileShareSendPayload, SharedFileAttachment, SharedFileKind } from './types.js';

export const TEAM_FILE_MAX_BYTES = 25 * 1024 * 1024;
export const MAX_ROOM_SHARED_FILES = 100;
export const BLOCKED_TEAM_FILE_EXTENSIONS = new Set(
  'exe bat cmd com msi ps1 vbs vbe js mjs cjs jse wsf wsh scr dll pif hta html htm xhtml sh bash php asp aspx jsp'
    .split(' ').map(ext => '.' + ext)
);

const formats = new Map<string, { fileKind: SharedFileKind; mimeType: string }>();
function allow(fileKind: SharedFileKind, entries: Record<string, string>) {
  for (const [ext, mimeType] of Object.entries(entries)) formats.set('.' + ext, { fileKind, mimeType });
}
const office = 'application/vnd.openxmlformats-officedocument.';
const open = 'application/vnd.oasis.opendocument.';
allow('image', {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp',
});
allow('document', {
  pdf: 'application/pdf', doc: 'application/msword', docx: office + 'wordprocessingml.document',
  rtf: 'application/rtf', odt: open + 'text',
});
allow('spreadsheet', {
  xls: 'application/vnd.ms-excel', xlsx: office + 'spreadsheetml.sheet', csv: 'text/csv', ods: open + 'spreadsheet',
});
allow('presentation', {
  ppt: 'application/vnd.ms-powerpoint', pptx: office + 'presentationml.presentation', odp: open + 'presentation',
});
allow('code-text', {
  txt: 'text/plain', md: 'text/markdown', json: 'application/json', yaml: 'application/yaml',
  yml: 'application/yaml', xml: 'application/xml', log: 'text/plain',
});
allow('archive', {
  zip: 'application/zip', rar: 'application/vnd.rar', '7z': 'application/x-7z-compressed',
  tar: 'application/x-tar', gz: 'application/gzip',
});
allow('audio', {
  mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', ogg: 'audio/ogg',
  aac: 'audio/aac', flac: 'audio/flac', opus: 'audio/ogg',
});
allow('video', { mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime' });
export const ALLOWED_TEAM_FILE_EXTENSIONS = new Set(formats.keys());

export function validateTeamFileMeta({ fileName, sizeBytes }: {
  fileName: string; sizeBytes: number; mimeType?: string;
}) {
  if (sizeBytes > TEAM_FILE_MAX_BYTES)
    return { ok: false, statusCode: 413, error: 'Tệp vượt quá dung lượng tối đa 25MB.' } as const;
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0)
    return { ok: false, statusCode: 400, error: 'Tệp đính kèm trống.' } as const;

  const name = typeof fileName === 'string' ? fileName.trim() : '';
  const ext = name.slice(name.lastIndexOf('.')).toLowerCase();
  const format = formats.get(ext);
  if (!format || BLOCKED_TEAM_FILE_EXTENSIONS.has(ext))
    return { ok: false, statusCode: 400, error: 'Định dạng tệp không được phép chia sẻ để đảm bảo an toàn.' } as const;

  const base = name.slice(0, -ext.length).normalize('NFC')
    .replace(/[\/\\\x00-\x1f\x7f<>:"|?*\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/\.{2,}/g, '').trim().slice(0, 140 - ext.length).replace(/[\s.\ud800-\udbff]+$/, '');
  return { ok: true, sanitizedFileName: (base || 'file') + ext, ext, ...format } as const;
}

export function isInlinePreviewableImage(file: Pick<SharedFileAttachment, 'fileKind' | 'mimeType' | 'fileName'>) {
  const meta = validateTeamFileMeta({ ...file, sizeBytes: 1 });
  return meta.ok && file.fileKind === 'image' && meta.fileKind === 'image' &&
    meta.ext !== '.svg' && file.mimeType === meta.mimeType;
}

export function formatFileSizeHuman(bytes: number) {
  if (bytes < 1024) return bytes + ' B';
  const mb = bytes >= 1024 ** 2;
  return Number((bytes / (mb ? 1024 ** 2 : 1024)).toFixed(1)) + (mb ? ' MB' : ' KB');
}

export function cloneChatMessage(message: ChatMessage): ChatMessage {
  return message.attachment ? { ...message, attachment: { ...message.attachment } } : { ...message };
}

export function makeTeamShare(payload: unknown, participant: { nickname: string; userId: string },
  id: string, uploadedAt: number) {
  const data = payload as FileShareSendPayload;
  if (typeof data?.url !== 'string' ||
      !/^(?:\/uploads\/|p2p-(?:file|audio):\/\/[\w-]+\/)[\w-]+(?:\.[\w-]+)+$/.test(data.url)) return null;
  const meta = validateTeamFileMeta(data);
  if (!meta.ok || !data.url.toLowerCase().endsWith(meta.ext)) return null;
  const file: SharedFileAttachment = {
    id, uploadedAt, uploadedBy: participant.nickname, uploadedByUserId: participant.userId,
    url: data.url, fileName: meta.sanitizedFileName, sizeBytes: data.sizeBytes,
    mimeType: meta.mimeType, fileKind: meta.fileKind,
  };
  const comment = typeof data.comment === 'string' ? data.comment.trim() : '';
  return { file, text: comment || '📎 Đã chia sẻ tệp: ' + file.fileName };
}
