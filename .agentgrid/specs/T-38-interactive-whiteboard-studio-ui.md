# T-38: Interactive Multi-Input Whiteboard Studio UI (Mouse, Touch & Stylus Pressure/Palm-Guard, Shapes, Idea/Q&A Sticky Cards, Live Laser Cursors, PNG Export & Bilingual i18n)

## Goal
Build the complete, responsive, studio-grade **Interactive Collaborative Whiteboard UI ("🎨 Bảng trắng tương tác & Họp nhóm")** on top of T-37's engine and dual-transport sync so room participants can brainstorm, draw diagrams with **mouse, touch, or stylus/pen (Apple Pencil / S-Pen / Surface Pen)**, post & vote on **Ideas (`💡 Ý tưởng`), Questions (`❓ Thắc mắc`), and Opinions (`💬 Ý kiến`)**, answer questions inline, point with a live **Laser Pointer (`🔴`)**, and export the board as PNG or push cards into Meeting Minutes — all while music playback and WebRTC Voice Chat continue 100% uninterrupted!

## Non-Goals (Handled in T-39)
- Playwright multi-browser E2E (`e2e/collaborative-whiteboard.spec.ts`), Milestone M9 semver bump (`1.9.0`), Service Worker `CACHE_NAME` bump (`nnc-shell-v14`), and `README.md` updates belong to **T-39**. Do NOT bump `package.json` version or `public/sw.js` `CACHE_NAME` in T-38.

## Constraints
- **Zero Audio / WebRTC Unmount & Safe YouTube Singleton Hiding**:
  - The Whiteboard Studio MUST render as a portaled full-viewport modal (`createPortal(..., document.body)`) with `role="dialog"` and `aria-modal="true"` (`data-testid="whiteboard-modal"`).
  - Because `YouTubeAdapter.ts` automatically hides `#nnc-yt-singleton-host` whenever a visible `[role="dialog"][aria-modal="true"]` is mounted, using `role="dialog" aria-modal="true"` ensures `#nnc-yt-singleton-host` never bleeds over the whiteboard while `PlayerWorkspace` and `CommsPanel` remain mounted in the background with zero audio/WebRTC interruption!
- **Preserve All Existing Header & Mobile Tab Invariants**:
  - Do NOT insert `<p>` tags inside `header.sticky` (tested by `mobileHeaderYoutubeAndContrast.test.tsx`).
  - Keep `mobile-tab-player` and `mobile-tab-comms` intact. Mount the room header launch button (`data-testid="open-whiteboard-header-btn"`) cleanly inside `#room-header-controls` (alongside Sleep Timer / Wake Lock) AND mount a prominent collaboration launch button (`data-testid="open-whiteboard-comms-btn"`) inside `CommsPanel` (in the meeting/collaboration area) so users on both Desktop and Mobile can open the Whiteboard in 1 tap!
- **WCAG AA Contrast (`>= 4.5:1`) & Responsive Touch Targets (`>= 40px` / `44px`)**:
  - All toolbar buttons, sticky card controls, and modal actions must work cleanly from `375px` mobile screens to `1920px` desktop monitors without horizontal overflow.
- **UTF-8 Vietnamese Diacritics & Clean Worktree**:
  - Preserve UTF-8 Vietnamese diacritics (`.agentgrid/LESSONS.md` §6) and delete temporary `dist/` and `test-results/` before `agrid ticket submit T-38` (`.agentgrid/LESSONS.md` §1).

---

## Detailed Technical Specification

