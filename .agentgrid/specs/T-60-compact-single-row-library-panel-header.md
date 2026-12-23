# T-60: Compact `LibraryPanel` Header (`Thư viện cá nhân & Playlist`) into a Single Horizontal Row Across All Viewports (`v1.14.1` + SW `nnc-shell-v22`)

## Context & Goal
In `.agentgrid/inbox/paste-20261223-122505.png`, the top header block of `LibraryPanel` (`src/client/features/library/LibraryPanel.tsx`, lines 430–482) currently stacks **3 vertical text lines** on the left:
1. `Thư viện cá nhân & Playlist`
2. `13 bài đã lưu • 3 playlist` (redundant with the 3-column tab bar immediately below, which already renders `Thư viện đã lưu [13]` and `Danh sách phát [3]`)
3. `☁ Đã đồng bộ với tài khoản Google` (`data-testid="library-cloud-status"`)

Combined with `flex-wrap` and tall padding, the header consumes ~`100–130px` of vertical space even when wide empty horizontal space exists between the title and `[🔖 Đã lưu bài đang phát]`.

**Goal:** Compact the `LibraryPanel` header (`data-testid="library-panel-header"`) into **strictly 1 single horizontal row (`flex-nowrap`)** across every viewport (`375px` mobile through `1920px` desktop) and every state (`cloudSync` = `'off' | 'syncing' | 'synced' | 'error'`, with or without `currentTrack`, saved or unsaved, `vi` and `en`), with zero wrapping, zero horizontal overflow, and full preservation of existing test IDs and accessibility.

## Allowed Files Scope
- `src/client/features/library/LibraryPanel.tsx`
- `src/client/i18n/en.ts`
- `package.json` (bump `"version"` from `"1.14.0"` to `"1.14.1"`)
- `public/sw.js` (bump `CACHE_NAME` from `'nnc-shell-v21'` to `'nnc-shell-v22'`)
- `tests/client/library/musicLibraryAndPlaylists.test.tsx`
- `tests/client/app/AppVersionBadge.test.tsx`
- `tests/client/pwa/pwaInstallAndSw.test.tsx`
- `e2e/library-panel-mobile-layout.spec.ts`

## Non-Goals & Constraints
- Do **NOT** modify `AccountButton.tsx`, audio playback adapters, WebRTC/transport files, or `PlayerWorkspace.tsx` scroll structure (`e2e/player-workspace-mobile-layout.spec.ts` pinned-player scroll invariance `scrollCheck.scrollTop > 100` must remain 100% passing).
- Preserve UTF-8 Vietnamese diacritics strictly (per `.agentgrid/LESSONS.md` §6 — never corrupt diacritics into `?`).
- Clean `dist/` and `test-results/` after attaching screenshot/run evidence and before `agrid ticket submit` (per `.agentgrid/LESSONS.md` §1).

---

## Detailed Technical Specification

### 1. Single-Row Header Layout in `src/client/features/library/LibraryPanel.tsx`
1. **Header Row Container (`data-testid="library-panel-header"`)**:
   - Replace `<div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 pb-3.5 sm:pb-4">` with:
     `<div data-testid="library-panel-header" className="flex flex-nowrap items-center justify-between gap-2 border-b border-slate-800/80 pb-2.5 sm:gap-2.5 sm:pb-3">`
   - Tighten the segmented `tablist` top spacing right below from `mt-3.5` to `mt-2.5 sm:mt-3` (keep `<section data-testid="library-panel">` outer padding intact so lower-pane scroll height in `PlayerWorkspace` stays well above `PlayerWorkspace` E2E thresholds).
2. **Remove Redundant Subtitle Line**:
   - Remove the 2nd stacked `<p className="text-xs text-slate-400">{library.savedTracks.length} {t('bài đã lưu •')} {library.playlists.length} ...</p>` paragraph from the header (both saved track count and playlist count are already displayed live as pill badges in `lib-tab-saved` and `lib-tab-playlists` directly below).
3. **Left Cluster (`flex min-w-0 flex-1 items-center gap-2 overflow-hidden`)**:
   - Compact icon badge: `flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-indigo-500/30 bg-indigo-500/15 text-indigo-300` with `<Library className="h-3.5 w-3.5" />`.
   - Single-line heading:
     ```tsx
     <h3
       data-testid="library-panel-title"
       title={t('Thư viện cá nhân & Playlist')}
       className="min-w-0 truncate whitespace-nowrap text-xs font-bold tracking-tight text-white sm:text-sm"
     >
       {t('Thư viện cá nhân & Playlist')}
     </h3>
     ```
