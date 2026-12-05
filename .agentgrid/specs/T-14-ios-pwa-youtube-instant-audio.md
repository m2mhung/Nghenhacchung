# Ticket T-14 Spec (BUG · High Priority) — Instant iOS Safari / Standalone PWA YouTube Audio Without Tapping YouTube IFrame Logo

## Problem Statement & Root Cause Analysis
On real iOS Safari and iOS Standalone PWA (`Add to Home Screen`), joining a room or starting a YouTube track required the user to manually tap the YouTube logo inside the embedded iframe before sound became audible.
Root causes identified in `YouTubeAdapter.ts` & `platformAudio.ts`:
1. `YouTubeAdapter` created a brand-new `YT.Player` asynchronously *after* `await joinRoom(...)` and destroyed it (`player.destroy()`) whenever switching tracks/adapters, losing iOS WebKit Transient User Activation across `await` boundaries and across songs.
2. `YouTubeAdapter.load()` called `cueVideoById(...)` (putting WebKit into `CUED = 5`) instead of `loadVideoById(...)`, omitted `autoplay: 1` in `playerVars`, and did not detect when iOS WebKit silently ignored `playVideo()` (staying in `UNSTARTED = -1` / `CUED = 5` / `PAUSED = 2` without rejecting `play()`).
3. iOS cross-origin `youtube.com` iframes do not inherit `<audio>`/`AudioContext` unlock unless `ytPlayer.playVideo()` is invoked **synchronously** inside a user `click`/`touchend` gesture on a persistent, never-reparented iframe — OR unless YouTube audio is streamed directly through a same-origin unlocked `<audio playsInline>` element!

## Strict File Boundaries (100% Isolated for Parallel Execution alongside T-12 & T-13)
- **ONLY create/modify**:
  - `src/server/youtubeAudioStream.ts`
  - `api/youtube-audio.ts`
  - `src/server/index.ts` (mount `GET /api/youtube-audio`)
  - `e2e/vercelStatelessServer.ts` (if `api/*.ts` routes are explicitly listed there, register `/api/youtube-audio` so stateless Vercel E2E also serves it!)
  - `src/client/lib/platformAudio.ts`
  - `src/client/features/player/adapters/YouTubeAdapter.ts`
  - `tests/server/youtubeAudioStream.test.ts`
  - `tests/client/player/iosYouTubeAutoplay.test.ts`
  - `e2e/ios-youtube-autoplay.spec.ts`
- **DO NOT touch** `src/client/App.tsx`, `src/client/main.tsx`, `src/client/features/comms/**`, `src/client/features/player/PlayerWorkspace.tsx`, `src/client/features/player/useSyncedPlayback.ts`, `src/client/features/sleep-timer/**`, `e2e/listen-together.spec.ts`, `scripts/verify-ui.mjs`, or `package.json`! (`T-12` and `T-13` are running in parallel on those files!)

## Dual-Layer Solution Requirements

### Layer 2 (Primary on iOS / Mobile / Standalone PWA + Lock-Screen Audio): Direct `<audio playsInline>` YouTube Audio Stream with Instant Fallback
1. **Backend & Vercel Serverless Audio Stream Resolver (`src/server/youtubeAudioStream.ts` & `api/youtube-audio.ts`)**:
   - Strict validation: `videoId` MUST match `/^[A-Za-z0-9_-]{11}$/` (`400` otherwise).
   - Resolves direct audio-only stream URL (`audio/mp4` `m4a` preferred for iOS Safari native decoding, fallback `audio/webm`) using 0-cost Node.js strategies with short timeouts (`<= 3500ms`, injectable `fetchFn` for unit/E2E tests):
     - Queries YouTube Innertube player endpoint (`https://www.youtube.com/youtubei/v1/player`, trying mobile/Android/IOS/TV embedded client contexts) for direct unciphered adaptive audio `itag` (`140` `audio/mp4`, `139`, `251`, `250`), with optional public Piped API JSON fallback (`https://pipedapi.kavin.rocks/streams/${videoId}`) if Innertube declines datacenter IP.
     - Validates the resolved upstream media URL through `validateSafeExternalUrl` (`audioProxy.ts` DNS-pinned SSRF protection!) and streams bytes with full HTTP `Range` (`200` / `206 Partial Content`, `Accept-Ranges: bytes`, `Content-Type: audio/mp4`)!
     - `api/youtube-audio.ts`: Vercel Fluid Compute Node.js Serverless Function using **named export** `export async function GET(request: Request): Promise<Response>`, Web `ReadableStream`, `console.error` logging, NO `runtime = 'edge'`, NO `export default`, NO `fs.writeFile`.
     - If YouTube blocks extraction or video is restricted, returns clean `502 { ok: false, fallback: 'iframe', error: ... }` within `<= 3.5s` so the client immediately switches to **Layer 1**!
