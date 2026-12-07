# T-23: Mobile LibraryPanel UX — 1-Row Segmented Tabs & Compact Single-Row High-Contrast Track Card Actions

## Context & Parallel Boundaries
Addresses items 7 & 8 from Owner's iPhone Safari UX review (`paste-20261207-121559.png`, `121614.png`) inside `src/client/features/library/LibraryPanel.tsx`:
- Owner's 18-line `getLastCloudSyncError()` / `data-testid="library-cloud-error-code"` enhancement in `src/client/features/account/useCloudLibrarySync.ts` and `src/client/features/library/LibraryPanel.tsx` is committed on `main` and **MUST remain 100% intact** (add a unit test asserting `data-testid="library-cloud-error-code"` renders when `cloudSync === 'error'` and an error code was recorded).
- Runs in parallel with `T-22` review/merge: **do NOT touch `src/client/i18n/en.ts`**, `src/client/features/player/PlayerWorkspace.tsx`, or `src/client/features/sleep-timer/SleepTimerControl.tsx`. Use only existing i18n keys already present in `src/client/i18n/en.ts`.

## Exact UX & Technical Fixes in `src/client/features/library/LibraryPanel.tsx`

1. **Item 8 — 1-Row 3-Column Segmented Tabs Instead of 3 Tall Stacked Buttons:**
   - Currently the `role="tablist"` container (`LibraryPanel.tsx` ~line 485) uses `grid grid-cols-1 gap-2 sm:grid-cols-3`, stacking the 3 tabs vertically on mobile (~150px height).
   - **Fix:** Convert the tab bar into a sleek **single-row 3-column segmented control** (`mt-3.5 grid grid-cols-3 gap-1 rounded-xl border border-slate-800/90 bg-slate-950/80 p-1`) across all viewports (`375px`–`1920px`).
   - **Preserve exact existing selectors & accessibility:** Keep `data-testid="lib-tab-saved"`, `data-testid="lib-tab-playlists"`, `data-testid="lib-tab-stats"` (used by existing unit tests and `e2e/listen-together.spec.ts`), `role="tab"`, `aria-selected`, and count badges (`library.savedTracks.length`, `library.playlists.length`).
   - Use compact responsive sizing (`min-w-0 px-1.5 py-1.5 text-[11px] sm:px-3 sm:py-2 sm:text-xs`) with `truncate` on the label `<span>` (plus `title` attribute with full label and only existing `t(...)` keys such as `t('Thư viện đã lưu')`, `t('Danh sách phát')` or `t('Danh sách phát (Playlist)')`, `t('Top nghe nhiều & Lịch sử')`) so all 3 tabs sit on **1 single horizontal row** (`|Δy| <= 2px`) at `375px` with zero horizontal overflow (`scrollWidth <= clientWidth`).

2. **Item 7 — Compact Single-Row Track Card Actions with Crisp WCAG AA Contrast:**
   - Inside `li[data-testid="saved-track-row"]` (`LibraryPanel.tsx` ~line 585), the 4 action buttons (`▶ Phát ngay`, `+ Hàng chờ`, `+ Vào Playlist`, and delete `<Trash2 />`) currently use `flex flex-wrap items-center gap-1.5`, wrapping onto 2 rows on mobile.
   - **Fix:** Keep all 4 actions on **1 single balanced horizontal row** (`flex flex-nowrap items-center gap-1 sm:gap-1.5`) across `375px`–`1920px`:
     - **Preserve exact button texts & aria-labels** required by existing tests: `t('▶ Phát ngay')`, `t('+ Hàng chờ')`, `t('+ Vào Playlist')`, and `aria-label={t(\`Xoá \${track.title} khỏi thư viện\`)}`. Add non-breaking `data-testid` hooks if helpful (`data-testid="saved-track-play-btn"`, `saved-track-queue-btn`, `saved-track-playlist-btn`, `saved-track-delete-btn`) while keeping `data-testid="saved-track-row"`.
     - Use compact mobile padding (`whitespace-nowrap px-2 py-1.5 text-[11px] sm:px-2.5 sm:text-xs`, and `shrink-0 p-1.5` on the delete icon button) and tighten mobile card padding slightly (`p-2.5 sm:p-3`) so all 4 buttons fit cleanly inside a `375px` viewport with zero horizontal overflow and zero button overlap.
     - Ensure primary `▶ Phát ngay` uses solid high-contrast `bg-indigo-600 text-white font-semibold hover:bg-indigo-500` achieving `>= 4.5:1` WCAG AA contrast against white text across light & dark themes.

## Files That MUST NOT Be Modified
- Do **NOT** modify `src/client/i18n/en.ts`, `src/client/features/player/PlayerWorkspace.tsx`, `src/client/features/sleep-timer/SleepTimerControl.tsx`, `tests/client/player/PlayerWorkspace.test.tsx`, or `e2e/player-workspace-mobile-layout.spec.ts`.
- Clean `dist/` and `test-results/` before `agrid ticket submit T-23` per `.agentgrid/LESSONS.md` §1. Do NOT run `git push` or `vercel --prod`.

## Acceptance Criteria
1. All 3 library tabs (`lib-tab-saved`, `lib-tab-playlists`, `lib-tab-stats`) render on 1 single horizontal row (`|Δy| <= 2px`) at `375px`, `390px`, `430px`, `768px`, and `1280px` with zero horizontal overflow (`scrollWidth <= clientWidth`).
2. Saved track card action buttons (`▶ Phát ngay`, `+ Hàng chờ`, `+ Vào Playlist`, delete) stay on 1 single horizontal row (`|Δy| <= 2px`) at `375px`–`1280px` with zero overlap/overflow, `>= 4.5:1` WCAG AA contrast on `▶ Phát ngay`, and Owner's `library-cloud-error-code` feature remains 100% intact and covered by unit test.
3. Screenshots at `375px`, `390px`, `430px`, `768px`, and `1280px` attached via `agrid ticket evidence T-23 file ...`; `npm run typecheck && npm test` and `npm run verify:ui` exit `0`; `dist/` and `test-results/` cleaned before submit.
