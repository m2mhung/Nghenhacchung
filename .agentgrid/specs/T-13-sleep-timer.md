# Ticket T-13 Spec — Sleep Timer ("Hẹn giờ tắt chương trình" 🌙) with Smooth Fade-Out & Local-Only Shutdown

## Context & Goal
Add a sleek, mobile- and desktop-friendly **Sleep Timer (`🌙 Hẹn giờ tắt`)** feature so users listening to music at night on their phone or computer can schedule automatic local app shutdown after a preset duration, custom minutes, or at the end of the currently playing song — **without** pausing or disrupting music playback for other friends still awake in the shared room!

Read `.agentgrid/FEATURES.md`, `src/client/main.tsx`, `src/client/features/player/PlayerWorkspace.tsx`, and `src/client/features/player/useSyncedPlayback.ts` before starting.

## Strict File Boundaries (Parallel Worktree Safety with T-12)
- **ONLY create/modify**:
  - `src/client/features/sleep-timer/**` (`SleepTimerContext.tsx`, `SleepTimerControl.tsx`, `SleepShutdownScreen.tsx`, `index.ts`)
  - `src/client/main.tsx` (wrap `<RoomProvider><App /></RoomProvider>` inside `<SleepTimerProvider>`)
  - `src/client/features/player/PlayerWorkspace.tsx`
  - `src/client/features/player/useSyncedPlayback.ts`
  - `tests/client/sleep-timer/sleepTimer.test.tsx`
  - `e2e/sleep-timer.spec.ts` (Playwright automatically runs all `e2e/*.spec.ts` during `npm run verify:ui` using `process.env.VERIFY_UI_BASE_URL` or spawning an ephemeral `createAppServer` fallback when run standalone via `npx playwright test e2e/sleep-timer.spec.ts`!)
- **DO NOT touch** `src/client/App.tsx`, `src/client/features/comms/ChatBox.tsx`, `tests/client/app/App.test.tsx`, `e2e/listen-together.spec.ts`, `scripts/verify-ui.mjs`, or `package.json`! (`T-12` is running in parallel on those exact files!)

## Functional & Technical Requirements

### 1. Sleep Timer UI (`src/client/features/sleep-timer/SleepTimerControl.tsx`)
Render a compact, touch-friendly (`min-h-[40px]` / `44px` on mobile) `🌙 Hẹn giờ tắt` trigger button (`data-testid="sleep-timer-btn"`) inside `PlayerWorkspace` header bar (visible on both Mobile & Desktop):
- When active, the trigger pill highlights in indigo/violet and displays the live countdown **`mm:ss`** (`data-testid="sleep-timer-countdown"`, e.g. `🌙 14:58`, or `🌙 Hết bài` when in end-of-track mode).
- Clicking opens a clean popover/modal (`data-testid="sleep-timer-popover"`) with:
  - **Quick presets**: `15p` (`data-testid="sleep-preset-15"`), `30p` (`sleep-preset-30`), `45p` (`sleep-preset-45`), `60p` (`sleep-preset-60`), `90p` (`sleep-preset-90`).
  - **"Hết bài đang phát"** (`data-testid="sleep-end-of-track-btn"`): triggers shutdown right when the currently playing song finishes!
  - **Custom minutes input** (`data-testid="sleep-custom-minutes-input"`, accepts decimal/fractional minutes like `0.1` for fast E2E testing up to `480` minutes, or integer minutes `1..480`) + `"Bắt đầu"` (`data-testid="sleep-custom-start-btn"`). Also support a programmatic/URL or `window.__nncStartSleepTimerSec(seconds)` helper if helpful, while keeping real UI controls testable!
  - **Active timer actions** (shown when timer is running):
    - **`+5 phút`** (`data-testid="sleep-add-5m-btn"`): adds `300` seconds to remaining countdown (or switches from `end-of-track` to `5:00`).
    - **`Huỷ hẹn giờ`** (`data-testid="sleep-cancel-btn"`): cancels timer immediately and restores `sleepFadeFactor = 1.0`.

### 2. Smooth Volume Fade-Out & Safe Local-Only Shutdown (`SleepTimerContext.tsx` & `<SleepShutdownScreen />`)
- **Smooth Fade-Out in Final 5 Seconds**:
  - During the last `5` seconds of countdown (`0 < remainingSec <= 5`), smoothly ramp `sleepFadeFactor` from `1.0` down to `0.0` (`remainingSec / 5`, updated every `200ms`).
  - In `useSyncedPlayback.ts`, multiply `effectiveVolume = computeEffectiveVolume(userVolume, audioDuckingFactor) * sleepFadeFactor` so HTML5 Audio, YouTube, SoundCloud, and Tab Stream fade out gently before shutdown!
