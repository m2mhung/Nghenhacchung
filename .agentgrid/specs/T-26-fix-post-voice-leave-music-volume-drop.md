# T-26 [Bug]: Fix ~90% Music Volume Drop After Leaving Voice Chat (`PlayAndRecord` → `Playback` Audio Session & Media Pipeline Recovery)

## Bug Report & Verified Root Cause
- **Owner's live report**: *"thấy lỗi khi đang nghe nhạc và bật voice chat, sau khi rời voice thì âm lượng của nhạc giảm 90% mặc dù ko chỉnh âm lượng gì (vẫn thấy thanh volume 100%). và khi bật lại voice chat thì volume nhạc lại lên như bình thường"*
- **Verified Multi-Layer Root Cause**:
  1. **iOS Safari / PWA WebKit `AVAudioSession` Earpiece (`Receiver`) Trap (WebKit Bug `#230902` / `#236439`)**:
     - Calling `navigator.mediaDevices.getUserMedia({ audio: ... })` in `joinVoice()` switches the OS hardware audio session from `AVAudioSessionCategoryPlayback` (full-power stereo bottom/top media loudspeakers) into `AVAudioSessionCategoryPlayAndRecord` (telephonic voice-call routing). While in Voice Chat, WebRTC's active `RTCPeerConnection` holds speakerphone routing.
     - When the user taps **"Rời Voice"** (`leaveVoice()` in `src/client/features/comms/useVoiceChat.ts`), `RTCPeerConnection.close()` drops the speakerphone override, `track.stop()` stops the mic track, and `void ctx.close()` asynchronously closes the VAD `AudioContext` — **without** resetting `navigator.audioSession.type` back to `'playback'`, **without** cycling `sharedAudioContext`, and **without** refreshing the active `<audio>` (`youtube-direct-audio` / `html5-audio-element`) media pipeline! WebKit leaves `AVAudioSession` trapped in `PlayAndRecord` without speakerphone override, routing music through the tiny phone-call earpiece / `-20dB` telephonic gain (**~90% perceived volume drop** while `audio.volume === 1.0` and the UI slider still shows `100%`!). When the user taps **"Tham gia Voice Chat"** again, `VoiceChatBar` calls `unlockPlatformAudio()` + opens WebRTC speakerphone routing, making music jump back up to normal volume!
  2. **No-Op Volume Re-Assertion & Synchronous React State Lag on `leaveVoice()`**:
     - When the user leaves Voice Chat while nobody is actively speaking (`audioDuckingFactor` is already `1.0`), `setAudioDuckingFactor(1.0)` in `resetDuckingImmediate()` does not change `effectiveVolume`, so `useSyncedPlayback` never re-invokes `adapter.setVolume(effectiveVolume)`.
     - Even if `setVolume(1.0)` or `YT.Player.setVolume(100)` were called directly with the same cached value, WebKit/Chromium `HTMLMediaElement::setVolume` (`if (m_volume == vol) return;`) and `YT.Player` short-circuit identical values without dispatching a hardware gain IPC update after the OS audio route transitions out of communication mode.
     - Additionally, `VoiceChatBar.tsx` called `unlockPlatformAudio()` on `voice-join-btn` and `voice-reconnect-btn`, but **not** on `voice-leave-btn`.

## Exact Technical Fix

### 1. `src/client/lib/platformAudio.ts` — Audio Session Reset & Post-Voice Exit Recovery Coordinator
- Add W3C Audio Session helper **`setPlatformAudioSessionType(target: 'playback' | 'play-and-record' | 'auto', options?: { forceCycle?: boolean }): void`**:
  - Safely inspects `(navigator as Navigator & { audioSession?: { type?: string } }).audioSession`.
  - When `target === 'play-and-record'`: sets `audioSession.type = 'play-and-record'`.
  - When `target === 'playback'` with `forceCycle: true`: sets `audioSession.type = 'auto'` first and then immediately sets `audioSession.type = 'playback'` (explicitly kicking iOS WebKit out of `PlayAndRecord` phone-call routing into full-volume stereo `AVAudioSessionCategoryPlayback`!). Catch and ignore any errors on unsupported browsers.
- Add **`cycleSharedAudioContextForRouteReset(): Promise<void>`**:
  - Ensuring `sharedAudioContext` exists (creating if `getAudioContextConstructor()` is available and `sharedAudioContext` is null/closed): if `String(ctx.state) === 'running'` and `typeof ctx.suspend === 'function'`, awaits `ctx.suspend()` then awaits `ctx.resume()` (if suspended/interrupted, awaits `ctx.resume()`), and plays a 1-sample silent buffer on `ctx.destination` to force WebKit's `CoreAudio`/`RemoteIO` graph to release the `VPIO` voice-processing unit and restore normal media speaker gain.
