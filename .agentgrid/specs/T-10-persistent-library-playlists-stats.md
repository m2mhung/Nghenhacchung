# Ticket T-10 Spec — Persistent Music Library, Playlists (Shuffle/Loop), Multi-Link/Playlist Resolver & Play-Count Stats

## Context & Goal
Implement the complete **Persistent Music Library, Custom Playlists, Batch/Playlist Link Importer, and Listening Statistics** vertical slice so users can:
1. Paste **either a single song link OR an entire YouTube Playlist (`?list=...`) / SoundCloud Set / multi-line list of links** to load an entire playlist at once.
2. Save songs & organize custom **Playlists** with **Sequential (`Tuần tự`), Shuffle (`Trộn bài`), and Loop (`Lặp 1 bài` / `Lặp danh sách`)** playback modes.
3. Persist all saved tracks, playlists, room history, and **per-song listening counts (`"Đã nghe X lần"`, `playCount`, `lastPlayedAt`, Top Most-Played Songs)** in **IndexedDB + `localStorage` fallback**, with **JSON Export/Import backup** and **P2P/Room Library Sync** payloads so reopening the app next time preserves everything!

## Strict File Boundaries (100% Isolated for Parallel Execution alongside T-5, T-6, T-7, T-9)
- **ONLY create/modify**:
  - `src/server/playlistResolver.ts`
  - `api/resolve-playlist.ts`
  - `src/client/features/library/**` (`types.ts`, `libraryStorage.ts`, `useMusicLibrary.ts`, `batchLinkImporter.ts`, `LibraryPanel.tsx`, `index.ts`)
  - `tests/server/playlistResolver.test.ts`
  - `tests/client/library/musicLibraryAndPlaylists.test.tsx`
- **DO NOT touch** `package.json`, `vercel.json`, `src/shared/types.ts`, `src/server/index.ts`, `src/client/App.tsx`, `src/client/features/player/**`, or `src/client/features/comms/**`! (`T-11` will wire `playlistResolver` into Express `/api/resolve-playlist` and mount `<LibraryPanel />` into the player/room UI after `T-6`/`T-7` merge.)

## Functional & Technical Requirements

### 1. Playlist & Multi-Link Resolver (`src/server/playlistResolver.ts` & `api/resolve-playlist.ts`)
- `resolvePlaylistOrLinks(input: string, options?)`:
  - Accepts **multi-line or comma/whitespace-separated URLs** (up to 50 links per batch): splits lines, deduplicates, resolves each link via `resolveMusicLink` (`../server/linkResolver.js`) with bounded concurrency (`5`), returning `{ ok: true, playlistTitle?, tracks: ResolvedTrack[] }`.
  - Accepts **YouTube Playlist URLs** (`youtube.com/playlist?list=PL...` or `youtube.com/watch?v=...&list=PL...` or `music.youtube.com/playlist?list=...`):
    - Fetches public YouTube playlist page (`https://www.youtube.com/playlist?list=${listId}&hl=vi` with 4000ms timeout and injectable `fetchFn` for deterministic unit tests), extracts `ytInitialData` `playlistVideoRenderer` entries (`videoId`, `title`, `shortBylineText` artist, thumbnail, `lengthSeconds`) up to 50 tracks!
    - Graceful fallback: if YouTube playlist HTML fetch fails/times out AND URL also has `v=<videoId>`, still resolves the primary video via `resolveMusicLink` so the user never gets stuck!
  - Accepts **SoundCloud Set/Playlist URLs** (`soundcloud.com/<artist>/sets/<setSlug>`): resolves via SoundCloud oEmbed + extracts track/set metadata cleanly.
- `api/resolve-playlist.ts`:
  - Vercel Fluid Compute Node.js Serverless Function using named export `export async function POST(request: Request): Promise<Response>` (no `runtime = 'edge'`, no `export default`, includes `console.error` on failure).

