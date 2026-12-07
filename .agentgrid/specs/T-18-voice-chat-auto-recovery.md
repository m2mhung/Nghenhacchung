# T-18: WebRTC Voice Chat Self-Healing Auto-Recovery & One-Tap Reconnect Fallback

## Context & Owner Bug Report
Owner reported on live production (`https://nghenhacchung.vercel.app`):
> *"nghe nhac chung thấy phần voice chat tự nhiên bị ngắt quãng - dù cuộc hội thoại vẫn đang diễn ra. Sau đó thì phải rời đoạn hội thoại chat, voice chat và bật lại thì âm thanh là bình thường."*

**Observed symptom:** During an active listening session, WebRTC voice chat intermittently cuts out or goes silent while the room itself, music playback, and text chat remain connected and active. Voice audio does not self-heal; users currently have to manually leave Voice Chat and join Voice Chat again to restore two-way audio.

## Required Root-Cause Investigation (Record in `.agentgrid/evidence/T-18/root-cause-analysis.md`)
Before and during implementation, inspect the codebase, reproduce/simulate each failure mode, and document your verified findings with concrete code references and reproduction logs in `.agentgrid/evidence/T-18/root-cause-analysis.md`. Cover all 5 hypotheses:

1. **ICE / `RTCPeerConnection` `'disconnected'` or `'failed'` without ICE restart or peer recreation + ICE server config:**
   - Verify how `useVoiceChat.ts` currently handles `pc.connectionState` and `pc.iceConnectionState` transitions (`'disconnected'`, `'failed'`) — currently it only updates React badge status with zero `restartIce` / `createOffer({ iceRestart: true })` and zero peer teardown/recreation.
   - Verify `DEFAULT_VOICE_RTC_CONFIG` in `useVoiceChat.ts` vs `parseConfiguredIceServers()` in `src/client/transport/p2pSocketAdapter.ts` (`VITE_ICE_SERVERS_JSON` support for custom TURN/STUN servers + redundant public STUN fallback such as Google STUN + Cloudflare `stun:stun.cloudflare.com:3478`). Note: do NOT add any paid or unverified third-party TURN credentials; honour `VITE_ICE_SERVERS_JSON` when provided.
2. **Remote `<audio>` element & WebAudio `AudioContext` suspension / stalled playback:**
   - Verify what happens when a tab moves to background/foreground (`visibilitychange`), mobile OS / browser interrupts audio, autoplay/gesture unlock happens, or remote track `unmute` fires after initial `ontrack`: `entry.audioEl` may become `paused` and `audioCtxRef.current.state` may become `'suspended'` or `'interrupted'` without ever being resumed.
3. **Local microphone `MediaStreamTrack` `'ended'` / hardware disconnect / device switch:**
   - Verify what happens when the active mic `MediaStreamTrack` emits `ended` (`readyState === 'ended'`) or `navigator.mediaDevices` fires `devicechange` (e.g., Bluetooth headset disconnect, mobile OS audio session interruption): currently `localStreamRef` is never refreshed via `getUserMedia` + `RTCRtpSender.replaceTrack` (or renegotiation fallback).
4. **Signaling & mesh desynchronization / SDP offer collision (glare):**
   - Verify what happens when:
     - `socket` disconnects and reconnects (`RoomContext.tsx` re-emits `room:join` on `connect`, resetting participant `inVoice: false` on server while `useVoiceChat` still has `inVoice === true` locally and stale `peersRef` entries).
     - In Vercel Serverless P2P mode (`p2pSocketAdapter.ts`), PeerJS signaling broker connection emits `'disconnected'` (`peer.on('disconnected')` in `createPeerJsDriver` currently does not trigger `peer.reconnect()`), or host failover occurs (`room:rejoin`), or a peer in `room.participants` has `inVoice: true` while missing/broken in `peersRef`.
     - Two peers send SDP offers simultaneously (glare in `'have-local-offer'` signaling state), causing `setRemoteDescription(offer)` to throw `InvalidStateError` inside `enqueuePeerTask` (silently swallowed by `.catch(() => {})`).
5. **Interaction between Voice Chat and Music Player (auto-ducking & audio session):**
   - Verify whether `audioDuckingFactor` (`0.28`) or VAD loop state can get stuck when `AudioContext` suspends or a peer drops mid-speech, and ensure voice recovery never leaves music permanently ducked or muted.

## Technical Requirements & Scope

