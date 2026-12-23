# T-62: Screen Share & Spotlight Video Zoom (`1x`, `2x`, `3x`, `4x`), Clamped Drag-to-Pan & Cross-Platform `Full` Expanded/Fullscreen View (`v1.15.0` + SW `nnc-shell-v23`)

## Context & Goal (`.agentgrid/inbox/paste-20261223-123732.png`)
In `.agentgrid/inbox/paste-20261223-123732.png`, when a participant shares their screen (`1080p · Rõ chữ (15fps)`), `VideoStageDock` (`src/client/features/comms/VideoStageDock.tsx`) fits the entire desktop frame inside `max-h-[38vh] lg:max-h-[42vh]` with only a tiny unlabeled `⛶` (`requestFullscreen`) icon on the top bar:
1. Small code, terminal logs, spreadsheets, and sidebar text inside the shared screen are hard to read because there are **no `1x / 2x / 3x / 4x` zoom controls** and **no drag-to-pan** to inspect corners/sidebars when zoomed in.
2. The `⛶` button has no visible `"Full"` label and relies solely on `stage.current?.requestFullscreen?.().catch(() => {})`, which silently no-ops on iOS Safari / embedded WebViews / split-window setups if Fullscreen API is unavailable or restricted, and does not expose zoom controls inside fullscreen!

**Goal:** Add an intuitive, unmistakable **`1x` · `2x` · `3x` · `4x` · `⛶ Full`** zoom & full-viewport toolbar directly on `VideoStageDock` (both in the main Room `video-stage-dock` and in Whiteboard Split-View `whiteboard-video-strip`), complete with **smooth clamped pointer drag-to-pan (`PointerEvent` mouse & touch)**, **double-click quick zoom toggle (`1x` ↔ `2x`)**, **`Ctrl/Meta + Wheel` (or `Wheel` inside `Full` mode) step zoom**, and a **zero-remount `100vw × 100dvh` `Full` theater/fullscreen mode** (`Escape` or `✕ Thoát Full` to exit) that keeps the live WebRTC `<video>` DOM node continuously mounted without dropping a single frame!

## Dependency
- **Depends on `T-61`** (must run **after** `T-61` is approved and merged into `main`, since `T-61` updates `VideoControls` in `src/client/features/comms/VideoStageDock.tsx`).

## Allowed Files Scope
- `src/client/features/comms/VideoStageDock.tsx`
- `src/client/i18n/en.ts`
- `package.json` (bump `"version"` from `"1.14.1"` to `"1.15.0"` for Milestone M15)
- `public/sw.js` (bump `CACHE_NAME` from `'nnc-shell-v22'` to `'nnc-shell-v23'`)
- `README.md` (document M15 `v1.15.0`: 1-row Library header, compact 3-zone Studio CommsPanel & VoiceChatBar, and Screen-Share `1x/2x/3x/4x` zoom + drag-to-pan + `Full` view)
- `tests/client/comms/videoStageUi.test.tsx`
- `tests/client/app/AppVersionBadge.test.tsx`
- `tests/client/pwa/pwaInstallAndSw.test.tsx`
- `e2e/webrtc-video-and-screen-share.spec.ts`

## Non-Goals & Strict Constraints
- **NEVER unmount or recreate the `<Feed>` (`<video>`) DOM element** when toggling `1x`/`2x`/`3x`/`4x` or entering/exiting `Full` mode! Do NOT conditionally wrap `<VideoStageDock>` in a `createPortal` only when `isFullView` is true — instead apply `fixed inset-0 z-[95] flex h-[100dvh] w-[100vw] flex-col rounded-none bg-slate-950` directly onto the existing `<section>` root (and optionally invoke `sectionRef.current?.requestFullscreen?.().catch(() => {})` on the `<section>` itself so the top toolbar + zoom buttons + camera filmstrip remain visible inside native OS Fullscreen too!).
- Preserve all existing `T-61` `VideoControls` changes (`flip-camera-btn` compact sr-only label, etc.) and all existing `data-testid`s (`video-stage-dock`, `whiteboard-video-strip`, `video-fullscreen-btn`, `video-collapse-btn`, `video-collapsed-bar`, `video-bitrate-tier-badge`, `screen-share-video`, `pinned-camera-video`, `video-pin-btn`, `camera-tile-*`).
- Preserve UTF-8 Vietnamese diacritics strictly (`.agentgrid/LESSONS.md` §6) and clean `dist/` + `test-results/` before `agrid ticket submit` (`.agentgrid/LESSONS.md` §1).

---

