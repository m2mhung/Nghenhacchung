# T-20: Auto-Ducking 3-Second Hold & Smooth Fade-In Ramp Back to User Volume

## Context & Owner Request
Owner feedback on the `"Tự giảm nhạc khi nói"` (Auto-Ducking) feature (`owner-nnc-ducking-hold-3s-fadein-20261207`):
> *"phần này thì khá tốt, tôi nghĩ là nên thêm fade in sau 3s và trở lại mức âm lượng như cũ sau khi user nói xong, vì đôi khi họ nghỉ lấy hơi để nói tiếp"*

Previously, `useVoiceChat.ts` waited only `600ms` (`VOICE_DUCK_RELEASE_MS = 600`) after speech stopped and then snapped `audioDuckingFactor` instantaneously in a single step from `0.28` back to `1.0`, causing music volume to bounce up and down whenever a speaker paused briefly to take a breath between sentences.

## Architectural Note (Zero Conflict with Parallel `T-19`)
- `RoomContext` exposes `audioDuckingFactor` (`0.28` .. `1.0`), and:
  - `useSyncedPlayback.ts` computes `computeEffectiveVolume(userVolume, audioDuckingFactor, isMuted)` (`userVolume * audioDuckingFactor`) across **all** synced music adapters (YouTube Layer 1 & Layer 2, SoundCloud, MP3/WAV/Uploaded/P2P files), AND multiplies with `activeSleepFadeFactor`.
  - `useTabAudioShare.ts` applies `remoteTabAudioRef.current.volume = clamp01(audioDuckingFactor)` for live browser Tab Audio Share.
- Because `audioDuckingFactor` is a pure multiplier (`0.28` → `1.0`) multiplied against the user's live `userVolume` state in `useSyncedPlayback.ts`, ramping `audioDuckingFactor` smoothly back to `1.0`:
  1. Automatically restores music to the **exact** volume level the user had set before ducking (never forcing 100% if the user set e.g. `45%` or `60%`), AND
  2. Automatically honours any `userVolume` slider adjustment the user makes *while* ducked or *while* fading in!
