# T-40: Team File Sharing Engine, Safe Upload Endpoint & Dual-Transport 64KB P2P Sync (`Socket.IO` + `Vercel P2P`)

## Goal
Enable room participants to **send and share files with the whole team ("📎 Gửi file cho cả team")** across **both** Node.js `Socket.IO` and **Vercel Serverless WebRTC `P2P`** (0 paid external storage APIs):
1. Shared TypeScript data contracts (`SharedFileAttachment`, `ChatMessage.attachment`, `RoomSnapshot.sharedFiles`, `'file:share'` / `'file:shared'` socket events) in `src/shared/types.ts`.
2. Strict security validation & metadata helpers in `src/shared/teamFileValidation.ts` (safe allowlist of common office/meeting/document/image/archive/media formats, strict executable/script blocklist, max `25MB`, XSS-safe MIME & filename sanitization, human-readable byte size formatting).
3. Express upload endpoint `POST /api/rooms/:roomId/share-file` + XSS-hardened `/uploads` response headers (`X-Content-Type-Options: nosniff`, `Content-Security-Policy` sandbox) + `RoomStore` `sharedFiles` registry & chat message attachment broadcast.
4. Full **Vercel Serverless WebRTC P2P** parity in `src/client/transport/p2pFileShare.ts` & `src/client/transport/p2pSocketAdapter.ts`: 64KB chunked `RTCDataChannel` transfer (`p2p-file://<fileId>/<safeName>`), `/api/rooms/:roomId/share-file` fetch interception, late-joiner file replay (`file:request-all`), P2P host failover preservation of `sharedFiles`, reactive `'nnc:p2p-file-ready'` browser event, and `RoomContext.shareTeamFile` helper!

## Non-Goals (Handled in T-41 & T-39)
- Do NOT touch UI components (`src/client/features/*`, `src/client/App.tsx`, `src/client/i18n/*`), `public/sw.js`, `package.json`, or `e2e/*` in T-40 (note: T-38 runs in parallel touching `src/client/features/whiteboard/*`, `CommsPanel.tsx`, `App.tsx`, `en.ts`; keeping T-40 strictly to shared/server/transport/RoomContext guarantees zero merge conflicts with T-38!).

## Constraints
- **Zero Paid Storage APIs**: Use local temp/uploads dir on Node.js Express and direct 64KB chunked `RTCDataChannel` RAM/Blob transfer on Vercel Serverless P2P.
- **Keep `/api/rooms/:roomId/upload` Untouched**: Existing music audio upload (`POST /api/rooms/:roomId/upload` and `p2p-audio://`) MUST remain 100% backwards-compatible.
- **XSS & Executable Hardening**: Never allow `.exe`, `.bat`, `.cmd`, `.msi`, `.ps1`, `.vbs`, `.js`, `.mjs`, `.cjs`, `.html`, `.htm`, `.xhtml`, `.scr`, `.dll`, `.sh`, `.php`, `.jsp`. Serve `/uploads` with `X-Content-Type-Options: nosniff` and `Content-Security-Policy: default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox` (and `Content-Disposition: attachment` for `.svg` / non-inline-safe types) so uploaded files can NEVER execute scripts in a teammate's browser.
- **UTF-8 Vietnamese Diacritics & Clean Worktree**: Follow `.agentgrid/LESSONS.md` §1 and §6.

---

## Detailed Technical Specification

### 1. Shared Data Contracts (`src/shared/types.ts`)
Add and export:

```ts
export type SharedFileKind = 'image' | 'document' | 'spreadsheet' | 'presentation' | 'archive' | 'audio' | 'video' | 'code-text';

export interface SharedFileAttachment {
  id: string;
  url: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  fileKind: SharedFileKind;
  uploadedBy: string;
  uploadedByUserId: string;
  uploadedAt: number;
}

export interface ShareTeamFileResponse {
  ok: boolean;
  url?: string;
  fileName?: string;
  mimeType?: string;
  sizeBytes?: number;
  fileKind?: SharedFileKind;
  error?: string;
}

export interface FileShareSendPayload {
  url: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  fileKind?: SharedFileKind;
  comment?: string;
}

export interface FileShareSendAck {
  ok: boolean;
  file?: SharedFileAttachment;
  message?: ChatMessage;
  sharedFiles?: SharedFileAttachment[];
  error?: string;
}
```