## Detailed Technical Specification

### 1. `1x | 2x | 3x | 4x | ⛶ Full` Controls in `VideoStageDock` (`src/client/features/comms/VideoStageDock.tsx`)
1. **Zoom & Full State**:
   - `export type VideoZoomLevel = 1 | 2 | 3 | 4;` (`const ZOOM_LEVELS: readonly VideoZoomLevel[] = [1, 2, 3, 4];`).
   - State inside `VideoStageDock`:
     - `zoom: VideoZoomLevel` (default `1`)
     - `pan: { x: number; y: number }` (default `{ x: 0, y: 0 }`)
     - `isFullView: boolean` (default `false`)
   - **Auto-reset rules**:
     - Reset `zoom = 1` and `pan = { x: 0, y: 0 }` whenever the active spotlight target key changes (`activeTargetKey = screen ? 'screen:' + screen.presenterSocketId : pin ? 'pin:' + pin.socketId : ''`), or when `!screen && !pin` (also exit `isFullView` if `!screen && !pin` or when user clicks `video-collapse-btn`).
     - Selecting `zoom = 1` always resets `pan = { x: 0, y: 0 }`.
     - Changing from a higher zoom (e.g. `4x`) to a lower zoom (`2x`) clamps `pan` immediately to the new zoom's bounds so the frame never sits out of bounds.

2. **Header Control Bar (`(screen || pin)` active)**:
   - Keep header row clean, responsive, and non-overflowing (`flex min-h-9 flex-wrap items-center gap-1.5 px-2 py-1 sm:flex-nowrap`):
     - Left: `<span className="min-w-0 flex-1 truncate">{pin ? '📌 ' + pin.nickname : summary}</span>`
     - Bitrate badge: `<span className="hidden shrink-0 text-[11px] text-indigo-200 sm:inline" data-testid="video-bitrate-tier-badge">{t(tier.tierLabel)}</span>` (WAIT: check `e2e/webrtc-video-and-screen-share.spec.ts:159`: `minh` is a **`390×844` mobile viewport** and asserts `await expect(badge(minh)).toContainText(fps + 'fps')`!! Therefore `video-bitrate-tier-badge` MUST NEVER have `hidden sm:inline` — it MUST remain **visible at `375px`/`390px` mobile too**!).
     - **Segmented Zoom & Full Toolbar (`data-testid="video-zoom-controls"`, rendered whenever `Boolean(screen || pin)`)**:
       - Compact segmented group `inline-flex shrink-0 items-center gap-0.5 rounded-lg border border-slate-700/90 bg-slate-950/80 p-0.5`:
         - For each `level` in `[1, 2, 3, 4]`:
           ```tsx
           <button
             key={level}
             type="button"
             data-testid={`video-zoom-${level}x`}
             aria-label={t('Phóng to') + ` ${level}x`}
             aria-pressed={zoom === level}
             onClick={() => handleSelectZoom(level)}
             className="cursor-pointer rounded-md px-1.5 py-0.5 text-[11px] font-semibold text-slate-300 transition hover:bg-slate-800 hover:text-white aria-pressed:bg-indigo-600 aria-pressed:text-white"
           >
             {level}x
           </button>
           ```
           *(Note: When `board && !preview` — compact Whiteboard strip — clicking `2x`, `3x`, or `4x` automatically calls `expand(true)` so the zoomed video stage expands into view immediately!)*
       - **Labeled `⛶ Full` / `✕ Thoát Full` Toggle (`data-testid="video-fullscreen-btn"`)**:
         ```tsx
         <button
           type="button"
           data-testid="video-fullscreen-btn"
           aria-label={t(isFullView ? 'Thoát toàn màn hình' : 'Toàn màn hình')}
           aria-pressed={isFullView}
           onClick={handleToggleFullView}
           className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-slate-700/90 bg-slate-800 px-2 py-1 text-[11px] font-semibold text-slate-100 transition hover:border-indigo-500/60 hover:bg-slate-700 aria-pressed:border-emerald-500/60 aria-pressed:bg-emerald-700 aria-pressed:text-white"
         >
           <span aria-hidden="true">{isFullView ? '✕' : '⛶'}</span>
           <span>{isFullView ? t('Thoát Full') : 'Full'}</span>
         </button>
         ```
     - Existing Whiteboard `Thu nhỏ / Mở rộng` button (when `board && !isFullView`) and `video-collapse-btn` (`⌃ Thu gọn video`).

