# T-42: Whiteboard Split-View Collaboration Layout (Collapsible Right Chat/File/Reactions Sidebar, Quick Voice Mic Controls, Unread Badge/Toast & Compact 2-Row Toolbar)

## Goal
Implement **Phương án 1** approved by the Owner to make **Bảng trắng tương tác (`WhiteboardModal`)** a true all-in-one meeting workspace where teammates can draw, chat, send/pin files, react with emojis, and control their Voice Chat microphone simultaneously without closing the board — while compacting the top chrome from 3 tall rows down to **2 sleek rows** inside a strict `100dvh` viewport container so the bottom sticky/page bar is never clipped!

## Non-Goals (Handled in T-43)
- Playwright multi-browser E2E updates, semver bump (`1.10.0`), Service Worker `CACHE_NAME` bump (`nnc-shell-v15`), and `README.md` updates belong to **T-43**. Do NOT modify `package.json`, `public/sw.js`, or `e2e/*` in T-42.

## Constraints
- **Zero Duplicate `data-testid` Collisions**:
  - `CommsPanel` remains mounted in the background while `WhiteboardModal` is portaled to `document.body`.
  - Therefore, the `ChatBox` rendered inside `WhiteboardModal`'s sidebar MUST use a distinct `testIdPrefix="whiteboard-"` (producing `whiteboard-chat-message-list`, `whiteboard-chat-input`, `whiteboard-chat-send-btn`, `whiteboard-chat-attach-file-btn`, `whiteboard-chat-file-input`, `whiteboard-chat-file-error`, `whiteboard-reaction-btn-<emoji>`) while `CommsPanel`'s primary `ChatBox` keeps its default unprefixed `chat-*` / `reaction-btn-*` test IDs!
- **Preserve ALL Existing `whiteboard-*` Test IDs as Direct 1-Click Controls**:
  - Existing unit & E2E tests (`tests/client/whiteboard/whiteboardStudio.test.tsx` and `e2e/collaborative-whiteboard.spec.ts`) click `whiteboard-share-room-btn`, `whiteboard-close-btn`, `whiteboard-send-file-btn`, `whiteboard-open-vault-btn`, `whiteboard-copy-link-btn`, `whiteboard-lock-toggle`, `whiteboard-pen-only-toggle`, `whiteboard-bg-toggle`, `whiteboard-export-png-btn`, `whiteboard-push-to-minutes-btn`, `whiteboard-clear-btn`, `whiteboard-tool-*`, `whiteboard-undo-btn`, `whiteboard-color-*`, `whiteboard-width-*`, `whiteboard-add-sticky-*`, `whiteboard-zoom-reset`, `whiteboard-page-tab-*`, and `whiteboard-add-page-btn` **directly** without opening a hidden dropdown menu. Keep ALL of those buttons rendered directly in the DOM across the 2 compact top rows and 1 compact bottom row!
- **Zero Duplicate `useVoiceChat()` WebRTC Sessions**:
  - Do NOT call `useVoiceChat()` inside `WhiteboardModal`! Instead, pass a live `comms` bridge prop from `CommsPanel` into `<WhiteboardRoom comms={...} />` -> `<WhiteboardModal comms={...} />` (with graceful optional fallback when `WhiteboardModal` is rendered standalone in unit tests without `comms`).
- **UTF-8 Vietnamese Diacritics & Clean Worktree**:
  - Preserve exact UTF-8 Vietnamese diacritics (`.agentgrid/LESSONS.md` §6) and remove any temporary `dist/` or `test-results/` before `agrid ticket submit T-42` (`.agentgrid/LESSONS.md` §1).

---

## Detailed Technical Specification

### 1. Extend `ChatBox` for Safe Reuse Inside Whiteboard (`src/client/features/comms/ChatBox.tsx`)
- Add optional props to `ChatBoxProps`:
  - `testIdPrefix?: string;` (defaults to `''`; when `'whiteboard-'`, prefixes `chat-message-list`, `chat-input`, `chat-send-btn`, `chat-attach-file-btn`, `chat-file-input`, `chat-file-error`, and `reaction-btn-${emoji}` -> e.g. `whiteboard-chat-input`, `whiteboard-reaction-btn-❤️`). Note: pass `'whiteboard-chat'` as the `useFileSender` surface name when `testIdPrefix === 'whiteboard-'` so `useFileSender` generates `whiteboard-chat-file-input` and `whiteboard-chat-file-error` without colliding with `chat-file-input` or `whiteboard-file-input`!
  - `onPinToWhiteboard?: (file: SharedFileAttachment) => void;` — pass through to `<SharedFileCard onPinToWhiteboard={onPinToWhiteboard} />` so teammates can click **`📌 Ghim thẻ vào Bảng trắng`** right from any file attachment in Chat!
  - `compact?: boolean;` — slightly tighter padding (`min-h-[140px]` on message list instead of `min-h-[220px]`) so it fits comfortably on all laptop/mobile heights inside the Whiteboard sidebar.