- Extend `ChatMessage`:
  - Add optional `attachment?: SharedFileAttachment;`
- Extend `RoomSnapshot`:
  - Add optional `sharedFiles?: SharedFileAttachment[];`
- Add to `ClientToServerEvents`:
  - `'file:share': (payload: FileShareSendPayload, ack?: (res: FileShareSendAck) => void) => void;`
- Add to `ServerToClientEvents`:
  - `'file:shared': (payload: { file: SharedFileAttachment; sharedFiles: SharedFileAttachment[]; message: ChatMessage }) => void;`

### 2. Team File Validation & Formatting (`src/shared/teamFileValidation.ts`)
Create `src/shared/teamFileValidation.ts` (isomorphic TypeScript safe in Node and Browser):
- `TEAM_FILE_MAX_BYTES = 25 * 1024 * 1024` (25 MB).
- `MAX_ROOM_SHARED_FILES = 100`.
- Allowed extensions (`ALLOWED_TEAM_FILE_EXTENSIONS`):
  - Images (`'image'`): `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.svg`, `.bmp`
  - Documents (`'document'`): `.pdf`, `.doc`, `.docx`, `.rtf`, `.odt`
  - Spreadsheets (`'spreadsheet'`): `.xls`, `.xlsx`, `.csv`, `.ods`
  - Presentations (`'presentation'`): `.ppt`, `.pptx`, `.odp`
  - Text / Notes (`'code-text'`): `.txt`, `.md`, `.json`, `.yaml`, `.yml`, `.xml`, `.log`
  - Archives (`'archive'`): `.zip`, `.rar`, `.7z`, `.tar`, `.gz`
  - Audio (`'audio'`): `.mp3`, `.wav`, `.m4a`, `.ogg`, `.aac`, `.flac`, `.opus`
  - Video (`'video'`): `.mp4`, `.webm`, `.mov`
