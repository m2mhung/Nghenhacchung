# T-51: Milestone M12 Real-Browser Whiteboard Pen Color Picker Playwright E2E (`Socket.IO` + `Vercel P2P`), Semver `v1.12.0` + SW `nnc-shell-v17` & Docs

## Goal
Complete **Milestone M12 (Intuitive Whiteboard Pen Color Picker & Full-Spectrum Custom Ink Colors)** with multi-browser Chromium Playwright E2E verification across Desktop (`1280×800`) and Mobile (`375×812`) on both `Socket.IO` and `Vercel Serverless P2P` (`npm run verify:ui`), bump semver to **`v1.12.0`**, bump PWA Service Worker cache to **`nnc-shell-v17`**, and update `README.md`.

## Dependencies
- Requires **T-50** merged into `main`.

---

## Detailed Technical Specification

### 1. Real-Browser Playwright E2E (`e2e/collaborative-whiteboard.spec.ts`)
Extend `e2e/collaborative-whiteboard.spec.ts` (`0` `console.error`, `0` `pageerror`):
1. **Desktop & `375×812` Mobile Color Picker Visibility + Unclipped Layout**:
   - Verify `whiteboard-color-picker-btn` is **100% visible inside the viewport (`toBeInViewport({ ratio: 1 })`) without horizontal scrolling** on BOTH Desktop (`1280×800`) AND Mobile (`375×812`), while bottom bar controls (`whiteboard-add-sticky-idea`, `whiteboard-page-tab-0`) remain 100% unclipped!
   - Open `whiteboard-color-picker-btn` on `375×812` mobile and on `1280×800` desktop -> verify `whiteboard-color-popover` fits cleanly within the viewport (`box.x >= 0`, `box.x + box.width <= viewport.width`), and pressing `Escape` closes the popover while keeping `whiteboard-modal` open!
2. **Custom Hex / Full-Spectrum Ink Color Sync Across `Socket.IO` & `Vercel P2P` (Mouse, Touch & Stylus Pen)**:
   - Select a custom non-preset hex color (e.g. `#ff00aa` -> RGB `[255, 0, 170]` or `#00e5ff` -> RGB `[0, 229, 255]`) via `whiteboard-color-popover` (`whiteboard-custom-hex-input` / `whiteboard-custom-color-input`).
   - Verify `whiteboard-pen-color-indicator` and `whiteboard-active-color-preview` reflect the chosen custom color, and `'nnc_wb_recent_colors'` in `localStorage` records the custom hex color (`whiteboard-recent-color-0` visible on reopening the popover!).
   - Draw a stroke/shape with the custom color and verify via actual rendered `<canvas>` pixel inspection (`expectInk(peer, [255, 0, 170])`) that the exact custom RGB ink renders live on the remote peer in **both `Socket.IO` and `Vercel Serverless P2P`**!
   - Capture a real Chromium screenshot showing the open Whiteboard Color Picker popover + multi-color custom ink on the board, and attach it via `agrid ticket evidence T-51 file ...`.

### 2. Semver `v1.12.0`, Service Worker `nnc-shell-v17` & `README.md`
1. Update `package.json`: `"version": "1.12.0"`.
2. Update `public/sw.js`: `const CACHE_NAME = 'nnc-shell-v17';`.
3. Update version & SW cache assertions in sync across all 3 test files (per `.agentgrid/LESSONS.md`):
   - `tests/client/app/AppVersionBadge.test.tsx` (`/^1\.12\.\d+$/`)
   - `tests/client/pwa/pwaInstallAndSw.test.tsx` (`'nnc-shell-v17'` + stale `'nnc-shell-v16'` eviction check)
   - `e2e/background-playback.spec.ts` (`/^v1\.12\.0\b/`)
4. Update `README.md` (Whiteboard section) to document the quick color swatches, active pen color indicator, full-spectrum custom color picker + `#RRGGBB` hex input, and saved recent colors.

---

## Constraints
- Preserve UTF-8 Vietnamese diacritics (`.agentgrid/LESSONS.md` §6).
- Record all real verification runs (`npm run typecheck`, `npm test`, `npx playwright test e2e/collaborative-whiteboard.spec.ts`, `npm run verify:ui`) via `agrid ticket evidence T-51 run ...`, attach a real Chromium screenshot via `agrid ticket evidence T-51 file ...`, and clean temporary `dist/` and `test-results/` via `node -e "const fs=require('fs');for(const d of ['dist','test-results'])fs.rmSync(d,{recursive:true,force:true});"` before `agrid ticket submit T-51`.
- Never run `git push` or `vercel --prod`.

## Files Allowed
- `e2e/collaborative-whiteboard.spec.ts`
- `e2e/background-playback.spec.ts`
- `package.json`
- `public/sw.js`
- `tests/client/app/AppVersionBadge.test.tsx`
- `tests/client/pwa/pwaInstallAndSw.test.tsx`
- `README.md`
- (Minor E2E layout/popover clamping polish in `src/client/features/whiteboard/*` is permitted if uncovered by Playwright and noted on the ticket).

## Acceptance Criteria & Verification Commands
1. **Semver `v1.12.0` & SW `nnc-shell-v17` Unit Gate**:
   - `package.json` version is `1.12.0`, `public/sw.js` `CACHE_NAME` is `'nnc-shell-v17'`, and `npx vitest run tests/client/app/AppVersionBadge.test.tsx tests/client/pwa/pwaInstallAndSw.test.tsx` exits `0`.
2. **Real-Browser Custom Pen Color Picker E2E (`Desktop 1280×800` + `Mobile 375×812`, `Socket.IO` + `Vercel P2P`)**:
   - `npx playwright test e2e/collaborative-whiteboard.spec.ts` exits `0` with `0` console/page errors, verifying `whiteboard-color-picker-btn` in-viewport without horizontal scroll on `375×812` & `1280×800`, popover viewport clamping + `Escape` close, custom hex color persistence in `nnc_wb_recent_colors`, real-time custom RGB `<canvas>` ink sync across peers, and unclipped bottom bar.
3. **Full Project Quality & Full-Suite `verify:ui` Gate**:
   - `npm run typecheck && npm test` and `npm run verify:ui` both exit `0` across all unit tests and all Playwright E2E scenarios with clean worktree (`dist/` and `test-results/` absent).