- Add **`VoiceExitRecoveryPhase = 'gesture-sync' | 'post-settle'`**, **`registerVoiceExitAudioRecovery(cb: (phase: VoiceExitRecoveryPhase) => void): () => void`**, and **`recoverPlatformAudioAfterVoiceExit(options?: { waitBeforeSettle?: Promise<unknown> | null; isStillInVoice?: () => boolean }): Promise<void>`**:
  - Maintain a module-scoped `voiceExitRecoverySeq` counter and active settle timer IDs (cleared on `resetPlatformAudioForTests()`, `teardownPlatformAudioForSleep()`, or when a newer `recoverPlatformAudioAfterVoiceExit` / `cancelVoiceExitAudioRecovery()` runs). Also export **`cancelVoiceExitAudioRecovery(): void`** (called when `joinVoice()` starts so stale post-leave `'playback'` timers never fire after a user immediately re-joins Voice Chat!).
  - **Stage 1 (`'gesture-sync'`, executed 100% synchronously in the `"Rời Voice"` tap call stack BEFORE any `await`)**:
    1. If `options?.isStillInVoice?.()` is true, return immediately.
    2. Call `setPlatformAudioSessionType('playback', { forceCycle: true })`.
    3. Synchronously invoke all registered `voiceExitAudioRecovery` callbacks with `'gesture-sync'`.
    4. Call `void unlockPlatformAudio()` synchronously to keep `sharedAudioContext` and gesture unlock hooks primed while User Activation is active.
  - **Stage 2 (`'post-settle'`, executed asynchronously after hardware mic & VAD `AudioContext` finish closing)**:
    1. Await `options?.waitBeforeSettle` bounded by a `250ms` fallback timeout so a slow/mocked `AudioContext.close()` never hangs.
    2. Verify `mySeq === voiceExitRecoverySeq && !options?.isStillInVoice?.()`.
    3. Call `setPlatformAudioSessionType('playback', { forceCycle: true })`, `await cycleSharedAudioContextForRouteReset()`, and invoke all registered `voiceExitAudioRecovery` callbacks with `'post-settle'`.
    4. Schedule two lightweight follow-up `'post-settle'` ticks at `90ms` and `260ms` (each checking `mySeq === voiceExitRecoverySeq && !options?.isStillInVoice?.()`, calling `setPlatformAudioSessionType('playback', { forceCycle: true })`, and invoking `'post-settle'` callbacks) so devices whose OS audio route finishes switching ~50–200ms after `track.stop()` also receive full restored hardware gain.

### 2. `src/client/features/comms/useVoiceChat.ts` — Clean Mic/VAD Release & Session Handoff
- In `joinVoice()` and `reconnectVoice()`:
  - Call `cancelVoiceExitAudioRecovery()` at the start of joining, and right after `acquireUserMicStream()` succeeds (while `inVoiceRef.current` is active), call `setPlatformAudioSessionType('play-and-record')`.
- In `stopAndReleaseLocalStream()`:
  - Explicitly set `track.enabled = false` on every track before calling `track.stop()`.
- In `stopVadAndCloseAudioContext()`:
  - Return `Promise<void>` from `ctx.close()` (catching errors cleanly and resolving immediately if already closed) instead of discarding the promise.
- In `cleanupAllVoiceResources()` / `leaveVoice()`:
  - Have `cleanupAllVoiceResources(options?: { recoverPlaybackAudio?: boolean })` capture `const vadClosePromise = stopVadAndCloseAudioContext()` after stopping all peer connections, peer `<audio>` elements (`pause()`, `srcObject = null`, `remove()`), and local mic tracks, and after calling `resetDuckingImmediate()`.
  - When `recoverPlaybackAudio` is `true` (used in `leaveVoice()`, when `wasActive` is true!): invoke `void recoverPlatformAudioAfterVoiceExit({ waitBeforeSettle: vadClosePromise, isStillInVoice: () => inVoiceRef.current || isJoiningRef.current })` **synchronously** inside `leaveVoice()` so Stage 1 (`'gesture-sync'`) runs inside the user's `"Rời Voice"` click/tap gesture! (Do NOT trigger `recoverPlaybackAudio` on unmount during Sleep Timer shutdown, so Sleep Timer's zero-audio teardown remains 100% untouched!)

