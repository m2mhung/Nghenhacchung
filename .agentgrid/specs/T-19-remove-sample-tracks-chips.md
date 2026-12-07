# T-19: Player Add-Music Bar Polish — Remove "Thử nhanh nhạc mẫu" Chips & Split Link Input / Action Buttons into 2 Clean Rows

## Context & Combined Owner Requests
Two owner UI requests target the exact same `Add Music Bar` card in `src/client/features/player/PlayerWorkspace.tsx` (~lines 750–865) and are combined into `T-19` to avoid merge conflicts:
1. **`owner-nnc-remove-sample-tracks-chips-20261207` (`"bỏ phần này nhé"`):** Remove the entire `"✨ Thử nhanh nhạc mẫu:"` row and its 3 sample track chips (`Đêm Mưa Sài Gòn`, `Lofi Chiều Cuối Tuần`, `Sóng Biển Hoàng Hôn`).
2. **`owner-nnc-link-input-two-rows-20261207` (`"làm thành 2 hàng - link youtube 1 hàng, phần còn lại 1 hàng"`):** Currently `sm:flex-row` squeezes `<textarea data-testid="music-url-input">` onto the same horizontal row as `"Phát ngay"`, `"+ Thêm vào hàng chờ"`, and `"Tải file nhạc"`, truncating the placeholder (`"YouTube Playlist (?"`) with an ugly scrollbar. Split the form cleanly into **2 dedicated rows**:
   - **Row 1:** Full-width YouTube / music URL input (`w-full`).
   - **Row 2:** All action buttons (`Phát ngay`, `Thêm vào hàng chờ`, `Tải file nhạc`) on a single balanced horizontal row across desktop, tablet, and mobile (`375px`–`1920px`) with zero horizontal overflow (`scrollWidth <= clientWidth`).

## Exact Technical Requirements

### 1. Part A — Remove "Thử nhanh nhạc mẫu" Quick-Pick Chips & Dead Code
- In `src/client/features/player/PlayerWorkspace.tsx`:
  - Remove the entire `{/* Demo Tracks Quick-Pick */}` JSX block (`demoTracks.length > 0 && (...)` rendering `Thử nhanh nhạc mẫu:` and `data-testid="demo-track-chip-${idx}"`).
  - Remove `const [demoTracks, setDemoTracks] = useState<DemoTrack[]>([]);` and the mount `useEffect` fetching `/api/demo-tracks`.
  - Remove unused imports `Sparkles` (from `lucide-react`) and `DemoTrack`, `DemoTracksResponse` (from `../../../shared/types.js`).
  - Keep `submitMusicUrl`'s optional 3rd `meta` argument typed as `Partial<Pick<ResolvedTrack, 'url' | 'title' | 'artist' | 'durationSec'>>` so `handlePlayLibraryTrack` and `handleQueueLibraryTrack` continue working identically.
- In `src/client/i18n/en.ts`:
  - Remove `'Thử nhanh nhạc mẫu:': 'Try a sample:',`.
- **DO NOT remove backend/transport demo track files** (`src/server/demoTracks.ts`, `api/demo-tracks.ts`, `scripts/generate-static-demo-tracks.mjs`, `src/server/index.ts`, `src/server/linkResolver.ts`, `src/client/transport/p2pSocketAdapter.ts`, `src/client/features/library/batchLinkImporter.ts`, `src/client/App.tsx`, `src/shared/types.ts`).

### 2. Part B — Two-Row `Add Music Bar` Layout (`PlayerWorkspace.tsx`)
Refactor `<form onSubmit={handleUrlFormSubmit}>` inside `Add Music Bar` into **2 explicit rows** (`flex flex-col gap-2.5`):
- **Row 1 (Full-Width URL Input Row):**
  - `<textarea data-testid="music-url-input" ...>` spans **100% width (`w-full`)** on every viewport (`375px`–`1920px`).
  - When empty or single-line (`!urlInput.includes('\n')`, `rows={1}`), hide unneeded scrollbars (`overflow-hidden resize-none` when single-line, switching to `rows={3} overflow-y-auto resize-y` when multi-line) so there is NO vertical/horizontal scrollbar thumb clipping the placeholder when empty.
  - Ensure the placeholder is readable in full without clipping on desktop/tablet and clean without horizontal scrollbars on `375px` mobile.
  - Preserve 100% of existing behavior: `Enter` (without `Shift` on single-line) submits immediately, `Shift+Enter` / multi-line batch links & YouTube Playlist (`?list=...`) / SoundCloud Set work identically, and `disabled={!canControl || resolvingBatch}` is preserved.
