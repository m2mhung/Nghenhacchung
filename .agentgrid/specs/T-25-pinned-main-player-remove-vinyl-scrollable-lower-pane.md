# T-25: Remove Spinning Vinyl Artwork in `now-playing-card` & Pin Main Player Stage at Top While Scrolling Other Components Below

## Context & Dependency
- **Depends on `T-24` being approved and merged into `main` first** (both modify `src/client/features/player/PlayerWorkspace.tsx` and `src/client/App.tsx`). Must branch from `main` **after** `T-24` merges.
- Implements the Owner's two mobile UX requirements from `.agentgrid/inbox/paste-20261208-073604.png` and `.agentgrid/inbox/paste-20261208-073756.png`:
  1. **`paste-20261208-073604.png`** — *"bỏ nguyên phần logo, icon xoay chỗ này cho tiết kiệm không gian"*: completely remove the circular spinning vinyl / album artwork block (`data-testid="vinyl-artwork"` and its `h-20 w-20 sm:h-28 sm:w-28` outer ring container) inside `now-playing-card` so vertical space is saved (the top room header already displays `<NowPlayingEmblem>`).
  2. **`paste-20261208-073756.png`** — *"setup phần giao diện chính thì lúc nào cũng ở phần này, cho dù di chuyển thì vẫn là phần này, các thành phần khác thì di chuyển thôi nhé"*: place `now-playing-card` (the Main Player UI: source/chosen-by/hide-video chips, 2-line track title, artist, optional last-action note, YouTube/tab stage, seek slider, play/pause + skip-next transport, and local volume row) **first at the top of `PlayerWorkspace` right below the room `<header>`**, and **pin it stationary** so that when the user scrolls, `now-playing-card` stays fixed in place while **only the remaining components below it** (`add-music-bar`, `Up Next Queue` `track-queue-list`, and `<LibraryPanel />`) scroll smoothly underneath.

## Exact UX & Architectural Requirements

### 1. Remove Spinning Vinyl / Album Artwork Circle Inside `now-playing-card` (`PlayerWorkspace.tsx`)
- Delete the circular vinyl/album artwork block (`data-testid="vinyl-artwork"` and its outer `rounded-full border-4` wrapper) inside `now-playing-card`, along with any now-unused `thumbFailedTrackId` / `showThumbnail` state in `PlayerWorkspace.tsx`.
- Keep `data-testid="now-playing-metadata"` full-width (`w-full max-w-full min-w-0`), keeping the badges row (`source-badge`, `now-playing-added-by`, and `toggle-youtube-video-btn`), 2-line song title (`data-testid="now-playing-title"`, `line-clamp-2 break-words`), artist subtitle, and `last-action-note` crisp and compact.
- Make `data-testid="player-empty-state"` ("Chưa có bài nhạc nào đang phát trong phòng") vertically compact (`py-3 sm:py-4`, concise horizontal/compact layout instead of tall `py-6 sm:py-8` + `h-14 w-14` box) so that when no track is playing yet, the pinned `now-playing-card` stays slim and leaves maximum room below for `add-music-bar`, Queue, and Library.
- Constrain `data-testid="player-adapter-stage"` max height when visible (`isYouTube && showYouTubeVideo && currentTrack`) so 16:9 YouTube video fits comfortably inside the pinned upper region on both mobile (`375x812`..`430x932`) and desktop (`1280x800`), e.g. `relative z-0 isolate mt-2.5 aspect-video max-h-[190px] w-full mx-auto overflow-hidden rounded-xl border border-slate-800 bg-black shadow-inner [transform:translateZ(0)] sm:mt-3 sm:max-h-[215px]`, and tighten internal vertical spacing inside `now-playing-card` (`p-3 sm:p-4`, `mt-2.5 sm:mt-3`, transport/seek `space-y-2.5 pt-2.5 sm:pt-3`) so `<header>` + `now-playing-card` always leaves at least **`>= 220px`** of visible scrollable lower pane height on `375x812`, `390x844`, `430x932`, `768x1024`, and `1280x800` even while a YouTube video is visible (and `>= 400px` when playing audio/MP3 or when `Ẩn video` is toggled).

