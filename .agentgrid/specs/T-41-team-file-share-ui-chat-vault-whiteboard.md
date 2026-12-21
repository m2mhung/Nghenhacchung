# T-41: Team File Sharing UI (`📎 Gửi file cho team` + Drag & Drop + Paste in Chat & Whiteboard, Inline Image Preview, 1-Click Download & `📁 Kho file team` Drawer)

## Goal
Build the complete, intuitive **Team File Sharing UI ("📎 Gửi file cho cả team" & "📁 Kho file team")** on top of T-40's dual-transport file engine and T-38's Collaborative Whiteboard so teammates in a meeting room can send documents (`.pdf`, `.docx`, `.xlsx`, `.pptx`, `.txt`, `.md`, `.zip`), screenshots/images (`.png`, `.jpg`, `.webp`), and media to the entire team via **button picker, drag-and-drop, or clipboard paste (`Ctrl+V`)** — both inside **Chat (`CommsPanel` / `ChatBox`)** and directly inside the **Collaborative Whiteboard (`WhiteboardModal`)**!

## Dependencies
- Requires **T-38** (Whiteboard UI) and **T-40** (Team File Sharing Engine & Dual-Transport Sync) merged into `main`.

## Non-Goals (Handled in T-39)
- Playwright multi-browser E2E (`e2e/collaborative-whiteboard.spec.ts`), semver `v1.9.0`, Service Worker `nnc-shell-v14`, and `README.md` belong to **T-39**. Do NOT bump `package.json` version or `public/sw.js` `CACHE_NAME` in T-41.

## Constraints
- **Zero Audio / WebRTC Unmount**: Opening `📁 Kho file team` or sending/downloading files must NEVER unmount `PlayerWorkspace`, `CommsPanel`, or interrupt active music / Voice Chat.
- **Seamless P2P Reactive Resolution**: When a file URL starts with `p2p-file://` or `p2p-audio://`, resolve via `window.__nncResolveP2PFileUrl?.(url)` and listen to `window.addEventListener('nnc:p2p-file-ready', ...)` so if a large multi-chunk P2P file arrives a moment after the metadata chat message, the file card automatically switches from `"⏳ Đang nhận tệp P2P..."` to `"⬇ Tải về"` + inline image preview!
- **WCAG AA Contrast & Responsive `375px`–`1920px` Layout**: Touch targets `>= 40px`/`44px`, clean truncation for long filenames, zero horizontal overflow on 375px phones.
- **UTF-8 Vietnamese Diacritics & Clean Worktree**: Follow `.agentgrid/LESSONS.md` §1 and §6.

---

## Detailed Technical Specification

### 1. Feature Module (`src/client/features/file-share/`)
Create `src/client/features/file-share/`:
- `useResolvedSharedFileUrl.ts`:
  - Hook taking `canonicalUrl: string` -> returns `{ resolvedUrl: string | null; isSyncingP2P: boolean }`.
  - For normal HTTP `/uploads/...` URLs: immediately `{ resolvedUrl: canonicalUrl, isSyncingP2P: false }`.
  - For `p2p-file://...` (or `p2p-audio://...`): queries `window.__nncResolveP2PFileUrl?.(canonicalUrl)` (or `__nncResolveP2PAudioUrl` fallback) and subscribes to `window` `'nnc:p2p-file-ready'` event to update reactively as soon as all 64KB chunks assemble!
- `SharedFileCard.tsx` (`data-testid="shared-file-card"`):
  - Displays:
    - Category badge/icon (`🖼 Ảnh`, `📄 Tài liệu`, `📊 Bảng tính`, `📽 Slide`, `🗜 Nén`, `🎵 Âm thanh`, `🎬 Video`, `📝 Ghi chú`).
    - Safe filename (`data-testid="shared-file-name"`), formatted size (`formatFileSizeHuman(file.sizeBytes)`), sender & timestamp.
    - **Inline Image Preview**: When `isInlinePreviewableImage(file)` and `resolvedUrl` is ready, renders a crisp bounded thumbnail `<img src={resolvedUrl} alt={file.fileName} data-testid="shared-file-image-preview" />` (clicking opens full preview / download).
    - **1-Click Download Action (`data-testid="shared-file-download-btn"`)**:
      - `<a href={resolvedUrl} download={file.fileName}>⬇ Tải về</a>` when `resolvedUrl` is ready, or a subtle `"⏳ Đang đồng bộ P2P..."` pill while chunks are arriving.
    - Optional **"📌 Ghim thẻ vào Bảng trắng"** quick action (`onPinToWhiteboard?: (file: SharedFileAttachment) => void`, `data-testid="shared-file-pin-whiteboard-btn"`) that creates an Idea/Reference sticky card on the room's Whiteboard (`"📎 Tệp đính kèm: <fileName> (<size>)"`) so the team can discuss and draw arrows around the shared document on the Whiteboard!
- `TeamFilesVaultModal.tsx` (`data-testid="team-files-vault-modal"`):
  - Portaled `role="dialog" aria-modal="true"` drawer/modal listing all files shared in the room (`room.sharedFiles ?? []`, newest first), with filter chips (`Tất cả`, `Ảnh`, `Tài liệu`), a **`📎 Gửi file mới cho team`** upload button (`data-testid="vault-upload-file-btn"` + hidden `<input type="file" data-testid="vault-file-input" />`),upload progress/error feedback, and `SharedFileCard` items.

