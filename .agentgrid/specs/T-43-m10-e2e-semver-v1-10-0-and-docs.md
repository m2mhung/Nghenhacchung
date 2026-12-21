# T-43: Milestone M10 Multi-Browser Playwright E2E (Split-View Whiteboard Chat/Voice/Pin + Zero Bottom Clipping), Semver `v1.10.0` + SW `nnc-shell-v15` & Docs

## Goal
Complete **Milestone M10 (Split-View Whiteboard + Integrated Chat & Voice + Compact 2-Row Toolbar)** with real multi-browser Playwright E2E verification across Desktop & Mobile viewports (`npm run verify:ui`), bump semver to `v1.10.0` with Service Worker cache `nnc-shell-v15`, and update `README.md`.

## Dependencies
- Requires **T-42** merged into `main`.

## Detailed Technical Specification

### 1. Multi-Browser Playwright E2E Verification (`e2e/collaborative-whiteboard.spec.ts`)
Extend `e2e/collaborative-whiteboard.spec.ts` (or add a dedicated test inside it) verifying in real Chromium browsers (`0` `console.error`, `0` `pageerror`):
1. **Viewport Fit & Zero Bottom-Bar Clipping (`1280x800` & `375x812`)**:
   - Assert that inside `whiteboard-modal`, both `whiteboard-add-sticky-idea` and `whiteboard-page-tab-0` in the bottom bar have `boundingBox.y >= 0` and `boundingBox.y + boundingBox.height <= viewportSize.height` (100% unclipped inside the viewport!).
2. **Desktop Split-View (`1280x800`) Resizable Panes + Simultaneous Drawing + Chat + File Pin + Voice Toggle**:
   - When Desktop Host opens `whiteboard-modal`, verify `whiteboard-chat-sidebar` is visible by default on the right (`boundingBox.width >= 280`) while `whiteboard-canvas` occupies the left ~75% (`boundingBox.width >= 850`), with `whiteboard-split-resizer` (`role="separator"`) between them and zero overlap.
   - **Resizable Split-View Drag**: Drag `whiteboard-split-resizer` left by ~120px -> verify `whiteboard-chat-sidebar` widens (`width >= 430px`) and `whiteboard-canvas` adjusts smoothly without losing strokes or overlapping; double-click `whiteboard-split-resizer` -> verify sidebar resets back to `~336px`!
   - Host types and sends a chat message via `whiteboard-chat-input` / `whiteboard-chat-send-btn` while Guest is viewing the shared board -> Guest receives it live!
   - Host collapses the chat sidebar via `whiteboard-chat-toggle-btn` (`whiteboard-canvas` expands across full width); Guest sends a reply message -> verify Host sees `whiteboard-chat-unread-badge` (`1`) and `whiteboard-chat-preview-toast`, clicks to re-open `whiteboard-chat-sidebar`, badge clears to `0`, and clicks `shared-file-pin-whiteboard-btn` inside the sidebar to pin a shared file sticky card directly onto the canvas!
   - Verify Mobile/Tablet viewport (`< 1024px`, e.g. `390x844` or `820x1180`) defaults to `whiteboard-chat-sidebar` closed so stylus/touch drawing has full canvas width, and tapping `whiteboard-chat-toggle-btn` opens the slide-over chat drawer cleanly with 0 horizontal page overflow!

### 2. Milestone M10 Semver (`v1.10.0`) & Service Worker (`nnc-shell-v15`)
Per `.agentgrid/LESSONS.md` §4:
1. Update `package.json`: `"version": "1.10.0"`.
2. Update `public/sw.js`: `const CACHE_NAME = 'nnc-shell-v15';`.
3. Update version & SW cache assertions in:
   - `tests/client/app/AppVersionBadge.test.tsx` (`/^1\.10\.\d+$/`)
   - `tests/client/pwa/pwaInstallAndSw.test.tsx` (`'nnc-shell-v15'`, plus verify stale `'nnc-shell-v14'` cleanup on activate)
   - `e2e/background-playback.spec.ts` (`/^v1\.10\.0\b/`)

### 3. Documentation (`README.md`)
- Update the Collaborative Whiteboard section in `README.md` to highlight the Split-View integrated Chat/File/Reactions sidebar, unread badge, mobile drawer, quick Voice Mic controls, and 2-row compact toolbar.

---

## Constraints
- Preserve UTF-8 Vietnamese diacritics in all edited files (`.agentgrid/LESSONS.md` §6).
- Record real verification runs (`npm run typecheck`, `npm test`, `npx playwright test e2e/collaborative-whiteboard.spec.ts`, `npm run verify:ui`) via `agrid ticket evidence T-43 run ...`, attach a real Split-View Desktop screenshot (`whiteboard + right chat sidebar`) via `agrid ticket evidence T-43 file ...`, and clean temporary `dist/` and `test-results/` via `node -e "const fs=require('fs');for(const d of ['dist','test-results'])fs.rmSync(d,{recursive:true,force:true});"` before `agrid ticket submit T-43`.
- Never run `git push` or `vercel --prod`.

## Files Allowed
- `e2e/collaborative-whiteboard.spec.ts`
- `e2e/background-playback.spec.ts`
- `package.json`
- `public/sw.js`
- `tests/client/app/AppVersionBadge.test.tsx`
- `tests/client/pwa/pwaInstallAndSw.test.tsx`
- `README.md`
- (Minor E2E layout polish in `src/client/features/whiteboard/*` is permitted if uncovered by Playwright and noted on the ticket).

## Acceptance Criteria & Verification Commands
1. **Semver `v1.10.0` & Service Worker `nnc-shell-v15` Unit Gate**:
   - `package.json` version is `1.10.0`, `public/sw.js` `CACHE_NAME` is `'nnc-shell-v15'`, and `npx vitest run tests/client/app/AppVersionBadge.test.tsx tests/client/pwa/pwaInstallAndSw.test.tsx` exits `0`.
2. **Split-View Whiteboard + Chat/Voice/Pin & Unclipped Bottom Bar E2E**:
   - `npx playwright test e2e/collaborative-whiteboard.spec.ts` exits `0` with `0` console/page errors, verifying Desktop Split-View (`whiteboard-canvas` + `whiteboard-chat-sidebar` side-by-side), live chat inside Whiteboard, collapse -> unread badge & preview toast -> reopen, pin file from sidebar to board, Mobile drawer behavior, and 100% unclipped bottom toolbar buttons within viewport bounds.
3. **Full Project Quality & Full-Suite `verify:ui` Gate**:
   - `npm run typecheck && npm test` and `npm run verify:ui` both exit `0` across all unit tests and all Playwright E2E scenarios with clean worktree (`dist/` and `test-results/` absent).
