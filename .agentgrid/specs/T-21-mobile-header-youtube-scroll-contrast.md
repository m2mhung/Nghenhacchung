# T-21: Mobile Shell UX — Remove "Phòng nghe chung #..." Header Subtitle, Clip YouTube Overlay Below Sticky Header/Modals, Mobile Safe-Area/Footer & WCAG AA Action Contrast

## Context & Verified Root Causes from Owner's 5 iPhone Safari Screenshots
From live iPhone Safari screenshots (`paste-20261207-121535..121634.png`) on `https://nghenhacchung.vercel.app`:

1. **Redundant Header Subtitle (`paste-20261207-121634.png` — Owner explicit request: *"bỏ luôn 'Phòng nghe #...' nhé"*):**
   - `src/client/App.tsx` (~line 693) renders `<p className="truncate text-xs text-slate-400">{room.name || t(\`Phòng nghe #\${activeRoomId}\`)}</p>` directly below `Nghe Nhạc Chung` and the `# <activeRoomId>` badge. Because default `room.name` is `"Phòng nghe chung #<id>"`, it always duplicates the room ID right below `# 007`.
   - **Fix:** Remove that subtitle `<p>` completely from the active room `<header>` so the brand area shows only `NowPlayingEmblem` + `Nghe Nhạc Chung` + `# <activeRoomId>` badge cleanly on a tight single line.

2. **YouTube Video Floating Over Sticky Header, Mobile Tab Bar & Modals on Scroll (`paste-20261207-121559.png`):**
   - **Verified Root Cause:** `<div className="studio-lounge-bg ...">` (`App.tsx:649`) sets `isolation: isolate` (`index.css:153`) with no `z-index`, trapping `<header className="sticky top-0 z-40">` inside `.studio-lounge-bg`'s root stacking context. Meanwhile, `#nnc-yt-singleton-host` (`YouTubeAdapter.ts:128`) is mounted directly on `document.body` outside `.studio-lounge-bg` with `position: fixed; z-index: 20` (`YouTubeAdapter.ts:739`), tracking `stageContainerRef.getBoundingClientRect()`. When the user scrolls down on mobile, `rect.top` moves into `[0..headerBottom]`, and `#nnc-yt-singleton-host` paints **on top of** the sticky `<header>`, the `🎵 Nghe nhạc | 💬 Trò chuyện & Voice` tab bar, and any modal/popover inside `<App />`!
   - **Fix in `src/client/features/player/adapters/YouTubeAdapter.ts` (`syncSingletonHostPosition`) & `src/client/App.tsx`:**
     - Measure the bottom edge of the sticky room `<header>` (e.g. `document.querySelector('header.sticky')?.getBoundingClientRect().bottom ?? 0`, only when `headerRect.top <= 4` and `headerRect.height > 0`).
     - Compute `topClipPx = Math.max(0, Math.round(stickyBottom - rect.top))`.
     - If `rect.bottom <= stickyBottom + 8` or `rect.top >= window.innerHeight - 4` or `rect.right <= 4` or `rect.left >= window.innerWidth - 4` — OR if a modal dialog (`[role="dialog"][aria-modal="true"]`) is currently open in the DOM — smoothly hide interaction / clip `#nnc-yt-singleton-host` (`clipPath = 'inset(100% 0px 0px 0px)'`, `opacity = '0'`, `pointerEvents = 'none'`, keeping the iframe mounted & playing audio without reparenting so iOS Safari WebKit never pauses playback!).
     - When partially scrolled under the sticky header (`0 < topClipPx < rect.height`), apply `singletonHostEl.style.clipPath = \`inset(\${topClipPx}px 0px 0px 0px)\`` (and `-webkit-clip-path`) so the YouTube video is cleanly clipped **strictly below** the sticky header + mobile tab bar border, never painting a single pixel over the header or tabs! When fully below the header (`topClipPx === 0`), clear `clipPath = 'none'`.
     - Ensure window `scroll` (passive, capture `true` so nested scroll containers also sync!) + `resize` + `requestAnimationFrame` keep `syncSingletonHostPosition()` locked at 60fps with zero jitter.

3. **Mobile Footer Truncation & iOS Safari Bottom Safe-Area Clearance (`paste-20261207-121535.png`, `121614.png`):**
   - On mobile (`< 640px`), `<footer>` (`App.tsx:925`) truncates `"Nghe Nhạc Chung · Đồng bộ thời gian thực & P2P Voice Loun…"` right above iOS Safari's floating bottom URL pill, and `<main>` lacks generous bottom clearance on mobile.
   - **Fix in `src/client/App.tsx`:** Hide the decorative marketing footer inside active rooms on mobile (`hidden sm:block`) and give `<main>` comfortable bottom safe-area clearance on mobile (`pb-[calc(1.5rem+env(safe-area-inset-bottom))] sm:pb-6`, tighter mobile horizontal/vertical padding `px-3 py-3.5 sm:px-6 lg:py-6`) so controls near the bottom of the screen are never cramped against iOS Safari's bottom bar.

