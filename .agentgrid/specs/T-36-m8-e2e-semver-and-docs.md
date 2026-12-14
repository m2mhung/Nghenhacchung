# Ticket T-36 Spec — Milestone M8 Playwright E2E Verification, Semver v1.8.0 + SW nnc-shell-v13 & Background Playback Documentation

## Context & Goal
Complete Milestone M8 (`owner-bg-playback-2026-12-14-001`) after `T-34` and `T-35` are merged into `main`:
1. Add a real-browser Playwright E2E test suite `e2e/background-playback.spec.ts` proving background/hidden-tab playback continuity, glitchless foreground wake, authoritative server & P2P track-end auto-advance while clients are hidden, 2-layer YouTube & SoundCloud `<audio>` background playback + iframe fallback indicator, lock-screen `MediaSession` local interruption recovery, and Screen Wake Lock + Sleep Timer teardown integration.
2. Bump application version to `1.8.0` (`package.json`) and PWA Service Worker cache to `nnc-shell-v13` (`public/sw.js`) per `LESSONS.md` §4.
3. Update `README.md` with a clear Vietnamese Background & Lock-Screen Playback Support Matrix and honest Browser/OS Limitations section.
4. Pass the full verification gate (`npm run typecheck && npm test && npm run verify:ui`) with 0 console/page errors.

Read `.agentgrid/RULES.md`, `.agentgrid/LESSONS.md`, and `.agentgrid/specs/M8-background-playback-feasibility.md` before starting.
Remember: run `agrid ticket restate T-36 --note "..."` before coding, record test & real-app screenshot/E2E evidence via `agrid ticket evidence T-36 ...`, clean up temporary `dist/` and `test-results/` directories before `agrid ticket submit T-36` (per `LESSONS.md` §1), and commit cleanly on git.

## Files & Areas to Create / Touch
- `e2e/background-playback.spec.ts` (new Playwright E2E suite — automatically picked up by `playwright.config.ts` & `npm run verify:ui`)
- `package.json` (`"version": "1.8.0"`)
- `public/sw.js` (`CACHE_NAME = 'nnc-shell-v13'`)
- `tests/client/app/AppVersionBadge.test.tsx` & `tests/client/pwa/pwaInstallAndSw.test.tsx` (update version/cache expectations if pinned to `1.7.0` / `nnc-shell-v12`)
- `README.md` (add Background & Lock-Screen Playback guide + Browser/OS Limitations table)

## Detailed Technical Requirements

### 1. Real-Browser Playwright E2E Suite (`e2e/background-playback.spec.ts`)
Verify with zero `console.error` / `pageerror`:
1. **Hidden-Tab / Screen-Lock Playback Continuity, Glitchless Wake & Authoritative Auto-Advance (`Socket.IO` & `Vercel Stateless P2P`)**:
   - Host & Guest join the same room and start Track 1 (short synthesized stereo WAV `durationSec: 3` or demo WAV, with Track 2 queued next).
   - Transition Guest (and Host) into simulated background/locked state (`visibilityState = 'hidden'` + `visibilitychange` event). Verify `<audio data-testid="html5-audio-element">` continues playing (`paused === false`) and `bg-playback-status` displays `🎧 Chạy nền` (`data-layer="audio"`).
   - Return Guest to `'visible'` while audio is still playing in sync (`drift < 0.35s`): verify `seeking` count did NOT increment on wake (0 audible stutter!).
   - Suppress client `playback:ended` emissions while both tabs are hidden and let Track 1 reach `durationSec + 1.5s`: verify authoritative auto-advance automatically transitions both Host & Guest to Track 2 on the same pre-unlocked `<audio>` element (`paused === false`) in both `Socket.IO` mode and `Vercel Stateless P2P` (`?transport=p2p-local`) mode!
