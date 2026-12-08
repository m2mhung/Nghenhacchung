# T-24: Remove `PlayerWorkspace` Header/Status Strip & Relocate Sleep Timer (`🌙 Hẹn giờ tắt`) into Top `...` Header Menu

## Context & Owner Request
From the Owner's live mobile screenshot (`.agentgrid/inbox/paste-20261208-073526.png`):
- The top section of `PlayerWorkspace` (`data-testid="player-header-strip"`) currently renders:
  - Spinning `Disc3` icon + heading `"Trình phát nhạc đồng bộ"` + desktop subtitle `"Hỗ trợ YouTube, SoundCloud, MP3/WAV trực tiếp & tải tệp lên"`
  - Status/action chips row (`data-testid="player-status-chips"`): `toggle-room-lock-btn` / `room-control-mode-badge` (`🔓 Mọi thành viên được chọn bài`), `smooth-rate-badge` (`1.03x`), `resync-indicator` (`Đã đồng bộ lại`), `<SleepTimerControl />` (`🌙 Hẹn giờ tắt`), and `sync-status-badge` (`Đồng bộ trực tiếp · RTT 0ms`).
- **Owner's exact instruction**: *"bỏ hết phần này, dời hẹn giờ tắt lên vào nút ... phía trên"* — completely remove that entire header/status-chips section from `PlayerWorkspace`, and move **only** `🌙 Hẹn giờ tắt` (`SleepTimerControl`) up into the active room header's `...` menu (`#room-header-controls` controlled by `data-testid="header-menu-btn"` in `src/client/App.tsx`).

## Scope & Exact Technical Requirements

### 1. `src/client/features/player/PlayerWorkspace.tsx` — Remove `player-header-strip` Completely
- Delete the entire `<div data-testid="player-header-strip" ...>...</div>` block (heading `"Trình phát nhạc đồng bộ"`, subtitle `"Hỗ trợ YouTube, SoundCloud..."`, and `data-testid="player-status-chips"` with `toggle-room-lock-btn`, `room-control-mode-badge`, `smooth-rate-badge`, `resync-indicator`, `<SleepTimerControl />`, and `sync-status-badge`).
- Do **not** relocate `Trình phát nhạc đồng bộ`, `toggle-room-lock-btn`, `room-control-mode-badge`, `smooth-rate-badge`, `resync-indicator`, or `sync-status-badge` anywhere else in the UI.
- `PlayerWorkspace` `<section>` must now open directly with `{autoplayBlocked && ...}` (rendered only when browser autoplay is blocked) followed immediately by `<div data-testid="add-music-bar" ...>`.
- Keep all underlying playback sync, permission enforcement, and sleep-timer behaviors intact:
  - Keep `const sleepTimer = useSleepTimer();` (used by the queue/playlist auto-loop `useEffect` to suppress auto-loop when `sleepTimer.mode === 'end-of-track' || sleepTimer.isSleeping`).
  - Keep `useSyncedPlayback` 3-tier NTP drift correction (`<80ms` hold `1.0x`, `80–600ms` smooth `0.97x–1.03x`, `>600ms` instant `seekTo`).
  - Keep `canControl` and `{!canControl && <div data-testid="locked-room-notice" ...>}` inside `add-music-bar`.
  - Remove any unused icon/helper imports in `PlayerWorkspace.tsx` so `npm run typecheck` passes cleanly.

### 2. `src/client/App.tsx` & `src/client/features/sleep-timer/SleepTimerControl.tsx` — Relocate `SleepTimerControl` into Top `...` Menu (`#room-header-controls`)
- In `src/client/App.tsx`:
  - Import `SleepTimerControl` (and `useSleepTimer` if showing a subtle active dot on `header-menu-btn`) from `./features/sleep-timer/index.js`.
  - Mount `<SleepTimerControl currentTrack={room.playback?.currentTrack ?? null} />` inside `<div id="room-header-controls" data-testid="room-header-controls" ...>` (alongside `<ThemePicker ... />` and `<InstallAppControl />`, before `copy-invite-btn` and `leave-room-btn`).
  - Ensure there is **only one** `[data-testid="sleep-timer-btn"]` in the DOM when inside an active room (0 on the landing screen outside a room, 0 inside `player-workspace-pane`).
  - Keep the mobile (`< 640px`) top header bar (`NowPlayingEmblem` + `Nghe Nhạc Chung` + `#<roomId>` + `online-count-mobile` + `InviteQrButton` + `header-menu-btn`) strictly on **1 single horizontal row** at `375px`, `390px`, and `430px`. Optionally, when a sleep timer is active while `!headerMenuOpen`, show a subtle non-intrusive active indicator (e.g. indigo border/ring or tiny `6px` dot on `header-menu-btn`) without changing button dimensions (`h-10 w-10`) or duplicating `data-testid="sleep-timer-btn"`.
