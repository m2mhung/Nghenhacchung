import { validateTeamFileMeta } from '../../shared/teamFileValidation.js';
import type {
  P2PFileChunkMessage,
  P2PFileCompleteMessage,
  P2PFileMetaMessage,
  P2PFileProtocolMessage,
} from './types.js';

export const P2P_SHARED_FILE_SCHEME = 'p2p-file://';
export const P2P_FILE_READY_EVENT = 'nnc:p2p-file-ready';
export const P2P_AUDIO_SCHEME = 'p2p-audio://';
export const P2P_FILE_CHUNK_BYTES = 64 * 1024; // 64 KB chunks
export const P2P_MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB cap

const ALLOWED_AUDIO_EXTENSIONS = new Set([
  '.mp3',
  '.wav',
  '.m4a',
  '.ogg',
  '.aac',
  '.flac',
  '.opus',
  '.weba',
  '.webm',
]);

declare global {
  interface Window {
    __nncResolveP2PFileUrl?: (url: string) => string | null | undefined;
    __nncResolveP2PAudioUrl?: (url: string) => string | null | undefined;
  }
}

export interface StoredP2PAudioFile {
  fileId: string;
  canonicalUrl: string;
  fileName: string;
  title: string;
  mimeType: string;
  bytes: Uint8Array;
  blob: Blob;
  blobUrl: string;
  revokableObjectUrl: boolean;
}

interface InFlightTransfer {
  meta: P2PFileMetaMessage;
  receivedChunks: Map<number, Uint8Array>;
}

function randomShortHex(len = 8): string {
  const alphabet = '0123456789abcdef';
  let out = '';
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const arr = new Uint8Array(len);
    crypto.getRandomValues(arr);
    for (let i = 0; i < len; i++) {
      out += alphabet[arr[i] % 16];
    }
    return out;
  }
  for (let i = 0; i < len; i++) {
    out += alphabet[Math.floor(Math.random() * 16)];
  }
  return out;
}

function getExtensionLower(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot).toLowerCase() : '';
}

export function sanitizeP2PUploadTitle(originalName: string): string {
  const ext = getExtensionLower(originalName);
  const withoutExt = ext ? originalName.slice(0, -ext.length) : originalName;
  const cleaned = withoutExt.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned.slice(0, 120) || 'Tệp nhạc tải lên';
}

function sanitizeP2PFileSlug(originalName: string): string {
  const ext = getExtensionLower(originalName);
  const safeExt = ALLOWED_AUDIO_EXTENSIONS.has(ext) ? ext : '.mp3';
  const base = ext ? originalName.slice(0, -ext.length) : originalName;
  const slug =
    base
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'audio';
  return `${slug}${safeExt}`;
}

function inferAudioMimeType(fileName: string, providedMime?: string): string {
  if (providedMime && providedMime.toLowerCase().startsWith('audio/')) {
    return providedMime;
  }
  const ext = getExtensionLower(fileName);
  switch (ext) {
    case '.wav':
      return 'audio/wav';
    case '.ogg':
    case '.opus':
      return 'audio/ogg';
    case '.m4a':
    case '.aac':
      return 'audio/mp4';
    case '.flac':
      return 'audio/flac';
    case '.webm':
    case '.weba':
      return 'audio/webm';
    case '.mp3':
    default:
      return 'audio/mpeg';
  }
}

export function uint8ToBase64(bytes: Uint8Array): string {
  if (typeof btoa === 'function') {
    let binary = '';
    const step = 0x8000;
    for (let i = 0; i < bytes.length; i += step) {
      const slice = bytes.subarray(i, Math.min(i + step, bytes.length));
      binary += String.fromCharCode(...slice);
    }
    return btoa(binary);
  }
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
}

export function base64ToUint8(base64: string): Uint8Array {
  if (typeof atob === 'function') {
    const binary = atob(base64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  }
  const buf = Buffer.from(base64, 'base64');
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

async function readBlobAsUint8Array(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === 'function') {
    const ab = await blob.arrayBuffer();
    return new Uint8Array(ab);
  }
  const ab = await new Response(blob).arrayBuffer();
  return new Uint8Array(ab);
}

function createBlobUrlSafe(blob: Blob, fileId: string): { blobUrl: string; revokable: boolean } {
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    try {
      const created = URL.createObjectURL(blob);
      if (created) {
        return { blobUrl: created, revokable: true };
      }
    } catch {
      // fall through to synthetic blob URL in restricted jsdom environments
    }
  }
  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'http://localhost';
  return {
    blobUrl: `blob:${origin}/nnc-p2p-${fileId}-${randomShortHex(6)}`,
    revokable: false,
  };
}