### 2. Split-Pane Viewport Layout: Pinned Top `now-playing-card` + Scrollable Lower Components (`App.tsx`, `PlayerWorkspace.tsx`, `index.css`)
- **Active Room Viewport Shell (`src/client/App.tsx`)**:
  - For normal portrait/desktop viewports (`@media (min-height: 560px)`), lock the active room shell to the dynamic viewport height (`[@media(min-height:560px)]:h-[100dvh] [@media(min-height:560px)]:max-h-[100dvh] [@media(min-height:560px)]:overflow-hidden`) with `<header className="shrink-0 ...">`, `<main className="... flex-1 min-h-0 [@media(min-height:560px)]:overflow-hidden">`, and `player-workspace-pane` / `comms-panel-pane` set to `min-h-0 [@media(min-height:560px)]:h-full` (using `flex`/`grid` without unmounting either pane when toggling `mobileTab`, preserving audio & WebRTC!).
  - **Virtual-Keyboard / Ultra-Short Viewport Fallback (`max-height: 559px`)**: When an on-screen mobile keyboard shrinks `100dvh` below `560px` (or in landscape phone mode), the media query naturally relaxes to `min-h-[100dvh]` normal document scroll so focused text inputs (`music-url-input`, library search, chat input) are never hidden behind the pinned player.
- **`PlayerWorkspace.tsx` Two-Zone Vertical Split**:
  - Structure `<section aria-label={t('Không gian phát nhạc đồng bộ')}>` as a `flex flex-col min-h-0 [@media(min-height:560px)]:h-full`:
    1. **Top Pinned Zone (`data-testid="player-pinned-main"`, `shrink-0`)**:
       - `{autoplayBlocked && ...}` (only when browser blocks autoplay)
       - **`data-testid="now-playing-card"`** (always first at the top right below `<header>`, never scrolls!)
    2. **Bottom Scrollable Zone (`data-testid="player-scrollable-lower"`, `mt-3 flex flex-1 min-h-0 flex-col gap-3.5 [@media(min-height:560px)]:overflow-y-auto overscroll-contain pb-[calc(1.5rem+env(safe-area-inset-bottom))] sm:mt-4 sm:gap-4 sm:pb-5`)**:
       - **`data-testid="add-music-bar"`** (2-row Add Music Bar: full-width 1-line placeholder URL input + 1-row 3 action buttons)
       - **Up Next Queue** (`data-testid="track-queue-list"`)
       - **`<LibraryPanel />`** (`data-testid="library-panel"`)
  - **Why Dedicated Lower Scroll Zone Beats Overlapping Sticky**:
    - Because `player-scrollable-lower` starts **strictly below** `now-playing-card`'s bottom border and clips its own scrolling content (`overflow-y: auto`), scrolling `add-music-bar` / `track-queue-list` / `LibraryPanel` **never** overlaps `#nnc-yt-singleton-host` (`position: fixed; z-index: 20` on `document.body`), and `stageContainerRef.getBoundingClientRect()` remains 100% stationary (`Δtop === 0px`) during scroll with zero jitter!
  - **Width & Scrollbar Safeguard at `375px`**:
    - Do not double-nest outer `<section>` padding around `player-scrollable-lower` if it narrows `add-music-bar` below `315px` at `375px` viewport; apply `[scrollbar-width:thin]` on `player-scrollable-lower` and verify `music-url-input`'s placeholder (`"Dán link YouTube, Playlist, MP3…"`) still fits strictly on **1 single line** at `375px` (`textWidth <= innerWidth + 1`) with zero horizontal overflow (`doc.scrollWidth <= doc.clientWidth`).