### 2. Clamped Drag-to-Pan, Double-Click & Wheel Zoom (`data-testid="video-zoom-viewport"` & `data-testid="video-zoom-content"`)
1. **Stage Viewport (`ref={stage}`, `data-testid="video-zoom-viewport"`, `data-zoom={String(zoom)}`, `data-full-view={isFullView ? 'true' : 'false'}`)**:
   - Dimensions:
     - When `isFullView === true`: `relative grid min-h-0 flex-1 w-full place-items-center overflow-hidden bg-slate-950 select-none` (inside `<section>` styled with `fixed inset-0 z-[95] flex h-[100dvh] w-[100vw] flex-col rounded-none bg-slate-950 text-xs text-white`).
     - When inline (`!isFullView`): `relative grid place-items-center overflow-hidden bg-slate-950 select-none` (+ `h-20 w-36 shrink-0 [&>video]:h-20` when `compact`, or normal stage height when not `compact`).
   - Cursor & touch action:
     - When `zoom > 1`: `cursor-grab active:cursor-grabbing touch-none`
     - When `zoom === 1`: `cursor-zoom-in`
2. **Transform Wrapper (`data-testid="video-zoom-content"`)**:
   - Wraps `<Feed large={!isFullView} full={isFullView} ... />` with `className="flex h-full w-full items-center justify-center will-change-transform"` and:
     ```tsx
     style={{
       transform: zoom > 1 ? `translate3d(${Math.round(pan.x)}px, ${Math.round(pan.y)}px, 0) scale(${zoom})` : 'translate3d(0px, 0px, 0) scale(1)',
       transformOrigin: 'center center',
     }}
     ```
   - In `<Feed>`: when `full === true`, use `'h-full max-h-none w-full bg-slate-950 object-contain'` (when `large` and not `full`, keep `'max-h-[38vh] w-full bg-slate-950 object-contain lg:max-h-[42vh]'`).
3. **Bounds-Clamped Pointer Drag-to-Pan (`onPointerDown` / `onPointerMove` / `onPointerUp` / `onPointerCancel`)**:
   - Helper `clampPan(nextX, nextY, nextZoom, viewportEl)`:
     - If `nextZoom <= 1` or `!viewportEl`, return `{ x: 0, y: 0 }`.
     - Measure `w = viewportEl.clientWidth || 320`, `h = viewportEl.clientHeight || 180`.
     - `maxX = ((nextZoom - 1) * w) / 2`, `maxY = ((nextZoom - 1) * h) / 2`.
     - Clamp `x` to `[-maxX, maxX]` and `y` to `[-maxY, maxY]`.
   - When `zoom > 1` and primary pointer presses on `video-zoom-viewport` (ignoring clicks on overlay buttons):
     - Record `{ pointerId, startX: e.clientX, startY: e.clientY, originX: pan.x, originY: pan.y }`, capture pointer (`setPointerCapture?.(e.pointerId)`), and update `pan = clampPan(originX + (e.clientX - startX), originY + (e.clientY - startY), zoom, stage.current)` on `onPointerMove`.
4. **Quick Double-Click & `Ctrl/Meta + Wheel` (or `Wheel` in `Full` mode) Zoom**:
   - `onDoubleClick` on `video-zoom-viewport`: if `zoom === 1`, switch to `zoom = 2` (`expand(true)` if `board`); if `zoom > 1`, reset to `zoom = 1` & `pan = { x: 0, y: 0 }`.
   - `onWheel` on `video-zoom-viewport`: when `isFullView || e.ctrlKey || e.metaKey`, step up (`deltaY < 0`: `1 → 2 → 3 → 4`) or step down (`deltaY > 0`: `4 → 3 → 2 → 1`) with clamped pan.
   - When `zoom > 1`, show a compact non-intrusive floating pill in bottom-right of `video-zoom-viewport`:
     `<button type="button" data-testid="video-zoom-reset-pill" onClick={() => handleSelectZoom(1)} className="absolute right-2 bottom-2 z-10 cursor-pointer rounded-full border border-slate-700/90 bg-slate-950/85 px-2.5 py-1 text-[11px] font-semibold text-slate-100 shadow-lg backdrop-blur hover:border-indigo-400">{zoom}x · {t('Đặt lại 1x')}</button>`.

### 3. Zero-Remount Cross-Platform `Full` Mode (`handleToggleFullView`)
- Entering `Full` (`isFullView === false` → `true`):
  - Set `isFullView = true` (and if `board`, `expand(true)`).
  - Also attempt `sectionRef.current?.requestFullscreen?.().catch(() => {})` on the `<section>` root (not just the inner `<div ref={stage}>`, so the top bar with `1x | 2x | 3x | 4x | ✕ Thoát Full` stays accessible inside native OS Fullscreen!).