export interface P2PFileShareControllerOptions {
  getSocketId: () => string;
  getActiveRoomId: () => string | null;
  sendProtocolMessage: (msg: P2PFileProtocolMessage, targetSocketId?: string) => void;
  onFileReady?: (file: StoredP2PAudioFile) => void;
}

export class P2PFileShareController {
  private readonly filesByCanonicalUrl = new Map<string, StoredP2PAudioFile>();
  private readonly canonicalByBlobUrl = new Map<string, string>();
  private readonly inFlightTransfers = new Map<string, InFlightTransfer>();
  private readonly options: P2PFileShareControllerOptions;
  private destroyed = false;

  constructor(options: P2PFileShareControllerOptions) {
    this.options = options;
    registerGlobalFileController(this);
  }

  public getSocketId(): string {
    return this.options.getSocketId();
  }

  public getActiveRoomId(): string | null {
    return this.options.getActiveRoomId();
  }

  public resolveAudioUrl(url: string): string {
    if (!url || typeof url !== 'string') return url;
    const found = this.filesByCanonicalUrl.get(url);
    if (found) return found.blobUrl;
    return url;
  }

  public toCanonicalUrl(url: string): string {
    if (!url || typeof url !== 'string') return url;
    return this.canonicalByBlobUrl.get(url) ?? url;
  }

  public getStoredFile(urlOrCanonical: string): StoredP2PAudioFile | undefined {
    const canonical = this.toCanonicalUrl(urlOrCanonical);
    return this.filesByCanonicalUrl.get(canonical);
  }

  public getAllStoredFiles(): StoredP2PAudioFile[] {
    return Array.from(this.filesByCanonicalUrl.values());
  }

  public async registerAndBroadcastSharedFile(file: File | Blob, explicitName?: string) {
    const roomId = this.getActiveRoomId();
    const validated = validateTeamFileMeta({
      fileName: explicitName ?? (file as File).name, sizeBytes: file.size, mimeType: file.type,
    });
    if (!validated.ok) return validated;
    const fileId = Date.now().toString(36) + '-' + randomShortHex(8);
    const fileName = validated.sanitizedFileName;
    const slug = fileName.slice(0, -validated.ext.length).replace(/[^\w-]+/g, '-') + validated.ext;
    const bytes = await readBlobAsUint8Array(file);
    if (this.destroyed || this.getActiveRoomId() !== roomId) {
      return { ok: false, statusCode: 400, error: 'Đã rời phòng.' } as const;
    }
    const stored = this.storeCompleteBytes({
      fileId, fileName, title: fileName, bytes, mimeType: validated.mimeType,
      canonicalUrl: P2P_SHARED_FILE_SCHEME + fileId + '/' + slug,
    });
    this.transmitStoredFile(stored);
    return { ok: true, file: stored, validated } as const;
  }

  public async registerAndBroadcastFile(
    file: File | Blob,
    explicitName?: string
  ): Promise<
    | { ok: true; file: StoredP2PAudioFile }
    | { ok: false; statusCode: number; error: string }
  > {
    const rawName =
      explicitName ??
      (typeof (file as File).name === 'string' && (file as File).name
        ? (file as File).name
        : 'audio.mp3');

    const ext = getExtensionLower(rawName);
    const mimeOk = typeof file.type === 'string' && file.type.toLowerCase().startsWith('audio/');
    const extOk = ALLOWED_AUDIO_EXTENSIONS.has(ext);
    if (!mimeOk && !extOk) {
      return {
        ok: false,
        statusCode: 400,
        error:
          'Định dạng tệp không hợp lệ. Chỉ chấp nhận các tệp âm thanh (.mp3, .wav, .m4a, .ogg, .aac, .flac).',
      };
    }

    if (file.size > P2P_MAX_UPLOAD_BYTES) {
      return {
        ok: false,
        statusCode: 413,
        error: 'Tệp tải lên vượt quá giới hạn 25MB cho truyền trực tiếp P2P.',
      };
    }

    const bytes = await readBlobAsUint8Array(file);
    if (bytes.byteLength > P2P_MAX_UPLOAD_BYTES) {
      return {
        ok: false,
        statusCode: 413,
        error: 'Tệp tải lên vượt quá giới hạn 25MB cho truyền trực tiếp P2P.',
      };
    }

    const fileId = `${Date.now().toString(36)}-${randomShortHex(8)}`;
    const safeName = sanitizeP2PFileSlug(rawName);
    const canonicalUrl = `${P2P_AUDIO_SCHEME}${fileId}/${safeName}`;
    const title = sanitizeP2PUploadTitle(rawName);
    const mimeType = inferAudioMimeType(rawName, file.type);

    const stored = this.storeCompleteBytes({
      fileId,
      canonicalUrl,
      fileName: safeName,
      title,
      mimeType,
      bytes,
    });

    this.transmitStoredFile(stored);
    return { ok: true, file: stored };
  }

