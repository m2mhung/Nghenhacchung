# Ticket T-11 Spec — N-User 3-Tier Smooth NTP Sync (`0.97x–1.03x`), Room Roles/Permissions, `Chọn bởi` History & Full M5 Integration + E2E

## Context & Goal
Unify all **Milestone M5** capabilities into the main application after `M4` (`T-5..T-8`) and `T-9` + `T-10` are merged:
1. **3-Tier Smooth NTP Sync for N Listeners (`Socket.IO` + `WebRTC P2P`)**:
   - Multi-round NTP clock offset (`clockOffsetMs` + `RTT/2` outlier filtering).
   - Broadcast authoritative playback packet `{ currentTrack, isPlaying, positionSec, updatedAtServerMs, playbackRate }` (with alias clarity `anchorPositionSec` / `anchorTimestampMs`).
   - **3-Tier Drift Correction** across `Html5AudioAdapter` & `YouTubeAdapter` (`useSyncedPlayback.ts` + `syncMath.ts`):
     - `|drift| < 0.08s` (`< 80ms`): hold `playbackRate = 1.0` (perfect lock, zero touch).
     - `0.08s <= |drift| <= 0.60s` (`80ms–600ms`): smooth proportional `playbackRate` adjustment clamped to **`[0.97, 1.03]`** (e.g., behind by `300ms` -> `1.02x–1.03x`; ahead by `300ms` -> `0.97x–0.98x`) so N listeners converge imperceptibly WITHOUT seeking clicks/stutters! Automatically restores `1.0x` once `|drift| < 0.05s`.
     - `|drift| > 0.60s` (`> 600ms`): immediate `seekTo(targetSec)` + reset `playbackRate = 1.0`.
2. **Multi-User Room Roles, Collaborative/Locked Permissions & `"Chọn bởi: <Tên>"`**:
   - Participant roles: **`'host'` (`Chủ phòng`)**, **`'dj'` (`DJ`)**, **`'member'` (`Thành viên`)**. First user creating/joining room is `host` (if `host` leaves, earliest DJ/member auto-promotes to `host`!).
   - Room permission setting `controlMode: 'open' | 'host-dj-only'` (**default `'open'`** so everyone with a display name can add songs/playlists & control playback collaboratively; Host has a 1-click toggle `data-testid="toggle-room-lock-btn"` to switch between `"Mọi thành viên được chọn bài"` and `"Chỉ Chủ phòng & DJ điều khiển"`, plus Host can promote/demote any participant to `DJ`!).
   - Prominent **`"Chọn bởi: <Tên>"`** (`addedBy`) badge displayed consistently on **Now Playing**, **Up Next Queue**, and **Recent History / Library**!
3. **Wire PWA (`T-9`) & Persistent Library/Playlists/Stats (`T-10`) into Full App**:
   - Link `/manifest.webmanifest`, `/icons/apple-touch-icon.png`, `apple-mobile-web-app-capable` in `index.html`, call `registerServiceWorker()` in `main.tsx`, and mount `<InstallAppControl />` in `App.tsx` header/landing!
   - Mount `POST /api/resolve-playlist` in `src/server/index.ts`.
   - Integrate `PlayerWorkspace` with `useMusicLibrary` (`T-10`):
     - Main URL bar supports pasting a single link, YouTube Playlist `?list=...`, SoundCloud Set, OR multi-line links directly!
     - Automatically calls `recordTrackPlay(currentTrack)` when a track starts playing so `"Đã nghe X lần"` increments automatically, advances playlists honoring Shuffle/Loop, syncs library playlists across room peers (`library:sync`), and renders `<LibraryPanel />` seamlessly inside the workspace!
4. **Full M5 Playwright E2E & CLI Verification (`npm run verify:ui`)**:
   - Verifies N-user (`3` simultaneous browser contexts: Host `Minh`, DJ/Member `Lan`, Mobile Member `Hùng`) synced playback (`< 600ms` lock), role badges & Host permission lock toggle, `"Chọn bởi: Minh"` / `"Chọn bởi: Lan"` badges, Playlist batch add, persistent Library `"Đã nghe 1 lần"` surviving page reload, and PWA manifest + install control — with **0 console/page errors**!

## Acceptance Criteria
1. `npm run typecheck`, `npm run build`, `npm test`, and `npm run verify:ui` all exit `0`.
2. Unit tests verify the 3-tier drift controller (`<80ms` -> `1.0x`, `80–600ms` -> `0.97x..1.03x`, `>600ms` -> `seekTo`), Room Role (`host`/`dj`/`member`) & `controlMode` enforcement, and `"Chọn bởi: <Tên>"` rendering.
3. 3-browser Playwright E2E scenario passes with 0 console/page errors and updated screenshots in `test-results/verify-ui/`.