4. **Right Cluster (`flex shrink-0 items-center gap-1.5 sm:gap-2`)**:
   - **Inline Cloud Sync Pill (`library.cloudSync !== 'off'`)**:
     - Compute full accessible description `fullCloudStatusText`:
       - `'synced'` → `t('Đã đồng bộ với tài khoản Google')`
       - `'syncing'` → `t('Đang đồng bộ…')`
       - `'error'` → `t('Chưa đồng bộ được, sẽ thử lại khi có thay đổi')`
     - Render inline on the **same single row** (not stacked under `<h3>`!):
       ```tsx
       <span
         data-testid="library-cloud-status"
         data-status={library.cloudSync}
         title={
           library.cloudSync === 'error' && lastCloudErr
             ? `${fullCloudStatusText} (${lastCloudErr})`
             : fullCloudStatusText
         }
         aria-label={fullCloudStatusText}
         className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border px-2 py-1 text-[11px] font-medium leading-none sm:text-xs ${
           library.cloudSync === 'error'
             ? 'border-rose-500/35 bg-rose-500/10 text-rose-300'
             : library.cloudSync === 'synced'
               ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300'
               : 'border-slate-700/80 bg-slate-800/70 text-slate-300'
         }`}
       >
         {library.cloudSync === 'error' ? (
           <CloudOff className="h-3 w-3 shrink-0" />
         ) : (
           <Cloud className={`h-3 w-3 shrink-0 ${library.cloudSync === 'syncing' ? 'animate-pulse' : ''}`} />
         )}
         <span className="hidden sm:inline">
           {library.cloudSync === 'synced'
             ? t('Đã đồng bộ Google')
             : library.cloudSync === 'syncing'
               ? t('Đang đồng bộ…')
               : t('Lỗi đồng bộ')}
         </span>
         {library.cloudSync === 'error' && lastCloudErr && (
           <span
             data-testid="library-cloud-error-code"
             className="max-w-[7.5rem] truncate font-mono opacity-80 sm:max-w-[10rem]"
           >
             ({lastCloudErr})
           </span>
         )}
       </span>
       ```
   - **Signed-Out Google Chip (`library.cloudSync === 'off'`)**:
     - Render `<div className="hidden shrink-0 sm:inline-flex"><AccountButton variant="chip" /></div>` so tablet/desktop (`>= 640px`) retains inline quick Google sign-in while narrow `< 640px` phones avoid crowding the 1-row header (`AccountButton` remains accessible in `#room-header-controls` `⚙️ Tiện ích` and on the entry screen).
   - **Quick Save Current Track Button (`currentTrack && currentTrack.sourceType !== 'tab-stream'`)**:
     - Keep `data-testid="save-current-track-btn"`, `onClick={handleSaveCurrentTrack}`, `disabled={isCurrentTrackSaved}`.
     - Style as compact single-line pill on the same row:
       ```tsx
       <button
         type="button"
         data-testid="save-current-track-btn"
         title={isCurrentTrackSaved ? t('Đã lưu bài đang phát') : t('Lưu bài đang phát')}
         aria-label={isCurrentTrackSaved ? t('Đã lưu bài đang phát') : t('Lưu bài đang phát')}
         onClick={handleSaveCurrentTrack}
         disabled={isCurrentTrackSaved}
         className={`inline-flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-lg border px-2 py-1 text-[11px] font-semibold leading-tight transition sm:gap-1.5 sm:px-2.5 sm:py-1.5 sm:text-xs ${
           isCurrentTrackSaved
             ? 'cursor-default border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
             : 'border-amber-500/40 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
         }`}
       >
         <Bookmark className="h-3.5 w-3.5 shrink-0" />
         <span>{isCurrentTrackSaved ? t('Đã lưu bài đang phát') : t('Lưu bài đang phát')}</span>
       </button>
       ```

### 2. English Translations (`src/client/i18n/en.ts`)
- Add translations for the compact inline cloud labels:
  - `'Đã đồng bộ Google': 'Google synced'`
  - `'Lỗi đồng bộ': 'Sync error'`