### 1. Feature Module Structure (`src/client/features/whiteboard/`)
Create `src/client/features/whiteboard/`:
- `index.ts`: public exports (`WhiteboardModal`, `WhiteboardLaunchButton`, `OPEN_WHITEBOARD_MODAL_EVENT`, rendering/geometry helpers).
- `whiteboardCanvasRenderer.ts`: pure 2D Canvas rendering + hit-testing + PNG export helper:
  - Renders board background (`'dark-grid'`, `'light-grid'`, `'plain-dark'`, `'plain-light'`) with crisp HiDPI `devicePixelRatio` scaling and pan/zoom viewport transform (`offsetX`, `offsetY`, `zoom` clamped `0.25..3.0`).
  - Smooth freehand & stylus stroke rendering:
    - Uses quadratic Bezier midpoint curve smoothing (`quadraticCurveTo`) for buttery-smooth ink.
    - **Stylus Pressure Support**: When points carry variable stylus pressure (`p` from `PointerEvent` where `pointerType === 'pen'`), renders tapered/pressure-modulated segment widths (`width * (0.45 + 0.9 * p)`), while mouse/touch uniform strokes render as a single fast smooth path (`lineCap = 'round'`, `lineJoin = 'round'`).
    - `'highlighter'` mode renders with semi-transparent alpha (`globalAlpha = 0.36`) and wide chisel/round nib.
  - Geometric shapes (`'line'`, `'arrow'` with clean arrowhead head vectors, `'rect'`, `'ellipse'`) + `'text'` labels (multi-line support).
  - Hit-testing helper `hitTestCanvasElement(elements, boardX, boardY, tolerancePx)` so the **Eraser (`🧽 Tẩy`)** tool cleanly erases strokes, shapes, or text elements touched/dragged over by mouse, finger, or stylus eraser!
  - `exportWhiteboardPageToPngDataUrl(page, background, options?)`: renders an offscreen `<canvas>` bounding all elements (including drawn representations of sticky cards + title/author/votes so exported PNG captures BOTH drawings AND sticky cards!) with comfortable padding and triggers a clean `.png` download (`bang-trang-<roomId>-trang-<n>.png`).

### 2. Unified Mouse, Touch & Stylus (`PointerEvent`) Input + Palm Guard (`WhiteboardModal.tsx`)
1. **Canvas Pointer Engine**:
   - Attach W3C Pointer Events (`onPointerDown`, `onPointerMove`, `onPointerUp`, `onPointerCancel`) to `<canvas data-testid="whiteboard-canvas" style={{ touchAction: 'none' }}>`.
   - Call `e.currentTarget.setPointerCapture?.(e.pointerId)` on pointer down (guarded safely for synthetic JSDOM tests where `setPointerCapture` may be undefined).
   - **High-Precision Stylus Sampling**: Read `e.getCoalescedEvents?.()` when available (falling back to `[e]`), extracting `(clientX, clientY)` converted into virtual board coordinates `(boardX, boardY)` and normalized pressure `p` (when `e.pointerType === 'pen'` and `e.pressure > 0`, use `e.pressure`; also support stylus barrel/eraser button `e.button === 5` as instant temporary eraser!).
   - **Stylus-Only / Palm Rejection Mode (`data-testid="whiteboard-pen-only-toggle"`)**:
     - Provide a 1-tap toggle **`✍️ Chỉ bút cảm ứng`** (`penOnlyMode: boolean`, persisted in `localStorage` `'nnc_wb_pen_only'`, default `false`).
     - Additionally, track `lastPenTimestampRef`: whenever a `'pen'` pointer event is active or occurred within the last `1200ms`, automatically reject single-finger `'touch'` drawing strokes (automatic palm guard while writing with Apple Pencil / S-Pen!).
     - When `penOnlyMode === true`: single-finger `'touch'` events do NOT draw ink (instead single-finger touch pans the board smoothly, while `'pen'` and `'mouse'` draw normally!). Show a subtle badge indicating active input (`Chuột`, `Bút cảm ứng`, `Cảm ứng`) when drawing.
   - **Two-Finger Touch Pan & Pinch-Zoom + Wheel/Buttons Zoom**:
     - Track active touch pointers (`Map<number, { x: number; y: number }>`): when 2 touch pointers are down simultaneously, cancel any in-progress uncommitted touch stroke and pan/pinch-zoom smoothly.
     - Provide explicit zoom controls (`-`, `100%` reset `data-testid="whiteboard-zoom-reset"`, `+`) + `Ctrl/Meta + Wheel` zoom & `Space + Drag` / `'pan'` tool (`✋ Kéo bảng`) panning.
   - **Real-Time Live Stroke Streaming & Cursor Sync**:
     - While drawing a stroke or dragging a shape, render the live in-progress preview locally at 60/120fps AND throttle live `upsertWhiteboardElement` updates (~80ms) + commit final simplified element on `pointerup` so teammates see strokes appear in real time as you draw!
     - Throttle `sendWhiteboardCursor` (~60ms) while moving over the board (especially when `tool === 'laser'`), and render remote teammates' live cursors (`data-testid="whiteboard-remote-cursor"`) with their nickname pill and a glowing crimson laser trail when their tool is `'laser'`, auto-expiring idle remote cursors after `6s`.