### 2. Pass Live `WhiteboardCommsBridge` from `CommsPanel` (`src/client/features/comms/CommsPanel.tsx`)
Define and export `WhiteboardCommsBridge` in `src/client/features/whiteboard/`:
```ts
export interface WhiteboardCommsBridge {
  messages: ChatMessage[];
  floatingReactions?: FloatingReactionBubble[];
  onSendMessage: (text: string) => void;
  onSendReaction: (emoji: string) => void;
  shareTeamFile?: (file: File, comment?: string) => Promise<FileShareSendAck>;
  voice?: {
    inVoice: boolean;
    isJoining: boolean;
    isMuted: boolean;
    isDeafened: boolean;
    connectedCount: number;
    speakingSocketIds: ReadonlySet<string>;
    onJoinVoice: () => void;
    onLeaveVoice: () => void;
    onToggleMute: () => void;
    onToggleDeafen: () => void;
  };
}
```
- In `CommsPanel.tsx`, pass `comms={{ messages: mergedMessages, floatingReactions, onSendMessage: handleSendMessage, onSendReaction: handleSendReaction, shareTeamFile, voice: { inVoice: voice.inVoice, isJoining: voice.isJoining, isMuted: voice.isMuted, isDeafened: voice.isDeafened, connectedCount: voice.connectedCount, speakingSocketIds: voice.speakingSocketIds, onJoinVoice: () => void voice.joinVoice(), onLeaveVoice: voice.leaveVoice, onToggleMute: voice.toggleMute, onToggleDeafen: voice.toggleDeafen } }}` to `<WhiteboardRoom key={room?.roomId} comms={...} />`!
- Also pass `onPinToWhiteboard` into `CommsPanel`'s own `<ChatBox />` (upserting a reference `'idea'` sticky card onto `room.whiteboard?.activePageId` just like `TeamFilesVaultModal` does!).
- **Standalone Fallback inside `WhiteboardModal`**: If `comms` prop is omitted (e.g. standalone unit tests rendering `<WhiteboardModal open onClose={...} />` directly with `RoomContext`), derive `messages` from `room?.messages ?? []`, emit `'chat:send'` / `'chat:react'` directly via `r.socket`, and use `r.shareTeamFile` so the Chat sidebar STILL works out-of-the-box even in standalone tests!

### 3. Compact 2-Row Top Bar & Viewport-Safe `100dvh` Shell (`WhiteboardModal.tsx` & `studio.css`)
1. **Strict Viewport Fit (`studio.css`)**:
   - On `.wb`: explicitly set `position: fixed; inset: 0; height: 100vh; height: 100dvh; max-height: 100dvh; box-sizing: border-box; overflow: hidden; display: flex; flex-direction: column;` so the bottom bar (`wb-bottom`) is **100% visible inside the viewport and NEVER clipped** at `1280x800`, `1366x768`, `1920x1080`, or `375x812`!
   - On Desktop (`@media (min-width: 1024px)`): make `.wb-top button`, `.wb-row button` compact (`min-height: 34px; min-width: 34px; padding: 4px 9px; font-size: 12px; border-radius: 8px;`), keeping `min-height: 44px; min-width: 44px` on touch screens (`< 1024px`) for effortless finger/stylus tapping!