2. **Persistent Pre-Unlocked Native `<audio playsInline>` Pool (`src/client/lib/platformAudio.ts`)**:
   - Maintain a singleton unlocked `HTMLAudioElement` (`playsInline = true`, `playsinline="true"`, `webkit-playsinline="true"`, `preload="auto"`) AND a **synchronous gesture callback registry** `registerSyncGestureUnlock(cb: () => void): () => void`.
   - **CRITICAL SYNCHRONOUS RULE**: At the very top of `unlockPlatformAudio()` — **synchronously BEFORE any `await` or `.then()`** — invoke:
     1. `ctx.resume()` + 1-sample silent buffer start,
     2. Prime the shared native `<audio>` element if idle (silent tiny WAV data URI `.play()` then `.pause()`, marking it gesture-blessed on iOS Safari/PWA!),
     3. Every registered `registerSyncGestureUnlock` callback (which `YouTubeAdapter` uses to synchronously bless the singleton `YT.Player`!).
3. **Smart Hybrid `YouTubeAdapter` (`src/client/features/player/adapters/YouTubeAdapter.ts`)**:
   - **On iOS / Android / Standalone PWA (`detectPlatformCapabilities().isMobile` or standalone display-mode)** (configurable/testable):
     - Attempts **Layer 2** first via `/api/youtube-audio?videoId=${videoId}` on the gesture-blessed `<audio playsInline>` element (`playbackRate`, `volume`, `seekTo`, `currentTime`, `ended` all work natively AND keep playing when iPhone screen locks!).
     - If `/api/youtube-audio` fails/errors or times out (`> 3000ms` without `loadedmetadata`/`canplay`), **automatically and seamlessly falls back to Layer 1 (`YT.Player` singleton)** at the exact current live target timestamp without user intervention!

### Layer 1: Persistent Singleton Pre-Warmed `YT.Player` + Synchronous Gesture Unlock + 600ms Watchdog
1. **Never-Destroyed, Never-Reparented Singleton `YT.Player`**:
   - Eagerly preload `https://www.youtube.com/iframe_api` and keep **ONE persistent singleton `YT.Player` instance** mounted inside a fixed host `#nnc-yt-singleton-host` appended once to `document.body` (NEVER call `player.destroy()` on `YouTubeAdapter.destroy()` in production — `YouTubeAdapter.destroy()` only pauses `pauseVideo()`, hides the host via CSS `position: fixed; width: 1px; height: 1px; opacity: 0.001; pointer-events: none; left: -9999px`, and detaches adapter callbacks! Provide `resetYouTubeLoaderForTests()` to clean up between Vitest tests!).
   - **Why never reparent**: Moving an `<iframe>` in the DOM reloads it in WebKit and wipes user activation! Instead, when `YouTubeAdapter` is active in iframe mode and `container` is visible, align `#nnc-yt-singleton-host` visually with `container` (`ResizeObserver` / `getBoundingClientRect` or CSS) while keeping a `data-testid="youtube-player-frame"` marker inside `container` so existing UI/tests continue working cleanly!
   - `playerVars`: `{ playsinline: 1, autoplay: 1, controls: 0, rel: 0, modestbranding: 1, enablejsapi: 1, origin: window.location.origin }`, iframe `allow="autoplay; encrypted-media; picture-in-picture"`, `playsinline="1"`, `webkit-playsinline="true"`.
