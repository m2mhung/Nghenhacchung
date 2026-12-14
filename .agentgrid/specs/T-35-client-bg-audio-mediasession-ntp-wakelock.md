# Ticket T-35 Spec — Client Background Audio Pipeline, 2-Layer SoundCloud `<audio>`, Lock-Screen MediaSession, Throttling-Safe NTP Sync & Screen Wake Lock

## Context & Goal
Deliver the client-side background & lock-screen playback upgrades for Milestone M8 (`owner-bg-playback-2026-12-14-001`) so `NgheNhacChung` continues playing and staying synchronized when users lock their phone screen or switch apps:
1. Reuse a persistent gesture-primed `<audio playsInline>` singleton in `Html5AudioAdapter` (alongside direct YouTube/SoundCloud `<audio>`) and enforce `navigator.audioSession.type = 'playback'` outside Voice Chat so iOS Safari / Android Chrome / Standalone PWA can auto-advance from Track 1 to Track 2 even while the screen is locked — without breaking Sleep Timer's complete audio teardown (`T-16`).
2. Upgrade `SoundCloudAdapter` to a 2-Layer architecture (Layer 2 direct `<audio>` via `/api/soundcloud-audio?url=...` with 3-tier smooth `0.97x–1.03x` `playbackRate` support + automatic fallback to Layer 1 `SC.Widget` iframe), add opt-in Desktop Background Audio Mode (`nnc_force_bg_audio`, while Mobile & Standalone PWA enable Layer 2 automatically by default), and display a compact `data-testid="bg-playback-status"` pill in `PlayerWorkspace`.
3. Complete OS Lock-Screen / Notification / AirPods `navigator.mediaSession` controls (`play` with local interruption recovery even for `member` in locked `host-dj-only` rooms, `pause`, `nexttrack`, `previoustrack`, `seekbackward` `-10s`, `seekforward` `+10s`, `seekto`, and periodic 5s `setPositionState` refresh).
4. Make NTP drift correction & room connectivity resilient to background tab timer throttling (`timeupdate`-assisted drift check, rate-overshoot guard when hidden & throttled `>2.5s`, glitchless `visibilitychange` wake that does NOT hard-seek if audio is already playing within `<=0.35s`, and immediate `RoomContext` socket reconnect + `sync:ping` refresh on wake/`online`).
5. Add an optional `"🔆 Giữ sáng màn hình"` (`Screen Wake Lock API`) toggle (`data-testid="wake-lock-toggle"`) in `#room-header-controls` (`...` header menu).

Read `.agentgrid/RULES.md`, `.agentgrid/LESSONS.md`, and `.agentgrid/specs/M8-background-playback-feasibility.md` before starting.
Remember: run `agrid ticket restate T-35 --note "..."` before coding, record test/UI evidence via `agrid ticket evidence T-35 ...`, delete any temporary `dist/` or `test-results/` directories before submitting (per `LESSONS.md` §1), commit cleanly on git, and `agrid ticket submit T-35`.

## Strict File Boundaries (Parallel Worktree Safety with T-34)
- **ONLY create/modify files inside**:
  - `src/client/lib/platformAudio.ts`
  - `src/client/context/RoomContext.tsx`
  - `src/client/features/wake-lock/**` (new)
  - `src/client/features/player/**`
  - `src/client/App.tsx`
  - `src/client/i18n/**`
  - `tests/client/platform/**`
  - `tests/client/player/**`
  - `tests/client/wake-lock/**` (new)
  - `tests/client/sleep-timer/**`
- **DO NOT touch** `src/server/**`, `api/**`, `src/client/transport/**`, `e2e/**`, `package.json`, `public/sw.js`, or `README.md` (`T-34` runs in parallel on backend/transport files).

## Detailed Technical Requirements