### 3. `src/client/features/player/useSyncedPlayback.ts` & Player Adapters (`types.ts`, `Html5AudioAdapter.ts`, `YouTubeAdapter.ts`, `SoundCloudAdapter.ts`, `TabStreamAdapter.ts`)
- Add optional `recoverAudioOutput?: (options: { phase: 'gesture-sync' | 'post-settle'; effectiveVolume: number; targetPositionSec?: number }) => void;` to `PlayerAdapter` in `src/client/features/player/adapters/types.ts`.
- In `src/client/features/player/useSyncedPlayback.ts`:
  - Maintain up-to-date refs `userVolumeRef`, `isMutedRef`, and `activeSleepFadeFactorRef`.
  - Subscribe via `useEffect` to `registerVoiceExitAudioRecovery((phase) => ...)`:
    - If `sleepTimerRef.current.isSleeping` is true or `!adapterRef.current`, return immediately.
    - Compute `restoredVolume` directly using `duckingFactor = 1.0` (`Math.round(computeEffectiveVolume(userVolumeRef.current, 1.0, isMutedRef.current) * activeSleepFadeFactorRef.current * 10000) / 10000`) — never waiting for async React `audioDuckingFactor` re-render!
    - Compute `liveTargetSec` from `playbackRef.current` (`playbackRef.current?.isPlaying ? computeTargetPositionSec(playbackRef.current, Date.now(), clockOffsetRef.current) : adapterRef.current.getCurrentTime()`).
    - If `typeof adapterRef.current.recoverAudioOutput === 'function'`, call `adapterRef.current.recoverAudioOutput({ phase, effectiveVolume: restoredVolume, targetPositionSec: liveTargetSec })`; otherwise call `adapterRef.current.setVolume(restoredVolume)`.
- In **`Html5AudioAdapter.ts` (`recoverAudioOutput`)**:
  - Update `this.volume = clamp01(effectiveVolume, DEFAULT_USER_VOLUME)`.
  - Helper `nudgeElementHardwareVolume(el, targetVol)`: if `targetVol <= 0`, set `el.volume = 0; el.muted = true`; else set `el.muted = false`, set `el.volume = targetVol > 0.01 ? Math.round((targetVol - 0.01) * 1000) / 1000 : Math.min(1, targetVol + 0.01)`, then immediately set `el.volume = targetVol` (forcing a real C++ media-element volume IPC update!).
  - On `phase === 'gesture-sync'`:
    - If `this.wantsPlay && this.resolvedUrl && !isJsdomEnv() && (detectPlatformCapabilities().isMobile || isStandaloneDisplayMode())`: re-bind the `<audio>` stream pipeline synchronously inside the user gesture to release WebKit's stale `PlayAndRecord` `AVPlayer` tap (`const resumeSec = Number.isFinite(targetPositionSec) && (targetPositionSec ?? 0) > 0 ? targetPositionSec! : this.getCurrentTime(); this.pendingSeekSec = resumeSec > 0 ? resumeSec : null; this.audio.pause(); this.audio.src = this.resolvedUrl; try { this.audio.load(); } catch {} applyInlineAudioAttributes(this.audio); this.applyPitchPreservation(); nudgeElementHardwareVolume(this.audio, this.volume); try { this.audio.playbackRate = this.playbackRate; if (resumeSec > 0) this.audio.currentTime = resumeSec; } catch {} void this.audio.play().catch(() => {});`).
    - Otherwise (desktop or JSDOM or paused): call `nudgeElementHardwareVolume(this.audio, this.volume)` and if `this.wantsPlay && this.audio.paused`, call `void this.audio.play().catch(() => {})`.
  - On `phase === 'post-settle'`: call `nudgeElementHardwareVolume(this.audio, this.volume)` and if `this.wantsPlay && this.audio.paused`, call `void this.audio.play().catch(() => {})`.
