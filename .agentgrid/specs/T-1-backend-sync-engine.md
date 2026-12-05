# Ticket T-1 Spec — Backend Sync Engine, Link Resolver, Audio Proxy & App Scaffold

## Context & Goal
Establish the full-stack TypeScript foundation for **NgheNhacChung**, complete all backend services (`src/server/`), define the locked shared contract (`src/shared/types.ts`), and provide the base React client shell (`src/client/context/RoomContext.tsx`, `src/client/App.tsx`, and clean placeholder components for `PlayerWorkspace` and `CommsPanel`) so downstream frontend tickets (`T-2` and `T-3`) can execute in parallel without touching `package.json` or `src/server/`.

Read `.agentgrid/specs/architecture.md` and `.agentgrid/RULES.md` before starting.
Remember: run `agrid ticket restate T-1 --note "..."` before coding, `agrid ticket start T-1`, record test/health evidence via `agrid ticket evidence T-1 ...`, commit all work cleanly on git, and `agrid ticket submit T-1`.

## Files & Areas to Create / Touch
- Project config: `package.json`, `tsconfig.json`, `vite.config.ts`, `vitest.config.ts`, `index.html`
- Shared contract: `src/shared/types.ts`
- Backend:
  - `src/server/index.ts` (Express + HTTP + Socket.IO server; exports `createAppServer(options?)` for programmatic test startup on port `0` AND starts listening on `process.env.PORT || 3000` when run directly)
  - `src/server/roomStore.ts` (Room lifecycle, participant presence, collaborative playlist queue, server-authoritative `PlaybackState` computation, chat history cap 100 messages, emoji reaction broadcast, WebRTC voice mesh signaling + live tab audio signaling)
  - `src/server/linkResolver.ts` (Parses YouTube `youtube.com/watch`, `youtu.be/`, `music.youtube.com/watch`, `youtube.com/shorts/`, `youtube.com/embed/`; SoundCloud `soundcloud.com/...`; direct audio `.mp3`, `.wav`, `.m4a`, `.ogg`, `.aac`, `.flac` or `/demo-tracks/*` or `/uploads/*`; fetches title/author/thumbnail via YouTube/SoundCloud public oEmbed with 2500ms timeout and clean fallback title so offline/timeout never fails!)
  - `src/server/audioProxy.ts` (`GET /api/proxy-audio?url=...` supporting HTTP `Range` request/response passthrough (`206 Partial Content`, `Content-Range`, `Accept-Ranges`, `Content-Type`) AND strict SSRF protection rejecting non-http(s) schemes, `localhost`, loopback `127.0.0.0/8` / `::1`, link-local `169.254.0.0/16`, and private RFC1918 IPs `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, including DNS lookup check)
  - `src/server/demoTracks.ts` (Generates 3 real playable stereo 16-bit PCM `.wav` melodic demo tracks of 12–20 seconds each on startup if missing, e.g. `dem-mua-sai-gon.wav`, `lofi-chieu-cuoi-tuan.wav`, ` sóng-bien-hoang-hon.wav` -> ASCII slug `song-bien-hoang-hon.wav`, with Vietnamese metadata served via `GET /api/demo-tracks` and static `/demo-tracks/<filename>.wav` supporting HTTP Range requests!)
  - Local audio file upload endpoint: `POST /api/rooms/:roomId/upload` using `multer` (max 30MB, accepts audio MIME types or `.mp3/.wav/.m4a/.ogg/.aac/.flac` extensions, saves to `uploads/` and serves at `/uploads/<safeFilename>` with HTTP Range support, returning `{ ok: true, url, title }`)
- Client base shell (enables parallel T-2 & T-3 without `package.json` or context conflicts):
  - `src/client/main.tsx`, `src/client/index.css` (Tailwind v4 `@tailwindcss/vite` or Tailwind v3 configured cleanly)
  - `src/client/context/RoomContext.tsx` (Connects `socket.io-client`, manages `roomId`, `userId`, `nickname`, `room` (`RoomSnapshot | null`), `clockOffsetMs`, `rttMs` via periodic `sync:ping`, `audioDuckingFactor` (`number`, default `1`), `setAudioDuckingFactor`, `joinRoom(roomId, nickname)`, `leaveRoom()`, `updateNickname(name)`)
  - `src/client/App.tsx` (Basic working room creation/join screen + room shell rendering `<PlayerWorkspace />` and `<CommsPanel />`)
  - `src/client/features/player/PlayerWorkspace.tsx` (Minimal placeholder component consuming `useRoom()` — T-2 will replace this)
  - `src/client/features/comms/CommsPanel.tsx` (Minimal placeholder component consuming `useRoom()` — T-3 will replace this)
- Backend tests:
  - `tests/server/linkResolver.test.ts`
  - `tests/server/audioProxy.test.ts`
  - `tests/server/roomSyncAndSignaling.test.ts`

## Pre-install Dependencies in `package.json`
Install ALL dependencies needed across T-1..T-4 now so `package.json` and `package-lock.json` stay stable:
- Runtime: `express`, `socket.io`, `socket.io-client`, `cors`, `multer`, `react`, `react-dom`, `lucide-react`
- Dev/Build/Test: `typescript`, `tsx`, `vite`, `@vitejs/plugin-react`, `tailwindcss`, `@tailwindcss/vite`, `@types/node`, `@types/express`, `@types/cors`, `@types/multer`, `@types/react`, `@types/react-dom`, `vitest`, `jsdom`, `@testing-library/react`, `@testing-library/jest-dom`, `@playwright/test`
- Scripts in `package.json`:
  - `"dev"`: runs backend + vite dev (or Express + Vite middleware mode on single port so WebSocket + API + HMR work on one port!)
  - `"build"`: builds Vite client (`dist/client`) and checks TypeScript (`tsc --noEmit`)
  - `"start"`: runs compiled/tsx server serving `dist/client` + API + Socket.IO on `PORT` (default `3000`)
  - `"test"`: `vitest run`
  - `"typecheck"`: `tsc --noEmit`

## Key Socket.IO & REST Requirements
1. **REST Endpoints**:
   - `GET /api/health` -> `200 { ok: true, rooms: number, uptimeSec: number }`
   - `POST /api/rooms` `{ name?: string, nickname?: string }` -> `201 { ok: true, roomId: string, room: RoomSnapshot }` (generates friendly slug like `phong-ab12cd` if `roomId` not specified; joining an non-existent `roomId` via `room:join` ALSO auto-creates the room so shared links always work even after server restart!)
   - `GET /api/rooms/:roomId` -> `200 { ok: true, room: RoomSnapshot }` or `404`
   - `GET /api/demo-tracks` -> `200 { ok: true, tracks: Array<{ url: string, title: string, artist: string, durationSec: number }> }`
   - `POST /api/resolve-link` `{ url: string }` -> `200 { ok: true, track: Omit<TrackItem, 'id' | 'addedBy' | 'addedAt'> }` or `400 { ok: false, error: string }`
   - `GET /api/proxy-audio?url=...` -> `400/403` for invalid or private/loopback SSRF URLs; streams public audio with Range support otherwise.
   - `POST /api/rooms/:roomId/upload` -> multipart `file` field -> `201 { ok: true, url: string, title: string }`.
2. **Socket.IO Events** (must match `architecture.md` & `src/shared/types.ts`):
   - `room:join`, `room:leave`, `room:nickname`, `sync:ping`
   - `queue:add` (`{ url, title?, artist?, playNow? }` — if room currently has `currentTrack === null`, automatically loads it as `currentTrack` and starts playing (`isPlaying: true`, `positionSec: 0`, `updatedAtServerMs: Date.now()`)! If `playNow === true`, plays immediately; otherwise appends to `queue`!)
   - `queue:remove`, `queue:play-track`
   - `playback:play`, `playback:pause`, `playback:seek`, `playback:next`, `playback:ended` (idempotent by `trackId`: only advances if `playback.currentTrack?.id === payload.trackId`)
   - `chat:send` (trims text, max 1000 chars, broadcasts `chat:message`), `chat:react` (broadcasts `chat:reaction`)
   - `voice:join`, `voice:leave`, `voice:state`, `voice:signal` (relays SDP offer/answer/ICE candidate to `targetSocketId` with `fromSocketId` and `fromNickname`)
   - `tab-audio:start`, `tab-audio:stop`, `tab-audio:signal` (updates `isSharingTabAudio`, `activeTabStreamerSocketId`, and cleans up automatically if the streamer disconnects!)
   - On socket disconnect: removes participant, emits `voice:peer-left` if they were `inVoice`, clears `activeTabStreamerSocketId` if they were streaming tab audio, appends system chat message, broadcasts updated `room:participants`.

## What Must NOT Be Touched
- `.agentgrid/RULES.md`, `.agentgrid/MOA.md`, `.agentgrid/specs/*`

## Acceptance Criteria (All Must Pass & Have Recorded Evidence)
1. `npm run typecheck` exits `0` with zero TypeScript errors across shared, server, and client code.
2. `npm run build` exits `0` and produces `dist/client/index.html`.
3. `npm test` (`vitest run`) exits `0` with comprehensive tests verifying:
   - Link resolution for YouTube (`watch?v=`, `youtu.be/`, `music.youtube.com`, `shorts/`), SoundCloud, and Direct Audio URLs, plus rejection of `javascript:` / malformed URLs.
   - SSRF protection on `/api/proxy-audio` rejecting `http://127.0.0.1`, `http://localhost`, `http://169.254.169.254`, `http://192.168.1.1`, `http://10.0.0.1`, `file:///etc/passwd` with `400` or `403`.
   - Real 2-client Socket.IO room test: Client A & Client B join same room -> Client A emits `queue:add` -> both receive `playback:updated` with `isPlaying: true` -> wait/advance, pause, seek, `playback:ended` idempotency (sending `playback:ended` twice with same `trackId` only skips once!) -> `sync:ping` returns accurate `serverNowMs` -> `chat:send` & `chat:react` reach both clients -> `voice:join` & `voice:signal` relay SDP/ICE between Client A and Client B and emit `voice:peer-left` on disconnect.
4. Real server smoke check: starting the built server on a test port responds `200` on `GET /api/health`, `GET /api/demo-tracks` returns 3 demo tracks, and `GET /demo-tracks/dem-mua-sai-gon.wav` returns `200` / `206` with `audio/wav` content and valid RIFF WAV header bytes.