  public transmitStoredFile(stored: StoredP2PAudioFile, targetSocketId?: string): void {
    if (this.destroyed) return;
    const transferId = `tx-${stored.fileId}-${randomShortHex(6)}`;
    const totalBytes = stored.bytes.byteLength;
    const totalChunks = Math.max(1, Math.ceil(totalBytes / P2P_FILE_CHUNK_BYTES));

    const meta: P2PFileMetaMessage = {
      kind: 'file:meta',
      transferId,
      fileId: stored.fileId,
      canonicalUrl: stored.canonicalUrl,
      fileName: stored.fileName,
      title: stored.title,
      mimeType: stored.mimeType,
      totalBytes,
      totalChunks,
      senderSocketId: this.options.getSocketId(),
    };
    this.options.sendProtocolMessage(meta, targetSocketId);

    for (let idx = 0; idx < totalChunks; idx++) {
      const start = idx * P2P_FILE_CHUNK_BYTES;
      const end = Math.min(start + P2P_FILE_CHUNK_BYTES, totalBytes);
      const slice = stored.bytes.subarray(start, end);
      const chunkMsg: P2PFileChunkMessage = {
        kind: 'file:chunk',
        transferId,
        fileId: stored.fileId,
        chunkIndex: idx,
        dataBase64: uint8ToBase64(slice),
      };
      this.options.sendProtocolMessage(chunkMsg, targetSocketId);
    }

    const complete: P2PFileCompleteMessage = {
      kind: 'file:complete',
      transferId,
      fileId: stored.fileId,
      canonicalUrl: stored.canonicalUrl,
    };
    this.options.sendProtocolMessage(complete, targetSocketId);
  }

  public sendAllCachedFilesToPeer(targetSocketId: string): void {
    if (this.destroyed || !targetSocketId) return;
    for (const stored of this.filesByCanonicalUrl.values()) {
      this.transmitStoredFile(stored, targetSocketId);
    }
  }

  public handleProtocolMessage(msg: P2PFileProtocolMessage): void {
    if (this.destroyed) return;

    if (msg.kind === 'file:request-all') {
      if (msg.requesterSocketId && msg.requesterSocketId !== this.options.getSocketId()) {
        this.sendAllCachedFilesToPeer(msg.requesterSocketId);
      }
      return;
    }

    if (msg.kind === 'file:meta') {
      if (typeof msg.canonicalUrl !== 'string' || !Number.isSafeInteger(msg.totalBytes) ||
          msg.totalChunks !== Math.ceil(msg.totalBytes / P2P_FILE_CHUNK_BYTES)) return;
      if (msg.canonicalUrl.startsWith(P2P_SHARED_FILE_SCHEME)) {
        const meta = validateTeamFileMeta({ fileName: msg.fileName, sizeBytes: msg.totalBytes });
        if (!meta.ok || meta.mimeType !== msg.mimeType || meta.sanitizedFileName !== msg.fileName ||
            !msg.canonicalUrl.endsWith(meta.ext)) return;
      } else if (!msg.canonicalUrl.startsWith(P2P_AUDIO_SCHEME) || !/^audio\//i.test(msg.mimeType)) {
        return;
      }
      if (msg.totalBytes > P2P_MAX_UPLOAD_BYTES || msg.totalBytes < 0 || msg.totalChunks < 1) {
        return;
      }
      if (this.filesByCanonicalUrl.has(msg.canonicalUrl)) {
        return;
      }
      this.inFlightTransfers.set(msg.transferId, {
        meta: msg,
        receivedChunks: new Map(),
      });
      return;
    }

    if (msg.kind === 'file:chunk') {
      const transfer = this.inFlightTransfers.get(msg.transferId);
      if (!transfer) return;
      if (msg.chunkIndex < 0 || msg.chunkIndex >= transfer.meta.totalChunks) return;
      const decoded = base64ToUint8(msg.dataBase64);
      if (decoded.byteLength > P2P_FILE_CHUNK_BYTES) return;
      transfer.receivedChunks.set(msg.chunkIndex, decoded);
      return;
    }

    if (msg.kind === 'file:complete') {
      const transfer = this.inFlightTransfers.get(msg.transferId);
      if (!transfer) return;
      this.inFlightTransfers.delete(msg.transferId);

      const { meta, receivedChunks } = transfer;
      if (this.filesByCanonicalUrl.has(meta.canonicalUrl)) {
        return;
      }
      if (receivedChunks.size !== meta.totalChunks) {
        return;
      }

      const assembled = new Uint8Array(meta.totalBytes);
      let writeOffset = 0;
      for (let i = 0; i < meta.totalChunks; i++) {
        const part = receivedChunks.get(i);
        if (!part) return;
        if (writeOffset + part.byteLength > meta.totalBytes) return;
        assembled.set(part, writeOffset);
        writeOffset += part.byteLength;
      }
      if (writeOffset !== meta.totalBytes) {
        return;
      }

      const stored = this.storeCompleteBytes({
        fileId: meta.fileId,
        canonicalUrl: meta.canonicalUrl,
        fileName: meta.fileName,
        title: meta.title,
        mimeType: meta.mimeType,
        bytes: assembled,
      });

      this.options.onFileReady?.(stored);
    }
  }

