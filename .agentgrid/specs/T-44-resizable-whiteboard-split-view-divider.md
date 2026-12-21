# T-44: Resizable Whiteboard Split-View Divider (`PointerEvent` Drag, Double-Click Reset, Keyboard Accessibility & `localStorage` Persistence)

## Goal
Make the Desktop **Whiteboard ↔ Chat & Voice Split-View** produced in **T-42** smoothly **resizable ("phần khung view này có thể co giãn")** so users can drag the vertical divider bar with mouse, stylus, or touch (or use keyboard arrows) to widen or narrow the Chat/Voice column and Whiteboard canvas to their exact preference!

## Dependencies
- Requires **T-42** merged into `main`.

## Non-Goals (Handled in T-43)
- Do NOT bump `package.json` version or `public/sw.js` `CACHE_NAME`, and do NOT edit `e2e/*` in T-44 (handled in **T-43**).

## Detailed Technical Specification

### 1. Interactive Vertical Split-View Resizer (`WhiteboardModal.tsx` & `studio.css`)
When `chatOpen === true` on Desktop (`>= 1024px`):
1. **Splitter Element (`data-testid="whiteboard-split-resizer"`)**:
   - Render a sleek interactive vertical resize handle between `.wb-main` (Whiteboard stage) and `aside[data-testid="whiteboard-chat-sidebar"]`.
   - Attributes for full WAI-ARIA accessibility:
     - `role="separator"`
     - `aria-orientation="vertical"`
     - `aria-label={t('Kéo để co giãn khung Bảng trắng và khung Chat')}`
     - `aria-valuemin={260}`
     - `aria-valuemax={maxSidebarWidth}` (e.g. `Math.min(640, Math.round(viewportWidth * 0.52))`, fallback `600`)
     - `aria-valuenow={Math.round(sidebarWidth)}`
     - `tabIndex={0}`
   - Visual polish (`studio.css`):
     - Comfortable `10px` hit target (`cursor: col-resize; touch-action: none; user-select: none;`) with a subtle centered vertical grip pill (`3px x 36px`) that highlights on `:hover`, `:focus-visible`, and while actively dragging (`.is-resizing`), hiding automatically on `< 1024px` mobile slide-over drawer mode (`display: none` below `1024px`).

2. **Unified `PointerEvent` Drag Resizing + Snap-Collapse & `localStorage` Persistence**:
   - Constants:
     - `DEFAULT_CHAT_SIDEBAR_WIDTH = 336`
     - `MIN_CHAT_SIDEBAR_WIDTH = 260`
     - `MAX_CHAT_SIDEBAR_WIDTH_CAP = 640` (clamped dynamically to `Math.max(MIN_CHAT_SIDEBAR_WIDTH, Math.min(640, Math.floor(window.innerWidth * 0.52)))` so the Whiteboard canvas always retains at least ~48% of the screen!).
     - Storage key: `'nnc_wb_chat_width'`.
   - Initialize `sidebarWidth` from `localStorage.getItem('nnc_wb_chat_width')` (validated finite number clamped to `[260, maxWidth]`, defaulting to `336`).
   - Apply `style={{ width: `${sidebarWidth}px` }}` on desktop `whiteboard-chat-sidebar` (on `< 1024px` mobile drawer, CSS `width: min(340px, 92vw)` continues to govern the overlay drawer cleanly!).
   - **`onPointerDown` / `onPointerMove` / `onPointerUp` / `onPointerCancel`**:
     - Call `e.currentTarget.setPointerCapture?.(e.pointerId)`.
     - Compute `nextWidth = window.innerWidth - e.clientX` (or delta from pointer-down `startX` and `startWidth`: `startWidth + (startX - e.clientX)` — using delta `startWidth + (startX - e.clientX)` works cleanly regardless of container offsets AND in synthetic JSDOM tests!).
     - **Snap-to-Collapse convenience**: If the user drags all the way to the right edge so raw `rawWidth < 150`, collapse `chatOpen = false` cleanly (keeping the saved `sidebarWidth` at its last comfortable `>= 260px` value so re-opening `💬 Chat` restores the nice width!). Otherwise clamp `nextWidth` to `[MIN_CHAT_SIDEBAR_WIDTH, maxWidth]`, update `sidebarWidth` live at 60fps (letting `Board.tsx`'s `ResizeObserver` smoothly resize the canvas without losing pan/zoom or strokes), and persist to `localStorage` (`'nnc_wb_chat_width'`).
   - **Double-Click Reset (`onDoubleClick`)**:
     - Resets `sidebarWidth` to `DEFAULT_CHAT_SIDEBAR_WIDTH` (`336`) and persists to `localStorage`.
   - **Keyboard Resize (`onKeyDown`)**:
     - `ArrowLeft`: widens right sidebar by `+24px` (clamped to `maxWidth`) — moves divider left.
     - `ArrowRight`: narrows right sidebar by `-24px` (clamped to `MIN_CHAT_SIDEBAR_WIDTH`) — moves divider right.
     - `Enter`: resets `sidebarWidth` to `DEFAULT_CHAT_SIDEBAR_WIDTH` (`336`).

3. **Bilingual Translation (`src/client/i18n/en.ts`)**:
   - Add English translation for `'Kéo để co giãn khung Bảng trắng và khung Chat'` (and any helper tooltip).

---

## Files Allowed vs Forbidden
- **Allowed**:
  - `src/client/features/whiteboard/WhiteboardModal.tsx`
  - `src/client/features/whiteboard/studio.css`
  - `src/client/i18n/en.ts`
  - `tests/client/whiteboard/whiteboardSplitChatVoice.test.tsx`
- **Forbidden**:
  - Do NOT touch `package.json`, `public/sw.js`, `e2e/*`, `src/server/*`, or `src/shared/*`.

## Acceptance Criteria & Verification Commands
1. **Pointer Drag Resizing, Clamping, Snap-Collapse, Double-Click Reset, Keyboard Arrows & Persistence**:
   - Dragging `whiteboard-split-resizer` left/right via `PointerEvent` (`pointerdown` -> `pointermove` -> `pointerup`) dynamically resizes `whiteboard-chat-sidebar` width within `[260px, min(640px, 52vw)]` and persists `'nnc_wb_chat_width'` in `localStorage`; dragging past `< 150px` collapses the sidebar while preserving the saved width on re-open; double-clicking resets to `336px`; `ArrowLeft` / `ArrowRight` / `Enter` resize via keyboard and update `aria-valuenow`.
   - Verify: `npx vitest run tests/client/whiteboard/whiteboardSplitChatVoice.test.tsx tests/client/whiteboard/whiteboardStudio.test.tsx` exits `0`.
2. **Bilingual `en.ts`, Typecheck, Full Test Suite & Build Gate**:
   - `npm run typecheck && npm test && npm run build` exits `0` across all test files, UTF-8 Vietnamese diacritics are intact, and temporary `dist/` & `test-results/` are removed before `agrid ticket submit T-44`.