### 2. Persistent Library, Playlists & Play-Count Store (`src/client/features/library/libraryStorage.ts` & `useMusicLibrary.ts`)
- Dual persistence: **IndexedDB** (`nghenhacchung_db`, object store `kv`) with synchronous mirror/fallback in **`localStorage`** (`nnc_music_library_v1`) so data survives browser restarts on iOS, Android, macOS, and Windows AND loads instantaneously on mount!
- Stored data model:
  - `savedTracks`: `Record<trackKey, SavedLibraryTrack>` where `trackKey` normalizes canonical URL / `youtube:<videoId>`. Stores `title`, `artist`, `url`, `sourceType`, `externalId`, `thumbnailUrl`, `durationSec`, `addedBy` (`"Chọn bởi: <Tên>"`), `savedAt`, **`playCount: number`**, **`lastPlayedAt: number | null`**.
  - `playlists`: `SavedPlaylist[]` (`{ id, name, trackKeys: string[], createdAt, updatedAt, createdBy }`).
  - `recentHistory`: last 50 played tracks with `{ trackKey, title, artist, url, sourceType, addedBy, playedAt }`.
  - `playbackMode`: `{ shuffle: boolean; loopMode: 'off' | 'all' | 'one' }`.
- Core operations:
  - `recordTrackPlay(track)`: increments `playCount` (`+1`, idempotent per continuous play session / track start), updates `lastPlayedAt`, adds to `recentHistory` (retaining `addedBy` `"Chọn bởi: <Tên>"`), auto-registers track metadata so every song played in the room can be re-opened next session!
  - `saveTrack(track)` / `removeSavedTrack(trackKey)`
  - `createPlaylist(name, createdBy)` / `deletePlaylist(id)` / `addTrackToPlaylist(playlistId, track)` / `removeTrackFromPlaylist(playlistId, trackKey)`
  - `getNextPlaylistTrack(tracks, currentUrl, mode)` supporting **Sequential**, **Shuffle** (avoids immediate repeat when `length > 1`), and **Loop (`off` | `all` | `one`)**!
  - `getTopPlayedTracks(limit = 10)`: sorted descending by `playCount`, then `lastPlayedAt`.
  - `exportLibraryJson(): string` & `importLibraryJson(rawJson: string)` (merges playlists & max/summed play counts safely with schema validation!).
  - `createRoomSyncPayload()` & `mergeRoomSyncPayload(payload)` so room peers can exchange saved playlists/tracks over Socket/P2P!

### 3. Vietnamese Library & Stats UI (`src/client/features/library/LibraryPanel.tsx`)
- Clean tabbed studio card (`data-testid="library-panel"`):
  - Tab 1 **`Thư viện đã lưu`** (`data-testid="lib-tab-saved"`): lists saved & previously played songs with **`"Đã nghe X lần"`** badge (`data-testid="play-count-badge"`), `"Chọn bởi: <Tên>"`, `"▶ Phát ngay"`, `"+ Hàng chờ"`, `"+ Vào Playlist"`.
  - Tab 2 **`Danh sách phát (Playlist)`** (`data-testid="lib-tab-playlists"`): create new playlist (`data-testid="create-playlist-input"` + `data-testid="create-playlist-btn"`), **Shuffle** toggle (`data-testid="playlist-shuffle-btn"`), **Loop** cycle button (`data-testid="playlist-loop-btn"`), `"Phát cả Playlist"` (`data-testid="play-all-playlist-btn"`), plus multi-line / YouTube Playlist batch import textarea (`data-testid="batch-links-input"` + `data-testid="batch-import-btn"`).
  - Tab 3 **`Top nghe nhiều & Lịch sử`** (`data-testid="lib-tab-stats"`): ranked leaderboard (#1, #2, #3...) showing `"Đã nghe X lần"` + recent room history showing `"Chọn bởi: <Tên>"`, plus **`Xuất JSON`** (`data-testid="export-library-btn"`) & **`Nhập JSON`** (`data-testid="import-library-input"`) backup controls!

## Acceptance Criteria
1. `npm run typecheck` and `npm run build` exit `0`.
2. `npm test` (`vitest run`) exits `0`, including:
   - `tests/server/playlistResolver.test.ts` verifying multi-line URL batch parsing, YouTube `?list=` playlist `ytInitialData` extraction (with mocked HTML response + timeout fallback), SoundCloud set handling, and `POST /api/resolve-playlist` Web `Request`/`Response` handler.
   - `tests/client/library/musicLibraryAndPlaylists.test.tsx` verifying IndexedDB/`localStorage` persistence across remounts, `recordTrackPlay` incrementing `"Đã nghe X lần"` & Top Most-Played ordering, creating/playing Playlists with `Shuffle` and `Loop (off/all/one)`, batch link import UI, and JSON export/import round-trip.
3. `git diff --name-only main` touches ONLY `src/server/playlistResolver.ts`, `api/resolve-playlist.ts`, `src/client/features/library/**`, `tests/server/playlistResolver.test.ts`, and `tests/client/library/**`.