2. **Synchronous Tap Gesture Blessing**:
   - Register a `registerSyncGestureUnlock` callback in `platformAudio.ts` so whenever the user taps `"Tạo phòng"`, `"Vào phòng"`, or `"🔊 Bật âm thanh & đồng bộ ngay"`, **synchronously in the exact tap call-stack (0 `await`s!)**, if the singleton `YT.Player` is ready:
     - Call `ytPlayer.unMute()`, `ytPlayer.setVolume(...)`, and if a YouTube video is desired (`wantsPlay === true`) call `ytPlayer.playVideo()`, OR if idle on iOS prime `playVideo()` + immediate `pauseVideo()` so WebKit marks the cross-origin `YT.Player` iframe as user-activated for the entire session!
3. **`loadVideoById` (Not `cueVideoById` When Playing) + 600ms iOS State Watchdog**:
   - When switching to a new YouTube song on the existing singleton `YT.Player`: use `loadVideoById({ videoId, startSeconds })` when playing (or `cueVideoById` only if room is paused; and in `play()`, if state is `5` CUED or `-1` UNSTARTED, call `playVideo()` / `loadVideoById`!).
   - **600ms Watchdog in `play()`**: After calling `playVideo()`, check `getPlayerState()` after `650ms`: if `wantsPlay === true` and player state is STILL `-1` (`UNSTARTED`), `5` (`CUED`), or `2` (`PAUSED`) (not `1` `PLAYING` and not `3` `BUFFERING`), invoke `this.callbacks.onAutoplayBlocked?.()` AND reject the `play()` promise with `DOMException('YouTube iOS autoplay blocked', 'NotAllowedError')` so `PlayerWorkspace` immediately surfaces the 1-tap `"🔊 Bật âm thanh & đồng bộ ngay"` button (`data-testid="unlock-audio-btn"`)!

## Acceptance Criteria
1. `npm run typecheck`, `npm run build`, `npm test`, and `npm run verify:ui` all exit `0`.
2. Vitest suites (`tests/server/youtubeAudioStream.test.ts` & `tests/client/player/iosYouTubeAutoplay.test.ts`) verify:
   - `GET /api/youtube-audio` rejects invalid `videoId` (`400`), streams `200`/`206` audio bytes when upstream succeeds, enforces SSRF check, and returns fast `502` fallback when upstream blocks.
   - `unlockPlatformAudio()` executes synchronous unlock callbacks **before** any `await` tick.
   - Singleton `YT.Player` persists across `YouTubeAdapter.destroy()` -> next `YouTubeAdapter` track load without re-creating the iframe, uses `loadVideoById`, triggers `onAutoplayBlocked` / `NotAllowedError` after ~650ms if stuck in `-1`/`5`/`2` on iOS, and seamlessly falls back from Layer 2 `<audio>` to Layer 1 `YT.Player` if `/api/youtube-audio` returns `502`.
3. Playwright E2E (`e2e/ios-youtube-autoplay.spec.ts`) on iPhone Safari / Standalone PWA viewport (`390x844`, iOS Safari UA) verifies:
   - Joining a room already playing a YouTube track starts audible playback immediately after tapping `"Vào phòng & Bật âm thanh"` **without** clicking inside any YouTube iframe, survives mobile tab switching (`Nghe nhạc` <-> `Trò chuyện`), and auto-plays the next YouTube track in queue (`0` console/page errors)!
4. `git diff --name-only main...HEAD` touches ONLY the files listed in Strict File Boundaries above.
