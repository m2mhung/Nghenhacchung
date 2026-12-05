# Ticket T-6 Spec — Vercel Serverless Functions, Static Demo WAVs & WebRTC P2P Room/File Transport (Nhánh A)

## Context & Goal
Make **NgheNhacChung** 100% ready for zero-cost **Vercel Serverless** deployment while preserving full backward compatibility with `npm start` (Express + Socket.IO local server).
On Vercel Serverless, functions are stateless (no persistent Socket.IO server memory across instances and read-only filesystem without `/uploads`). Therefore:
1. Add `vercel.json` + Node.js Fluid Compute Serverless API handlers (`api/*.ts` using Web `Request`/`Response` named `GET`/`POST` exports — NO `runtime = 'edge'`, NO `export default function`, NO `fs.writeFile`/`multer` imports).
2. Generate the 3 stereo `.wav` demo tracks statically into `dist/client/demo-tracks/` during `npm run build` so Vercel CDN serves them directly with native HTTP `Range` support.
3. Implement a **WebRTC P2P Serverless Room & File Transport (`src/client/transport/`)** powered by `peerjs` (`RTCDataChannel`) that implements the exact `TypedClientSocket` interface used by `RoomContext` (plus chunked `RTCDataChannel` P2P local audio file streaming `p2p-audio://<id>` -> `Blob` URL on all peers!).

Read `.agentgrid/specs/architecture.md`, `src/shared/types.ts`, and `src/client/context/RoomContext.tsx` before starting.

## Strict File Boundaries (Parallel Worktree Safety with T-5 and T-7)
- **ONLY create/modify**:
  - `vercel.json`
  - `api/health.ts`, `api/demo-tracks.ts`, `api/resolve-link.ts`, `api/proxy-audio.ts`, `api/rooms.ts`
  - `scripts/generate-static-demo-tracks.mjs`
  - `src/client/transport/**` (`createAdaptiveSocket.ts`, `p2pSocketAdapter.ts`, `p2pFileShare.ts`, `types.ts`)
  - `src/client/context/RoomContext.tsx`
  - `package.json` & `package-lock.json` (install `peerjs` in `dependencies` and run `node scripts/generate-static-demo-tracks.mjs` inside `"build"`)
  - `tests/server/vercelFunctions.test.ts`
  - `tests/client/transport/p2pSocketAdapter.test.ts`
- **DO NOT touch** `src/client/App.tsx`, `src/client/index.css`, `src/client/features/player/**`, `src/client/features/comms/**`, `e2e/**`, `playwright.config.ts`, or `scripts/verify-ui.mjs`! (`T-5` and `T-7` are running in parallel on those files!)

## Detailed Technical Requirements

### 1. Vercel Configuration & Serverless Node.js Functions (`vercel.json` & `api/*.ts`)
- Follow Vercel 2026 Fluid Compute best practices:
  - Default Node.js runtime (do NOT specify `runtime = 'edge'`).
  - Every `api/*.ts` file MUST use **named exports** (`export async function GET(request: Request): Promise<Response>` / `export async function POST(request: Request): Promise<Response>`), standard Web `Request` / `Response`, and `console.error(...)` logging in error blocks.
  - Never import `express`, `multer`, or `fs.writeFile` in `api/*.ts`.
- Endpoints:
  - `api/health.ts` (`GET`): returns `Response.json({ ok: true, mode: 'serverless', transport: 'p2p', rooms: 0, uptimeSec: Math.floor(process.uptime()) })`. (Note: local Express `/api/health` returns `{ ok: true, rooms, uptimeSec }` without `mode: 'serverless'`, allowing automatic runtime detection!)
  - `api/demo-tracks.ts` (`GET`): returns `Response.json({ ok: true, tracks: DEMO_TRACK_LIST })` pointing to `/demo-tracks/dem-mua-sai-gon.wav`, `/demo-tracks/lofi-chieu-cuoi-tuan.wav`, `/demo-tracks/song-bien-hoang-hon.wav`.
  - `api/rooms.ts` (`POST`): parses `{ roomId?, name?, nickname? }`, generates friendly slug `phong-xxxxxx` if `roomId` omitted, and returns `201` `Response.json({ ok: true, roomId, room: emptySnapshot })` statelessly.
  - `api/resolve-link.ts` (`POST`): parses `{ url }`, calls `resolveMusicLink(url)` from `../src/server/linkResolver.js`, returns `200 { ok: true, track }` or `400 { ok: false, error }`.
  - `api/proxy-audio.ts` (`GET`): extracts `?url=...`, validates via `validateSafeExternalUrl` (`../src/server/audioProxy.js`) with full DNS-pinning SSRF protection (blocking loopback, RFC1918, link-local `169.254.169.254`, IPv6 `::1`/`fe80::`/`fc00::`/`::ffff:127.0.0.1`, redirect hops, `text/html`), forwards `Range` header (`bytes=...`), and streams upstream audio bytes back via Web `ReadableStream` (`200` or `206 Partial Content` with `Content-Type`, `Accept-Ranges`, `Content-Range`, `X-Content-Type-Options: nosniff`)!
