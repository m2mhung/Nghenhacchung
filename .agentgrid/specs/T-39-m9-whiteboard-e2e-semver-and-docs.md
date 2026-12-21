# T-39: Milestone M9 Multi-Browser Playwright E2E Verification (`Socket.IO` + `Vercel P2P`), Semver `v1.9.0` + SW `nnc-shell-v14` & Documentation

## Goal
Complete **Milestone M9 (Collaborative Meeting Whiteboard & Team File Sharing)** with end-to-end multi-browser Playwright verification across **both** Stateful `Socket.IO` and Stateless `Vercel Serverless P2P` (`npm run verify:ui`), bump the application semver to `v1.9.0` with Service Worker cache `nnc-shell-v14`, and document the interactive Whiteboard & Team File Sharing capabilities in `README.md`.

## Scope & Detailed Specification

### 1. Multi-Browser Playwright E2E Suite (`e2e/collaborative-whiteboard.spec.ts`)
Create `e2e/collaborative-whiteboard.spec.ts` (following the exact `VERIFY_UI_BASE_URL` / `VERIFY_UI_SERVERLESS_URL` / standalone server fallback conventions used in `e2e/voice-meeting-notes.spec.ts` and `e2e/background-playback.spec.ts`, asserting `0` `console.error` and `0` `pageerror` throughout!):

