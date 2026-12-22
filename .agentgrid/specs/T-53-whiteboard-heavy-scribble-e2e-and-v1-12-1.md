# T-53: Real-Browser Heavy Multi-Stroke Whiteboard Stress Playwright E2E (`Socket.IO` + `Vercel P2P` >120KB WebRTC DataChannel), Semver `v1.12.1` + SW `nnc-shell-v18`

## Goal
Verify T-52's fix end-to-end in real Chromium browsers (`e2e/collaborative-whiteboard.spec.ts` + full `npm run verify:ui`) using realistic **heavy multi-loop freehand scribbles (`> 120 KB` board state across `15+` continuous `250-point` strokes + simultaneous 2-peer drawing + `📢 Chia sẻ cho cả phòng` -> `🟢 Đang chia sẻ · Dừng` sync)** over both `Socket.IO` and real `Vercel Serverless P2P` (`RTCDataChannel`), and bump patch version to **`v1.12.1`** + Service Worker **`nnc-shell-v18`** for immediate live rollout!

## Dependencies
- Requires **T-52** merged into `main`.

---

## Detailed Technical Specification

### 1. Real-Browser Heavy Scribble & Simultaneous 2-Peer Stress E2E (`e2e/collaborative-whiteboard.spec.ts`)
Add a dedicated stress regression test in `e2e/collaborative-whiteboard.spec.ts` running against **both `Socket.IO` and `Vercel Serverless P2P` (`?transport=p2p-local` real Chromium `RTCPeerConnection` `RTCDataChannel`)**:
1. Host (`Minh`) and Guest (`Lan`) join the same room.
2. Host opens Whiteboard, draws **`14` continuous multi-point curved loops** (`>= 200` pointermove steps per stroke so total board state exceeds `80–120 KB` JSON!), AND Guest simultaneously draws **`4` curved strokes** from the second browser while Host toggles **`📢 Chia sẻ cho cả phòng`** (`isShared: true`).
3. Verify on **BOTH** Host and Guest browsers:
   - Guest's whiteboard modal auto-opens and **BOTH** windows show **`🟢 Đang chia sẻ · Dừng`** (`isShared === true` — never stuck on `📢 Chia sẻ cho cả phòng` as in the reported bug screenshot!).
   - Element count badge / rendered strokes reach **exact 100% parity (`18` strokes on Host === `18` strokes on Guest)**!
   - Actual `<canvas>` pixel coverage matches across peers with `0` `console.error` and `0` `pageerror`!
4. Capture a real Chromium side-by-side / peer screenshot of the heavy 18-stroke synchronized board and attach via `agrid ticket evidence T-53 file ...`.

### 2. Semver Patch `v1.12.1` & Service Worker `nnc-shell-v18`
1. Update `package.json`: `"version": "1.12.1"`.
2. Update `public/sw.js`: `const CACHE_NAME = 'nnc-shell-v18';`.
3. Update version & SW cache assertions in sync:
   - `tests/client/app/AppVersionBadge.test.tsx` (`/^1\.12\.\d+$/` — verify it passes for `1.12.1`)
   - `tests/client/pwa/pwaInstallAndSw.test.tsx` (`'nnc-shell-v18'` + stale `'nnc-shell-v17'` eviction check)
   - `e2e/background-playback.spec.ts` (`/^v1\.12\.1\b/`)

---

## Files Allowed
- `e2e/collaborative-whiteboard.spec.ts`
- `e2e/background-playback.spec.ts`
- `package.json`
- `public/sw.js`
- `tests/client/app/AppVersionBadge.test.tsx`
- `tests/client/pwa/pwaInstallAndSw.test.tsx`
- (Minor E2E integration polish in `src/client/features/whiteboard/*`, `src/client/context/RoomContext.tsx`, or `src/client/transport/p2pSocketAdapter.ts` is permitted if uncovered by the heavy Playwright stress test and noted on the ticket).

## Acceptance Criteria & Verification Commands
1. **Semver `v1.12.1` & SW `nnc-shell-v18` Unit Gate**:
   - `package.json` version is `1.12.1`, `public/sw.js` `CACHE_NAME` is `'nnc-shell-v18'`, and `npx vitest run tests/client/app/AppVersionBadge.test.tsx tests/client/pwa/pwaInstallAndSw.test.tsx` exits `0`.
2. **Real-Browser Heavy Multi-Stroke `>100KB` Whiteboard Sync Stress E2E (`Socket.IO` + `Vercel P2P`)**:
   - `npx playwright test e2e/collaborative-whiteboard.spec.ts` exits `0` with `0` console/page errors, proving 100% parity of `18` heavy multi-point strokes + `🟢 Đang chia sẻ · Dừng` state across concurrent Host & Guest drawing over real Chromium `RTCDataChannel` P2P and `Socket.IO`.
3. **Full Project Quality & Full-Suite `verify:ui` Gate**:
   - `npm run typecheck && npm test` and `npm run verify:ui` both exit `0` across all unit tests and all Playwright E2E scenarios with clean worktree (`dist/` and `test-results/` absent).
