# NgheNhacChung — Product & Technical Architecture Spec

## 1. Goal
Build **NgheNhacChung** ("Listen Together"), a real-time shared music room web application in Vietnamese where two or more users at separate endpoints can:
1. Create or join a room via a shared link/room code and set a display nickname.
2. Paste a music link (**YouTube / YouTube Music**, **SoundCloud**, **Direct Audio URL** `.mp3/.m4a/.wav/.ogg/.aac/.flac`, **Uploaded Local Audio File**, or **Demo Tracks** — plus optional **Live Browser Tab Audio Broadcast via WebRTC** for arbitrary streaming sites) so all endpoints hear the exact same music synchronized in real time (`play`, `pause`, `seek`, `queue`, drift-corrected via NTP-style server clock offset).
3. Exchange real-time **Text Chat** messages and animated **Emoji Reactions** inside the room.
4. Talk simultaneously via **WebRTC P2P Voice Chat** (with echo cancellation, mic mute, speaker deafen, speaking activity indicator, independent music vs. voice volume sliders, and optional **Auto-Ducking** that lowers music volume when someone speaks).

## 2. Non-Goals & Constraints
- **Zero Paid Services / Zero API Keys**: Must work out-of-the-box using free open-source libraries, YouTube IFrame API, SoundCloud Widget API, oEmbed metadata endpoints (with graceful offline fallback), HTML5 Audio, Socket.IO, and WebRTC with free public STUN (`stun:stun.l.google.com:19302`).
- **No External Publishing / No Secret Leaks**: Never commit secrets; never push or deploy automatically.
- **Single-Process Run Mode**: Running `npm start` (after `npm run build`) starts one Express + Socket.IO server serving both API/WebSocket and built React SPA + generated melodic demo WAV files on `PORT` (default `3000`, configurable via `PORT` env var).

## 3. Repository Structure & Strict Module Boundaries
```
src/
  shared/
    types.ts                  # Authoritative REST & Socket.IO TypeScript contracts
  server/
    index.ts                  # Express + HTTP + Socket.IO entrypoint (exports createAppServer for tests)
    roomStore.ts              # In-memory Room, Queue, Playback Sync, Chat & Voice state machine
    linkResolver.ts           # URL parser (YouTube, SoundCloud, Audio URL) + oEmbed metadata + SSRF check
    audioProxy.ts             # SSRF-safe HTTP/HTTPS audio stream proxy with Range header support
    demoTracks.ts             # Deterministic stereo melodic WAV generator for real local demo songs
  client/
    main.tsx                  # React root
    index.css                 # Tailwind CSS imports & custom animations
    App.tsx                   # Room join/onboarding screen & responsive studio room layout
    context/
      RoomContext.tsx         # Shared Socket.IO connection, NTP clock sync, RoomSnapshot & audioDuckingFactor
    features/
      player/                 # T-2 exclusive territory: multi-source adapters, sync engine, URL bar, queue UI
        PlayerWorkspace.tsx
        ...
      comms/                  # T-3 exclusive territory: text chat, floating reactions, WebRTC voice & tab audio
        CommsPanel.tsx
        ...
tests/
  server/                     # T-1 Vitest unit + Socket.IO integration tests
  client/
    player/                   # T-2 Vitest player & drift-sync tests
    comms/                    # T-3 Vitest chat & WebRTC manager tests
e2e/                          # T-4 Playwright multi-browser real-app verification
scripts/
  verify-ui.mjs               # T-4 CLI verification runner (boots real app, runs 2 Chromium contexts, saves screenshots)
```

## 4. Shared Contract (`src/shared/types.ts`)
All modules MUST adhere strictly to `src/shared/types.ts`:
- `TrackSourceType`: `'audio' | 'youtube' | 'soundcloud' | 'upload' | 'tab-stream'`
- `TrackItem`: `{ id, url, title, artist?, thumbnailUrl?, sourceType, externalId?, durationSec?, addedBy, addedAt }`
- `PlaybackState`: `{ currentTrack: TrackItem | null, isPlaying: boolean, positionSec: number, updatedAtServerMs: number, playbackRate: number, controllerName?: string }`
- `Participant`: `{ socketId, userId, nickname, joinedAt, inVoice, isMuted, isDeafened, isSharingTabAudio }`
- `ChatMessage`: `{ id, roomId, senderId, senderName, text, createdAt, kind: 'user' | 'system' }`
- `ReactionEvent`: `{ id, roomId, senderId, senderName, emoji, createdAt }`
- `RoomSnapshot`: `{ roomId, name, createdAt, participants, queue, playback, messages, activeTabStreamerSocketId }`

### Playback Synchronization Formula
1. Client periodically sends `sync:ping` `{ clientSendMs }` and receives `{ clientSendMs, serverNowMs }` at `clientRecvMs`.
2. `rttMs = clientRecvMs - clientSendMs`; `sampleOffsetMs = serverNowMs - (clientSendMs + rttMs / 2)` (keep median/EMA of last 5 samples).
3. At any moment on the client, `estimatedServerNowMs = Date.now() + clockOffsetMs`.
4. When `playback.currentTrack` is non-null:
   - If `playback.isPlaying === false`: target position is `playback.positionSec`.
   - If `playback.isPlaying === true`: `targetPositionSec = playback.positionSec + Math.max(0, (estimatedServerNowMs - playback.updatedAtServerMs) / 1000) * playback.playbackRate`.
5. Drift correction loop (every `1000ms`): if `Math.abs(adapter.getCurrentTime() - targetPositionSec) > 0.65`, seek adapter to `targetPositionSec`. On explicit `playback:updated` from seek/track-change, seek immediately if delta `> 0.25`.