### 1. Persistent Pre-Unlocked `<audio>` Pool & `audioSession` Playback Mode (`src/client/lib/platformAudio.ts`, `Html5AudioAdapter.ts`)
- **Persistent Pre-Unlocked HTML5 `<audio>` Singleton**:
  - In `platformAudio.ts`, maintain a persistent pre-unlocked `<audio playsInline preload="auto" crossOrigin="anonymous" data-testid="html5-audio-element">` singleton (`getSharedHtml5AudioElement()`, `acquireSharedHtml5Audio(owner: symbol)`, `releaseSharedHtml5Audio(owner: symbol)`) separate from `sharedUnlockedAudioEl` (`data-testid="youtube-direct-audio"` used by Layer-2 YouTube/SoundCloud direct streams).
  - Inside `unlockPlatformAudio()`, synchronously prime BOTH `sharedUnlockedAudioEl` AND `sharedHtml5AudioEl` (whenever idle / unowned and not yet primed) with `SILENT_WAV_DATA_URI` (`play()` -> `pause()`) strictly BEFORE any `await` tick!
  - Update `Html5AudioAdapter` (`src/client/features/player/adapters/Html5AudioAdapter.ts`) to acquire and reuse `acquireSharedHtml5Audio(this.ownerToken)` instead of creating/removing an un-blessed `document.createElement('audio')` on every adapter lifecycle. On `Html5AudioAdapter.destroy()`, remove its event listeners and call `releaseSharedHtml5Audio(this.ownerToken)` (which pauses, removes `src`, resets `playbackRate = 1`, **but keeps the blessed `<audio>` element mounted in `document.body`** ready for the next track while screen-locked!).
  - **CRITICAL (`T-16` Sleep Timer invariant)**: `teardownPlatformAudioForSleep()` and `resetPlatformAudioForTests()` MUST pause, clear `src`, and `.remove()` **ALL** shared `<audio>` elements (`youtube-direct-audio` AND `html5-audio-element`) from `document.body` and reset their primed/owner flags so `document.querySelectorAll('audio').length === 0` during `<SleepShutdownScreen />`!
- **`navigator.audioSession` Playback Guard**:
  - Track `voiceCaptureActive` inside `platformAudio.ts` (set `true` when `setPlatformAudioSessionType('play-and-record')` is called; set `false` when `recoverPlatformAudioAfterVoiceExit` or `setPlatformAudioSessionType('playback')` runs).
  - Export `ensurePlaybackAudioSession(): void`: if `!voiceCaptureActive`, sets `setPlatformAudioSessionType('playback')`. Call `ensurePlaybackAudioSession()` when starting playback in `useSyncedPlayback.ts` so iOS Safari / PWA immediately enters `AVAudioSessionCategoryPlayback` (plays through Silent switch & continues across screen lock) even if the user never entered Voice Chat!

### 2. Background Audio Mode Preference, 2-Layer `SoundCloudAdapter` & Compact Status Pill (`platformAudio.ts`, `YouTubeAdapter.ts`, `SoundCloudAdapter.ts`, `PlayerWorkspace.tsx`)
- **Background Audio Preference (`nnc_force_bg_audio` in `platformAudio.ts`)**:
  - Export `FORCE_BG_AUDIO_STORAGE_KEY = 'nnc_force_bg_audio'`, `getForceBackgroundAudio(): boolean`, `setForceBackgroundAudio(enabled: boolean): void`, `subscribeForceBackgroundAudio(listener: (enabled: boolean) => void): () => void`, and `shouldPreferDirectAudioStream(): boolean` returning `detectPlatformCapabilities().isMobile || isStandaloneDisplayMode() || getForceBackgroundAudio()`.
  - Note: By default (`nnc_force_bg_audio` unset/`'0'`), Mobile (`iOS`/`Android`) & Standalone PWA return `true` (automatic `<audio>` Layer 2), while Desktop Browser Tabs return `false` (preserving Desktop YouTube 16:9 video & `soundcloud-player-iframe` widget compatibility for existing E2E suites unless toggled ON by the user!).
  - Update `YouTubeAdapter`'s `shouldPreferDirectAudioByDefault()` to call `shouldPreferDirectAudioStream()`.