- Blocked dangerous extensions (`BLOCKED_TEAM_FILE_EXTENSIONS`): `.exe`, `.bat`, `.cmd`, `.com`, `.msi`, `.ps1`, `.vbs`, `.vbe`, `.js`, `.mjs`, `.cjs`, `.jse`, `.wsf`, `.wsh`, `.scr`, `.dll`, `.pif`, `.hta`, `.html`, `.htm`, `.xhtml`, `.sh`, `.bash`, `.php`, `.asp`, `.aspx`, `.jsp`.
- Functions:
  - `validateTeamFileMeta(params: { fileName: string; sizeBytes: number; mimeType?: string }): { ok: true; sanitizedFileName: string; ext: string; mimeType: string; fileKind: SharedFileKind } | { ok: false; statusCode: 400 | 413; error: string }`:
    - Preserves readable UTF-8 Vietnamese/Unicode filename characters while stripping path traversal (`/`, `\`, `..`), control chars (`\x00-\x1f`), and dangerous characters (`<>:"|?*`), capping length at `140` chars.
    - Rejects `sizeBytes <= 0` (`400`: `'Tệp đính kèm trống.'`), `sizeBytes > TEAM_FILE_MAX_BYTES` (`413`: `'Tệp vượt quá dung lượng tối đa 25MB.'`), blocked or unsupported extensions (`400`: `'Định dạng tệp không được phép chia sẻ để đảm bảo an toàn.'`).
    - Infers clean canonical `mimeType` and `fileKind` from extension & safe `mimeType`.
  - `isInlinePreviewableImage(file: Pick<SharedFileAttachment, 'fileKind' | 'mimeType' | 'fileName'>): boolean` (returns `true` for `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.bmp`; returns `false` for `.svg` or non-images, or only allows `<img>` tag rendering which cannot execute scripts).
  - `formatFileSizeHuman(bytes: number): string` (e.g. `850 B`, `14.2 KB`, `2.4 MB`).

### 3. Node.js Express + Socket.IO Implementation (`src/server/roomStore.ts`, `src/server/index.ts`)
1. **`src/server/index.ts`**:
   - Add security headers middleware on `/uploads`:
     - `X-Content-Type-Options: nosniff`
     - `Content-Security-Policy: default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox`
     - For `.svg` or non-image/non-audio/non-video/non-pdf downloads (or when `?download=1` query is present), set `Content-Disposition: attachment`.
   - Add `POST /api/rooms/:roomId/share-file` using a dedicated Multer middleware (`limits: { fileSize: TEAM_FILE_MAX_BYTES }`, `fileFilter` calling `validateTeamFileMeta` on `originalname`):
     - Saves file in `uploadsDir` with UUID prefix + safe ASCII extension (`${crypto.randomUUID()}${ext}`), ensuring zero filesystem path-traversal or Unicode FS issues on Windows/Linux while returning the clean UTF-8 `fileName` (`sanitizedFileName`), `url` (`/uploads/<storedFilename>`), `mimeType`, `sizeBytes`, and `fileKind` as `201` JSON (`ShareTeamFileResponse`).
2. **`src/server/roomStore.ts` & Socket `'file:share'`**:
   - Store `sharedFiles: SharedFileAttachment[]` in `InternalRoom` (default `[]`, capped at last `100` items), include deep-cloned `sharedFiles` in `toSnapshot(room)` (and preserve `attachment` when cloning `ChatMessage`!).
   - Add `shareFile(socketId: string, payload: unknown)` on `RoomStore`:
     - Validates caller is in a room, validates `url` (must start with `/uploads/`, `p2p-file://`, or `p2p-audio://` — blocks arbitrary external phishing/`javascript:` URLs!), validates `fileName`, `sizeBytes`, `mimeType` via `validateTeamFileMeta`.
     - Creates `SharedFileAttachment` (`id`, `url`, `fileName`, `mimeType`, `sizeBytes`, `fileKind`, `uploadedBy: participant.nickname`, `uploadedByUserId: participant.userId`, `uploadedAt: now`).
     - Appends to `room.sharedFiles` (capped at `100`).
     - Creates a `kind: 'user'` `ChatMessage` (`senderId: participant.userId`, `senderName: participant.nickname`, `text: trimmedComment || '📎 Đã chia sẻ tệp: ' + file.fileName`, `attachment: file`) and appends to `room.messages` (capped at `100`).
   - In `src/server/index.ts`, handle `socket.on('file:share', ...)`:
     - Emits `io.to(res.roomId).emit('chat:message', res.message)` AND `io.to(res.roomId).emit('file:shared', { file: res.file, sharedFiles: res.sharedFiles, message: res.message })`, then calls `ack?.({ ok: true, file: res.file, message: res.message, sharedFiles: res.sharedFiles })`.

### 4. Vercel Serverless WebRTC P2P Implementation (`p2pFileShare.ts`, `p2pSocketAdapter.ts`, `RoomContext.tsx`)
1. **`src/client/transport/p2pFileShare.ts`**:
   - Export `P2P_SHARED_FILE_SCHEME = 'p2p-file://'`, `P2P_FILE_READY_EVENT = 'nnc:p2p-file-ready'`.
   - Extend `Window` global declaration cleanly in one place:
     - `__nncResolveP2PFileUrl?: (url: string) => string | null | undefined;` (resolves both `p2p-file://` and `p2p-audio://` canonical URLs to local `blob:` URLs, returning `null` if chunks are still in-flight so UI can show `"Đang đồng bộ P2P..."` until ready!). Keep `__nncResolveP2PAudioUrl` working identically as before!
   - Add `registerAndBroadcastSharedFile(file: File | Blob, explicitName?: string)` on `P2PFileShareController`:
     - Validates via `validateTeamFileMeta({ fileName: rawName, sizeBytes: file.size, mimeType: file.type })`.
     - Stores bytes under `canonicalUrl = 'p2p-file://' + fileId + '/' + safeSlug`, transmits 64KB chunks (`transmitStoredFile`) to all connected peers, and replays automatically on `file:request-all` for late joiners!
     - Whenever a file finishes storing (locally or in `handleProtocolMessage` `file:complete`), dispatch `window.dispatchEvent(new CustomEvent(P2P_FILE_READY_EVENT, { detail: { canonicalUrl: stored.canonicalUrl, blobUrl: stored.blobUrl, fileName: stored.fileName, mimeType: stored.mimeType, sizeBytes: stored.bytes.byteLength } }))` (guarded when `typeof window !== 'undefined'`).
   - In `ensureGlobalP2PFetchInterceptor()`:
     - Intercept `POST /api/rooms/:roomId/share-file` (alongside `/upload`), extract `FormData.get('file')`, call `controller.registerAndBroadcastSharedFile(...)`, and return `201` JSON `{ ok: true, url: result.file.canonicalUrl, fileName: result.validated.sanitizedFileName, mimeType: result.file.mimeType, sizeBytes: result.file.bytes.byteLength, fileKind: result.validated.fileKind }`!
2. **`src/client/transport/p2pSocketAdapter.ts`**:
   - Add `sharedFiles: SharedFileAttachment[]` to `CoordinatorState` in `P2PRoomCoordinator` (preserving `seedSnapshot?.sharedFiles` on host failover, and deep-cloning `message.attachment` in `messages`!).
   - Implement `shareFile(socketId, payload)` on `P2PRoomCoordinator` and wire `case 'file:share':` in `executeCoordinatorAction` (`broadcastFromHost('chat:message', res.message)` + `broadcastFromHost('file:shared', { file: res.file, sharedFiles: res.sharedFiles, message: res.message })`).
3. **`src/client/context/RoomContext.tsx`**:
   - Subscribe to `sock.on('file:shared', handleFileShared)` -> updates `room.sharedFiles` (and deduplicates `room.messages` by `message.id`). Also preserve `attachment` in `handleChatMessage`.
   - Expose optional helper `shareTeamFile?: (file: File, comment?: string) => Promise<FileShareSendAck>;`:
     - Uploads `FormData` (`file`) to `POST /api/rooms/${encodeURIComponent(activeRoomId)}/share-file` (passing header `'x-nnc-socket-id': socket.id ?? ''` so multi-instance P2P tests route to the exact sender controller!), then emits `'file:share'` with `{ url, fileName, mimeType, sizeBytes, fileKind, comment }` and resolves the ack!

---

## Files Allowed vs Forbidden
- **Allowed**:
  - `src/shared/types.ts`
  - `src/shared/teamFileValidation.ts` (new)
  - `src/server/roomStore.ts`
  - `src/server/index.ts`
  - `src/client/transport/p2pFileShare.ts`
  - `src/client/transport/p2pSocketAdapter.ts`
  - `src/client/context/RoomContext.tsx`
  - `tests/server/teamFileShare.test.ts` (new)
  - `tests/client/transport/p2pTeamFileShare.test.ts` (new)
- **Forbidden**:
  - Do NOT touch `src/client/features/*`, `src/client/App.tsx`, `src/client/i18n/*`, `public/sw.js`, `package.json`, or `e2e/*` (T-38 runs in parallel on UI files!).

## Acceptance Criteria & Verification Commands
1. **Security Validation & Express + Socket.IO Team File Share (`teamFileShare.test.ts`)**:
   - `validateTeamFileMeta` accepts office/PDF/image/text/archive/media files up to `25MB` (preserving Vietnamese UTF-8 names safely), rejects `>25MB` (`413`), empty files (`400`),executable/script extensions (`.exe`, `.bat`, `.js`, `.html`, `.ps1` -> `400`), and blocks external/`javascript:` URLs in `'file:share'`.
   - `POST /api/rooms/:roomId/share-file` + `'file:share'` broadcasts `chat:message` (with `attachment`) and `file:shared` (`sharedFiles` persisted in `RoomSnapshot` for late joiners), and serves `/uploads/*` with `X-Content-Type-Options: nosniff` + sandbox CSP.
   - Verify: `npx vitest run tests/server/teamFileShare.test.ts` exits `0`.
2. **Vercel Serverless WebRTC P2P 64KB Chunked Team File Share (`p2pTeamFileShare.test.ts`)**:
   - Uploading multi-chunk `.pdf`, `.png`, and `.xlsx`/`.txt` files (> 64KB, e.g. 180KB) via `/api/rooms/:roomId/share-file` in P2P mode transfers exact byte-identical files over 64KB `RTCDataChannel` chunks (`p2p-file://`), fires `'nnc:p2p-file-ready'`, resolves isolated `blob:` URLs on peers, replays cached shared files to late-joining P2P peers (`file:request-all`), and preserves `sharedFiles` + `ChatMessage.attachment` across P2P host failover.
   - Verify: `npx vitest run tests/client/transport/p2pTeamFileShare.test.ts tests/client/transport/p2pSocketAdapter.test.ts` exits `0`.
3. **Full Typecheck & Existing Test Suite Regression Gate**:
   - `npm run typecheck && npm test` exits `0` with zero regressions (including existing audio upload tests), UTF-8 Vietnamese diacritics intact, and no `dist/` or `test-results/` left in worktree.
