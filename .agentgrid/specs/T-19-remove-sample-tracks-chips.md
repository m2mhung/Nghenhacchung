# T-19: Remove "Thử nhanh nhạc mẫu" Quick-Pick Sample Track Chips from Player UI

## Context & Owner Request
Owner requested removal of the sample tracks quick-pick row shown under the link input form in the listening room player (`"bỏ phần này nhé"`, referring to the row:
`✨ Thử nhanh nhạc mẫu: [🎵 Đêm Mưa Sài Gòn] [🎵 Lofi Chiều Cuối Tuần] [🎵 Sóng Biển Hoàng Hôn]`).

## Scope & Exact Technical Changes

### 1. Remove the Sample Tracks Quick-Pick UI & Dead Component State (`src/client/features/player/PlayerWorkspace.tsx`)
- Remove the entire `{/* Demo Tracks Quick-Pick */}` JSX block (`demoTracks.length > 0 && (...)` rendering `Thử nhanh nhạc mẫu:` and `data-testid="demo-track-chip-${idx}"` buttons) across all desktop and mobile breakpoints.
- Remove dead code in `PlayerWorkspace.tsx` that existed solely for those quick-pick chips:
  - Remove `const [demoTracks, setDemoTracks] = useState<DemoTrack[]>([]);`
  - Remove the `useEffect` on mount that fetches `/api/demo-tracks` and populates `setDemoTracks(data.tracks)`.
  - Remove unused imports in `PlayerWorkspace.tsx`: `Sparkles` from `lucide-react`, and `DemoTrack` / `DemoTracksResponse` from `../../../shared/types.js`.
  - Keep `submitMusicUrl`'s optional 3rd `meta` parameter working cleanly for `handlePlayLibraryTrack` and `handleQueueLibraryTrack` by typing `meta` with `Partial<Pick<ResolvedTrack, 'url' | 'title' | 'artist' | 'durationSec'>>` (do NOT break playing or queueing saved library tracks!).
- Verify layout spacing inside the `Add Music Bar` card (`div.space-y-3 rounded-2xl border border-slate-800/80 bg-slate-950/60 p-4`): with the quick-pick row removed, there must be no empty wrapper `<div>`, stray padding, or broken layout when `feedback`/`adapterError` is absent or present.

### 2. Clean Unused i18n Key (`src/client/i18n/en.ts`)
- Remove `'Thử nhanh nhạc mẫu:': 'Try a sample:',` from `src/client/i18n/en.ts` (verify zero remaining references to `'Thử nhanh nhạc mẫu'` anywhere in `src/`).

### 3. Keep Backend / Transport Demo Track Infrastructure Intact (DO NOT DELETE)
- **DO NOT remove or modify** `src/server/demoTracks.ts`, `api/demo-tracks.ts`, `scripts/generate-static-demo-tracks.mjs`, `src/server/index.ts`, `src/server/linkResolver.ts`, `src/client/transport/p2pSocketAdapter.ts`, `src/client/features/library/batchLinkImporter.ts`, `src/client/App.tsx` (`RESERVED_TOP_LEVEL_SEGMENTS` `'demo-tracks'`), or `src/shared/types.ts` (`DemoTrack`, `DemoTracksResponse`). Those remain actively used by static/API WAV endpoints, offline link resolution, and E2E audio sync verification.

### 4. Bump Service Worker App-Shell Cache (`public/sw.js` & `tests/client/pwa/pwaInstallAndSw.test.tsx`)
- Bump `CACHE_NAME` in `public/sw.js` from `'nnc-shell-v3'` to `'nnc-shell-v4'` per `.agentgrid/LESSONS.md` §4 so installed PWAs and browsers immediately pick up the updated UI bundle.
- Update the matching `CACHE_NAME` assertion in `tests/client/pwa/pwaInstallAndSw.test.tsx` to `'nnc-shell-v4'`.