- In **`YouTubeAdapter.ts` (`recoverAudioOutput`)**:
  - Update `this.volume = clamp01(effectiveVolume, DEFAULT_USER_VOLUME)`.
  - **When `this.activeLayer === 'audio' && this.audioEl`** (`youtube-direct-audio` `<audio playsInline>` on iOS Safari / Android / PWA):
    - On `phase === 'gesture-sync'` when `this.wantsPlay`:
      - Determine `streamUrl = this.audioEl.getAttribute('src') || (this.currentVideoId ? '/api/youtube-audio?videoId=' + encodeURIComponent(this.currentVideoId) : '')` and `resumeSec = Number.isFinite(targetPositionSec) && (targetPositionSec ?? 0) > 0 ? targetPositionSec! : this.getCurrentTime()`.
      - If `streamUrl && !isJsdomEnv() && (detectPlatformCapabilities().isMobile || isStandaloneDisplayMode())`: set a short rebinding guard flag (`this.isRebindingAudioRoute = true`, cleared after `play()` settles or `loadedmetadata`) so `onError` ignores any transient abort of the old HTTP Range connection without triggering `switchRuntimeToIframe()`; set `this.pendingSeekSec = resumeSec > 0 ? resumeSec : null` and `this.lastKnownPositionSec = resumeSec`; pause `this.audioEl`, re-assign `this.audioEl.src = streamUrl`, call `this.audioEl.load?.()`, call `this.applyAudioElementSettings(this.audioEl)` + volume micro-nudge (`vol - 0.01` → `vol`), attempt `this.audioEl.currentTime = resumeSec`, and call `void this.audioEl.play().catch(() => {})` synchronously inside the user gesture!
      - Otherwise: micro-nudge `this.audioEl.volume` (`vol - 0.01` → `vol`), set `this.audioEl.muted = this.volume <= 0`, and if `this.wantsPlay && this.audioEl.paused`, call `void this.audioEl.play().catch(() => {})`.
    - On `phase === 'post-settle'`: micro-nudge `this.audioEl.volume` (`vol - 0.01` → `vol`), set `this.audioEl.muted = this.volume <= 0`, and if `this.wantsPlay && this.audioEl.paused`, call `void this.audioEl.play().catch(() => {})`.
  - **When `this.activeLayer === 'iframe' && this.player && this.ready`** (`singletonPlayer` `YT.Player`):
    - Compute `pct = Math.round(this.volume * 100)`.
    - If `pct <= 0`: call `this.player.setVolume(0); this.player.mute?.()`.
    - Else: call `this.player.unMute?.()`, micro-nudge `this.player.setVolume(pct > 1 ? pct - 1 : 0)`, then immediately `this.player.setVolume(pct)` so YouTube's embed iframe always receives a fresh postMessage gain update; if `this.wantsPlay`, ensure `this.player.playVideo()` if state is paused/cued.
- In **`SoundCloudAdapter.ts` & `TabStreamAdapter.ts`**:
  - Implement `recoverAudioOutput` to update internal volume, micro-nudge widget/element volume (`pct - 1` → `pct` or `vol - 0.01` → `vol`), and ensure playback continues if `wantsPlay`.

### 4. Service Worker, `.agentgrid/LESSONS.md` & Comprehensive Automated Verification
- Bump `CACHE_NAME` in `public/sw.js` from `'nnc-shell-v7'` to `'nnc-shell-v8'` (and update `tests/client/pwa/pwaInstallAndSw.test.tsx`).
- Document Lesson §5 in `.agentgrid/LESSONS.md` summarizing the iOS WebKit `AVAudioSession` `PlayAndRecord` → `Playback` earpiece volume drop after `getUserMedia` `track.stop()` and the 3-layer recovery (`navigator.audioSession.type` `'auto'` → `'playback'` cycle + `sharedAudioContext` `suspend/resume` + synchronous `<audio>` pipeline / `YT.Player` hardware-gain micro-nudge).
- Add unit tests (e.g. `tests/client/comms/voiceLeaveVolumeRecovery.test.tsx`):
  1. Leaving Voice Chat when `userVolume = 1.0` (both when idle `audioDuckingFactor === 1.0` AND when mid-speech ducked at `0.28` / mid-3s-hold / mid-1.2s-fade-in) synchronously restores full `1.0` music volume on tick `0` without waiting for hold/fade timers, cycles `navigator.audioSession.type` (`'play-and-record'` on join → `'auto'` then `'playback'` on gesture & post-`vadAudioCtx.close()` settle ticks), cycles `sharedAudioContext` (`suspend` → `resume`), micro-nudges `Html5AudioAdapter` & `YouTubeAdapter` (`setVolume(99)` → `setVolume(100)`), and emits **zero** `playback:pause` events.
  2. Mobile iOS Safari UA test on `Html5AudioAdapter` and `YouTubeAdapter` Layer 2 (`youtube-direct-audio`) verifying `recoverAudioOutput({ phase: 'gesture-sync', ... })` reloads the `<audio>` pipeline at exact `targetPositionSec` with full `1.0` volume and does NOT fall back to iframe on transient reload.
  3. Rapid `leaveVoice()` followed immediately by `joinVoice()` cancels pending post-settle `'playback'` timers (`cancelVoiceExitAudioRecovery()`) so `navigator.audioSession.type` remains `'play-and-record'` during the active voice call.
  4. Sleep Timer shutdown (`teardownPlatformAudioForSleep()`) does NOT re-trigger playback or create stray `<audio>` elements (`document.querySelectorAll('audio').length === 0`).