2. **Merge 3 Top Rows into 2 Clean Rows**:
   - **Row 1 (`wb-top` — Header, Share/Permission & Quick Voice/Chat Controls)**:
     - Left: single-line brand + status inline (`<b>🎨 Bảng trắng</b>` + compact `#<roomId> · <N> trực tuyến` + subtle status dots).
     - Collaboration controls: `whiteboard-share-room-btn` (`📢 Chia sẻ cho cả phòng` / `🟢 Đang chia sẻ · Dừng`), `whiteboard-lock-toggle` (`🤝 Cho phép cùng vẽ & trao đổi` / `🔒 Chỉ người chia sẻ vẽ`), `whiteboard-copy-link-btn` (`🔗 Link mời Bảng trắng`).
     - **Quick Voice Controls** (when `comms?.voice` is provided):
       - When `!voice.inVoice`: button `data-testid="whiteboard-voice-join-btn"` (`🎙 Vào Voice`, disabled while `isJoining`).
       - When `voice.inVoice`:
         - Mute toggle `data-testid="whiteboard-voice-mute-btn"` (`aria-pressed={!voice.isMuted}`, emerald when mic active / pulsing when local user is speaking, amber `🔇 Tắt mic` when muted).
         - Deafen toggle `data-testid="whiteboard-voice-deafen-btn"` (`aria-pressed={voice.isDeafened}`, `🎧 Loa`).
         - Leave voice button `data-testid="whiteboard-voice-leave-btn"` (`Rời Voice`).
     - **Chat Sidebar Toggle (`data-testid="whiteboard-chat-toggle-btn"`, `aria-expanded={chatOpen}`)**:
       - Label: `💬 Chat` (or `💬 Ẩn Chat` when `chatOpen` on desktop) + unread badge `<span data-testid="whiteboard-chat-unread-badge">{unread > 99 ? '99+' : unread}</span>` whenever `!chatOpen && unread > 0`!
     - Close/Minimize button: `whiteboard-close-btn` (`✕ Thu nhỏ` / `✕ Đóng`).
   - **Row 2 (`wb-row` — Drawing Tools, Colors, Stroke Widths & Board Utilities)**:
     - Drawing tools (`whiteboard-tool-<k>`), `whiteboard-undo-btn` (`↩ Hoàn tác`), 8 color swatches (`whiteboard-color-<i>`), 4 width dots (`whiteboard-width-<n>`), subtle visual divider, then compact utility buttons: `whiteboard-pen-only-toggle` (`✍️ Chỉ bút cảm ứng`), `whiteboard-bg-toggle` (`Lưới sáng`/`Lưới tối`), `whiteboard-send-file-btn` (`📎 Gửi file`), `<VaultButton board />` (`📁 Kho file`), `whiteboard-export-png-btn` (`📷 Lưu ảnh PNG`), `whiteboard-push-to-minutes-btn` (`📋 Đẩy sang Biên bản`), and `whiteboard-clear-btn` (`Xoá trang` / `Xác nhận xoá?`).

### 4. Split-View Workspace Body (`wb-body` = `wb-main` + `wb-chat-sidebar`)
Create `.wb-body` (`flex: 1; min-height: 0; display: flex; position: relative; overflow: hidden;`):
1. **Left Pane (`.wb-main`, `flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; position: relative;`)**:
   - Optional `whiteboard-locked-banner` (when `!editable`).
   - `.wb-stage` (`flex: 1; min-height: 0` with `<Board />`, `<Card />` items, `<Composer />`, toast, AND a clickable quick-preview pill `data-testid="whiteboard-chat-preview-toast"` at bottom-right when `!chatOpen` and a new peer message arrives — clicking it opens `chatOpen = true`!).
   - Bottom Page & Quick Sticky Bar (`wb-row wb-bottom`, `border-top: 1px solid #354056; border-bottom: 0`): `whiteboard-add-sticky-idea`, `whiteboard-add-sticky-question`, `whiteboard-add-sticky-opinion`, zoom `- / 100% / +`, `whiteboard-page-tab-<i>`, `whiteboard-add-page-btn`, delete page.
2. **Right Docked Sidebar / Mobile Slide-Over Drawer (`aside`, `data-testid="whiteboard-chat-sidebar"`)**:
   - **Responsive default state**:
     - Initialize `chatOpen` to `typeof window !== 'undefined' ? window.innerWidth >= 1024 : true` so **Desktop (`>= 1024px`) defaults to OPEN** (true Split-View `~76% Canvas / ~336px Chat+Voice`), while **Mobile/Tablet (`< 1024px`) defaults to CLOSED** (preserving 100% drawing area for finger/stylus until user taps `💬 Chat`)!
   - When `chatOpen === true`:
     - On **Desktop (`>= 1024px`)**: docked right flex column (`width: 336px; flex: none; border-left: 1px solid #354056; background: #0f172a; display: flex; flex-direction: column; min-height: 0;`). Resizing `wb-main` automatically lets `Board.tsx` fill the remaining ~76% width cleanly!
     - On **Mobile/Tablet (`< 1024px`)**: slide-over overlay drawer (`position: absolute; top: 0; right: 0; bottom: 0; width: min(340px, 92vw); z-index: 30; box-shadow: -8px 0 28px rgba(0,0,0,0.55);`) with a semi-transparent backdrop (`data-testid="whiteboard-chat-backdrop"`, clicking backdrop closes `chatOpen`) so the canvas underneath doesn't reflow!
   - **Sidebar Contents**:
     - **Sidebar Header**: Title `💬 Trò chuyện & Tương tác` + active online/voice participant chips (highlighting speaking members in emerald!) + collapse button `data-testid="whiteboard-chat-collapse-btn"` (`✕` / `Thu gọn`).
     - **Floating Emoji Reactions Overlay**: render `<ReactionOverlay reactions={comms.floatingReactions ?? []} />` inside the sidebar so live reactions (`❤️`, `🔥`, `👏`) float visibly right inside the Whiteboard!
     - **Interactive `<ChatBox testIdPrefix="whiteboard-" compact ... onPinToWhiteboard={pinFileToCurrentPage} />`**:
       - `pinFileToCurrentPage(file)` upserts an `'idea'` sticky card onto `pageId` (`text: '📎 ' + file.fileName + ' (' + formatFileSizeHuman(file.sizeBytes) + ')'`, `editable` check) and notifies toast `"Đã ghim thẻ tệp lên Bảng trắng!"`!
   - **Unread Counter & Escape Handling**:
     - Seed seen message IDs from `messages` when `Studio` mounts; whenever `chatOpen === false` and a new `msg.kind === 'user'` from another user (`msg.senderId !== userId && (!r.socket?.id || msg.senderId !== r.socket.id)`) arrives, increment `unread` by 1 and set `previewToast = `${msg.senderName}: ${msg.text}`` (auto-clearing toast after `4500ms`). Setting `chatOpen = true` marks all current messages seen, resets `unread = 0`, and clears `previewToast`.
     - Pressing `Escape`: if `editor` is open, close `editor`; else if `chatOpen` on `< 1024px` mobile drawer, close `chatOpen`; else call `onClose()`.

