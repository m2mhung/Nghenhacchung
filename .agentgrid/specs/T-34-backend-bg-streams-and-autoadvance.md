# Ticket T-34 Spec — Fix YouTube Audio Socket Timeout, Add SSRF-Safe SoundCloud Progressive Audio Stream & Authoritative Room/P2P Track-End Auto-Advance

## Context & Goal
Enable reliable background / screen-locked audio streaming and queue auto-advance on the backend and P2P room coordinator for Milestone M8 (`owner-bg-playback-2026-12-14-001`):
1. Fix a mid-song socket idle timeout bug in `src/server/youtubeAudioStream.ts` that kills active `<audio>` streams during normal mobile browser TCP buffer backpressure while screen-locked.
2. Add an SSRF-safe progressive MP3 audio stream endpoint `GET /api/soundcloud-audio?url=...` (Express + Vercel Fluid Compute `api/soundcloud-audio.ts`) so mobile/PWA (and Desktop Background Audio Mode) clients can play public SoundCloud tracks through a native `<audio playsInline>` element instead of a cross-origin `SC.Widget` iframe.
3. Add an authoritative track-end auto-advance watchdog in `RoomStore` (`src/server/roomStore.ts` + `src/server/index.ts`) and the P2P Host coordinator (`src/client/transport/p2pSocketAdapter.ts`) so rooms advance from Track 1 to Track 2 on time even when every listener's phone screen is locked and mobile browsers throttle or delay client `playback:ended` events.

Read `.agentgrid/RULES.md`, `.agentgrid/LESSONS.md`, and `.agentgrid/specs/M8-background-playback-feasibility.md` before starting.
Remember: run `agrid ticket restate T-34 --note "..."` before coding, record test/smoke evidence via `agrid ticket evidence T-34 ...`, clean up any temporary `dist/` or `test-results/` directories before submitting (per `LESSONS.md` §1), commit cleanly on git, and `agrid ticket submit T-34`.

## Strict File Boundaries (Parallel Worktree Safety with T-35)
- **ONLY create/modify files inside**:
  - `src/server/youtubeAudioStream.ts`
  - `src/server/soundCloudAudioStream.ts` (new)
  - `api/soundcloud-audio.ts` (new)
  - `src/server/index.ts`
  - `src/server/roomStore.ts`
  - `src/client/transport/p2pSocketAdapter.ts`
  - `e2e/vercelStatelessServer.ts`
  - `tests/server/youtubeAudioStream.test.ts`
  - `tests/server/soundCloudAudioStream.test.ts` (new)
  - `tests/server/roomSyncAndSignaling.test.ts`
  - `tests/server/vercelFunctions.test.ts`
  - `tests/client/transport/p2pSocketAdapter.test.ts`
- **DO NOT touch** `src/client/lib/**`, `src/client/context/**`, `src/client/features/**`, `src/client/App.tsx`, `src/client/i18n/**`, `package.json`, `public/sw.js`, or `README.md` (`T-35` runs in parallel on client player/platform/UI files).

## Detailed Technical Requirements

### 1. Fix Mid-Song Socket Idle Timeout in `src/server/youtubeAudioStream.ts`
- In `defaultPinnedStreamRequest` + `openValidatedMediaStream`:
  - Currently `lib.request({ ..., timeout: remainingMs })` sets a ~2.5s socket inactivity timeout on `upstreamReq`. When `handleResponse` fires, `clearTimeout(hardTimer)` clears the header deadline timer, **but `upstreamReq`'s socket idle timeout remains ~2.5s for the rest of the audio stream**. When a mobile browser buffers 1–2 MB of audio while screen-locked and pauses TCP reads for >3 seconds, `upstreamReq` emits `'timeout'` and destroys the stream mid-song!
  - **Fix**: Inside `handleResponse`, as soon as non-redirect `200`/`206` audio response headers are validated (right before `resolve({ upstreamReq, upstreamRes, ... })`), call `upstreamReq.setTimeout?.(0)` (and remove or disable the connection-phase `'timeout'` killer after headers arrive) so initial connection + response headers are still strictly bounded by `remainingMs` (`<= 3500ms`), while active byte streaming is never killed by normal browser `<audio>` buffer pauses.
- Expand `DEFAULT_PIPED_BASE_URLS` to `['https://pipedapi.kavin.rocks', 'https://pipedapi.adminforge.de', 'https://pipedapi.in.projectsegfau.lt']` while strictly respecting `deadlineAtMs` so total probe latency never exceeds `MAX_YOUTUBE_AUDIO_TIMEOUT_MS` (`3500ms`).