- Extend `e2e/voice-chat-recovery.spec.ts` (real 2-browser Chromium WebRTC Voice + active music playback) to verify that when music is playing at `100%` volume during an active 2-peer Voice Chat call and a user clicks `data-testid="voice-leave-btn"` (`Rời Voice`), music keeps playing uninterrupted with `audio.volume === 1`, `audio.muted === false`, `audio.paused === false`, UI `music-volume-percent` showing `100%`, zero `playback:pause` emitted to the room, and 0 console errors.

## Files Allowed vs Forbidden
- **Allowed**:
  - `src/client/lib/platformAudio.ts`
  - `src/client/features/comms/useVoiceChat.ts`
  - `src/client/features/player/useSyncedPlayback.ts`
  - `src/client/features/player/adapters/types.ts`
  - `src/client/features/player/adapters/Html5AudioAdapter.ts`
  - `src/client/features/player/adapters/YouTubeAdapter.ts`
  - `src/client/features/player/adapters/SoundCloudAdapter.ts`
  - `src/client/features/player/adapters/TabStreamAdapter.ts`
  - `public/sw.js`
  - `.agentgrid/LESSONS.md`
  - `tests/client/comms/*`, `tests/client/platform/*`, `tests/client/player/*`, `tests/client/pwa/pwaInstallAndSw.test.tsx`
  - `e2e/voice-chat-recovery.spec.ts`
- **Forbidden**:
  - Do NOT touch server files (`src/server/*`, `api/*`) or UI layout components (`PlayerWorkspace.tsx`, `App.tsx`, `LibraryPanel.tsx`).
  - Clean `dist/` and `test-results/` before `agrid ticket submit T-26` per `.agentgrid/LESSONS.md` §1.
  - Do NOT run `git push` or `vercel --prod`.

## Acceptance Criteria & Verification Commands
1. **Audio Session (`navigator.audioSession`), `sharedAudioContext` & Synchronous Volume Restoration on Voice Leave**:
   - Joining Voice Chat sets `navigator.audioSession.type = 'play-and-record'` (when supported); tapping `"Rời Voice"` (`leaveVoice()`) stops mic tracks (`enabled = false`, `stop()`), closes peer connections & VAD `AudioContext`, synchronously resets ducking & restores full `userVolume` on tick `0`, cycles `navigator.audioSession.type` (`'auto'` → `'playback'`) both synchronously inside the user gesture and on post-close settle ticks after `vadAudioCtx.close()`, cycles `sharedAudioContext` (`suspend()` → `resume()`), and cancels settle timers if the user immediately re-joins voice.
   - Verify: `npx vitest run tests/client/comms/ tests/client/platform/ tests/client/sleep-timer/` exits `0`.
2. **Player Adapter Pipeline & Hardware-Gain Micro-Nudge Across Mobile & Desktop (`Html5AudioAdapter`, `YouTubeAdapter`, `SoundCloudAdapter`, `TabStreamAdapter`)**:
   - Active `<audio>` (`Html5AudioAdapter` & `YouTubeAdapter` Layer 2 `youtube-direct-audio`) re-binds its mobile media stream at live `targetPositionSec` on `'gesture-sync'` without triggering iframe fallback or `playback:pause`, and micro-nudges hardware gain (`vol - 0.01` → `vol`); `YT.Player` Layer 1 micro-nudges `setVolume(pct - 1)` → `setVolume(pct)` + `unMute()`.
   - Verify: `npx vitest run tests/client/player/ tests/client/pwa/pwaInstallAndSw.test.tsx` exits `0`.
3. **Real-App 2-Browser Voice + Music E2E & Full `verify:ui` Suite Pass 100%**:
   - `public/sw.js` `CACHE_NAME` bumped to `'nnc-shell-v8'` and `.agentgrid/LESSONS.md` updated with Lesson §5.
   - `e2e/voice-chat-recovery.spec.ts` verifies active music remains playing at `100%` (`audio.volume === 1`, `muted === false`, `paused === false`) after leaving Voice Chat with 0 console errors.
   - `npm run typecheck && npm test` and `npm run verify:ui` (all Playwright E2E specs, 0 console errors) exit `0`, and `dist/` + `test-results/` are cleaned before `agrid ticket submit T-26`.