### 5. Update Affected Unit & Playwright E2E Tests Cleanly (Without Weakening Coverage)
- `tests/client/player/PlayerWorkspace.test.tsx`:
  - Replace the old assertion `expect(screen.getByTestId('demo-track-chip-0')).toHaveTextContent('Đêm Mưa Sài Gòn')` with explicit assertions verifying that the sample-track quick-pick row is **absent** (`expect(screen.queryByText(/Thử nhanh nhạc mẫu/i)).not.toBeInTheDocument()` and `expect(screen.queryByTestId('demo-track-chip-0')).not.toBeInTheDocument()`), while keeping all URL input, `play-now-btn`, `add-queue-btn`, queue list, and playback control assertions intact.
- `e2e/listen-together.spec.ts`:
  - In **Scenario 2** (around lines 900–903, Serverless P2P Mode) and **Scenario 3** (around line 1317, M5 3-User Sync), replace clicking `demo-track-chip-0` with pasting the demo WAV URL into `music-url-input` and clicking `play-now-btn` (matching Scenario 1's pattern: e.g. `${resolvedServerlessUrl}/demo-tracks/dem-mua-sai-gon.wav` in Scenario 2 and `${resolvedBaseUrl}/demo-tracks/dem-mua-sai-gon.wav` in Scenario 3), AND assert `await expect(p2pHostPage.getByTestId('demo-track-chip-0')).toHaveCount(0)` / `await expect(minhPage.getByText('Thử nhanh nhạc mẫu:')).toHaveCount(0)` so E2E proves the UI chips are gone while full WAV audio sync, seek sync, `"Chọn bởi: Minh"`, roles, and library stats continue passing 100%!

### Files That MUST NOT Be Modified
- Do NOT touch `src/client/features/account/useCloudLibrarySync.ts` or `src/client/features/library/LibraryPanel.tsx`.
- Do NOT touch `src/server/*`, `api/*`, `src/shared/types.ts`, `.agentgrid/RULES.md`, or `.agentgrid/MOA.md`.
- Do NOT run `git push` or `vercel --prod` from the worktree.

## Acceptance Criteria & Verification Commands

1. **Quick-Pick Sample Track Row & Dead Code Completely Removed:**
   - Zero occurrences of `Thử nhanh nhạc mẫu` or `demo-track-chip` anywhere in `src/` (and in compiled `dist/client/assets/*.js` after `npm run build`).
   - `PlayerWorkspace.tsx` no longer imports `Sparkles`, `DemoTrack`, or `DemoTracksResponse` and no longer fetches `/api/demo-tracks` on mount; backend `/api/demo-tracks` and `/demo-tracks/*.wav` remain untouched and functional.
   - Verify: `npm run build` exits `0` and searching `src/` + `dist/client/` for `Thử nhanh nhạc mẫu` and `demo-track-chip` returns 0 matches.

2. **Unit Tests & Typecheck Green (`nnc-shell-v4` SW Cache Bumped):**
   - `public/sw.js` sets `CACHE_NAME = 'nnc-shell-v4'`.
   - `tests/client/player/PlayerWorkspace.test.tsx` explicitly asserts absence of `Thử nhanh nhạc mẫu` and `demo-track-chip-0` while testing URL submission, queue actions, and library playback without loosening any unrelated assertions.
   - Verify: `npm run typecheck && npm test` exits `0` (all 27 test files pass).

3. **Full Real-App 7-Scenario Playwright E2E (`npm run verify:ui`) Green + Visual Evidence:**
   - `e2e/listen-together.spec.ts` Scenarios 2 & 3 start `/demo-tracks/dem-mua-sai-gon.wav` via `music-url-input` + `play-now-btn` and assert `demo-track-chip-0` count is `0`.
   - Attach at least one real room player UI screenshot via `agrid ticket evidence T-19 file ...` confirming clean `Add Music Bar` layout with no `"Thử nhanh nhạc mẫu"` row and no empty gap, then clean `dist/` and `test-results/` before `agrid ticket submit T-19` per `.agentgrid/LESSONS.md` §1.
   - Verify: `npm run verify:ui` exits `0` across all 7 E2E scenarios with `0` console/page errors.