- **2-Layer `SoundCloudAdapter` (`src/client/features/player/adapters/SoundCloudAdapter.ts`)**:
  - Add `SoundCloudAdapterOptions` (`preferDirectAudio?: boolean`, `directAudioTimeoutMs?: number`, `waitForMediaMetadata?: boolean`), defaulting `preferDirectAudio` to `shouldPreferDirectAudioStream()`.
  - Add optional `getActiveLayer?(): 'none' | 'audio' | 'iframe'` and `isPaused?(): boolean` to `PlayerAdapter` in `src/client/features/player/adapters/types.ts` (implement on `Html5AudioAdapter` -> `'audio'`, `TabStreamAudioAdapter` -> `'audio'`, `YouTubeAdapter` -> `this.activeLayer`, `SoundCloudAdapter` -> `this.activeLayer`).
  - In `SoundCloudAdapter.load(track, startPositionSec)`:
    - When `this.preferDirectAudio` is `true`, first try Layer 2 (`tryLoadDirectAudioLayer`):
      - Acquire `acquireSharedUnlockedAudio(this.audioOwnerToken)`.
      - Probe `/api/soundcloud-audio?url=${encodeURIComponent(track.url)}` via `fetch(..., { method: 'GET', headers: { Range: 'bytes=0-1' }, signal })` with `3000ms` timeout (matching `YouTubeAdapter.tryLoadDirectAudioLayer`).
      - If `probeRes.ok` and `content-type` is not `application/json` and not `text/html`: attach `audioEl.src = streamUrl`, apply `playsInline`, `preservesPitch = true`, `volume`, `playbackRate`, seek to `safeStart`, set `this.activeLayer = 'audio'`, support `setPlaybackRate(rate)` & `getPlaybackRate()` (`0.97x–1.03x` smooth NTP sync!), and on runtime `<audio>` `'error'` seamlessly fall back to Layer 1 (`SC.Widget` iframe) at `this.getCurrentTime()`!
      - If probe fails / returns `404`/`422`/`502` or metadata times out, release `sharedUnlockedAudio` and fall back immediately to Layer 1 (`SC.Widget` iframe) at `safeStart + elapsedSec`!
- **Compact Background Status / Toggle Pill (`useSyncedPlayback.ts` & `PlayerWorkspace.tsx`)**:
  - Expose `activePlaybackLayer: 'none' | 'audio' | 'iframe'`, `forceBackgroundAudio: boolean`, and `toggleForceBackgroundAudio: () => void` from `useSyncedPlayback` (when `forceBackgroundAudio` toggles while a `youtube` or `soundcloud` track is loaded, reload the adapter seamlessly at live `targetPositionSec`!).
  - In `PlayerWorkspace.tsx` inside `now-playing-metadata`'s existing top badge row (`<div className="mb-1 flex flex-wrap items-center gap-1.5 sm:gap-2">`, right beside `source-badge` and `now-playing-added-by`), render a compact pill (`px-2 py-0.5 text-[11px]`):
    - `data-testid="bg-playback-status"` with `data-layer={activePlaybackLayer}`:
      - When `activePlaybackLayer === 'audio'` (or `sourceType` is `'audio' | 'upload' | 'tab-stream'`): shows `🎧 Chạy nền` (emerald/teal subtle styling; on Desktop `youtube`/`soundcloud` where `!isMobile && !isStandalone`, render as a `<button>` with `title` explaining 1-tap toggle between Background Audio `<audio>` and Embed `<iframe>`).
      - When `activePlaybackLayer === 'iframe'`: shows `🎬 Khung nhúng` (slate/amber subtle styling; on Desktop `youtube`/`soundcloud`, clicking it enables `forceBackgroundAudio = true` to switch into `🎧 Chạy nền`; on Mobile fallback, `title` notes that YouTube/SoundCloud fell back to embed iframe and suggests `"🔆 Giữ sáng màn hình"`).
    - **Layout Guard**: Keep text ultra-concise (`🎧 Chạy nền` / `🎬 Khung nhúng`) so the badge row stays compact and `now-playing-card` height does NOT grow at `375px` (`player-scrollable-lower` must remain `>= 400px` on audio tracks and `>= 220px` with YouTube video open!).