- **End-of-Track Mode (`mode === 'end-of-track'`)**:
  - Records the `trackId` active when enabled. When the local adapter fires `onEnded` (or `playback.currentTrack` changes after finishing), **triggers local Sleep Shutdown immediately BEFORE/INSTEAD OF continuing playback**, and **MUST NOT emit `playback:pause`** to the room! (Other users in the room still advance/listen normally!)
- **What Happens at Shutdown (`isSleeping === true`)**:
  1. **CRITICAL ROOM SAFETY**: **NEVER** emit `playback:pause`, `playback:seek`, or `queue:*` to the server/P2P room! Other participants who are still awake in the room MUST continue hearing their music without interruption!
  2. Clear `navigator.mediaSession.playbackState = 'none'` and `navigator.mediaSession.metadata = null` (wrapped in `try/catch`).
  3. Best-effort `try { window.close(); } catch {}` for standalone PWA windows.
  4. `<SleepTimerProvider>` in `main.tsx` **unmounts `<RoomProvider><App /></RoomProvider>`** and renders `<SleepShutdownScreen />` (`data-testid="sleep-shutdown-screen"`):
     - Because `<RoomProvider><App /></RoomProvider>` unmounts, all `<audio>` elements, YouTube/SoundCloud iframes, microphone `MediaStreamTrack`s, WebRTC `RTCPeerConnection`s, and `Socket.IO` / `PeerJS` P2P connections are **100% destroyed and disconnected** (`0` sound, `0` mic active, `0` network/CPU battery drain!).
     - Displays a calm, ultra-dark rest screen (`bg-[#05060b]`) with moon emblem, heading **`"🌙 Đã tự động tắt chương trình theo hẹn giờ"`**, subtext confirming audio, microphone & room connections have been turned off to save battery, and a prominent 1-tap button **`"Mở lại chương trình"`** (`data-testid="wake-from-sleep-btn"`).
     - Clicking `"Mở lại chương trình"` resets `isSleeping = false` and `sleepFadeFactor = 1.0`, cleanly remounting `<RoomProvider><App /></RoomProvider>` (with `?room=...` preserved in URL so the user can re-enter with 1 tap if desired!).

### 3. Unit & Real-Browser Playwright E2E Tests
- **Vitest (`tests/client/sleep-timer/sleepTimer.test.tsx`)**:
  - Presets (`15p`, `30p`, `45p`, `60p`, `90p`), custom minutes, `+5 phút` extension, and `Huỷ hẹn giờ` (restoring `sleepFadeFactor = 1`).
  - Smooth fade-out (`sleepFadeFactor` scales linearly `1.0 -> 0.0` in final 5 seconds).
  - Countdown expiry transitions to `sleep-shutdown-screen` (`"🌙 Đã tự động tắt chương trình theo hẹn giờ"`), unmounts room/player, invokes `window.close` best-effort, and **emits ZERO `playback:pause` events** on the room socket!
  - `"Hết bài đang phát"` mode triggers shutdown when the current track ends without pausing the room.
  - Clicking `"Mở lại chương trình"` (`wake-from-sleep-btn`) restores the application UI cleanly.
- **Playwright E2E (`e2e/sleep-timer.spec.ts`)**:
  - Connects to `process.env.VERIFY_UI_BASE_URL` if set (during `npm run verify:ui`) OR boots an ephemeral `createAppServer({ port: 0 })` when run directly.
  - Launches **2 browser contexts** (`User A` with Sleep Timer + Voice Chat + playing `/demo-tracks/dem-mua-sai-gon.wav`, and `User B` listening in the same room):
    - User A starts a short custom sleep timer (e.g. `0.05` minutes = `3` seconds via `sleep-custom-minutes-input` + `sleep-custom-start-btn`), verifies `sleep-timer-countdown` appears.
    - After ~4s, asserts User A shows `sleep-shutdown-screen` (`"🌙 Đã tự động tắt chương trình theo hẹn giờ"`), User A has `0` `<audio>` elements playing and `online-count` on User B drops from `2` to `1` (proving User A's socket & WebRTC voice cleanly disconnected!), **AND User B's `<audio>` is STILL actively playing (`paused === false`)**!
    - User A clicks `wake-from-sleep-btn` -> returns cleanly to onboarding/room entry screen with `0` console errors and `0` page errors!

## Acceptance Criteria
1. `npm run typecheck`, `npm run build`, `npm test`, and `npm run verify:ui` all exit `0`.
2. Vitest suite `tests/client/sleep-timer/sleepTimer.test.tsx` passes covering presets, custom minutes, `+5 phút`, cancel, 5s volume fade-out, `"Hết bài đang phát"`, local shutdown screen, wake-up button, and zero `playback:pause` emitted to room.
3. Playwright E2E `e2e/sleep-timer.spec.ts` passes with 2 real browsers proving User A shuts down completely (`0` audio, disconnected from room) while User B's music keeps playing uninterrupted, with `0` console/page errors.
4. `git diff --name-only main...HEAD` touches ONLY the files listed in Strict File Boundaries above.
