# T-23: Mobile LibraryPanel UX — 1-Row Segmented Tabs & Compact Single-Row High-Contrast Track Card Actions

## Context & Owner WIP Guard
Addresses items 7 & 8 from Owner's iPhone Safari UX review (`paste-20261207-121559.png`, `121614.png`) inside `src/client/features/library/LibraryPanel.tsx`:
- **HOLD UNTIL OWNER / PORTFOLIO MOA CONFIRMS WIP HANDLING:** `src/client/features/library/LibraryPanel.tsx` and `src/client/features/account/useCloudLibrarySync.ts` currently have 18 lines of uncommitted Owner WIP (`library-cloud-error-code` display). Must NOT start or overwrite until Portfolio MOA confirms whether to commit Owner WIP first or apply `T-23` directly on top of the WIP.

## Exact UX & Technical Fixes in `src/client/features/library/LibraryPanel.tsx`

1. **Item 8 — 1-Row Segmented Tabs Instead of 3 Tall Stacked Buttons (`paste-20261207-121559.png`, `121614.png`):**
   - Currently the 3 library tabs (`library-tab-saved`, `library-tab-playlists`, `library-tab-stats`) stack vertically as 3 full-width pill buttons on mobile, consuming ~150px of vertical height before a single track is visible.
   - **Fix:** Convert the tab bar into a sleek **single-row 3-column segmented control** (`grid grid-cols-3 gap-1 rounded-xl border border-slate-800/90 bg-slate-950/80 p-1`) across all viewports (`375px`–`1920px`), using concise responsive labels so all 3 tabs fit on **1 row** at `375px` without wrapping or overflowing (preserving `data-testid="library-tab-saved"`, `library-tab-playlists`, `library-tab-stats`, counts, and `aria-selected` / accessible text).

2. **Item 7 — Compact Single-Row Track Card Actions with Crisp WCAG AA Contrast (`paste-20261207-121614.png`):**
   - Currently each saved track card renders 4 wide text buttons (`▶ Phát ngay`, `+ Hàng chờ`, `+ Vào Playlist`, `🗑`) that wrap awkwardly onto 2 rows, and `bg-indigo-600/90` with pre-fix light theme tokens had low contrast.
   - **Fix:** Keep all 4 actions (`library-play-now-...`, `library-add-queue-...`, `library-add-to-playlist-...`, `library-delete-...`) on **1 single balanced horizontal row** (`flex flex-nowrap items-center gap-1.5`) at `375px`–`1920px`:
     - Solid high-contrast primary `bg-indigo-600 text-white font-semibold hover:bg-indigo-500` (`>= 4.5:1` WCAG AA across all themes) for `Phát ngay` (compact padding on mobile so it fits on 1 row alongside compact `+ Hàng chờ`, `+ Playlist` / icon+short label, and icon button `🗑`, keeping full `title` / `aria-label` accessibility and all existing `data-testid`s intact!).
   - Preserve 100% of Owner's `getLastCloudSyncError()` / `data-testid="library-cloud-error-code"` logic!

## Acceptance Criteria
1. All 3 library tabs (`library-tab-saved`, `library-tab-playlists`, `library-tab-stats`) render on 1 single horizontal row (`|Δy| <= 2px`) at `375px`, `390px`, `430px`, `768px`, and `1280px` with zero horizontal overflow.
2. Saved track card action buttons (`play`, `queue`, `playlist`, `delete`) stay on 1 single horizontal row (`|Δy| <= 2px`) at `375px`–`1280px` with `>= 4.5:1` WCAG AA contrast on the primary play action, and Owner's `library-cloud-error-code` feature remains 100% intact.
3. Screenshots at `375px`, `390px`, `430px`, `768px`, and `1280px` attached as evidence; `npm run typecheck && npm test` and `npm run verify:ui` exit `0`; `dist/` and `test-results/` cleaned before submit.