1. **Scenario 1 — Multi-Device Collaborative Drawing (Mouse + Stylus/Pen + Palm Guard), Room-Wide Share, Sticky Q&A/Ideas, Team File Sharing & Uninterrupted Audio (`Socket.IO`)**:
   - Desktop Host (`1280x800`, `"Minh"`) creates a room and starts playing a demo WAV track; Tablet/Mobile Guest (`820x1180` or `390x844`, `"Lan"`) joins the same room.
   - Verify audio playback is actively advancing (`currentTime > 0`) on Host & Guest.
   - **Team File Sharing (`Socket.IO`)**:
     - Host sends a PDF/Markdown document (`ke-hoach-hop-nhom.pdf` or `.md`) and a PNG diagram image (`so-do-kien-truc.png`) via `chat-file-input` (or `whiteboard-send-file-btn`).
     - Verify Guest immediately receives both `shared-file-card` attachments in chat (with inline `shared-file-image-preview` for the PNG and working `shared-file-download-btn` returning `200` with `X-Content-Type-Options: nosniff`), and sees `open-team-files-btn` count badge (`2`) opening `team-files-vault-modal`!
   - **Room-Wide Board Share ("Chia sẻ bảng mọi người đều thấy") & Allowing Participation**:
     - Host opens Whiteboard (`open-whiteboard-header-btn` or `open-whiteboard-comms-btn`) and clicks `whiteboard-share-room-btn` (`📢 Chia sẻ cho cả phòng`) -> verify Guest's browser **automatically opens `whiteboard-modal` (`role="dialog" aria-modal="true"`)** without Guest having clicked anything, while background audio continues uninterrupted on both!
     - Guest clicks `whiteboard-close-btn` to minimize temporarily -> verify `whiteboard-live-shared-banner` appears in Guest's room workspace -> Guest clicks it to re-open the shared Whiteboard!
   - **Mouse + Stylus (`pointerType: 'pen'`) Drawing & Palm-Rejection**:
     - Host draws a freehand stroke with mouse on `whiteboard-canvas` -> verify stroke element syncs in real time to Guest's board state.
     - Guest enables `whiteboard-pen-only-toggle` (`Chỉ bút cảm ứng`), dispatches a `'touch'` drag on `whiteboard-canvas` (verify NO stray stroke is added — palm rejected!), then dispatches a `'pen'` stylus stroke with variable `pressure` (`0.3` -> `0.85`) -> verify the stylus stroke is drawn and synced to Host!
   - **Idea & Q&A Sticky Cards + Voting + Inline Answer + Push to Meeting Minutes**:
     - Guest posts a `❓ Thắc mắc` sticky card (`"Làm sao chốt kiến trúc P2P cho buổi họp?"`) and a `💡 Ý tưởng` card (`"Dùng bảng trắng vẽ sơ đồ luồng trực tiếp"`).
     - Host sees both sticky cards appear live, clicks `whiteboard-sticky-vote-btn` (`👍 1` -> `👍 2`), types an answer (`"Đã có đồng bộ WebRTC DataChannel 2 chiều"`) into `whiteboard-sticky-answer-input`, saves & marks `✅ Đã giải đáp`, and clicks `whiteboard-push-to-minutes-btn` -> close whiteboard & open Meeting Minutes (`📋 Biên bản`) to verify the whiteboard Ideas & answered Q&A entry appears in the room's meeting transcript!
   - **Board Lock (`🔒 Khoá bảng`) & PNG Export**:
     - Host sets room/board lock via `whiteboard-lock-toggle` -> Guest sees `whiteboard-locked-banner` (cannot erase Host's strokes, but CAN still click `whiteboard-sticky-vote-btn` to vote!).
     - Host triggers `whiteboard-export-png-btn` and verifies a valid `.png` download (`> 1024` bytes, valid PNG signature) is produced while background music is still playing (`paused === false`)!

2. **Scenario 2 — Stateless Vercel Serverless WebRTC P2P Whiteboard & 64KB Chunked Team File Share (`?transport=p2p-local`)**:
   - Against the stateless Vercel server (`0` `/socket.io` requests), Host (`"Minh"`) and P2P Guest (`"Hùng"`) join the same room via `?transport=p2p-local`.
   - Host draws an arrow/shape + adds a `💡 Ý tưởng` sticky card on Page 1, adds Page 2 (`whiteboard-add-page-btn`) and draws a stroke on Page 2, AND sends a `>70KB` multi-chunk team document (`tai-lieu-thiet-ke.pdf`) via `chat-file-input`!
   - Verify P2P Guest receives both whiteboard pages, elements, active page switch, AND the multi-chunk `p2p-file://` document (resolving to a downloadable `blob:` URL in `shared-file-download-btn` and `team-files-vault-modal`) over `RTCDataChannel`, AND a late-joining 3rd P2P peer (`"Mai"`) receives both the 2-page whiteboard snapshot and the replayed `p2p-file://` attachment upon joining!

### 2. Milestone M9 Semver (`v1.9.0`), Service Worker (`nnc-shell-v14`) & Unit Test Sync
Per `.agentgrid/LESSONS.md` §4:
1. Update `package.json`: `"version": "1.9.0"`.
2. Update `public/sw.js`: `const CACHE_NAME = 'nnc-shell-v14';`.
3. Update `tests/client/app/AppVersionBadge.test.tsx`: update version regex assertion to `/^1\.9\.\d+$/` (Milestone M9 version series).
4. Update `tests/client/pwa/pwaInstallAndSw.test.tsx`: update current SW cache name assertions from `'nnc-shell-v13'` to `'nnc-shell-v14'` (and verify stale `'nnc-shell-v13'` is cleaned up on activate!).

### 3. Documentation (`README.md`)
- Add a concise section in `README.md` documenting **Bảng trắng tương tác & Họp nhóm (Collaborative Whiteboard — Milestone M9)**: mouse/touch/stylus pressure & pen-only palm guard, shapes/arrows/laser pointer, `💡 Ý tưởng` / `❓ Thắc mắc` / `💬 Ý kiến` sticky cards with voting & Q&A answers, pushing cards to Meeting Minutes, PNG export, and dual-transport `Socket.IO` + `Vercel Serverless P2P` support.

---

## Constraints
- Preserve UTF-8 Vietnamese diacritics in all edited files (`.agentgrid/LESSONS.md` §6).
- Record real verification runs (`npm run typecheck`, `npm test`, `npx playwright test e2e/collaborative-whiteboard.spec.ts`, `npm run verify:ui`) via `agrid ticket evidence T-39 run ...`, attach a real whiteboard E2E screenshot via `agrid ticket evidence T-39 file ...`, and **delete temporary `dist/` and `test-results/` directories before running `agrid ticket submit T-39`** (`.agentgrid/LESSONS.md` §1).
- Never run `git push` or `vercel --prod`.

## Files Allowed
- `e2e/collaborative-whiteboard.spec.ts` (new)
- `package.json`
- `public/sw.js`
- `tests/client/app/AppVersionBadge.test.tsx`
- `tests/client/pwa/pwaInstallAndSw.test.tsx`
- `README.md`
- (If a minor E2E integration bug is uncovered in `src/client/features/whiteboard/*`, fixing it cleanly is permitted and must be noted on the ticket).

## Acceptance Criteria & Verification Commands
1. **Semver `v1.9.0` & Service Worker `nnc-shell-v14` Unit Gate**:
   - `package.json` version is `1.9.0`, `public/sw.js` `CACHE_NAME` is `'nnc-shell-v14'`, and `npx vitest run tests/client/app/AppVersionBadge.test.tsx tests/client/pwa/pwaInstallAndSw.test.tsx` exits `0`.
2. **Collaborative Whiteboard Multi-Browser E2E (`Socket.IO` + `Vercel P2P`)**:
   - `npx playwright test e2e/collaborative-whiteboard.spec.ts` exits `0` with `0` console/page errors, verifying mouse + stylus (`pointerType: 'pen'`) pressure drawing, pen-only palm rejection, Sticky Idea/Q&A voting & resolution, push-to-Meeting-Minutes, board lock, PNG export, uninterrupted background audio, and stateless P2P multi-page sync + late-joiner hydration.
3. **Full Project Quality & Full-Suite `verify:ui` Gate**:
   - `npm run typecheck && npm test` and `npm run verify:ui` both exit `0` across all unit tests and all Playwright E2E suites, and temporary `dist/` and `test-results/` are cleaned up before `agrid ticket submit T-39`.