2. **SoundCloud & YouTube 2-Layer `<audio>` Background Stream + IFrame Fallback & Desktop Force-Audio Toggle**:
   - Mobile iPhone/Android UA context: play a SoundCloud track with `/api/soundcloud-audio` mocked with byte-range WAV/MP3 -> verify `bg-playback-status` has `data-layer="audio"` and plays via `audio[data-testid="youtube-direct-audio"]`; when `/api/soundcloud-audio` returns `502 { ok: false, fallback: 'iframe' }`, verify seamless fallback to `soundcloud-player-iframe` with `data-layer="iframe"`.
   - Desktop context: click `bg-playback-status` on a YouTube/SoundCloud track to toggle `forceBackgroundAudio` from `data-layer="iframe"` to `data-layer="audio"` without losing playback position!
3. **Lock-Screen `MediaSession` Local Interruption Recovery in Locked `host-dj-only` Room**:
   - Host switches room to `host-dj-only`. Guest (`member`) has local `<audio>` paused externally (simulating an incoming iOS phone call / alarm while room `isPlaying` stays `true`). Triggering Guest's registered `navigator.mediaSession` `'play'` handler immediately seeks Guest's `<audio>` to the room's live timestamp and resumes playback (`paused === false`) without needing Host/DJ permission!
4. **Screen Wake Lock (`wake-lock-toggle`) & Sleep Timer Complete Teardown**:
   - Stub `navigator.wakeLock.request('screen')` cleanly in Playwright init script; open `#room-header-controls` (`header-menu-btn` on `375px` mobile viewport), toggle `wake-lock-toggle` ON (`aria-pressed="true"`), simulate `visibilityState: 'hidden'` -> sentinel release -> `visibilityState: 'visible'` and verify automatic re-acquisition; then trigger Sleep Timer shutdown and verify Wake Lock sentinel is released AND `document.querySelectorAll('audio').length === 0`.

### 2. Semver `v1.8.0` & Service Worker `nnc-shell-v13` (`LESSONS.md` §4)
- Update `"version": "1.8.0"` in `package.json`.
- Update `const CACHE_NAME = 'nnc-shell-v13';` in `public/sw.js` (preserving `transformers-cache` whitelist behavior).
- Update any pinned version/cache assertions in `tests/client/app/AppVersionBadge.test.tsx` and `tests/client/pwa/pwaInstallAndSw.test.tsx`.

### 3. Honest Documentation in `README.md`
- Add a concise Vietnamese section **"Phát nhạc chạy nền & Màn hình khoá (Background Playback & Giới hạn trình duyệt)"** summarizing:
  - What works with screen off / app switched (MP3/WAV/Upload/P2P files, YouTube Layer-2 `<audio>`, SoundCloud Layer-2 `<audio>`, MediaSession lock-screen controls, authoritative queue auto-advance, Desktop `"🎧 Chạy nền"` toggle, and `"🔆 Giữ sáng màn hình"` Wake Lock).
  - Hard browser/OS limits (YouTube/SoundCloud IFrame fallback when upstream direct-audio extraction is blocked by YouTube datacenter IP checks or SoundCloud Go+/HLS-only DRM; mobile browsers lacking `getDisplayMedia` for broadcasting Tab audio; iOS WebKit suspending background WebRTC `tab-stream` / voice sockets after several minutes of deep lock).

## Acceptance Criteria (All Must Pass & Have Recorded Evidence)
1. `npm run typecheck` and `npm run build` exit `0`, with `AppVersionBadge` rendering `v1.8.0` and `public/sw.js` using `nnc-shell-v13`.
2. `npm test` (`vitest run`) exits `0` across all test files.
3. `npx playwright test e2e/background-playback.spec.ts` and full `npm run verify:ui` exit `0` with `0` console errors and `0` page errors across all E2E suites (including `player-workspace-mobile-layout.spec.ts`, `soundcloud-playback.spec.ts`, `ios-youtube-autoplay.spec.ts`, and `sleep-timer.spec.ts`).