4. **WCAG AA (`>= 4.5:1`) Primary Action Button Contrast Across All 12 Themes (`paste-20261207-121535.png`, `121614.png`):**
   - **Verified Root Cause:** In `scripts/generate-themes.mjs` (`autoShift` line 119), `--nnc-primary-500` only required `>= 3.0:1` contrast against `#ffffff` (`ocean` sky-700 = `3.05:1`, `water` cyan-700 = `2.85:1`, `sunset` orange, etc.). Because primary buttons (`Phát ngay`, `Tạo phòng`, `Sao chép link mời`) use `from-indigo-500` / `bg-indigo-600/90` with `12px` white text, light cyan/sky buttons look washed-out and fail WCAG AA `4.5:1`!
   - **Fix in `scripts/generate-themes.mjs` + regenerated `src/client/themes.generated.css` + `src/client/index.css`:**
     - Tighten `autoShift(pal)` in `scripts/generate-themes.mjs` (allowing `shift` up to `3` steps when needed) so **both** `p[600]` AND `p[500]` achieve **`contrast(p[500], WHITE) >= 4.5`** (or at minimum `>= 4.5` on `500` and `600` across every preset for both `primary` and `secondary` roles), then re-run `node scripts/generate-themes.mjs` to regenerate `src/client/themes.generated.css`.
     - Verify programmatically in a unit test that all 12 presets in `PRESETS` achieve `>= 4.5:1` contrast against `#ffffff` on both `--nnc-primary-500` and `--nnc-primary-600`!

## Parallelism Boundaries — Files That MUST NOT Be Modified
- **ONLY touch:**
  - `src/client/App.tsx`
  - `src/client/features/player/adapters/YouTubeAdapter.ts`
  - `scripts/generate-themes.mjs`
  - `src/client/themes.generated.css`
  - `src/client/index.css` (only if needed for sticky/clip/contrast rules)
  - `tests/client/app/App.test.tsx`, `tests/client/theme/theme.test.tsx`, `tests/client/player/iosYouTubeAutoplay.test.ts` (and/or new `tests/client/app/mobileHeaderYoutubeAndContrast.test.tsx`)
- **DO NOT TOUCH** (concurrently owned by parallel tickets or Owner WIP):
  - `src/client/features/player/PlayerWorkspace.tsx` (owned by `T-19`)
  - `src/client/i18n/en.ts` (owned by `T-19`)
  - `public/sw.js` & `tests/client/pwa/pwaInstallAndSw.test.tsx` (owned by `T-19`)
  - `e2e/listen-together.spec.ts` (owned by `T-19`)
  - `src/client/features/comms/useVoiceChat.ts` & `tests/client/comms/*` (owned by `T-20`)
  - `src/client/features/account/useCloudLibrarySync.ts` & `src/client/features/library/LibraryPanel.tsx` (Owner WIP)
- Clean `dist/` and `test-results/` before `agrid ticket submit T-21` per `.agentgrid/LESSONS.md` §1. Do NOT run `git push` or `vercel --prod`.

## Acceptance Criteria & Verification Commands
1. **Header Subtitle & Mobile Footer / Safe-Area Fixed:**
   - Active room `<header>` no longer displays `"Phòng nghe chung #..."` / `room.name` subtitle line below `# <activeRoomId>`; `Nghe Nhạc Chung`, `# <activeRoomId>`, member count, QR button, and `⋯` menu remain intact and aligned on 1 row at `375px`, `390px`, and `430px`.
   - Active room `<footer>` is hidden on mobile (`< 640px`) so truncated `"P2P Voice Loun…"` never appears on phone screens, while visible on `>= 640px`.
   - Verify: `npx vitest run tests/client/app/` passes 100%.
2. **YouTube Singleton Never Overlaps Sticky Header, Mobile Tabs, or Modals on Scroll:**
   - Unit + real Playwright Chromium mobile scroll check (`390x844` iPhone viewport) verifies that when scrolling down past a playing YouTube stage, `#nnc-yt-singleton-host` clips strictly below `header.sticky`'s bottom edge (`clip-path: inset(...)` or hidden when fully behind header / when QR modal is open) while audio/player state stays mounted without reparenting.
   - Verify: `npx vitest run tests/client/player/iosYouTubeAutoplay.test.ts && npx playwright test e2e/ios-youtube-autoplay.spec.ts` passes 100%, plus attach mobile scroll before/after screenshots (`375px`, `390px`, `430px`) via `agrid ticket evidence T-21 file ...`.
3. **WCAG AA (`>= 4.5:1`) Action Contrast Verified Across All 12 Themes & Zero Regressions:**
   - Unit test verifies `contrast(primary500, '#ffffff') >= 4.5` and `contrast(primary600, '#ffffff') >= 4.5` across all 12 theme presets (including `ocean`, `water`, `couple`).
   - `npm run typecheck && npm test` exits `0`, zero overlap with `T-19`/`T-20`/Owner WIP files (`git diff --name-only`), and `dist/` + `test-results/` cleaned before submit.