### 3. Toolbar, Multi-Page Bar & Idea / Question / Opinion Sticky Cards
1. **Drawing & Collaboration Toolbar**:
   - Tools (`data-testid="whiteboard-tool-<tool>"` for `pen`, `highlighter`, `line`, `arrow`, `rect`, `ellipse`, `text`, `sticky`, `eraser`, `pan`, `laser`).
   - 8 high-contrast colors (`data-testid="whiteboard-color-<index>"`, e.g. `#f8fafc`, `#fbbf24`, `#38bdf8`, `#34d399`, `#f43f5e`, `#a78bfa`, `#fb923c`, `#0f172a`) + 4 stroke widths (`2`, `4`, `8`, `14` px, `data-testid="whiteboard-width-<px>"`).
   - Actions:
     - **Share Board to Entire Room (`📢 Chia sẻ cho cả phòng` / `🟢 Đang chia sẻ · Dừng`, `data-testid="whiteboard-share-room-btn"`)**:
       - Calls `setWhiteboardConfig({ isShared: !whiteboard.isShared })`.
       - **Automatic Room-Wide Visibility**: Whenever `whiteboard.isShared === true` (via live `whiteboard:updated`, or joining a room where `whiteboard.isShared === true`, or entering via direct link `/<roomId>?board=1`), `WhiteboardModal` **automatically opens on every room member's screen** so everyone immediately sees the shared board!
       - Any viewer can click `Thu nhỏ` / `Đóng` (`data-testid="whiteboard-close-btn"`) to minimize locally for the current `whiteboard.sharedAt` session without stopping the room-wide share for others. While `whiteboard.isShared === true` and locally minimized, render a prominent live banner `data-testid="whiteboard-live-shared-banner"` in the room workspace (`"🎨 <sharedBy> đang chia sẻ Bảng trắng tương tác — Nhấn để mở & cùng trao đổi"`) so 1 tap re-opens it; starting a new share (`sharedAt` changes) pops it open again automatically!
     - **Copy Direct Whiteboard Invite Link (`🔗 Link mời Bảng trắng`, `data-testid="whiteboard-copy-link-btn"`)**:
       - Copies `${window.location.origin}/${encodeURIComponent(activeRoomId)}?board=1` to clipboard with confirmation feedback (`"Đã sao chép link mời vào thẳng Bảng trắng!"`). Preserve/detect `?board=1` across room join so invited teammates open the board immediately upon entering the room!
     - **Undo (`↩ Hoàn tác`, `data-testid="whiteboard-undo-btn"`)** — calls `undoWhiteboard` + `Ctrl+Z` keyboard shortcut when not typing in an input/textarea.
     - **Background toggle (`data-testid="whiteboard-bg-toggle"`)** — cycles/selects Dark Grid / Light Grid.
     - **Allow Others to Participate Toggle (`🤝 Cho phép cùng vẽ & trao đổi` / `🔒 Chỉ người chia sẻ vẽ`, `data-testid="whiteboard-lock-toggle"`)** — clearly shows whether everyone can participate (`locked === false`, default ON!) or presenter-only drawing (`locked === true`). Clickable by `host`, `dj`, or the active board sharer (`sharedByUserId === userId`) to allow or restrict live drawing/editing at any moment! When `locked === true` and current user cannot edit, show clear banner `data-testid="whiteboard-locked-banner"` (`"Đang ở chế độ xem thuyết trình — bạn vẫn có thể bình chọn 👍 các thẻ ý kiến"`).
     - **Clear Page (`🗑 Xoá trang`, `data-testid="whiteboard-clear-btn"`)** — two-tap inline confirmation (`"Xác nhận xoá?"`) instead of blocking `window.confirm` so mobile/PWA & Playwright work cleanly!
     - **Export PNG (`📷 Lưu ảnh PNG`, `data-testid="whiteboard-export-png-btn"`)**.
     - **Push Ideas/Q&A to Meeting Minutes (`📋 Đẩy sang Biên bản`, `data-testid="whiteboard-push-to-minutes-btn"`)** — formats sticky cards via `formatWhiteboardIdeasForMeetingNotes` and calls `addMeetingTranscriptEntry({ text, source: 'manual' })`, showing a confirmation toast (`"Đã đẩy thẻ ý tưởng & hỏi đáp sang Biên bản họp!"`).
   - **Multi-Page Switcher**:
     - Page pills/tabs (`data-testid="whiteboard-page-tab-<index>"`, `"Trang 1"`, `"Trang 2"`, ...), **`+ Thêm trang` (`data-testid="whiteboard-add-page-btn"`)**, and delete current page button when `pages.length > 1`.