- In `src/client/features/sleep-timer/SleepTimerControl.tsx`:
  - **Header-Control Button Styling**: Style `data-testid="sleep-timer-btn"` (default non-`compact` variant) to match its sibling controls in `#room-header-controls` (`edit-nickname-btn`, `ThemePicker`, `leave-room-btn`):
    - `inline-flex min-h-[44px] cursor-pointer touch-manipulation items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition sm:min-h-[36px]`
    - Idle state: `border-slate-800 bg-slate-900/90 text-slate-300 hover:border-indigo-500/40 hover:text-white`
    - Active state (`isActive === true`): highlighted indigo pill/chip (`border-indigo-400/60 bg-gradient-to-r from-indigo-500/25 via-violet-500/25 to-indigo-500/25 font-semibold text-indigo-100 ring-1 ring-indigo-400/30 ...`) rendering `<span data-testid="sleep-timer-countdown">🌙 ...</span>`.
  - **CRITICAL — Portal `sleep-timer-popover` to `document.body` (`createPortal`) with Viewport-Clamped Positioning**:
    - Active room `<header>` uses `backdrop-blur-xl` (which traps `position: fixed` descendants inside the ~56px header containing block!) and `.studio-lounge-bg` uses `isolation: isolate` (while `#nnc-yt-singleton-host` sits on `document.body` at `z-index: 20`).
    - Therefore, when `isOpen` is `true` and `typeof document !== 'undefined'`, render `sleep-timer-popover` via `createPortal(..., document.body)` with `role="dialog"`, `aria-modal="true"`, `aria-label={t('Hẹn giờ tắt chương trình')}`, `data-testid="sleep-timer-popover"`, and `z-50` (activating `YouTubeAdapter`'s `[role="dialog"][aria-modal="true"]` clip guard from `T-21` and sitting cleanly above `#nnc-yt-singleton-host`).
    - **Mobile (`< 640px`)**: render a backdrop (`fixed inset-0 z-40 bg-black/50`, clicking closes popover) + bottom sheet (`fixed inset-x-3 bottom-4 z-50 max-h-[82dvh] overflow-y-auto rounded-2xl ...`).
    - **Tablet/Desktop (`>= 640px`)**: position `sleep-timer-popover` (`fixed z-50 w-80 max-h-[calc(100dvh-24px)] overflow-y-auto rounded-2xl ...`) using clamped viewport coordinates computed from the trigger button's `getBoundingClientRect()` (recomputed on open, window `resize`, and `scroll`), e.g. `left = Math.round(Math.min(Math.max(12, btnRect.right - 320), window.innerWidth - 320 - 12))` and `top = Math.round(Math.max(12, Math.min(btnRect.bottom + 8, window.innerHeight - panelHeight - 12)))` so the dialog **never** overflows left, right, top, or bottom at any viewport (`640px`, `768px`, `1024px`, `1280px`).
    - **Portal-Safe Outside-Click Guard**: attach `popoverRef` to `sleep-timer-popover` and ignore outside-pointer events when `containerRef.current?.contains(target) || popoverRef.current?.contains(target)` so clicking presets (`15p`..`90p`), `Hết bài đang phát`, custom minutes input/submit, `+5 phút`, or `Huỷ hẹn giờ` inside the portalled dialog works reliably.

### 3. `src/client/context/RoomContext.tsx` & `public/sw.js`
- In `src/client/context/RoomContext.tsx`: expose an optional helper hook on `window` (`window.__nncSetRoomControlMode = (mode) => setRoomControlMode(mode)`, cleaned up on unmount, matching `SleepTimerContext`'s `window.__nncStartSleepTimerSec` pattern and observing `.agentgrid/LESSONS.md` §3 single canonical `Window` declaration) so E2E tests can continue verifying server/P2P Host-only `room:set-control-mode` permission enforcement & DJ role promotion after `toggle-room-lock-btn` is removed from UI.
- In `public/sw.js` (and `tests/client/pwa/pwaInstallAndSw.test.tsx`): bump `CACHE_NAME` from `'nnc-shell-v5'` to `'nnc-shell-v6'` per `.agentgrid/LESSONS.md` §4.1 so installed PWAs invalidate old cached shell assets.

### 4. Authorized Test Updates (Per `.agentgrid/RULES.md` §8 Law 4 — Zero Weakened Coverage)
- `tests/client/player/PlayerWorkspace.test.tsx`:
  - Replace assertions expecting `player-header-strip`, `player-status-chips`, `"Trình phát nhạc đồng bộ"`, `"Hỗ trợ YouTube, SoundCloud..."`, `toggle-room-lock-btn`, `room-control-mode-badge`, `smooth-rate-badge`, `resync-indicator`, `sync-status-badge`, or `sleep-timer-btn` inside `<PlayerWorkspace />` with explicit assertions verifying they are **absent** (`queryByTestId(...) === null`, `queryByText(/Trình phát nhạc đồng bộ/i) === null`).
  - Keep all behavioral assertions on 3-tier NTP drift (`setPlaybackRateSpy(1.03)`, `seekSpy(22)`), `locked-room-notice` + disabled transport/URL controls when `controlMode === 'host-dj-only'` for non-DJ members, 2-line track title, balanced transport/volume row, and 1-line URL placeholder.
- `tests/client/sleep-timer/sleepTimer.test.tsx`:
  - In standalone `<PlayerWorkspace />` unit tests that click `sleep-timer-btn`, render `<SleepTimerControl currentTrack={ctx.room?.playback.currentTrack ?? null} />` alongside `<PlayerWorkspace />` inside `<SleepTimerProvider>` (matching `<App />`), AND add/verify in `<App />` room tests that `sleep-timer-btn` is mounted inside `room-header-controls` (not `player-workspace-pane`), toggles via `header-menu-btn` (`...`) on mobile, portals `sleep-timer-popover` to `document.body`, and preserves 100% of preset, custom minutes, `+5 phút`, `Huỷ hẹn giờ`, `Hết bài đang phát`, 5s fade-out, and zero-`playback:pause` local shutdown tests.
- `e2e/player-workspace-mobile-layout.spec.ts`:
  - Across all 5 viewports (`375px`, `390px`, `430px`, `768px`, `1280px`), verify `player-header-strip`, `player-status-chips`, `toggle-room-lock-btn`, `room-control-mode-badge`, `smooth-rate-badge`, `sync-status-badge`, and `"Trình phát nhạc đồng bộ"` all have `count === 0`; verify `sleep-timer-btn` is absent from `player-workspace-pane` and present inside `room-header-controls`; on `< 640px` open `header-menu-btn` (`...`), open `sleep-timer-btn`, assert `sleep-timer-popover` bounding box lies completely inside `[0..vp.width] x [0..vp.height]`, then close both cleanly before Phase 2; on `>= 640px` click `sleep-timer-btn` directly in the header and assert `sleep-timer-popover` lies completely inside `[0..vp.width] x [0..vp.height]`.
- `e2e/listen-together.spec.ts`:
  - In the M5 3-browser scenario, assert `toggle-room-lock-btn` and `room-control-mode-badge` have `toHaveCount(0)` in the UI, and trigger Host Minh's `host-dj-only` mode via `window.__nncSetRoomControlMode('host-dj-only')` so `locked-room-notice`, disabled `play-now-btn` for Member Hùng, and `+ DJ` promotion for Lan continue to be verified end-to-end.
- `e2e/sleep-timer.spec.ts`:
  - Keep existing 2-browser desktop E2E flow passing (`sleep-timer-btn` in `room-header-controls`), and verify `player-header-strip` has `toHaveCount(0)`.

## Files Allowed vs Forbidden
- **Allowed**:
  - `src/client/features/player/PlayerWorkspace.tsx`
  - `src/client/App.tsx`
  - `src/client/features/sleep-timer/SleepTimerControl.tsx`
  - `src/client/context/RoomContext.tsx`
  - `public/sw.js`
  - `tests/client/player/PlayerWorkspace.test.tsx`
  - `tests/client/sleep-timer/sleepTimer.test.tsx`
  - `tests/client/app/App.test.tsx` / `tests/client/app/mobileHeaderYoutubeAndContrast.test.tsx` (if adding header `...` menu assertions)
  - `tests/client/pwa/pwaInstallAndSw.test.tsx`
  - `e2e/player-workspace-mobile-layout.spec.ts`
  - `e2e/listen-together.spec.ts`
  - `e2e/sleep-timer.spec.ts`
- **Forbidden**:
  - Do NOT touch server files (`src/server/*`, `api/*`), audio adapters (`YouTubeAdapter.ts`, `Html5AudioAdapter.ts`), or unrelated features.
  - Clean `dist/` and `test-results/` before `agrid ticket submit T-24` per `.agentgrid/LESSONS.md` §1.
  - Do NOT run `git push` or `vercel --prod`.

## Acceptance Criteria & Verification Commands
1. **`PlayerWorkspace` Header/Status Strip Completely Removed**:
   - `player-header-strip`, `player-status-chips`, `"Trình phát nhạc đồng bộ"`, `"Hỗ trợ YouTube, SoundCloud..."`, `toggle-room-lock-btn`, `room-control-mode-badge`, `smooth-rate-badge`, `resync-indicator`, and `sync-status-badge` are completely absent from the DOM (`count === 0`), and `PlayerWorkspace` opens directly at `add-music-bar`.
   - Verify: `npx vitest run tests/client/player/PlayerWorkspace.test.tsx` exits `0`.
2. **Sleep Timer Relocated into Top `...` Menu (`#room-header-controls`) with Body-Portalled Viewport-Safe Dialog**:
   - `[data-testid="sleep-timer-btn"]` is rendered solely inside `#room-header-controls` (0 inside `player-workspace-pane`), accessible on mobile (`375px`, `390px`, `430px`) by tapping `data-testid="header-menu-btn"` (`...`) while keeping the collapsed mobile top bar strictly 1 single row, and accessible inline in `<header>` on `>= 640px` (`768px`, `1280px`).
   - Tapping `sleep-timer-btn` opens `data-testid="sleep-timer-popover"` portalled to `document.body` (`role="dialog"`, `aria-modal="true"`), with its bounding box strictly inside the viewport (`left >= 8`, `right <= viewportWidth - 8`, `top >= 0`, `bottom <= viewportHeight`) on all 5 viewports (`375px`, `390px`, `430px`, `768px`, `1280px`), and all presets (`15/30/45/60/90p`), `Hết bài đang phát`, custom minutes, `+5 phút`, `Huỷ hẹn giờ`, 5s fade-out, and local-only shutdown work identically.
   - Real-app screenshots at `375px` (showing clean `PlayerWorkspace` without header strip + opened `...` menu with `🌙 Hẹn giờ tắt` + opened `sleep-timer-popover`) and `1280px` attached via `agrid ticket evidence T-24 file ...`.
   - Verify: `npx vitest run tests/client/sleep-timer/sleepTimer.test.tsx tests/client/app/ tests/client/pwa/pwaInstallAndSw.test.tsx` exits `0`.
3. **Full Typecheck, Unit Suite & Real-App Multi-Browser E2E (`verify:ui`) Pass 100%**:
   - `public/sw.js` `CACHE_NAME` bumped to `'nnc-shell-v6'`.
   - `npm run typecheck && npm test` exits `0`.
   - `npm run verify:ui` (all 10 Playwright E2E specs on real built app, 0 console errors) exits `0`, and temporary `dist/` + `test-results/` directories are cleaned before `agrid ticket submit T-24`.