### Files to Create / Modify
- `src/client/features/comms/useVoiceChat.ts` — Core self-healing WebRTC voice recovery engine, polite/impolite glare handling, ICE restart + bounded peer recreation, mic track recovery, `<audio>`/`AudioContext` auto-resume, socket reconnect / `room.participants` mesh reconciliation, and manual 1-tap `reconnectVoice()` action.
- `src/client/features/comms/VoiceChatBar.tsx` & `src/client/features/comms/CommsPanel.tsx` — Surface clear recovery/degraded status in Vietnamese (`Đang tự kết nối lại âm thanh...`, warning banner when recovery fails after bounded retries) and a one-tap `"Kết nối lại Voice"` button (`data-testid="voice-reconnect-btn"`).
- `src/client/transport/p2pSocketAdapter.ts` — Ensure `createPeerJsDriver` automatically attempts bounded `peer.reconnect()` when the PeerJS signaling WebSocket disconnects while `!destroyed && !peer.destroyed` (so new/rejoining peers & signaling remain reachable after idle broker timeouts), and ensure `parseConfiguredIceServers` includes reliable free STUN defaults (`stun:stun.l.google.com:19302`, `stun:stun1.l.google.com:19302`, `stun:stun.cloudflare.com:3478`) merged with `VITE_ICE_SERVERS_JSON`.
- `src/client/i18n/index.ts` (only if new Vietnamese UI strings need EN translations per project convention).
- `public/sw.js` — Bump `CACHE_NAME` from `'nnc-shell-v2'` to `'nnc-shell-v3'` per `.agentgrid/LESSONS.md` §4 because app-shell client bundle/UI changes.
- `tests/client/comms/voiceChatRecovery.test.tsx` — Dedicated Vitest unit/integration suite covering all recovery paths & partial mock safety.
- `e2e/voice-chat-recovery.spec.ts` — Real 2-client Playwright Chromium WebRTC E2E test verifying automatic voice recovery within ≤ 5 seconds after simulated disruption AND one-tap reconnect button behavior, with zero regression to text chat, reactions, and music sync.

### Files That MUST NOT Be Modified
- **DO NOT TOUCH** `src/client/features/account/useCloudLibrarySync.ts` or `src/client/features/library/LibraryPanel.tsx` (there are active uncommitted owner edits on the main working tree in those two files).
- Do NOT modify `.agentgrid/RULES.md`, `.agentgrid/MOA.md`, or weaken/delete any existing tests in `tests/` or `e2e/`.
- Do NOT run `git push` or `vercel --prod` from the worker worktree (PM handles merge, push, and production deployment after independent checker approval).

### Detailed Design Expectations

1. **Bounded Self-Healing Peer Recovery (`≤ 5s` recovery target):**
   - Monitor both `pc.connectionState` and `pc.iceConnectionState`:
     - When a connected/active peer enters `'disconnected'`, wait a brief grace debounce (e.g. `1200ms`–`1500ms`, configurable via hook options for fast deterministic tests) in case WebRTC self-recovers immediately; if still `'disconnected'`, initiate **Step 1: ICE Restart** (`pc.restartIce?.()` + `createOffer({ iceRestart: true })` sent via `voice:signal`).
     - When a peer enters `'failed'` (or if ICE restart does not restore `'connected'`/`'completed'` within ~`2500ms`), initiate **Step 2: Full Peer Recreation** (cleanly close old `RTCPeerConnection`, create a fresh `RTCPeerConnection` with current local mic track, and send a fresh SDP offer).
     - Enforce **bounded retries** per peer incident (e.g. up to 3 automatic recovery attempts with backoff, resetting attempt counter to `0` once the peer stays `'connected'` for ≥ 3 seconds) so permanently unreachable peers do not spin in an infinite loop.
   - Expose recovery state clearly:
     - Keep `VoicePeerConnectionStatus` backward-compatible with existing tests (`'connecting' | 'connected' | 'reconnecting' | 'failed'` or keep `'connecting' | 'connected' | 'failed'` + dedicated `reconnectingPeerIds` / `isRecoveringVoice` / `recoveryFailed` fields on `UseVoiceChatReturn` — check `tests/client/comms/VoiceAndTabWebRTC.test.tsx` so all existing assertions pass without modification!).
     - Provide `reconnectVoice: () => Promise<void>` on `UseVoiceChatReturn`: a 1-tap recovery action that refreshes dead/missing mic tracks if needed, resumes `AudioContext` & remote `<audio>` elements synchronously on the user gesture, resets retry counters, re-announces `voice:join`, and rebuilds peer connections without requiring the user to leave and re-configure mute/deafen/volume.
     - Always render a 1-tap `"Kết nối lại Voice"` button (`data-testid="voice-reconnect-btn"`) when `inVoice` and (`recoveryFailed` / any peer is `'failed'` / error banner is shown during active voice), and optionally as a compact quick-repair control in `VoiceChatBar` while `inVoice` is active so users can force-refresh audio in one tap at any time.