2. **Interactive Sticky Cards (`💡 Ý tưởng`, `❓ Thắc mắc`, `💬 Ý kiến`)**:
   - Quick-add buttons right in the toolbar/composer (`data-testid="whiteboard-add-sticky-idea"`, `data-testid="whiteboard-add-sticky-question"`, `data-testid="whiteboard-add-sticky-opinion"`) OR clicking the board while `'sticky'` tool is active opens a clean inline/floating composer (`data-testid="whiteboard-sticky-composer"`) with category selector (`💡 Ý tưởng`, `❓ Thắc mắc`, `💬 Ý kiến`), textarea (`data-testid="whiteboard-sticky-input"`), and submit button (`data-testid="whiteboard-sticky-submit"`).
   - Rendered on the board container transformed by the active pan/zoom viewport (`data-testid="whiteboard-sticky-card-<id>"` and generic `data-testid="whiteboard-sticky-card"`):
     - Category badge (`💡 Ý tưởng` amber, `❓ Thắc mắc` sky/cyan, `💬 Ý kiến` violet) + author label (`"Bởi: <authorName>"`).
     - **Draggable** header handle via Pointer Events (saves updated `(x, y)` via `upsertWhiteboardElement` on drag end, respecting edit permissions).
     - **Upvote button (`data-testid="whiteboard-sticky-vote-btn"`)** showing `👍 <votes.length>` (works even when board is locked!).
     - **Q&A Resolution & Inline Answer** (especially prominent on `'question'` cards, available on any card):
       - Toggle `✅ Đã giải đáp` / `❓ Chờ giải đáp` (`data-testid="whiteboard-sticky-resolve-btn"`).
       - Quick inline `"💬 Trả lời / Giải đáp"` input (`data-testid="whiteboard-sticky-answer-input"`) & save button (`data-testid="whiteboard-sticky-answer-save"`) displaying the saved answer & respondent (`"Giải đáp (<answeredBy>): <answer>"`) right on the card!
     - Edit text & Delete card buttons (visible when user has permission: own card or `host`/`dj` while unlocked/authorized).

3. **Text Tool (`🔤 Chữ viết`)**:
   - Clicking on the canvas when `'text'` tool is selected opens an inline input (`data-testid="whiteboard-text-input"`) at that board coordinate; pressing Enter or clicking Save (`data-testid="whiteboard-text-submit"`) commits the `WhiteboardTextElement`.

4. **Mini Meeting & Audio Status Strip inside Whiteboard Header**:
   - Shows room code `#<roomId>`, online participant count, whether Voice Chat / Meeting Recording / Music is currently active in the background, and a prominent **`Đóng` (`Esc` / `X`, `data-testid="whiteboard-close-btn"`)** button.

### 4. Room Entry Points & Bilingual i18n (`App.tsx`, `CommsPanel.tsx`, `en.ts`)
1. **`src/client/features/comms/CommsPanel.tsx`**:
   - Add a clean **`🎨 Bảng trắng`** button (`data-testid="open-whiteboard-comms-btn"`) in the collaboration strip/header area showing a badge with total elements/sticky cards count when `> 0` (e.g., `🎨 Bảng trắng · 4`) and an active pulse dot if `presenterName` is active or elements were recently updated.
   - Mount `<WhiteboardModal open={whiteboardOpen} onClose={...} />` (also listening to `window` custom event `OPEN_WHITEBOARD_MODAL_EVENT = 'nnc:open-whiteboard-modal'` so header button opens the exact same single modal instance without duplicating modals!).