### 5. Bilingual Translations (`src/client/i18n/en.ts`)
- Add English translations for all new Vietnamese UI labels (`Trò chuyện & Tương tác`, `Ẩn Chat`, `Vào Voice`, `Rời Voice`, `Đã ghim thẻ tệp lên Bảng trắng!`, `Thu gọn`, etc.).

---

## Files Allowed vs Forbidden
- **Allowed**:
  - `src/client/features/comms/ChatBox.tsx`
  - `src/client/features/comms/CommsPanel.tsx`
  - `src/client/features/whiteboard/*`
  - `src/client/i18n/en.ts`
  - `tests/client/whiteboard/whiteboardSplitChatVoice.test.tsx` (new)
  - `tests/client/whiteboard/whiteboardStudio.test.tsx` (only if needed for new layout wrapper, without weakening any existing assertion!)
- **Forbidden**:
  - Do NOT touch `package.json`, `public/sw.js`, `e2e/*`, `src/server/*`, or `src/shared/*`.

## Acceptance Criteria & Verification Commands
1. **Desktop Split-View Chat + File Pinning + Quick Voice Controls + Zero `data-testid` Collision**:
   - At desktop width (`>= 1024px`), opening Whiteboard renders `whiteboard-chat-sidebar` open alongside `whiteboard-canvas` with zero duplicate `data-testid` collisions against background `CommsPanel` (`screen.getByTestId('chat-input')` and `screen.getByTestId('whiteboard-chat-input')` both resolve uniquely!).
   - Sending messages, firing quick reactions, uploading/dropping files via `whiteboard-chat-file-input`, pinning a shared file card directly onto the active Whiteboard page (`shared-file-pin-whiteboard-btn`), and toggling Voice Chat join/mute/deafen/leave via `whiteboard-voice-*` buttons all work accurately without unmounting audio/WebRTC.
   - Verify: `npx vitest run tests/client/whiteboard/whiteboardSplitChatVoice.test.tsx tests/client/whiteboard/whiteboardStudio.test.tsx` exits `0`.
2. **Collapsible Chat Unread Badge / Preview Toast, Mobile Drawer & 2-Row Compact Toolbar**:
   - Collapsing `whiteboard-chat-sidebar` (`whiteboard-chat-toggle-btn`) hides the sidebar, increments `whiteboard-chat-unread-badge` (`1`, `2`, ...) and shows `whiteboard-chat-preview-toast` when peer `user` messages arrive (ignoring self & `system` messages), and resets badge to `0` on re-open; on narrow mobile width (`< 1024px`), `whiteboard-chat-sidebar` defaults to closed so canvas gets full width and opens as a slide-over drawer with backdrop close; top bar uses 2 rows (`1` `.wb-top` + `1` top `.wb-row`) + `1` bottom `.wb-row`.
   - Verify: `npx vitest run tests/client/whiteboard/whiteboardSplitChatVoice.test.tsx tests/client/file-share/teamFileShareUi.test.tsx` exits `0`.
3. **Bilingual `en.ts`, Full Typecheck, Test Suite & Production Build Gate**:
   - All new `t(...)` keys exist in `src/client/i18n/en.ts`, `npm run typecheck && npm test && npm run build` exits `0` across all test files, UTF-8 Vietnamese diacritics are intact, and temporary `dist/` & `test-results/` are cleaned up before `agrid ticket submit T-42`.