2. **Polite / Impolite Glare-Safe SDP Signaling:**
   - Implement deterministic polite/impolite role comparison between `mySocketId` and `peerSocketId` (e.g. `const isPolite = String(mySocketId) < String(peerSocketId)`).
   - Track `makingOffer` / `ignoreOffer` per peer entry. If an incoming `'offer'` collides while `makingOffer || pc.signalingState !== 'stable'`:
     - Impolite peer ignores the colliding offer.
     - Polite peer rolls back local offer (`await pc.setLocalDescription({ type: 'rollback' })` when supported and `pc.signalingState === 'have-local-offer'`) before applying `setRemoteDescription(offerSdp)`.
   - Guard `setRemoteDescription(answerSdp)` so stale answers arriving when `pc.signalingState !== 'have-local-offer'` are safely ignored instead of throwing unhandled errors.
   - Maintain defensive compatibility with lightweight test mocks (`MockRTCPeerConnection` in `VoiceAndTabWebRTC.test.tsx` where `signalingState`, `getSenders`, or `restartIce` may be `undefined`).

3. **Signaling Reconnect & `room.participants` Mesh Reconciliation:**
   - Listen to `socket` `'connect'` while `inVoiceRef.current === true`: when the transport reconnects (including Socket.IO assigning a new `socket.id`), prune stale peer connections whose `socketId` is no longer present, re-emit `voice:join` with `{ isMuted, isDeafened }`, and re-establish offers to active voice peers.
   - Reconcile against `room?.participants` when `inVoiceRef.current === true`:
     - If a peer in `peersRef` is no longer in `room.participants` (or has `p.inVoice === false` in an authoritative room update after connection settled), clean up its stale `RTCPeerConnection` if orphaned.
     - If another participant in `room.participants` has `p.inVoice === true` and we have no `peersRef` entry for `p.socketId` after a brief settle grace window (e.g. `1500ms`, avoiding double-offer races during normal `voice:join`), deterministically have one side (e.g. impolite peer `mySocketId > p.socketId`) initiate the missing offer.

4. **Local Microphone Track Self-Healing (`ended` / `devicechange`):**
   - Attach `ended` listeners (`addEventListener?.('ended', ...)` with `onended` fallback for test mocks) to local audio tracks.
   - When an active local audio track ends unexpectedly while `inVoiceRef.current === true` (or on `navigator.mediaDevices` `devicechange` if all local audio tracks are `readyState === 'ended'`), automatically retry `getUserMedia` (bounded, e.g. up to 2–3 attempts), apply `track.enabled = !isMutedRef.current`, replace the outgoing audio track on every active `RTCPeerConnection` via `pc.getSenders?.().find(...)?.replaceTrack?.(newTrack)` (falling back to `addTrack` + offer renegotiation if no audio sender exists), and re-attach `'local'` to VAD.
   - If re-acquiring the microphone fails (e.g. device unplugged and none left, or permission revoked), keep `inVoice` state predictable, surface a clear Vietnamese status/error message, and allow 1-tap `"Kết nối lại Voice"` recovery once the mic is available again.

5. **Remote `<audio>` & `AudioContext` Auto-Resume + Ducking Safety:**
   - Attach `unmute` listener on incoming remote `MediaStreamTrack`s (if supported) and `pause` / `stalled` / `error` recovery checks so remote `<audio>` elements (`entry.audioEl`) automatically call `safePlayAudioElement(entry.audioEl)` when `inVoiceRef.current && !isDeafenedRef.current && entry.audioEl.paused`.
   - Listen to `document` `visibilitychange` (when returning to `'visible'`), `window` `focus` / `online`, and user pointer/keydown interaction while `inVoiceRef.current === true`: resume `audioCtxRef.current` if `'suspended'` or `'interrupted'`, replay any paused remote `entry.audioEl`, and trigger immediate ICE health check on any `'disconnected'`/`'failed'` peer.
   - In the VAD loop, if `audioCtxRef.current?.state === 'suspended'`, attempt a non-blocking `resume()` (throttled, e.g. at most once every 2s) and ensure `isDuckedRef` never stays stuck at `0.28` when no active connected peer/local stream is speaking (release ducking back to `1.0` cleanly).

