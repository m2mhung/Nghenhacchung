# T-47: Milestone M11 Real-Browser `AudioWorklet` + WebRTC P2P Playwright E2E (`e2e/rust-wasm-voice-dsp.spec.ts`), Semver `v1.11.0` + SW `nnc-shell-v16` & Docs

## Goal
Complete **Milestone M11 (Rust → WebAssembly `AudioWorklet` Real-Time Mic Noise Suppression & Automatic Voice Leveling)** with multi-browser Chromium Playwright E2E verification across both `Socket.IO` and `Vercel Serverless P2P` (`npm run verify:ui`), precache `/assets/voice-dsp.wasm` and `/assets/voice-dsp-worklet.js` in PWA Service Worker `nnc-shell-v16`, bump semver to `v1.11.0`, and document the Rust WASM Voice DSP architecture in `README.md`.

## Dependencies
- Requires **T-45** and **T-46** merged into `main`.

## Detailed Technical Specification

### 1. Real-Browser Chromium `AudioWorklet` + WebRTC E2E (`e2e/rust-wasm-voice-dsp.spec.ts`)
Create `e2e/rust-wasm-voice-dsp.spec.ts` (`0` `console.error`, `0` `pageerror`):
1. **Zero `COOP/COEP` Header & Single-Threaded WASM Worklet Verification**:
   - Assert HTTP response headers on `/` and `/assets/voice-dsp.wasm` do **NOT** set `cross-origin-embedder-policy` or `cross-origin-opener-policy` (confirming YouTube & SoundCloud `<iframe>` embeds remain 100% unblocked!).
2. **Live 2-Browser WebRTC Call with Real `AudioWorkletNode` + `voice-dsp.wasm` (`Socket.IO` & `Vercel P2P`)**:
   - Host (`"Minh"`) and Guest (`"Lan"`) join the same room (with background demo WAV playing) and both join WebRTC Voice Chat (`voice-join-btn`) using Chromium's simulated audio capture.
   - Verify `voice-dsp-toggle-btn` has `aria-pressed="true"` by default and `voice-dsp-status` confirms active **`Rust WASM`** worklet mode (`wasm-worklet`, not fallback!).
   - Verify WebRTC peer connection reaches `connectedCount === 1` on both peers and remote audio stream is actively received while background music continues uninterrupted.
   - **Live Mid-Call Toggle (Both in `VoiceChatBar` and inside `WhiteboardModal`)**:
     - Host toggles `voice-dsp-toggle-btn` OFF -> ON mid-call -> verify `connectedCount` stays `1` (zero WebRTC drop!) and `localStorage` `'nnc_voice_dsp_enabled'` updates.
     - Host opens `WhiteboardModal` and toggles `whiteboard-voice-dsp-toggle-btn` mid-call -> verify `voice-dsp-toggle-btn` stays synchronized and WebRTC Voice remains connected!
   - **T-26 Post-Voice Music Volume Recovery Invariant**:
     - Host clicks Leave Voice -> verify background music continues playing at 100% user volume (`paused === false`) with `0` console/page errors!
   - Also run a concise 2-peer `Vercel Serverless P2P` (`?transport=p2p-local`, `0` `/socket.io` requests) Voice + Rust WASM `AudioWorklet` check confirming 100% Vercel serverless compatibility!

### 2. PWA Service Worker Precache (`nnc-shell-v16`) & Semver `v1.11.0`
1. Update `public/sw.js`:
   - Bump `const CACHE_NAME = 'nnc-shell-v16';`.
   - Add `'/assets/voice-dsp.wasm'` and `'/assets/voice-dsp-worklet.js'` to `PRECACHE_SHELL_URLS` so installed PWAs cache the Rust WASM Voice DSP engine immediately on install!
