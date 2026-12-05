# Ticket T-8 Spec — Cross-Platform (Desktop + Mobile iOS/Android) & Vercel Serverless P2P E2E Verification

## Context & Goal
After `T-5`, `T-6`, and `T-7` merge into `main`, verify the complete, production-ready **NgheNhacChung** application end-to-end across:
1. **Desktop + Mobile (iPhone Safari viewport/UA & Android Chrome viewport/UA)** multi-device room synchronization, chat, reactions, autoplay unlock, mobile tab switching without dropping audio/WebRTC, and WebRTC P2P Voice Chat.
2. **Vercel Serverless Readiness & P2P Room Mode (`?transport=p2p` / `?transport=p2p-local` + `api/*.ts` + `vercel.json` + static `/demo-tracks/*.wav`)**, ensuring that 2 browser endpoints sync music, chat, voice chat, and share local audio files peer-to-peer WITHOUT relying on stateful server Socket.IO memory!
3. Update `README.md` with 1-click Vercel deployment & GitHub integration instructions.

## Dependencies
Requires `T-5`, `T-6`, and `T-7` merged onto `main`.

## Files & Areas to Touch
- `e2e/**`, `scripts/verify-ui.mjs`, `playwright.config.ts`
- `README.md`
- Minimal integration fixes in `src/` or `api/` ONLY if uncovered by real multi-browser Desktop + Mobile + P2P E2E runs.

## Verification Requirements (`npm run verify:ui`)
Extend `npm run verify:ui` (and Playwright E2E suite) so a single CLI command builds the app (`npm run build`, verifying `dist/client/index.html` + `dist/client/demo-tracks/*.wav` + `vercel.json` validity) and verifies:
1. **Scenario 1 — Desktop Windows/macOS Host + Mobile (iPhone 14 / Android Pixel 7 viewport & touch) Guest**:
   - Host (`1280x800` Desktop) creates room; Guest (`390x844` Mobile touch viewport with mobile UA) joins via `?room=<roomId>` invite URL.
   - Verifies mobile `mobile-tab-audio-note` on Comms tab while Desktop shows `share-tab-audio-btn`.
   - Host plays `/demo-tracks/dem-mua-sai-gon.wav` -> BOTH Desktop and Mobile `<audio>` play in sync (`< 1.0s` drift), Mobile switches between `mobile-tab-player` and `mobile-tab-comms` WITHOUT pausing `<audio>` or dropping WebRTC Voice Chat (`data-voice-connected-peers="1"`), exchanges chat & floating emoji reactions, and seeks in sync!
2. **Scenario 2 — Serverless P2P Mode (`?transport=p2p-local` / WebRTC DataChannel Coordinator)**:
   - Two independent browser contexts open `/?room=<p2pRoom>&transport=p2p-local` -> connect peer-to-peer -> sync demo track play/seek, exchange text chat, and share an uploaded `.wav` file peer-to-peer over DataChannel chunks!
3. Captures screenshots for Desktop Host, Mobile Guest Player tab, Mobile Guest Voice+Chat tab, and P2P Serverless mode in `test-results/verify-ui/`, asserts **0 console errors and 0 page errors**, and exits `0`!

## Acceptance Criteria
1. `npm run typecheck`, `npm run build`, `npm test`, and `npm run verify:ui` all exit `0`.
2. `vercel.json` and `api/*.ts` pass static verification (named `GET`/`POST` exports, Node.js runtime, `dist/client/demo-tracks/*.wav` present after build).
3. Zero console/page errors across Desktop + Mobile + P2P scenarios, with PNG screenshots saved in `test-results/verify-ui/`.