- Exiting `Full` (`isFullView === true` → `false`):
  - Set `isFullView = false`.
  - If `document.fullscreenElement`, call `document.exitFullscreen?.().catch(() => {})`.
- Keyboard & Native Fullscreen Sync:
  - Listen for `keydown` (`Escape` while `isFullView === true`): call `e.stopPropagation()` (so `Escape` exits `Full` video view first without accidentally closing an underlying `WhiteboardModal`!) and exit `Full` (`setIsFullView(false)`).
  - Listen for `document` `fullscreenchange`: if native fullscreen was active and `document.fullscreenElement === null`, sync `setIsFullView(false)`.

### 4. English i18n (`src/client/i18n/en.ts`), Semver `v1.15.0` / SW `nnc-shell-v23` & `README.md`
1. Add entries in `src/client/i18n/en.ts`:
   - `'Phóng to': 'Zoom'`
   - `'Thoát toàn màn hình': 'Exit full screen'`
   - `'Thoát Full': 'Exit Full'`
   - `'Đặt lại 1x': 'Reset 1x'`
2. Bump `package.json` `"version"` from `"1.14.1"` to `"1.15.0"` and update `tests/client/app/AppVersionBadge.test.tsx` to expect `'1.15.0'`.
3. Bump `public/sw.js` `CACHE_NAME` from `'nnc-shell-v22'` to `'nnc-shell-v23'` and update `tests/client/pwa/pwaInstallAndSw.test.tsx` to expect `'nnc-shell-v23'`.
4. Update `README.md` top summary to highlight **M15 (`v1.15.0`)** (1-row LibraryPanel header, compact 3-zone CommsPanel & VoiceChatBar studio controls, and `1x / 2x / 3x / 4x` screen-share zoom + drag-to-pan + `Full` view).

---

## Acceptance Criteria (All Must Pass & Be Verified)
1. **AC1 — `1x / 2x / 3x / 4x` Zoom, Clamped Drag-to-Pan & Zero-Remount `Full` View Unit Gate**:
   - `VideoStageDock` renders `video-zoom-1x`, `video-zoom-2x`, `video-zoom-3x`, `video-zoom-4x`, and labeled `video-fullscreen-btn` (`Full` / `Thoát Full`) whenever screen share or pinned camera is active (keeping `video-bitrate-tier-badge` visible across mobile & desktop); clicking `2x`/`3x`/`4x` scales `video-zoom-content` (`scale(2)`/`scale(3)`/`scale(4)`), pointer drag pans within clamped bounds, `video-zoom-reset-pill` / `1x` / double-click resets cleanly, and toggling `Full` (+ `Escape` exit without closing `WhiteboardModal`) keeps the exact same `<video>` DOM node mounted (`elBefore === elAfter`).
   - Verify with: `npx vitest run tests/client/comms/videoStageUi.test.tsx` (exit 0).
2. **AC2 — Real-Browser Multi-Peer Playwright E2E Verification (`Socket.IO` + `Vercel P2P`) + Screenshots**:
   - Extend `e2e/webrtc-video-and-screen-share.spec.ts` to test clicking `2x`, `3x`, `4x`, pointer drag-to-pan (`translate3d` offset changes & clamps cleanly), `Full` mode (`video-stage-dock` fills `100vw × 100dvh` full viewport while `<video>` stays identical DOM node and continues decoding live RGB pixels + music continues playing), `Escape` / `Thoát Full` exit, and `1x` reset on both `video-stage-dock` and `whiteboard-video-strip` with `0` console/page errors; attach real-app screenshots (`2x`/`3x` zoomed screen share + `Full` view) via `agrid ticket evidence`.
   - Verify with: `npm run build && npx playwright test e2e/webrtc-video-and-screen-share.spec.ts e2e/m13-layout-and-audio-resilience.spec.ts` (exit 0).
3. **AC3 — Semver `v1.15.0`, PWA SW `nnc-shell-v23`, `README.md`, Full Typecheck/Unit Suite & Clean Worktree**:
   - `package.json` `"version"` is `"1.15.0"`, `public/sw.js` `CACHE_NAME` is `'nnc-shell-v23'`, `README.md` documents M15 (`v1.15.0`), `npm run typecheck && npm test` exits `0` across all Vitest files, and `dist/` + `test-results/` are cleaned before `agrid ticket submit`.
   - Verify with: `npm run typecheck && npm test` (exit 0).