### 2. SSRF-Safe SoundCloud Progressive Audio Stream (`src/server/soundCloudAudioStream.ts` & `api/soundcloud-audio.ts`)
- Create `src/server/soundCloudAudioStream.ts` following the exact security and streaming architecture of `src/server/youtubeAudioStream.ts` and `src/server/audioProxy.ts`:
  - Export `SoundCloudAudioStreamError` (`statusCode`, `fallback = 'iframe' as const`), `SoundCloudAudioStreamOptions` (`fetchFn`, `lookupFn`, `requestFn`, `timeoutMs`, `maxRedirects`, `disableCache`), `clearSoundCloudAudioStreamCache()`, `resolveSoundCloudProgressiveAudio(rawUrl, options, deadlineAtMs?)`, `openSoundCloudAudioStream(rawUrl, rangeHeader, options?)`, and `createSoundCloudAudioStreamHandler(options?)`.
  - **URL Validation**:
    - Require a non-empty `url` query parameter (`400` if missing or invalid URL).
    - Allow only public SoundCloud hosts (`SOUNDCLOUD_HOSTS` from `../shared/soundCloudLinks.js`, plus `on.soundcloud.com` resolved via `resolveSoundCloudShareUrl` from `./linkResolver.js` with `validateSafeExternalUrl` SSRF check).
    - Reject personalized/reserved routes (`isReservedSoundCloudPath(parsed)` -> `422` with `SOUNDCLOUD_ROUTE_ERROR` and `fallback: 'iframe'`) and set/playlist URLs (`/<artist>/sets/<slug>` -> `400` with `fallback: 'iframe'`, since sets are expanded into individual track URLs by `playlistResolver.ts`).
  - **Progressive MP3 Extraction (0 API keys, $0 cost, 90s TTL cache up to 128 entries)**:
    1. Validate canonical track page URL via `validateSafeExternalUrl(cleanTrackUrl, options.lookupFn)` and fetch HTML within `deadlineAtMs` (`DEFAULT_SOUNDCLOUD_AUDIO_TIMEOUT_MS = 3500`, `MAX_SOUNDCLOUD_AUDIO_TIMEOUT_MS = 4000`).
    2. Parse `window.__sc_hydration = [...]` JSON array from the HTML.
    3. Locate the `hydratable === 'sound'` (or track object with `media.transcodings`) and `hydratable === 'apiClient'` (`data.id` -> `clientId`). If `sound.policy === 'BLOCK'` or `sound.streamable === false`, throw `SoundCloudAudioStreamError(422, 'Track is blocked or not streamable.')`.
    4. Search `sound.media?.transcodings` for a transcoding with `format?.protocol === 'progressive'` (preferring `format?.mime_type` starting with `'audio/mpeg'`, then any `'audio/*'`). If no progressive transcoding exists (e.g. HLS-only / encrypted Go+ track) or `clientId` / `transcoding.url` is missing, throw `SoundCloudAudioStreamError(502, 'No progressive SoundCloud audio stream available; falling back to widget iframe.')`.
    5. Construct the SoundCloud media resolution URL (`new URL(transcoding.url)` with `client_id` and `track_authorization` if present on `sound.track_authorization`), validate it via `validateSafeExternalUrl(..., options.lookupFn)`, fetch JSON `{ url?: string }`, and validate that `url` is a non-empty `http(s)` CDN stream URL.
  - **DNS-Pinned Byte Streaming with HTTP `Range` (`200` / `206`)**:
    - Stream the resolved CDN URL using DNS-pinned `http.request` / `https.request` (`validateSafeExternalUrl` on initial URL and every redirect up to `maxRedirects = 3`, rejecting private/loopback/link-local/metadata IPs with `403`, forwarding `Range: bytes=...` header, returning `206 Partial Content` + `Content-Range` + `Accept-Ranges: bytes` + `Content-Type: audio/mpeg` + `X-Content-Type-Options: nosniff` + `Access-Control-Allow-Origin: *` + `Cache-Control: no-store`, and calling `upstreamReq.setTimeout?.(0)` once response headers arrive!).
- Mount `app.get('/api/soundcloud-audio', createSoundCloudAudioStreamHandler(options.soundCloudAudioOptions))` in `src/server/index.ts` (adding optional `soundCloudAudioOptions?: SoundCloudAudioStreamOptions` to `AppServerOptions`).
- Create `api/soundcloud-audio.ts` exporting `export async function GET(request: Request, maybeOptions?: SoundCloudAudioStreamOptions): Promise<Response>` (Node.js runtime, no `express`/`multer` imports, no disk writes — matching `api/youtube-audio.ts`), and register `api/soundcloud-audio.ts` (`GET`) in `EXPECTED_API_FUNCTIONS` and `createVercelStatelessServer` in `e2e/vercelStatelessServer.ts`!