  private storeCompleteBytes(params: {
    fileId: string;
    canonicalUrl: string;
    fileName: string;
    title: string;
    mimeType: string;
    bytes: Uint8Array;
  }): StoredP2PAudioFile {
    const existing = this.filesByCanonicalUrl.get(params.canonicalUrl);
    if (existing) return existing;

    const copyBuffer = new ArrayBuffer(params.bytes.byteLength);
    const copyBytes = new Uint8Array(copyBuffer);
    copyBytes.set(params.bytes);

    // A blob URL inherits our origin. Never open active document formats inline.
    const blobType = ['image/svg+xml', 'application/xml'].includes(params.mimeType)
      ? 'application/octet-stream' : params.mimeType;
    const blob = new Blob([copyBuffer], { type: blobType });
    const { blobUrl, revokable } = createBlobUrlSafe(blob, params.fileId);

    const stored: StoredP2PAudioFile = {
      fileId: params.fileId,
      canonicalUrl: params.canonicalUrl,
      fileName: params.fileName,
      title: params.title,
      mimeType: params.mimeType,
      bytes: copyBytes,
      blob,
      blobUrl,
      revokableObjectUrl: revokable,
    };

    this.filesByCanonicalUrl.set(params.canonicalUrl, stored);
    this.canonicalByBlobUrl.set(blobUrl, params.canonicalUrl);
    if (typeof window !== 'undefined') {
      const { canonicalUrl, blobUrl, fileName, mimeType, bytes } = stored;
      window.dispatchEvent(new CustomEvent(P2P_FILE_READY_EVENT, {
        detail: { canonicalUrl, blobUrl, fileName, mimeType, sizeBytes: bytes.byteLength },
      }));
    }
    return stored;
  }

  public clearRoomFiles(): void {
    this.inFlightTransfers.clear();
    for (const item of this.filesByCanonicalUrl.values()) {
      if (
        item.revokableObjectUrl &&
        typeof URL !== 'undefined' &&
        typeof URL.revokeObjectURL === 'function'
      ) {
        try {
          URL.revokeObjectURL(item.blobUrl);
        } catch {
          // ignore
        }
      }
    }
    this.filesByCanonicalUrl.clear();
    this.canonicalByBlobUrl.clear();
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    unregisterGlobalFileController(this);
    this.clearRoomFiles();
  }
}

// Global window fetch upload interception & __nncResolveP2PAudioUrl hook for active P2P controllers
const activeControllers = new Set<P2PFileShareController>();
let originalWindowFetch: typeof fetch | null = null;
let installedPatchedFetch: typeof fetch | null = null;

function resolveAcrossControllers(url: string): string {
  if (!url || typeof url !== 'string') return url;
  for (const ctrl of activeControllers) {
    const resolved = ctrl.resolveAudioUrl(url);
    if (resolved !== url) {
      return resolved;
    }
  }
  return url;
}

function findControllerForUpload(roomId: string, preferredSocketId?: string | null): P2PFileShareController | null {
  if (preferredSocketId) {
    for (const ctrl of activeControllers) {
      if (ctrl.getSocketId() === preferredSocketId) {
        return ctrl;
      }
    }
  }
  const normalizedTarget = roomId.trim().toLowerCase();
  for (const ctrl of activeControllers) {
    const activeRoom = ctrl.getActiveRoomId();
    if (activeRoom && activeRoom.toLowerCase() === normalizedTarget) {
      return ctrl;
    }
  }
  let last: P2PFileShareController | null = null;
  for (const ctrl of activeControllers) {
    last = ctrl;
  }
  return last;
}