### 3. Complete Lock-Screen `MediaSession` Controls & Interruption Recovery (`platformAudio.ts`, `useSyncedPlayback.ts`)
- In `platformAudio.ts` (`SyncMediaSessionOptions` & `syncMediaSession`):
  - Add optional `onPrevious?: () => void`, `onSeekBackward?: (offsetSec: number) => void`, `onSeekForward?: (offsetSec: number) => void`, and `defaultSeekOffsetSec?: number` (default `10`).
  - Register `'play'`, `'pause'`, `'nexttrack'`, `'previoustrack'` (`null` on `tab-stream`), `'seekbackward'` (`null` on `tab-stream`, uses `details?.seekOffset ?? 10`), `'seekforward'` (`null` on `tab-stream`, uses `details?.seekOffset ?? 10`), and `'seekto'` (`null` on `tab-stream`), clearing all 7 handlers to `null` when `track === null`.
- In `useSyncedPlayback.ts`:
  - **Lock-Screen Local Interruption Resume Fix (`onPlay`)**:
    - When `onPlay` fires from OS Lock Screen / Control Center / Bluetooth headset:
      - Read `latestPb = playbackRef.current` and `adapter = adapterRef.current`.
      - If `latestPb?.currentTrack && latestPb.isPlaying`: the room is ALREADY playing (local audio was paused by an OS interruption such as a phone call, Siri, or screen lock) — immediately seek `adapter` to `computeTargetPositionSec(latestPb, clockOffsetRef.current, Date.now())` (when not `tab-stream`), call `void adapter?.play().then(() => setAutoplayBlocked(false)).catch(...)`, and **do NOT require room control permission or spam `playback:play`**!
      - If `latestPb && !latestPb.isPlaying`: kick `adapter?.play()` if unlocked and emit `socketRef.current?.emit('playback:play')`.
  - Wire `onPrevious` (seeks to `0` via `seekToPosition(0)` if `canControl` / permitted), `onSeekBackward` (`seekToPosition(Math.max(0, currentTarget - offset))`), and `onSeekForward` (`seekToPosition(dur > 0 ? Math.min(dur, currentTarget + offset) : currentTarget + offset)`).
  - Refresh `mediaSession.setPositionState` periodically every `5000ms` while `isPlaying && !adapterError` so the OS lock-screen scrubber stays accurate over long tracks.

### 4. Throttling-Safe Background NTP Drift Control & Glitchless Foreground Wake (`useSyncedPlayback.ts`, `RoomContext.tsx`)
- **In `useSyncedPlayback.ts`**:
  - Run drift evaluation via a shared helper invoked both by `setInterval(..., 1000)` AND by `onTimeUpdate` (throttled so drift checks run at most once per `900ms`), ensuring active `<audio>` hardware `timeupdate` events maintain sync even when `setInterval` is throttled in background tabs.
  - **Rate-Overshoot Guard when Hidden & Throttled**:
    - Track `lastDriftEvalAtMsRef`. When `typeof document !== 'undefined' && document.visibilityState === 'hidden'` and `prevEvalAt > 0 && now - prevEvalAt > 2500`:
      - Reset `playbackRate` to `baseRate` (`1.0x`) so a `0.97x`/`1.03x` nudge is never left latched across a 60-second background timer throttle!
      - Only call `adapter.seekTo(targetSec)` while hidden & throttled if `Math.abs(localSec - targetSec) > 1.2`.
  - **Glitchless Foreground Wake (`visibilitychange` & `pageshow`)**:
    - In `resumeIfNeeded()`: when `document.visibilityState === 'visible'`, inspect `paused = adapter.isPaused?.() ?? false` and `driftSec = Math.abs(adapter.getCurrentTime() - targetSec)`.
    - If `!paused && driftSec <= 0.35`: **do NOT call `adapter.seekTo(targetSec)`** (0 audio stutter when unlocking phone or switching tabs while background `<audio>` is already playing smoothly!).
    - If `paused || driftSec > 0.6`: reset `playbackRate` to `baseRate` and `adapter.seekTo(targetSec)`. Always call `adapter.play()` if `paused`.