### 3. Authoritative Track-End Auto-Advance Watchdog (`src/server/roomStore.ts`, `src/server/index.ts` & `src/client/transport/p2pSocketAdapter.ts`)
- **In `src/server/roomStore.ts` & `src/server/index.ts`**:
  - Add optional `RoomStoreOptions` to `new RoomStore(options?: RoomStoreOptions)`:
    - `autoAdvanceGraceMs?: number` (default `1500` ms; settable for fast unit tests, e.g. `80` ms).
    - `onAutoAdvance?: (payload: { roomId: string; playback: PlaybackState; queue: TrackItem[] }) => void`.
  - Add `dispose(): void` on `RoomStore` to clear all pending per-room auto-advance timers, and call `roomStore.dispose()` inside `AppServerInstance.close()` in `src/server/index.ts`.
  - Whenever a room's `playback` changes (`addTrack`, `playTrackFromQueue`, `play`, `pause`, `seek`, `skipNext`, `handleTrackEnded`, `startTabAudio`, `removeSocket`):
    - Clear any existing auto-advance timer for that `roomId`.
    - If `room.participants.size > 0` and `room.playback.isPlaying` and `room.playback.currentTrack` and `room.playback.currentTrack.sourceType !== 'tab-stream'` and `typeof room.playback.currentTrack.durationSec === 'number' && room.playback.currentTrack.durationSec > 0`:
      - Compute `livePosSec = computeLivePositionSec(room.playback, now)`.
      - Compute `remainingSec = Math.max(0, room.playback.currentTrack.durationSec - livePosSec) / Math.max(0.25, room.playback.playbackRate || 1)`.
      - Schedule a timer for `delayMs = Math.max(50, Math.round(remainingSec * 1000 + autoAdvanceGraceMs))` (call `(timer as NodeJS.Timeout).unref?.()` so it never blocks Node exit).
      - When the timer fires: verify the room still exists, `room.playback.isPlaying === true`, and `room.playback.currentTrack?.id === scheduledTrackId`. If a client's `playback:ended` already advanced the track, this check is a clean no-op! Otherwise, call `this.advanceToNextInternal(room, 'Hệ thống', 'Tự động chuyển bài tiếp theo')`, reschedule if the newly started queued track also has `durationSec > 0`, and invoke `onAutoAdvance({ roomId, playback: this.clonePlayback(room.playback), queue: room.queue.map(t => ({ ...t })) })`.
  - In `src/server/index.ts`, wire `onAutoAdvance` to broadcast `io.to(roomId).emit('playback:updated', playback)` and `io.to(roomId).emit('queue:updated', queue)`.
- **In `src/client/transport/p2pSocketAdapter.ts`**:
  - Add the matching authoritative track-end watchdog on the P2P Host coordinator (`autoAdvanceGraceMs` option in `P2PSocketAdapterOptions`, default `1500` ms) so when `isHost === true` and `room.playback.isPlaying` on a track with `durationSec > 0` (`sourceType !== 'tab-stream'`), the P2P Host automatically advances to the next queued track after `remainingSec / playbackRate + graceMs` if no peer's `playback:ended` arrived first, broadcasting `playback:updated` + `queue:updated` to all connected P2P guests and cleaning up timers on pause/host-change/disconnect/destroy!

## Acceptance Criteria (All Must Pass & Have Recorded Evidence)
1. `npm run typecheck` and `npm run build` exit `0`.
2. `npm test` (`vitest run`) exits `0`, including new/updated unit & integration tests verifying:
   - `youtubeAudioStream.test.ts`: socket idle timeout is cleared (`setTimeout(0)`) once upstream `200`/`206` audio headers arrive so a stream pausing >3s mid-body is NOT aborted, while initial header hangs still time out cleanly with `502` `fallback: 'iframe'`.
   - `soundCloudAudioStream.test.ts` & `vercelFunctions.test.ts`: `GET /api/soundcloud-audio?url=...` (both Express handler and `api/soundcloud-audio.ts` Web `GET(Request)`) extracts progressive MP3 from `__sc_hydration` + `api-v2` media endpoint, supports HTTP `Range` (`206 Partial Content`), blocks private/loopback/metadata SSRF IPs (`127.0.0.1`, `169.254.169.254`, `192.168.1.1` including redirect & media-URL DNS checks) with `403`, rejects personalized `/discover/sets/personalized-tracks::...` with `422`, and returns `502 { ok: false, fallback: 'iframe' }` for HLS-only tracks.
   - `roomSyncAndSignaling.test.ts` & `p2pSocketAdapter.test.ts`: when Track 1 (`durationSec > 0`) plays to completion and NO client emits `playback:ended` (simulating all clients screen-locked/throttled), both Express `RoomStore` + Socket.IO and `p2pSocketAdapter` P2P Host automatically advance to Track 2 after `durationSec + graceMs`, cancel the timer on `playback:pause`, reschedule accurately on `playback:seek`, and remain 100% idempotent if a client emits `playback:ended` right before or after the timer.
3. Verify `verifyVercelDeployReadiness(process.cwd())` from `e2e/vercelStatelessServer.ts` passes with `api/soundcloud-audio.ts (GET)` included, and `git diff --name-only main` touches ONLY the files permitted in `T-34`'s Strict File Boundaries.