### 2. Chat Integration (`src/client/features/comms/ChatBox.tsx` & `CommsPanel.tsx`)
1. **`ChatBox.tsx`**:
   - Add **`📎` Attach/Send File button** (`data-testid="chat-attach-file-btn"`, `aria-label="Gửi tệp cho cả phòng"`) + hidden `<input type="file" data-testid="chat-file-input" />` right beside `chat-input`!
   - Support **Drag-and-Drop** onto the chat box (`onDragOver`, `onDragLeave`, `onDrop` with visual drop-zone highlight `"Thả tệp vào đây để gửi cho cả phòng"`) AND **Clipboard Paste (`onPaste`)** on `chat-input` when `e.clipboardData.files.length > 0` (e.g., pasting a screenshot!).
   - Allow either immediate 1-step send OR pending attachment chip above `chat-input` (`data-testid="chat-pending-file-chip"`) where selecting a file immediately uploads/sends (or lets user optionally include current `draft` text as `comment` if `draft.trim()` is non-empty, sending right away on file pick so 1 file selection = instant send without requiring an extra click, while also showing clear `"Đang gửi tệp..."` spinner and inline error alert `data-testid="chat-file-error"` if file is `>25MB` or blocked extension!).
   - Render `msg.attachment` inside message bubbles using `<SharedFileCard />`!
2. **`CommsPanel.tsx`**:
   - In the `CommsPanel` header / collaboration row (alongside `🎨 Bảng trắng`), add **`📁 Kho file`** button (`data-testid="open-team-files-btn"`) showing count badge when `(room?.sharedFiles?.length ?? 0) > 0` (e.g. `📁 Kho file · 3`), opening `<TeamFilesVaultModal />`.
   - Wire `shareTeamFile` from `useRoom()` (with fallback for standalone test harnesses).

### 3. Whiteboard Integration (`src/client/features/whiteboard/WhiteboardModal.tsx`)
- Inside the Whiteboard Studio top bar / toolbar, add:
  - **`📎 Gửi file`** button (`data-testid="whiteboard-send-file-btn"` + `<input type="file" data-testid="whiteboard-file-input" />`) so presenters/collaborators currently viewing the full-screen Whiteboard can send a file to the whole team without leaving the Whiteboard, AND optionally **`📁 Kho file (<N>)`** button (`data-testid="whiteboard-open-vault-btn"`) to view/download teammates' shared files right over the meeting!

### 4. Bilingual Translations (`src/client/i18n/en.ts`)
- Add English translations for all new Vietnamese strings (`Gửi tệp cho cả phòng`, `Kho file`, `Kho tệp của phòng`, `Tải về`, `Đang gửi tệp...`, `Đang đồng bộ P2P...`, `Ghim thẻ vào Bảng trắng`, etc.).

---

## Files Allowed vs Forbidden
- **Allowed**:
  - `src/client/features/file-share/*` (new)
  - `src/client/features/comms/ChatBox.tsx`
  - `src/client/features/comms/CommsPanel.tsx`
  - `src/client/features/whiteboard/*`
  - `src/client/i18n/en.ts`
  - `tests/client/file-share/teamFileShareUi.test.tsx` (new)
- **Forbidden**:
  - Do NOT modify `package.json`, `public/sw.js`, or `e2e/*` (reserved for T-39).

## Acceptance Criteria & Verification Commands
1. **Chat File Send (Picker, Drag & Drop, Paste), Rich Attachment Cards & Error Handling**:
   - Selecting a file via `chat-file-input`, dropping a file onto `ChatBox`, or pasting an image file calls `shareTeamFile`, renders `<SharedFileCard />` in `chat-message-list` with filename, human size, `shared-file-download-btn` (`download` attribute), and inline `shared-file-image-preview` for images; oversized (`>25MB`) or blocked (`.exe`) files display `chat-file-error` cleanly without crashing.
   - Verify: `npx vitest run tests/client/file-share/teamFileShareUi.test.tsx` exits `0`.
2. **P2P Reactive File Resolution, `📁 Kho file` Vault Modal & Whiteboard Quick File Share**:
   - `p2p-file://` attachments transition reactively from `"Đang đồng bộ P2P..."` to downloadable `blob:` URL + image preview upon `'nnc:p2p-file-ready'`; `open-team-files-btn` opens `team-files-vault-modal` listing all room `sharedFiles` with category filtering, upload, and 1-click pin-to-Whiteboard; `whiteboard-send-file-btn` sends team files directly from the open Whiteboard without unmounting audio/WebRTC.
   - Verify: `npx vitest run tests/client/file-share/teamFileShareUi.test.tsx tests/client/whiteboard/whiteboardStudio.test.tsx` exits `0`.
3. **Full Typecheck, Build & Regression Gate**:
   - `npm run typecheck && npm test && npm run build` exits `0` across the entire test suite with UTF-8 Vietnamese diacritics intact and temporary `dist/` & `test-results/` removed before `agrid ticket submit T-41`.