### 3. Semver Patch `v1.14.1` & Service Worker `nnc-shell-v22`
1. Update `package.json` `"version"` to `"1.14.1"` and `tests/client/app/AppVersionBadge.test.tsx` to expect `'1.14.1'`.
2. Update `public/sw.js` `CACHE_NAME` to `'nnc-shell-v22'` and update `tests/client/pwa/pwaInstallAndSw.test.tsx` to expect `'nnc-shell-v22'`.

### 4. Unit & Real-Browser Playwright E2E Coverage
1. **`tests/client/library/musicLibraryAndPlaylists.test.tsx`**:
   - Assert `library-panel-header` uses `flex-nowrap` (never `flex-wrap`), does NOT contain the old `bài đã lưu •` subtitle text, and renders `library-panel-title`, `library-cloud-status` (`synced`, `syncing`, `error` + `library-cloud-error-code`), and `save-current-track-btn` inline inside `library-panel-header` (including `en` translation check for `'Google synced'` / `'Sync error'`).
2. **`e2e/library-panel-mobile-layout.spec.ts`**:
   - Expand viewport loop or add explicit geometric assertions across `375×812`, `390×844`, `430×932`, `768×1024`, `1024×768`, `1280×800` verifying:
     - `library-panel-header` bounding-box height is strictly single-row (`headerBox.height <= 48`), and `header.scrollWidth <= header.clientWidth` (`0` overflow).
     - `library-panel-title` and `save-current-track-btn` sit on the **same single horizontal row** (`Math.abs(titleCenterY - saveBtnCenterY) <= 4`), ordered strictly left-to-right (`titleBox.x + titleBox.width <= saveBtnBox.x + 1`) with zero overlap.
   - Also verify the exact signed-in Google synced scenario from the user screenshot (render/exercise `library-panel-header` when `cloudSync === 'synced'` alongside `save-current-track-btn` `"Đã lưu bài đang phát"` at `1280×800` and `375×812`, or via a dedicated Playwright test in `e2e/library-panel-mobile-layout.spec.ts`), confirming all three elements (`library-panel-title`, `library-cloud-status`, `save-current-track-btn`) share 1 horizontal row (`|ΔcenterY| <= 4px`, left-to-right without overlap, `headerBox.height <= 48px`), and attach crisp screenshots as ticket evidence via `agrid ticket evidence`.

---

## Acceptance Criteria (All Must Pass & Be Verified)
1. **AC1 — Single-Row `LibraryPanel` Header Across All States & Viewports (`375px`–`1920px`)**:
   - `library-panel-header` uses `flex-nowrap` (never `flex-wrap`), removes the redundant 2nd subtitle line (`bài đã lưu •`), and places icon + `library-panel-title` + inline `library-cloud-status` (including `library-cloud-error-code` on error) + `save-current-track-btn` strictly on **1 single horizontal row** (`headerBox.height <= 48px`, `|ΔcenterY| <= 4px`, zero horizontal overflow, zero overlap) in both `vi` and `en`.
   - Verify with: `npx vitest run tests/client/library/musicLibraryAndPlaylists.test.tsx` (exit 0).
2. **AC2 — Real-Browser Playwright E2E Layout & Regression Gate + Screenshot Evidence**:
   - `e2e/library-panel-mobile-layout.spec.ts` verifies 1-row header geometry (`375px`..`1280px`, including active `library-cloud-status` + `save-current-track-btn`) with zero console/page errors, and `e2e/player-workspace-mobile-layout.spec.ts` + `e2e/listen-together.spec.ts` pass 100% without regression; attach real-app desktop & mobile header screenshots via `agrid ticket evidence`.
   - Verify with: `npm run build && npx playwright test e2e/library-panel-mobile-layout.spec.ts e2e/player-workspace-mobile-layout.spec.ts e2e/listen-together.spec.ts` (exit 0).
3. **AC3 — Semver `v1.14.1`, PWA SW `nnc-shell-v22`, Full Typecheck/Unit Suite & Clean Worktree**:
   - `package.json` `"version"` is `"1.14.1"`, `public/sw.js` `CACHE_NAME` is `'nnc-shell-v22'`, `npm run typecheck && npm test` exits `0` across all 55 Vitest files, and temporary `dist/` + `test-results/` directories are cleaned before `agrid ticket submit`.
   - Verify with: `npm run typecheck && npm test` (exit 0).
