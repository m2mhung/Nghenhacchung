# Ticket T-2 Spec — Synced Multi-Source Music Player, Queue & Clock Drift Correction

## Context & Goal
Implement the complete **Synced Music Player & Collaborative Queue** vertical slice (`src/client/features/player/**` and `tests/client/player/**`) so that when any participant pastes a music link (YouTube, SoundCloud, Direct Audio `.mp3/.wav/.m4a/.ogg`, Local Audio Upload, or Demo Track — or receives a Live Tab Audio WebRTC stream), both endpoints hear and see the exact same song synchronized in real time (`< 300ms–650ms` drift tolerance) with independent local volume control and support for Voice Chat auto-ducking.

Read `.agentgrid/specs/architecture.md`, `src/shared/types.ts`, and `src/client/context/RoomContext.tsx` before starting.

## Strict File Boundaries (Parallel Worktree Safety)
- **ONLY create/modify files inside**:
  - `src/client/features/player/**`
  - `tests/client/player/**`
- **DO NOT touch** `package.json`, `package-lock.json`, `src/server/**`, `src/shared/**`, `src/client/App.tsx`, `src/client/context/RoomContext.tsx`, or `src/client/features/comms/**`! (T-3 runs in parallel on `comms/`.)

## Functional & UX Requirements (Vietnamese UI)
1. **Unified Multi-Source Player Adapters (`src/client/features/player/adapters/`)**:
   Define a clean `PlayerAdapter` interface (`load`, `play`, `pause`, `seekTo`, `getCurrentTime`, `getDuration`, `setVolume`, `destroy`) and implement:
   - `Html5AudioAdapter`: plays `audio` and `upload` tracks via `<audio preload="auto" crossOrigin="anonymous">`. If direct URL fails with media/CORS error (and is an external `http(s)` URL not already proxied), automatically retries once via `/api/proxy-audio?url=${encodeURIComponent(url)}`!
   - `YouTubeAdapter`: loads `https://www.youtube.com/iframe_api` dynamically on demand (idempotent loader), mounts `YT.Player` with `playsinline: 1, controls: 0, rel: 0`, implements `playVideo`, `pauseVideo`, `seekTo`, `getCurrentTime`, `getDuration`, `setVolume`. Displays the YouTube video frame cleanly inside the album/stage card (with toggle to collapse/show video) and handles unstarted/buffering states gracefully.
   - `SoundCloudAdapter`: loads `https://w.soundcloud.com/player/api.js` dynamically on demand, mounts hidden/compact SoundCloud iframe widget (`SC.Widget`), converts milliseconds <-> seconds (`seekTo(sec * 1000)`, `getPosition(ms => ...)`), `setVolume`.
   - `TabStreamAudioAdapter` (listener display when `currentTrack.sourceType === 'tab-stream'`): renders live animated equalizer/waveform status ("Đang nghe phát trực tiếp âm thanh Tab từ <addedBy>") while `CommsPanel` plays or exposes `window.__ngheNhacTabAudioStream` (`MediaStream`) if present, applying local volume & ducking cleanly!
2. **Real-Time Synchronization & Drift Correction Engine (`useSyncedPlayback.ts`)**:
   - Computes target playback position using `RoomContext`'s `clockOffsetMs`:
     - When `playback.isPlaying`: `targetSec = playback.positionSec + Math.max(0, (Date.now() + clockOffsetMs - playback.updatedAtServerMs) / 1000) * playback.playbackRate`
     - When paused: `targetSec = playback.positionSec`
   - On `playback` update from server:
     - Loads track if `currentTrack.id` changed.
     - Plays or pauses adapter to match `playback.isPlaying`.
     - Immediately seeks if `Math.abs(localSec - targetSec) > 0.35` on state transition.
   - Periodic drift check (`1000ms` interval): while playing, if `Math.abs(localSec - targetSec) > 0.65`, smoothly seeks adapter to `targetSec` and briefly flashes a subtle "Đã đồng bộ lại" indicator.
   - **Browser Autoplay Unlock Banner**: If `adapter.play()` rejects with `NotAllowedError` (browser blocked unmuted autoplay before user gesture), show a clear prominent button `[🔊 Nhấn để bật âm thanh & đồng bộ ngay]` (`data-testid="unlock-audio-btn"`) which resumes playback and seeks right to the current live `targetSec`!
   - **Track End**: When the active track finishes naturally (`ended`), emit `playback:ended { trackId: currentTrack.id }` so the room advances to the next queued song automatically.
3. **Effective Volume & Auto-Ducking**:
   - Local Music Volume slider (`0%–100%`, persisted in `localStorage`, plus Mute button).
   - Multiplies `effectiveVolume = userVolume * audioDuckingFactor` (from `useRoom()`) so when someone speaks in Voice Chat with Auto-Ducking enabled, music volume smoothly ducks!
4. **Link Input, Local Upload, Demo Tracks & Collaborative Queue (`PlayerWorkspace.tsx`)**:
   - **Add Music Bar**:
     - Input `data-testid="music-url-input"` with placeholder `"Dán link nhạc YouTube, SoundCloud hoặc link MP3/WAV trực tiếp..."`
     - Buttons: `"Phát ngay"` (`data-testid="play-now-btn"`, `queue:add` with `playNow: true`) and `"Thêm vào hàng chờ"` (`data-testid="add-queue-btn"`, `queue:add` with `playNow: false`).
     - `"Tải file nhạc"` button (`data-testid="upload-audio-btn"`, uploads `.mp3/.wav/.m4a/.ogg` to `POST /api/rooms/:roomId/upload` and adds to room!).
     - **Demo Tracks Quick-Pick**: Fetches `GET /api/demo-tracks` and renders clickable chips ("Thử nhanh nhạc mẫu:") so users or automated tests can start synced music in 1 click too!
   - **Now Playing Stage**:
     - Vinyl / album artwork animation (spins when `isPlaying`), song title, source badge (`YouTube` / `SoundCloud` / `Audio` / `File tải lên` / `Tab trực tiếp`), added-by badge, last action note (`"Minh vừa tua đến 01:15"`).
     - Interactive seek progress bar (`data-testid="seek-slider"`), Play/Pause button (`data-testid="play-pause-btn"`), Skip Next button (`data-testid="skip-next-btn"`), formatted `mm:ss / mm:ss` time display (`data-testid="playback-time"`), local volume slider (`data-testid="music-volume-slider"`), and Live Sync Status pill (`data-testid="sync-status-badge"`, e.g., `"Đồng bộ trực tiếp · RTT 12ms"`).
   - **Up Next Queue (`data-testid="track-queue-list"`)**:
     - Lists queued tracks with `"Phát bài này"` (`queue:play-track`) and `"Xoá"` (`queue:remove`) actions.

## Acceptance Criteria
1. `npm run typecheck` and `npm run build` exit `0`.
2. `npm test` (`vitest run`) exits `0`, including new tests in `tests/client/player/` covering:
   - Target timestamp calculation with positive/negative `clockOffsetMs` when playing vs. paused.
   - Drift threshold logic (no jitter seek when drift `< 0.65s`; corrective seek triggered when drift `> 0.65s`).
   - Effective volume computation with `audioDuckingFactor` (`userVolume = 0.8`, `ducking = 0.3` -> `0.24`).
   - Rendering `PlayerWorkspace`, pasting a music URL into `music-url-input`, clicking `play-now-btn` / `add-queue-btn`, rendering queue items, and handling autoplay-blocked unlock banner (`unlock-audio-btn`).
3. Verify strictly via `git status` / `git diff --name-only main` that ONLY files under `src/client/features/player/` and `tests/client/player/` were added or modified.