## Acceptance Criteria & Verification Commands

1. **Root-Cause Evidence Documented:**
   - `.agentgrid/evidence/T-18/root-cause-analysis.md` exists and documents verified root causes across all 5 investigation areas with file/line references and reproduction/simulation output.
   - Verify: `Test-Path .agentgrid/evidence/T-18/root-cause-analysis.md` returns `True` and file is attached via `agrid ticket evidence`.

2. **Automatic Voice Recovery (`≤ 5s`) & Bounded Retries + One-Tap Reconnect UI:**
   - Unit/integration tests in `tests/client/comms/voiceChatRecovery.test.tsx` deterministically verify:
     - `iceConnectionState` / `connectionState` `'disconnected'` → ICE restart offer (`iceRestart: true`) and `'failed'` → full `RTCPeerConnection` recreation restoring `'connected'` within ≤ 5s.
     - Bounded retry limit stops automatic loops after max retries, surfaces Vietnamese degraded status + `"Kết nối lại Voice"` (`data-testid="voice-reconnect-btn"`), and clicking `voice-reconnect-btn` immediately recovers voice.
     - Polite/impolite SDP glare resolution (simultaneous offers do not deadlock or throw unhandled errors).
     - Local mic track `'ended'` auto-reacquires `getUserMedia` and calls `sender.replaceTrack(newTrack)` while preserving `isMuted` state.
     - Suspended `AudioContext` and paused remote `<audio>` element automatically resume on `visibilitychange` / recovery check, and `audioDuckingFactor` returns to `1.0` without sticking at `0.28`.
     - Socket disconnect + reconnect (`connect` event) re-joins voice mesh automatically without user leaving/re-entering voice.
     - PeerJS driver `disconnected` event triggers bounded `peer.reconnect()` when peer is not destroyed.
   - Verify: `npx vitest run tests/client/comms/voiceChatRecovery.test.tsx tests/client/comms/VoiceAndTabWebRTC.test.tsx tests/client/comms/ChatAndReactions.test.tsx` passes 100%.

3. **Real 2-Browser Playwright WebRTC E2E Recovery (`≤ 5s`) Without Regression:**
   - `e2e/voice-chat-recovery.spec.ts` launches 2 Chromium contexts with real WebRTC media (`CHROMIUM_MEDIA_LAUNCH_ARGS`), joins the same room, starts music playback + text chat + Voice Chat on both clients (`data-voice-connected-peers="1"` on both), then:
     - Simulates an active mid-call voice dropout (e.g. forcing peer ICE/connection failure or closing underlying media transport / ending mic track / suspending audio while chat messages continue flowing uninterrupted), asserts text chat & music playback stay alive, and verifies Voice Chat automatically recovers back to `data-voice-connected-peers="1"` with active remote `<audio>` (`paused === false`, live audio stream tracks) within **≤ 5000ms** without clicking Leave/Join Voice.
     - Verifies the one-tap `"Kết nối lại Voice"` (`data-testid="voice-reconnect-btn"`) flow restores `data-voice-connected-peers="1"` cleanly in one click when forced into failed state, with 0 uncaught `pageerror`s.
   - Verify: `npx playwright test e2e/voice-chat-recovery.spec.ts` passes 100%.

4. **Service Worker Cache Version Bumped & Full Regression Suite Green:**
   - `public/sw.js` `CACHE_NAME` bumped to `'nnc-shell-v3'`.
   - `npm run typecheck`, `npm test`, and `npm run verify:ui` all exit with code `0`.
   - Protected uncommitted files (`src/client/features/account/useCloudLibrarySync.ts`, `src/client/features/library/LibraryPanel.tsx`) are completely untouched in the ticket diff (`git diff --name-only` shows only T-18 scoped files).
   - Worker deletes temporary `dist/` and `test-results/` from `.agentgrid/wt/T-18` AFTER attaching screenshots/logs via `agrid ticket evidence` and BEFORE `agrid ticket submit` (per `.agentgrid/LESSONS.md` §1 to prevent Windows `EPERM` for the checker).