2. **`src/client/App.tsx`**:
   - Inside `#room-header-controls` (next to `SleepTimerControl` / `WakeLockControl`, NEVER adding any `<p>` tag to `header.sticky`!), add **`🎨 Bảng trắng`** button (`data-testid="open-whiteboard-header-btn"`) that dispatches `OPEN_WHITEBOARD_MODAL_EVENT` (and closes `headerMenuOpen` on mobile).
3. **`src/client/i18n/en.ts`**:
   - Add complete English translations for all new Vietnamese UI labels (`Bảng trắng`, `Bảng trắng tương tác`, `Ý tưởng`, `Thắc mắc`, `Ý kiến`, `Chỉ bút cảm ứng`, `Đã giải đáp`, `Lưu ảnh PNG`, `Đẩy sang Biên bản`, etc.).

---

## Files Allowed vs Forbidden
- **Allowed**:
  - `src/client/features/whiteboard/*` (new files)
  - `src/client/features/comms/CommsPanel.tsx`
  - `src/client/App.tsx`
  - `src/client/i18n/en.ts`
  - `tests/client/whiteboard/whiteboardStudio.test.tsx` (new)
- **Forbidden**:
  - Do NOT modify `src/shared/types.ts`, `src/shared/whiteboardEngine.ts`, `src/server/*`, `src/client/transport/*` (locked from T-37 unless fixing a strict TypeScript import path; if T-37 contracts need changes, block and ask PM).
  - Do NOT modify `package.json`, `public/sw.js`, or `e2e/*` (reserved for T-39).

## Acceptance Criteria & Verification Commands
1. **Mouse, Touch & Stylus (`PointerEvent`) Drawing, Pressure & Palm-Guard Verification**:
   - Drawing on `whiteboard-canvas` with `pointerType: 'mouse'` and `pointerType: 'pen'` (including variable stylus `pressure` and `getCoalescedEvents`) emits `whiteboard:element-upsert` with valid simplified stroke points & pressures; enabling `whiteboard-pen-only-toggle` (`Chỉ bút cảm ứng`) or active pen palm-guard prevents `pointerType: 'touch'` from creating stray ink strokes while keeping `'pen'` and `'mouse'` drawing functional; shapes (`line`, `arrow`, `rect`, `ellipse`), `text` tool, and `eraser` hit-test deletion all work accurately.
   - Verify: `npx vitest run tests/client/whiteboard/whiteboardStudio.test.tsx` exits `0`.
2. **Idea / Question / Opinion Sticky Cards, Upvoting, Q&A Resolution, Multi-Page, Lock & Export**:
   - Creating `💡 Ý tưởng`, `❓ Thắc mắc`, and `💬 Ý kiến` cards, dragging cards on the board, upvoting (`👍`), answering & marking a question `✅ Đã giải đáp`, switching/adding pages, enforcing `locked` read/vote-only banner for `'member'` while allowing `'host'`/`'dj'` to toggle lock, rendering remote laser/collaborator cursors, exporting PNG, and pushing sticky cards to Meeting Minutes (`addMeetingTranscriptEntry`) all pass component tests, while `role="dialog" aria-modal="true"` portals cleanly to `document.body` without unmounting `PlayerWorkspace` or `CommsPanel` and without adding `<p>` inside `header.sticky`.
   - Verify: `npx vitest run tests/client/whiteboard/whiteboardStudio.test.tsx tests/client/app/mobileHeaderYoutubeAndContrast.test.tsx tests/client/app/App.test.tsx` exits `0`.
3. **Full Typecheck, Production Build & Regression Gate**:
   - `npm run typecheck && npm test && npm run build` exits `0` with zero regressions across all test files, UTF-8 Vietnamese diacritics are 100% intact, and temporary `dist/` / `test-results/` directories are removed before `agrid ticket submit T-38`.