- **Row 2 (Single-Line Balanced Action Buttons Row):**
  - Place `play-now-btn` (`Phát ngay`), `add-queue-btn` (`Thêm vào hàng chờ`), hidden `upload-audio-input`, and `upload-audio-btn` (`Tải file nhạc` / `Đang tải...`) in **Row 2** on **one single horizontal row** (`flex flex-nowrap items-center gap-1.5 sm:gap-2.5` or `grid` with `whitespace-nowrap`).
  - **Responsive single-row & zero-overflow guarantee (`375px`–`1920px`):**
    - On desktop & tablet (`>= 640px`): balanced single row (e.g. `flex-1` or clean proportional buttons on one line), never wrapping onto a second line.
    - On narrow mobile (`375px` width): all 3 buttons MUST still stay on **1 single row** (same vertical row / `offsetTop`) with **zero horizontal overflow** (`document.documentElement.scrollWidth <= document.documentElement.clientWidth` and card `scrollWidth <= clientWidth`). Use compact mobile typography/padding (e.g. `min-w-0 flex-1 px-2 py-2.5 text-[11px] sm:px-4 sm:text-xs whitespace-nowrap`) so `"Phát ngay"`, `"Thêm vào hàng chờ"`, and `"Tải file nhạc"` fit comfortably side-by-side at `375px` without wrapping or overflowing!
  - Ensure no extra empty space or dead wrapper `<div>` remains below Row 2 when `feedback`/`adapterError` is hidden.

### 3. Bump Service Worker Cache (`public/sw.js` & `tests/client/pwa/pwaInstallAndSw.test.tsx`)
- Bump `CACHE_NAME` in `public/sw.js` to `'nnc-shell-v4'` and update `tests/client/pwa/pwaInstallAndSw.test.tsx` to expect `'nnc-shell-v4'`.

### 4. Update Unit & Playwright E2E Tests + Multi-Viewport Screenshot Verification
- `tests/client/player/PlayerWorkspace.test.tsx`:
  - Assert `Thử nhanh nhạc mẫu` and `demo-track-chip-0` are NOT in the document.
  - Assert the 2-row structure: `music-url-input` is full-width (`w-full`) in Row 1, and `play-now-btn`, `add-queue-btn`, `upload-audio-btn` are rendered in Row 2 (`flex-nowrap`), while all URL submit, queue, and upload behaviors pass.
- `e2e/listen-together.spec.ts`:
  - Update Scenarios 2 & 3 where `demo-track-chip-0` was previously clicked to instead fill `music-url-input` with `${resolvedServerlessUrl}/demo-tracks/dem-mua-sai-gon.wav` (Scenario 2) / `${resolvedBaseUrl}/demo-tracks/dem-mua-sai-gon.wav` (Scenario 3) and click `play-now-btn`, plus assert `demo-track-chip-0` count is `0`.
- **Multi-Viewport Visual & Geometry Check (`375px`, `768px`, `1280px`, `1920px`):**
  - Run a real Playwright verification against the built app across viewports `375x812`, `768x1024`, `1280x800`, and `1920x1080` inside an active room:
    1. Assert `demo-track-chip-0` and `"Thử nhanh nhạc mẫu"` have count `0`.
    2. Assert `music-url-input` bounding box `y` is strictly above Row 2 buttons (`inputBox.y + inputBox.height <= playBtnBox.y + 2`), and `inputBox.width` spans the card inner width.
    3. Assert all 3 buttons (`play-now-btn`, `add-queue-btn`, `upload-audio-btn`) share the **exact same row** (`Math.abs(playBox.y - queueBox.y) <= 2` and `Math.abs(playBox.y - uploadBox.y) <= 2`) at **all 4 viewports (`375`, `768`, `1280`, `1920`)**.
    4. Assert zero horizontal overflow (`documentElement.scrollWidth <= documentElement.clientWidth` and `inputEl.scrollWidth <= inputEl.clientWidth + 1` when empty) at all 4 viewports.
    5. Capture and attach 4 screenshots (`add-music-bar-375.png`, `add-music-bar-768.png`, `add-music-bar-1280.png`, `add-music-bar-1920.png`) via `agrid ticket evidence T-19 file ...`.

### Files That MUST NOT Be Modified
- Do NOT touch `src/client/features/account/useCloudLibrarySync.ts`, `src/client/features/library/LibraryPanel.tsx`, or `src/client/features/comms/useVoiceChat.ts` (another parallel ticket `T-20` owns `useVoiceChat.ts`!).
- Do NOT touch `src/server/*`, `api/*`, `src/shared/types.ts`, `.agentgrid/RULES.md`, or `.agentgrid/MOA.md`.
- Clean `dist/` and `test-results/` before `agrid ticket submit T-19` per `.agentgrid/LESSONS.md` §1. Do NOT run `git push` or `vercel --prod`.

## Acceptance Criteria
1. Zero occurrences of `'Thử nhanh nhạc mẫu'` or `'demo-track-chip'` in `src/` and built `dist/client/`, dead `demoTracks` state/fetch/imports removed from `PlayerWorkspace.tsx`, and backend/transport `demoTracks` infrastructure preserved intact.
2. Two-row `Add Music Bar` verified in real Chromium across `375px`, `768px`, `1280px`, and `1920px`: Row 1 `music-url-input` spans full width without clipped placeholder or empty-state scrollbar; Row 2 keeps `play-now-btn`, `add-queue-btn`, and `upload-audio-btn` on 1 single row (`|Δy| <= 2px`) with `scrollWidth <= clientWidth`, and all 4 viewport screenshots attached as ticket evidence.
3. `public/sw.js` `CACHE_NAME` bumped to `'nnc-shell-v4'`, `npm run typecheck && npm test` exits `0` across all 27 test files, `npm run verify:ui` exits `0` across all 7 E2E scenarios, and `dist/` + `test-results/` are cleaned before submit.