### 3. Service Worker & Authorized Test Updates (Per `.agentgrid/RULES.md` §8 Law 4)
- In `public/sw.js` (and `tests/client/pwa/pwaInstallAndSw.test.tsx`): bump `CACHE_NAME` to the next version (`'nnc-shell-v7'` after `T-24`'s `'nnc-shell-v6'`).
- **Authorized Test Updates (Zero Weakened Behavioral Coverage)**:
  - `tests/client/player/PlayerWorkspace.test.tsx`:
    - Assert `queryByTestId('vinyl-artwork') === null` (spinning vinyl inside `now-playing-card` removed).
    - Assert DOM order & split zones: `player-pinned-main` contains `now-playing-card` and precedes `player-scrollable-lower` (which contains `add-music-bar`, `track-queue-list`, and `library-panel`).
  - `e2e/player-workspace-mobile-layout.spec.ts`:
    - Assert `vinyl-artwork` has `toHaveCount(0)` across all 5 viewports (`375px`, `390px`, `430px`, `768px`, `1280px`).
    - Assert `now-playing-card` sits strictly above `player-scrollable-lower`, and verify **pinned scroll invariance** on all 5 viewports: record `now-playing-card.getBoundingClientRect().top` before scrolling, set `player-scrollable-lower.scrollTop = 220`, verify `player-scrollable-lower.scrollTop > 100`, verify `add-music-bar` / `library-panel` moved upward (`Δy < -100px`), and verify `now-playing-card.getBoundingClientRect().top` stayed **100% stationary** (`|Δtop| <= 1px`)!
  - `e2e/ios-youtube-autoplay.spec.ts`:
    - In the mobile viewport check (`375px`, `390px`, `430px`, around lines 1085–1165): verify effective bottom safe-area clearance (`>= 24px` on `<main>` or `player-scrollable-lower`), and update the mobile scroll check to verify that `#nnc-yt-singleton-host` sits unclipped right below `header.sticky` (`opacity === '1'`, `clipPath === 'none'`, `hostRect.top >= stickyHeaderBottom`) **both before and after scrolling `player-scrollable-lower` (`scrollTop = 220`)** (`|ΔhostTop| <= 1px`, `mobile-tab-comms` remains clickable with `hitInsideHeader === true`), while keeping the QR modal clip-hide check (`[role="dialog"][aria-modal="true"]` hides `#nnc-yt-singleton-host`) and unit tests in `tests/client/player/iosYouTubeAutoplay.test.ts` 100% intact!
  - Ensure `e2e/add-music-bar-layout.spec.ts`, `e2e/library-panel-mobile-layout.spec.ts`, `e2e/listen-together.spec.ts`, `e2e/sleep-timer.spec.ts`, and `e2e/voice-chat-recovery.spec.ts` all pass 100%.

## Files Allowed vs Forbidden
- **Allowed**:
  - `src/client/features/player/PlayerWorkspace.tsx`
  - `src/client/App.tsx`
  - `src/client/index.css` (only if needed for thin scrollbar / viewport helper classes)
  - `public/sw.js`
  - `tests/client/player/PlayerWorkspace.test.tsx`
  - `tests/client/app/*` (if needed)
  - `tests/client/pwa/pwaInstallAndSw.test.tsx`
  - `e2e/player-workspace-mobile-layout.spec.ts`
  - `e2e/ios-youtube-autoplay.spec.ts`
  - `e2e/add-music-bar-layout.spec.ts` / `e2e/library-panel-mobile-layout.spec.ts` (only if minor scroll-container adjustment needed without weakening assertions)
- **Forbidden**:
  - Do NOT touch server files (`src/server/*`, `api/*`), WebRTC voice logic, or audio playback engine logic.
  - Clean `dist/` and `test-results/` before `agrid ticket submit T-25` per `.agentgrid/LESSONS.md` §1.
  - Do NOT run `git push` or `vercel --prod`.

## Acceptance Criteria & Verification Commands
1. **Spinning Vinyl Artwork Removed from `now-playing-card` (`paste-20261208-073604.png`)**:
   - `[data-testid="vinyl-artwork"]` is completely absent from the DOM (`count === 0`), while `<NowPlayingEmblem>` in the top room header and all metadata/transport/volume controls in `now-playing-card` remain intact and aligned on `375px`–`1280px`.
   - Verify: `npx vitest run tests/client/player/PlayerWorkspace.test.tsx` exits `0`.
2. **Main Player (`now-playing-card`) Pinned at Top & Lower Components Scrollable (`paste-20261208-073756.png`)**:
   - `now-playing-card` renders immediately below the top room `<header>` inside `data-testid="player-pinned-main"`, above `data-testid="player-scrollable-lower"` (containing `add-music-bar`, `track-queue-list`, and `library-panel`).
   - Across `375x812`, `390x844`, `430x932`, `768x1024`, and `1280x800`: scrolling `player-scrollable-lower` moves `add-music-bar` / `track-queue-list` / `library-panel` smoothly while `now-playing-card` (and `#nnc-yt-singleton-host` when playing YouTube) remains **100% stationary** (`|Δtop| <= 1px`), with `>= 220px` visible scrollable lower viewport height even while YouTube video is shown and zero horizontal overflow (`doc.scrollWidth <= doc.clientWidth`).
   - Real-app screenshots at `375px` (before scroll + after scrolling lower pane to Queue/Library while `now-playing-card` stays pinned at top) and `1280px` attached via `agrid ticket evidence T-25 file ...`.
   - Verify: `npx playwright test e2e/player-workspace-mobile-layout.spec.ts e2e/ios-youtube-autoplay.spec.ts e2e/add-music-bar-layout.spec.ts e2e/library-panel-mobile-layout.spec.ts` exits `0`.
3. **Full Typecheck, Unit Suite & All 10 Real-App E2E (`verify:ui`) Pass 100%**:
   - `public/sw.js` `CACHE_NAME` bumped to `'nnc-shell-v7'`.
   - `npm run typecheck && npm test` exits `0`.
   - `npm run verify:ui` (all 10 Playwright E2E specs, 0 console errors) exits `0`, and `dist/` + `test-results/` are cleaned before `agrid ticket submit T-25`.