- **Parallelism boundary:** `T-19` is concurrently modifying `src/client/features/player/PlayerWorkspace.tsx`, `src/client/i18n/en.ts`, `public/sw.js`, `tests/client/pwa/pwaInstallAndSw.test.tsx`, `tests/client/player/PlayerWorkspace.test.tsx`, and `e2e/listen-together.spec.ts`. **`T-20` MUST NOT touch any of those files** (nor the owner's uncommitted `src/client/features/account/useCloudLibrarySync.ts` and `src/client/features/library/LibraryPanel.tsx`). All `T-20` changes belong cleanly in `src/client/features/comms/useVoiceChat.ts` and `tests/client/comms/*`!

## Exact Technical Requirements

### 1. Named Configurable Constants (`src/client/features/comms/useVoiceChat.ts`)
Define clear, exported named constants (and optional `UseVoiceChatOptions` overrides if helpful for tests, defaulting to these exact production values):
- `export const VOICE_DUCKED_FACTOR = 0.28;` (keep existing duck level & immediate duck-down speed when speech starts)
- `export const VOICE_DUCK_HOLD_MS = 3000;` (3-second hold after speech stops so breathing pauses never cause volume pumping)
- `export const VOICE_DUCK_FADE_IN_MS = 1200;` (~1.2s smooth linear/eased ramp from current ducked factor back to `1.0`)
- `export const VOICE_DUCK_FADE_STEP_MS = 50;` (~20 Hz frame/timer interpolation interval — deterministic under both real browser timers and Vitest `vi.useFakeTimers()`, emitting smooth monotonic intermediate factors from `0.28` → `1.0` without abrupt jumps)
- Keep `VOICE_DUCK_RELEASE_MS` exported if external imports reference it (aliased or documented cleanly), or update internal tests to import `VOICE_DUCK_HOLD_MS` and `VOICE_DUCK_FADE_IN_MS`.

### 2. State Machine for Speech → 3s Hold → Smooth 1.2s Fade-In → Interruptible Re-Duck
1. **Speech Detected (`activeSpeakers.size > 0 && autoDuckEnabledRef.current`):**
   - Cancel any pending 3-second hold timer AND cancel any in-progress fade-in ramp immediately.
   - Set `currentDuckFactorRef.current = VOICE_DUCKED_FACTOR` (`0.28`), `isDuckedRef.current = true`, `setIsDuckingActive(true)`, and emit `setAudioDuckingFactorRef.current(VOICE_DUCKED_FACTOR)` (if not already at `VOICE_DUCKED_FACTOR`).
   - Applies identically to speech from **any** active voice participant (local mic when unmuted, or any connected unmuted remote peer when not deafened, per existing VAD logic).
2. **Silence During 3-Second Hold (`0ms .. < 3000ms` after speech stops):**
   - Keep `audioDuckingFactor` steady at `VOICE_DUCKED_FACTOR` (`0.28`) and `isDuckingActive === true`.
   - If **anyone speaks again** before `3000ms` elapses (e.g. after `2000ms` breathing pause), cancel the hold countdown and stay smoothly at `0.28` with **zero** upward volume bump!
3. **Smooth Fade-In After 3 Seconds of Continuous Silence (`3000ms .. 4200ms`):**
   - Once `VOICE_DUCK_HOLD_MS` (`3000ms`) of continuous silence completes, start a smooth ramp over `VOICE_DUCK_FADE_IN_MS` (`1200ms`) at `VOICE_DUCK_FADE_STEP_MS` (`50ms`) steps (using elapsed timestamp / step progress so both real wall-clock and Vitest fake timers interpolate smoothly: e.g. `factor = startFactor + (1 - startFactor) * clamp01(elapsed / VOICE_DUCK_FADE_IN_MS)`).
   - Emit progressive intermediate values (`0.28 < f1 < f2 < ... < 1.0`, at least 10+ monotonic intermediate steps over `1200ms`), finishing cleanly at `1.0` with `isDuckedRef.current = false` and `setIsDuckingActive(false)`.
4. **Speech Resumes Mid-Fade-In:**
   - If anyone speaks while the fade-in ramp is in progress (e.g. when factor has ramped halfway to `~0.64`), **immediately** stop the fade-in timer and drop `audioDuckingFactor` right back to `VOICE_DUCKED_FACTOR` (`0.28`), keeping `isDuckingActive === true`.
5. **Toggling `"Tự giảm nhạc khi nói"` Switch OFF Mid-Duck or Mid-Fade (`toggleAutoDuck`):**
   - Immediately cancel both the 3s hold timer and any active fade-in ramp timer, set `isDuckedRef.current = false`, `setIsDuckingActive(false)`, and restore `setAudioDuckingFactorRef.current(1.0)` immediately.
6. **Preserving All `T-18` Safety Guarantees (Zero Stuck `0.28` Ducking):**
   - `resetDuckingImmediate()` (called on `leaveVoice`, `cleanupAllVoiceResources`, `reconnectVoice`, socket reconnect, room switch, and unmount) MUST cancel **both** the 3s hold timer AND the fade-in ramp timer and immediately restore `audioDuckingFactor` to `1.0`.
   - If the speaking remote peer leaves the room / disconnects (`voice:peer-left`, peer status leaves `'connected'`) or `AudioContext` suspends while ducked, VAD naturally sees `activeSpeakers.size === 0` and releases cleanly back to `1.0` (never staying stuck at `0.28`).

### 3. Comprehensive Vitest Suite & Existing Test Updates
- Create `tests/client/comms/voiceDuckingHoldAndFadeIn.test.tsx` (using `vi.useFakeTimers()`) testing:
  1. **Breathing pause (`< 3s`):** Speak → silent for `2000ms` → speak again → silent for `2500ms` → speak again: `audioDuckingFactor` stays flat at `0.28` the entire time with zero fade-in bumps.
  2. **Full 3s hold + smooth ramp to user's pre-duck volume (not hardcoded 100%):** Combine with `computeEffectiveVolume(userVolume, audioDuckingFactor, isMuted)` (e.g. `userVolume = 0.6`, and also test user changing `userVolume` from `0.6` → `0.45` while ducked/fading): verify effective music volume stays at `0.6 * 0.28 = 0.168` throughout the `3000ms` hold, then ramps smoothly across monotonic intermediate values over `1200ms` to the exact user volume (`0.60` or updated `0.45`, never `1.0`!).
  3. **Mid-fade speech interruption:** Speak → silent `3000ms` (hold ends) → advance `600ms` into fade-in (verify intermediate factor `~0.64` between `0.35` and `0.90`) → speak again → immediately drops back to `0.28` and cancels remaining fade-in!
  4. **Toggle `"Tự giảm nhạc khi nói"` OFF mid-hold and mid-fade:** Immediately cancels timers and restores factor `1.0` (effective volume = `userVolume`).
  5. **Peer leaves / disconnects or `leaveVoice()` mid-duck / mid-fade:** Peer leaves mid-speech → releases back to `1.0`; `leaveVoice()` mid-duck or mid-fade → resets to `1.0` immediately (`0ms`).
- Update the two existing tests in `tests/client/comms/VoiceAndTabWebRTC.test.tsx` (~line 505) and `tests/client/comms/voiceChatRecovery.test.tsx` (~line 1059) that previously asserted the old `600ms` instant release so they assert the new `3000ms` hold + `1200ms` smooth fade-in behavior cleanly.

### Files to Create / Modify
- `src/client/features/comms/useVoiceChat.ts`
- `tests/client/comms/voiceDuckingHoldAndFadeIn.test.tsx` (new)
- `tests/client/comms/VoiceAndTabWebRTC.test.tsx` (update 600ms duck release timing assertion only)
- `tests/client/comms/voiceChatRecovery.test.tsx` (update 600ms duck release timing assertion only)

### Files That MUST NOT Be Modified
- Do NOT touch `src/client/features/player/PlayerWorkspace.tsx`, `src/client/i18n/en.ts`, `public/sw.js`, `tests/client/pwa/pwaInstallAndSw.test.tsx`, `tests/client/player/PlayerWorkspace.test.tsx`, or `e2e/listen-together.spec.ts` (owned by parallel `T-19`).
- Do NOT touch `src/client/features/account/useCloudLibrarySync.ts` or `src/client/features/library/LibraryPanel.tsx`.
- Clean `dist/` and `test-results/` before `agrid ticket submit T-20` per `.agentgrid/LESSONS.md` §1. Do NOT run `git push` or `vercel --prod`.

## Acceptance Criteria
1. Named constants `VOICE_DUCK_HOLD_MS = 3000` and `VOICE_DUCK_FADE_IN_MS = 1200` implemented in `useVoiceChat.ts`: speech holds ducking at `0.28` for `3000ms` after silence (cancelling countdown on <3s breath pauses), then smoothly ramps back to `1.0` over `1200ms` (restoring exact `userVolume` across all music sources & Tab audio share), immediately re-ducks to `0.28` if speech resumes mid-fade, and immediately restores `1.0` on toggle-off / leaveVoice / reconnectVoice.
2. `npx vitest run tests/client/comms/voiceDuckingHoldAndFadeIn.test.tsx tests/client/comms/VoiceAndTabWebRTC.test.tsx tests/client/comms/voiceChatRecovery.test.tsx tests/client/comms/ChatAndReactions.test.tsx` passes 100% covering 2s breath pause, >=3s hold + smooth ramp to pre-duck/adjusted userVolume, mid-fade speech interruption, switch toggle-off, and peer-left/leaveVoice safety.
3. `npm run typecheck && npm test` and `npx playwright test e2e/voice-chat-recovery.spec.ts` exit `0` with zero regressions, only `T-20` scoped files touched, and `dist/` + `test-results/` cleaned before submit.