- `vercel.json`:
  - `"buildCommand": "npm run build"`, `"outputDirectory": "dist/client"`, SPA rewrite `{ "source": "/((?!api/|demo-tracks/|assets/).*)", "destination": "/index.html" }`.
- `scripts/generate-static-demo-tracks.mjs`: generates the 3 stereo PCM `.wav` demo files into `dist/client/demo-tracks/` after `vite build` so static deployments always include `/demo-tracks/*.wav`.

### 2. WebRTC P2P Virtual Socket Transport (`src/client/transport/p2pSocketAdapter.ts`)
Implement a `TypedClientSocket`-compatible adapter that runs rooms peer-to-peer without any stateful backend:
- **Transport Auto-Selection (`createAdaptiveSocket.ts`)**:
  - Checks URL query `?transport=p2p` or `?transport=socketio` first (override for deterministic testing!).
  - Otherwise probes `GET /api/health`: if response has `mode === 'serverless'` (or `/socket.io/` fails on Vercel), activates **P2P mode**; when running locally via `npm start` (`mode !== 'serverless'`), uses **Socket.IO mode** seamlessly!
- **P2P Signaling & Room Topology**:
  - Supports **TWO** P2P transport backends behind a clean `PeerTransportDriver` interface:
    1. **Production WebRTC `PeerJS` Driver** (`peerjs` using free public PeerServer cloud + STUN `stun.l.google.com:19302`, `stun1.l.google.com:19302`, plus optional `import.meta.env.VITE_ICE_SERVERS_JSON`):
       - Deterministic room host ID `nnc-v1-${sanitizedRoomId}-host`.
       - First user claims `nnc-v1-${sanitizedRoomId}-host` and acts as P2P Room Coordinator (maintains authoritative `RoomSnapshot`, processes `queue:*`, `playback:*`, `sync:ping` -> `sync:pong` using host clock, `chat:*`, `voice:*`, `tab-audio:*`, and broadcasts state updates over `RTCDataChannel` to all connected peers!).
       - Subsequent users receiving `unavailable-id` immediately register `nnc-v1-${sanitizedRoomId}-${shortRandom}` and open a reliable `DataConnection` to `nnc-v1-${sanitizedRoomId}-host`!
       - **Host Failover**: Every `room:state` snapshot replicates to all peers; if the host disconnects, the earliest-joined remaining peer claims `nnc-v1-${sanitizedRoomId}-host` with the preserved `RoomSnapshot` and remaining peers reconnect automatically!
    2. **Same-Origin `BroadcastChannel` + In-Memory Test Driver** (`?transport=p2p-local` or unit test injection): allows unit tests and local multi-context tests to exercise 100% of the P2P Coordinator/Guest protocol deterministically even without external internet access!
- **WebRTC Voice & Tab Audio Relay over P2P DataChannel**:
  - Relays `voice:join`, `voice:leave`, `voice:state`, `voice:signal`, `tab-audio:start`, `tab-audio:stop`, `tab-audio:signal` across the P2P room so existing `useVoiceChat` and `useTabAudioShare` (`RTCPeerConnection`) establish direct P2P voice & tab audio on Vercel with zero changes!
- **P2P Local Audio File Streaming (`p2pFileShare.ts`)**:
  - In P2P/Serverless mode, intercepts `window.fetch` calls to `POST /api/rooms/:roomId/upload` (and exposes `(window as any).__nncResolveP2PAudioUrl = (url: string) => string`):
    - Reads the uploaded `File` (`ArrayBuffer`), registers a local `URL.createObjectURL(blob)` mapped to `p2p-audio://<fileId>/<safeName>`, broadcasts the file in `64 KB` binary/base64 chunks over the P2P room channel (capping at 25 MB with friendly error if larger), and reconstructs the `Blob` URL on every connected peer (including late joiners when uploader is still in the room)!
    - Returns `{ ok: true, url: blobUrlOrP2pUrl, title }` so `PlayerWorkspace` plays & syncs uploaded local MP3/WAV files across devices on Vercel without touching disk!

## Acceptance Criteria
1. `npm run typecheck` and `npm run build` exit `0`, producing `dist/client/index.html` AND all 3 static `.wav` files in `dist/client/demo-tracks/`.
2. `npm test` (`vitest run`) exits `0`, including:
   - `tests/server/vercelFunctions.test.ts` testing `GET /api/health` (`mode: 'serverless'`), `GET /api/demo-tracks`, `POST /api/rooms`, `POST /api/resolve-link`, and `GET /api/proxy-audio` (SSRF `400`/`403` rejection + `206` Range `ReadableStream` response).
   - `tests/client/transport/p2pSocketAdapter.test.ts` testing 2+ P2P peers joining a room (Host + Guest), NTP `sync:ping`/`sync:pong`, `queue:add` ( calling `/api/resolve-link` or direct demo URL), synced `playback:play/pause/seek/ended`, `chat:send`, `chat:react`, `voice:signal` relay, host disconnect failover, and P2P chunked audio file transfer!
3. Verify `api/*.ts` uses named `GET`/`POST` exports on Node.js runtime (no `runtime = 'edge'`, no `export default function`, no `multer`/`fs.writeFile`).
4. `git diff --name-only main` touches ONLY the files listed in Strict File Boundaries above.