- **In `src/client/context/RoomContext.tsx`**:
  - Add listeners for `document` `'visibilitychange'` (when `'visible'`) and `window` `'online'`:
    - If `activeJoinRef.current` is active and `!sock.connected`, call `sock.connect()`.
    - If `sock.connected`, immediately trigger `sendClockPing(sock)` and a `250ms` follow-up `sendClockPing(sock)` (cleaned up safely on unmount) so NTP `clockOffsetMs` refreshes right after waking from screen lock or Wi-Fi/4G handoff.

### 5. Optional Screen Wake Lock Toggle (`src/client/features/wake-lock/` & `src/client/App.tsx`)
- Create `src/client/features/wake-lock/index.tsx` (or `useWakeLock.ts` + `WakeLockControl.tsx` + `index.ts`):
  - Feature-detect `isWakeLockSupported()` (`typeof navigator !== 'undefined' && 'wakeLock' in navigator && typeof navigator.wakeLock?.request === 'function'`).
  - Manage `isEnabled` (user intent) and `isLocked` (active `WakeLockSentinel` held).
  - When user enables Wake Lock: request `navigator.wakeLock.request('screen')`, attach `'release'` listener (`setIsLocked(false)`), and while `isEnabled === true`, automatically re-request `'screen'` wake lock whenever `document.visibilityState === 'visible'`!
  - Register a Sleep Timer cleanup via `registerPlatformSleepCleanup` so when Sleep Timer shuts down (or when leaving the room / unmounting `<WakeLockControl />`), any active `WakeLockSentinel` is released (`sentinel.release()`) and `isEnabled` resets to `false`.
  - Render `<WakeLockControl />` inside `#room-header-controls` in `src/client/App.tsx` right next to `<SleepTimerControl />` with `data-testid="wake-lock-toggle"`, `aria-pressed={isEnabled}`, label `t('Giữ sáng màn hình')` / `t('Đang giữ sáng')` (with crisp icon e.g. `Sun` from `lucide-react`, WCAG AA contrast, and graceful disabled/tooltip state if `!isSupported`), plus VI/EN translation entries in `src/client/i18n/` if needed.

## Acceptance Criteria (All Must Pass & Have Recorded Evidence)
1. `npm run typecheck` and `npm run build` exit `0`.
2. `npm test` (`vitest run`) exits `0`, including new unit tests covering:
   - Persistent pre-unlocked `html5-audio-element` reuse across `Html5AudioAdapter` track switches without creating new un-blessed `<audio>` nodes, `ensurePlaybackAudioSession()` setting `'playback'` only when Voice Chat is not active, and `teardownPlatformAudioForSleep()` removing ALL `<audio>` elements (`querySelectorAll('audio').length === 0`).
   - `SoundCloudAdapter` 2-layer `<audio>` stream (`/api/soundcloud-audio`) with `setPlaybackRate` (`0.97x–1.03x`), automatic fallback to `SC.Widget` iframe on `502`/error, and `shouldPreferDirectAudioStream()` defaulting `true` on mobile/standalone PWA and `false` on desktop unless `nnc_force_bg_audio` is toggled ON.
   - `syncMediaSession` registering all 7 lock-screen handlers (`play`, `pause`, `nexttrack`, `previoustrack`, `seekbackward`, `seekforward`, `seekto`) and `onPlay` resuming interrupted local audio at live NTP `targetSec` even when room `isPlaying` is already `true` in a locked `host-dj-only` room.
   - Background throttling drift guard (resets `playbackRate` to `1.0x` when hidden & throttled `>2.5s`; `onTimeUpdate` triggers throttled drift check) and glitchless `visibilitychange -> 'visible'` wake (0 `seekTo` calls when `!isPaused && drift <= 0.35s`; seeks & plays when paused or `drift > 0.6s`), plus `RoomContext` wake reconnect / `sync:ping`.
   - `WakeLockControl` acquiring/releasing `navigator.wakeLock.request('screen')`, auto-reacquiring on `visibilitychange -> 'visible'`, and auto-releasing on Sleep Timer shutdown.
3. Verify `git diff --name-only main` touches ONLY files permitted in `T-35`'s Strict File Boundaries.