function extractRequestUrlString(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  if (input && typeof (input as Request).url === 'string') return (input as Request).url;
  return '';
}

function ensureGlobalP2PFetchInterceptor(): void {
  if (typeof globalThis.fetch !== 'function') return;

  if (typeof window !== 'undefined') {
    window.__nncResolveP2PFileUrl = (url) => {
      const result = resolveAcrossControllers(url);
      return result === url && /^p2p-(file|audio):/.test(url) ? null : result;
    };
    window.__nncResolveP2PAudioUrl = resolveAcrossControllers;
  }

  if (installedPatchedFetch && globalThis.fetch === installedPatchedFetch) {
    return;
  }

  const underlyingFetch = globalThis.fetch.bind(globalThis);
  originalWindowFetch = underlyingFetch;

  const patchedFetch: typeof fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl = extractRequestUrlString(input);
    const method = (
      init?.method ??
      (typeof Request !== 'undefined' && input instanceof Request ? input.method : 'GET')
    ).toUpperCase();

    if (activeControllers.size > 0 && method === 'POST' && rawUrl) {
      let pathname = '';
      try {
        const base =
          typeof window !== 'undefined' && window.location?.origin
            ? window.location.origin
            : 'http://localhost';
        pathname = new URL(rawUrl, base).pathname;
      } catch {
        pathname = rawUrl;
      }

      const uploadMatch = /^\/api\/rooms\/([^/]+)\/(upload|share-file)\/?$/i.exec(pathname);
      if (uploadMatch) {
        const roomId = decodeURIComponent(uploadMatch[1]);
        const headers = new Headers(init?.headers);
        const preferredSocketId = headers.get('x-nnc-socket-id');
        const controller = findControllerForUpload(roomId, preferredSocketId);

        const team = uploadMatch[2].toLowerCase() === 'share-file';
        if (team && (controller?.getActiveRoomId()?.toLowerCase() !== roomId.toLowerCase() ||
            (preferredSocketId && controller?.getSocketId() !== preferredSocketId))) {
          return Response.json({ ok: false, error: 'Chưa tham gia phòng.' }, { status: 400 });
        }
        if (controller) {
          const body = init?.body;
          if (!body || typeof (body as FormData).get !== 'function') {
            return Response.json(
              { ok: false, error: team ? 'Vui lòng đính kèm tệp.' : 'Vui lòng đính kèm tệp âm thanh ở trường "file".' },
              { status: 400 }
            );
          }

          const fileEntry = (body as FormData).get('file');
          if (!fileEntry || typeof (fileEntry as Blob).size !== 'number') {
            return Response.json(
              { ok: false, error: team ? 'Vui lòng đính kèm tệp.' : 'Vui lòng đính kèm tệp âm thanh ở trường "file".' },
              { status: 400 }
            );
          }

          const explicitName =
            typeof (fileEntry as File).name === 'string' ? (fileEntry as File).name : undefined;
          if (team) {
            const result = await controller.registerAndBroadcastSharedFile(fileEntry as Blob, explicitName);
            if (!result.ok) return Response.json(result, { status: result.statusCode });
            const { canonicalUrl, fileName, mimeType, bytes } = result.file;
            return Response.json({
              ok: true, url: canonicalUrl, fileName, mimeType, sizeBytes: bytes.byteLength,
              fileKind: result.validated.fileKind,
            }, { status: 201 });
          }
          const result = await controller.registerAndBroadcastFile(fileEntry as Blob, explicitName);
          if (!result.ok) {
            return Response.json({ ok: false, error: result.error }, { status: result.statusCode });
          }

          return Response.json(
            {
              ok: true,
              url: result.file.canonicalUrl,
              title: result.file.title,
            },
            { status: 201 }
          );
        }
      }
    }

    return underlyingFetch(input, init);
  };

  installedPatchedFetch = patchedFetch;
  globalThis.fetch = patchedFetch;
  if (typeof window !== 'undefined') {
    window.fetch = patchedFetch;
  }
}

function registerGlobalFileController(ctrl: P2PFileShareController): void {
  activeControllers.add(ctrl);
  ensureGlobalP2PFetchInterceptor();
}

function unregisterGlobalFileController(ctrl: P2PFileShareController): void {
  activeControllers.delete(ctrl);
  if (activeControllers.size === 0 && originalWindowFetch && globalThis.fetch === installedPatchedFetch) {
    globalThis.fetch = originalWindowFetch;
    if (typeof window !== 'undefined') {
      window.fetch = originalWindowFetch;
    }
    installedPatchedFetch = null;
    originalWindowFetch = null;
  }
}
