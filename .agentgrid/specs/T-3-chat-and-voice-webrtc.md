# Ticket T-3 Spec — Real-Time Text Chat, Reactions, WebRTC Voice Chat & Live Tab Audio Share

## Context & Goal
Implement the complete **Room Communication & Live WebRTC Streaming** vertical slice (`src/client/features/comms/**` and `tests/client/comms/**`) providing:
1. **Real-Time Text Chat ("Chắt chít")** with message history, system event notices, and floating **Emoji Reactions**.
2. **WebRTC Peer-to-Peer Voice Chat ("Voice chat trực tiếp")** with echo cancellation, mic mute/unmute, speaker deafen, live voice-activity speaking indicator, per-peer volume control, and **Auto-Ducking** (automatically lowers room music volume via `setAudioDuckingFactor` while someone speaks!).
3. **Live Browser Tab Audio Broadcast ("Stream âm thanh Tab")** via `getDisplayMedia` + WebRTC so if a user plays music on any arbitrary website tab (ZingMP3, NhacCuaTui, Spotify Web, etc.), the other endpoint hears the live stereo stream directly in the room!

Read `.agentgrid/specs/architecture.md`, `src/shared/types.ts`, and `src/client/context/RoomContext.tsx` before starting.

## Strict File Boundaries (Parallel Worktree Safety)
- **ONLY create/modify files inside**:
  - `src/client/features/comms/**`
  - `tests/client/comms/**`
- **DO NOT touch** `package.json`, `package-lock.json`, `src/server/**`, `src/shared/**`, `src/client/App.tsx`, `src/client/context/RoomContext.tsx`, or `src/client/features/player/**`! (T-2 runs in parallel on `player/`.)

## Functional & UX Requirements (Vietnamese UI)
1. **WebRTC Mesh Voice Chat (`src/client/features/comms/useVoiceChat.ts` & `VoiceChatBar.tsx`)**:
   - Join Voice button (`data-testid="voice-join-btn"`, `"Tham gia Voice Chat"`) & Leave Voice button (`data-testid="voice-leave-btn"`, `"Rời Voice"`).
   - Requests microphone via `navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false })`. Handles permission denial gracefully with a friendly Vietnamese alert banner (never crashes!).
   - Uses `RTCPeerConnection` with `{ iceServers: [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }] }`.
   - Deterministic Mesh Signaling over `socket` (`voice:join`, `voice:peer-joined`, `voice:peer-left`, `voice:signal`):
     - When joining: `socket.emit('voice:join', ack)` returns existing `peerSocketIds` already in voice; the newly joined client initiates `createOffer()` to each existing voice peer! Existing peers answer incoming offers (`createAnswer()`), avoiding glare/offer collisions!
     - Queues incoming ICE candidates received before `remoteDescription` is set, flushing them right after `setRemoteDescription` resolves! (Crucial WebRTC reliability detail!)
     - Exposes live connection statuses per peer (`connecting` | `connected` | `failed`) and exposes `data-voice-connected-peers={connectedCount}` on the voice container (`data-testid="voice-status-bar"`) for reliable E2E inspection.
   - Controls:
     - **Mic Mute Toggle** (`data-testid="voice-mute-btn"`): disables local audio track `enabled = !isMuted` and emits `voice:state { isMuted, isDeafened }`.
     - **Deafen Toggle** (`data-testid="voice-deafen-btn"`): mutes all remote `<audio>` elements and emits `voice:state`.
     - **Voice Volume Slider** (`data-testid="voice-volume-slider"`, `0%–100%`) controlling remote voice `<audio>` elements independently from music volume.
     - **Auto-Ducking Toggle** (`data-testid="auto-duck-toggle"`, `"Tự giảm nhạc khi nói"`, default `ON`): uses Web Audio `AudioContext` + `AnalyserNode` on active local/remote voice streams; when RMS speech energy exceeds threshold, calls `setAudioDuckingFactor(0.28)`, and restores `setAudioDuckingFactor(1.0)` after `600ms` of silence (and always resets to `1.0` on leave/unmount!).
     - **Speaking Indicator**: highlights participant avatar chip with an emerald pulse ring when speaking!
2. **Live Browser Tab Audio Share (`useTabAudioShare.ts`)**:
   - Button `"Chia sẻ âm thanh Tab"` (`data-testid="share-tab-audio-btn"`): calls `navigator.mediaDevices.getDisplayMedia({ video: true, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } })`.
   - Checks `stream.getAudioTracks().length > 0` (if user forgot to tick "Share tab audio", stops video tracks and displays clear Vietnamese hint: `"Hãy tích chọn 'Chia sẻ âm thanh tab' (Share tab audio) khi chọn cửa sổ!"`). Stops unused video track so only high-quality stereo audio is transmitted!
   - Emits `tab-audio:start` and streams audio via `RTCPeerConnection` (`tab-audio:signal`) to room peers; listeners automatically attach incoming remote `MediaStream` to a dedicated `<audio autoPlay>` element (and expose `window.__ngheNhacTabAudioStream` for visual status). Automatically stops when track ends (`onended`) or user clicks `"Dừng chia sẻ Tab"`.
3. **Real-Time Text Chat & Emoji Reactions (`ChatBox.tsx` & `ReactionOverlay.tsx`)**:
   - Scrollable message list (`data-testid="chat-message-list"`) rendering both `user` messages (bubble alignment for self vs. peer, nickname, `HH:mm` timestamp) and subtle centered `system` notices. Auto-scrolls to newest message.
   - Chat input (`data-testid="chat-input"`) + Send button (`data-testid="chat-send-btn"`), Enter to send, prevents empty messages.
   - Quick Reaction Bar (`❤️`, `🔥`, `🎶`, `🥰`, `👏`, e.g. `data-testid="reaction-btn-❤️"`) emitting `chat:react` and spawning floating animated emoji bubbles rising up the panel (`ReactionOverlay`).
   - Online Room Participants strip (`data-testid="participants-list"`) showing everyone in the room, who is in Voice, mic muted icon, and speaking glow.

## Acceptance Criteria
1. `npm run typecheck` and `npm run build` exit `0`.
2. `npm test` (`vitest run`) exits `0`, including unit/component tests in `tests/client/comms/` covering:
   - Chat rendering, sending message via `chat-input` + Enter / `chat-send-btn`, receiving `chat:message`, and triggering emoji `chat:react`.
   - WebRTC `VoiceChat` signaling lifecycle with mocked `RTCPeerConnection` and `getUserMedia`: joining voice, initiating SDP offer to existing peer, answering incoming SDP offer, buffering early ICE candidates before `remoteDescription`, toggling mic mute/deafen (`voice:state`), and resetting `audioDuckingFactor` on leave.
3. Verify strictly via `git status` / `git diff --name-only main` that ONLY files under `src/client/features/comms/` and `tests/client/comms/` were added or modified.