2. Update `package.json`: `"version": "1.11.0"`.
3. Update version & SW cache assertions in:
   - `tests/client/app/AppVersionBadge.test.tsx` (`/^1\.11\.\d+$/`)
   - `tests/client/pwa/pwaInstallAndSw.test.tsx` (`'nnc-shell-v16'` + stale `'nnc-shell-v15'` cleanup + mock `/assets/voice-dsp.wasm` & `/assets/voice-dsp-worklet.js` in precache harness if needed)
   - `e2e/background-playback.spec.ts` (`/^v1\.11\.0\b/`)

### 3. Documentation (`README.md`)
- Document **Khử ồn Mic & Cân bằng tiếng nói thời gian thực bằng Rust → WebAssembly (`AudioWorklet` — Milestone M11)**: single-threaded `#[no_std]` Rust DSP (`85 Hz` rumble cut, adaptive Wiener noise suppression, speech-gated AGC + `-1 dBFS` soft-knee limiter), zero server cost, zero `COOP/COEP` impact on YouTube/SoundCloud, live mid-call toggle, and `npm run build:wasm`.

---

## Constraints
- Preserve UTF-8 Vietnamese diacritics (`.agentgrid/LESSONS.md` §6).
- Record real verification runs (`npm run build:wasm`, `npm run typecheck`, `npm test`, `npx playwright test e2e/rust-wasm-voice-dsp.spec.ts`, `npm run verify:ui`) via `agrid ticket evidence T-47 run ...`, attach a real Chromium screenshot showing active `Rust WASM` Voice DSP status via `agrid ticket evidence T-47 file ...`, and clean temporary `dist/` and `test-results/` via `node -e "const fs=require('fs');for(const d of ['dist','test-results'])fs.rmSync(d,{recursive:true,force:true});"` before `agrid ticket submit T-47`.
- Never run `git push` or `vercel --prod`.

## Files Allowed
- `e2e/rust-wasm-voice-dsp.spec.ts` (new)
- `e2e/background-playback.spec.ts`
- `package.json`
- `public/sw.js`
- `tests/client/app/AppVersionBadge.test.tsx`
- `tests/client/pwa/pwaInstallAndSw.test.tsx`
- `README.md`
- `src/client/features/whiteboard/collaboration.tsx` (polish `whiteboard-voice-dsp-toggle-btn`: remove `'wb-speaking'` opacity-pulse class so active `aria-pressed="true"` stays high-contrast mint `#74ebc8`/`#082c26`, and separate dB text with ` · ` so inline-flex never collapses `"Khử ồn0 dB"`)
- (Minor E2E integration polish in `src/client/features/comms/*` or `public/assets/voice-dsp-worklet.js` is permitted if uncovered by Playwright and noted on the ticket).

## Acceptance Criteria & Verification Commands
1. **Semver `v1.11.0`, SW `nnc-shell-v16` Precache & Rust WASM Rebuild Gate**:
   - `node scripts/build-voice-dsp-wasm.mjs` exits `0`, `package.json` version is `1.11.0`, `public/sw.js` `CACHE_NAME` is `'nnc-shell-v16'` precaching `/assets/voice-dsp.wasm` & `/assets/voice-dsp-worklet.js`, and `npx vitest run tests/client/app/AppVersionBadge.test.tsx tests/client/pwa/pwaInstallAndSw.test.tsx` exits `0`.
2. **Real-Browser `AudioWorklet` + WebRTC Voice DSP E2E (`Socket.IO` + `Vercel P2P`)**:
   - `npx playwright test e2e/rust-wasm-voice-dsp.spec.ts` exits `0` with `0` console/page errors, verifying `wasm-worklet` mode active in real Chromium, `0` `COOP/COEP` headers, live mid-call toggling in both `VoiceChatBar` and `WhiteboardModal` without dropping WebRTC peers, and 100% post-Voice audio volume recovery.
3. **Full Project Quality & Full-Suite `verify:ui` Gate**:
   - `npm run typecheck && npm test` and `npm run verify:ui` both exit `0` across all unit tests and all Playwright E2E scenarios with clean worktree (`dist/` and `test-results/` absent).
