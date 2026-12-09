# T-29: SoundCloud Link/Set Resolution, Real Multi-Track Public Set Expansion & Anti-Fake-Playback Error/Autoplay Guard

## 1. Context & Verified Root Cause

The project owner pasted a SoundCloud Personalized Discovery Set URL into a room:
`https://soundcloud.com/discover/sets/personalized-tracks::th-nh-h-ng-837478390:2417701245`

Observed broken behavior in production UI:
- The track appeared in `now-playing-card` with badly slugified metadata: title `"Personalized tracks::th nh h ng 837478390:2417701245 (Set)"`, artist `"Discover"`, total duration `00:00`.
- The UI displayed `"Tạm dừng"` (active playing state), elapsed time ticking `00:01`, `00:02`, `00:03 / 00:00`, volume `59%`, **zero audio output**, and **no visible error message**.

Forensic trace across the codebase confirmed **four compounding bugs**:
1. **Unplayable / personalized / 404 SoundCloud URLs silently fabricated into fake tracks**:
   - `https://soundcloud.com/discover/sets/personalized-tracks::...` (and other SoundCloud system/account routes such as `/discover/...`, `/you/...`, `/stream`, `/search`, `/charts`, `/stations`, `/settings`, `/messages`, `/notifications`, `/upload`, `/people`, `/pages`, or personalized station slugs containing `::`) require a personal logged-in SoundCloud session; both `https://soundcloud.com/oembed` and `https://w.soundcloud.com/player/` return **HTTP 404**.
   - Neither `src/server/linkResolver.ts` (`resolveMusicLink`), `src/server/playlistResolver.ts` (`resolveSoundCloudSet`), `src/client/features/library/batchLinkImporter.ts`, nor `src/client/transport/p2pSocketAdapter.ts` rejected reserved system/personalized paths or explicit HTTP `401`/`403`/`404` oEmbed responses. Instead, they treated `404` identically to an offline network failure and fabricated a bogus slug track (`"Personalized tracks::... (Set)"`, artist `"Discover"`, `durationSec: undefined`).
   - Additionally, `batchLinkImporter.ts` (line 224) only surfaced `/api/resolve-playlist` JSON errors when `res.status === 400 || res.status === 422`; any other `4xx` status fell through to `resolveSingleLinkClientFallback` and fabricated a bogus track anyway.
2. **Public SoundCloud Sets (`/artist/sets/slug`) were never expanded into real individual tracks**:
   - `resolveSoundCloudSet` in `src/server/playlistResolver.ts` checked `data.tracks` on SoundCloud's `/oembed` response, which SoundCloud's oEmbed endpoint never populates. Public SoundCloud set pages embed `window.__sc_hydration` (`hydratable === 'playlist'` with track metadata/IDs + `hydratable === 'apiClient'` for resolving remaining stub track IDs via `https://api-v2.soundcloud.com/tracks?ids=...&client_id=...`).
3. **`SoundCloudAdapter` & `useSyncedPlayback` fake-ticked `00:01..00:03 / 00:00` even after `SC.Widget` emitted `ERROR` or timed out**:
   - In `src/client/features/player/adapters/SoundCloudAdapter.ts`:
     - When `SC.Widget` fired `events.ERROR` (which it does immediately on 404/non-embeddable URLs), `load()` called `onError(...)` and resolved `done()` without recording a failed state; if the widget hung without `READY`, the `4000ms` `readyFallbackTimer` resolved `done()` **without even calling `onError`**.
     - `SoundCloudAdapter.seekTo(targetSec)` unconditionally overwrote `this.currentPositionSec = targetSec` (and `pendingSeekSec = targetSec`) even when `!this.ready` or errored!
     - `SoundCloudAdapter` also lacked `allow="autoplay; encrypted-media"` on the iframe, lacked post-`PLAY` seek application when joining mid-track, and lacked silent autoplay-block detection (`widget.isPaused` remaining `true` after `widget.play()`).
   - In `src/client/features/player/useSyncedPlayback.ts`:
     - Even after `onError` set `adapterError`, `useSyncedPlayback` proceeded after `await adapter.load(...)` to call `adapter.play()`, ran the 1000ms 3-tier NTP drift controller calling `adapter.seekTo(1s)`, `adapter.seekTo(2s)`, `adapter.seekTo(3s)` (because `dur === 0`), and refreshed `localPositionSec` every 250ms from `adapter.getCurrentTime()`, causing the UI timer to march forward `00:01`, `00:02`, `00:03 / 00:00`!
4. **`adapterError` was hidden by `feedback` and buried below the fold**:
   - In `src/client/features/player/PlayerWorkspace.tsx` (lines 940–951), `adapterError` was only rendered inside `add-music-bar` in `player-scrollable-lower` using `{t(feedback ? feedback.text : adapterError ?? '')}`, so the 4-second `'info'` toast (`"Đã nạp 1 bài..."` / `"Đang phát đồng bộ..."`) **completely hid `adapterError`**, while `now-playing-card` at the top showed zero error banner and kept the `"Tạm dừng"` active playback button!

## 2. Goal & Scope

Fix SoundCloud link/set resolution and runtime playback handling end-to-end across **both Socket.IO and Vercel Serverless P2P** transports so that:
1. Non-embeddable / personalized / reserved SoundCloud routes (including `/discover/sets/personalized-tracks::...`) and private/deleted/embed-disabled SoundCloud URLs (`401`/`403`/`404` from oEmbed) are rejected cleanly with a clear Vietnamese error message (`LinkResolutionError` HTTP `422`) instead of creating bogus tracks.
2. Valid public SoundCloud tracks (e.g. `https://soundcloud.com/forss/flickermood`) and valid public SoundCloud sets (e.g. `https://soundcloud.com/forss/sets/soulhack`) resolve clean metadata (and expand public sets into real individual tracks up to `maxTracks = 50` via free public HTML hydration + anonymous `apiClient` batch lookup, with graceful fallback to the set URL when only oEmbed is available) and play real audio smoothly via `SC.Widget`.
3. Whenever any track fails to load or play at runtime (`adapterError !== null`), the player **never pretends to play**: `localPositionSec` does not fake-tick, `adapter.play()` / drift `seekTo()` do not run on a failed adapter, `now-playing-card` prominently displays a dedicated `data-testid="player-error-banner"` (`role="alert"`) immediately (never masked by `feedback`), and the primary transport button reflects the error/retry state rather than `"Tạm dừng"`.
4. Browser autoplay blocks inside `SC.Widget` are detected and surface the existing `"🔊 Nhấn để bật âm thanh & đồng bộ ngay"` (`unlock-audio-btn`) unlock flow.

## 3. Non-Goals & Constraints

- **Zero paid APIs or secrets**: Use only SoundCloud's public `/oembed`, public page `window.__sc_hydration` (and anonymous `apiClient.data.id` embedded in that page when resolving >5 set tracks), and public `https://w.soundcloud.com/player/api.js`.
- **Do NOT break offline fallback unit tests**: When `fetchFn` throws a network/offline/abort error (as opposed to SoundCloud explicitly returning HTTP `401`/`403`/`404`) on a valid public-shaped `<artist>/<track>` or `<artist>/sets/<slug>` URL, preserve existing slug fallback behavior (`tests/server/linkResolver.test.ts` and `tests/server/playlistResolver.test.ts`).
- **Do NOT touch unrelated features**: Voice Chat WebRTC, `T-20` auto-ducking, `T-26` post-Voice-Leave audioSession recovery (`recoverAudioOutput` on `SoundCloudAdapter` must remain intact), `T-27`/`T-28` Meeting Notes, YouTube 2-layer iOS autoplay (`YouTubeAdapter`), Sleep Timer, or mobile layout rules (`375px`–`1920px`, 0px horizontal overflow).

## 4. Files to Touch

- `src/server/linkResolver.ts`
- `src/server/playlistResolver.ts`
- `src/client/features/library/batchLinkImporter.ts`
- `src/client/transport/p2pSocketAdapter.ts`
- `src/client/features/player/adapters/SoundCloudAdapter.ts`
- `src/client/features/player/adapters/types.ts` (only if adding optional `getSounds` / `PAUSE` / `PLAY` typings on `SoundCloudWidgetInstance`)
- `src/client/features/player/useSyncedPlayback.ts`
- `src/client/features/player/PlayerWorkspace.tsx`
- `src/client/i18n/en.ts` (English translations for new Vietnamese UI strings)
- `public/sw.js` (bump `CACHE_NAME` from `'nnc-shell-v9'` to `'nnc-shell-v10'`)
- `tests/client/pwa/pwaInstallAndSw.test.tsx` (update expected `CACHE_NAME` to `'nnc-shell-v10'`)
- `tests/server/linkResolver.test.ts`
- `tests/server/playlistResolver.test.ts`
- `tests/client/player/adapters.test.ts`
- `tests/client/player/PlayerWorkspace.test.tsx`
- `e2e/soundcloud-playback.spec.ts` (new Playwright E2E spec covering deterministic Socket.IO + P2P error/playback cases AND real SoundCloud verification for Owner's broken URL + 1 real public track + 1 real public set)
- `.agentgrid/FEATURES.md` (DO NOT edit in worker branch if PM updates after approval, or keep untouched so merge has zero conflicts)

## 5. Detailed Technical Requirements

### 5.1 SoundCloud URL Validation, Canonicalization & oEmbed Error Handling
1. **Reserved / Personalized Route Rejection (Server + Client)**:
   - Define a shared or mirrored validation rule across `linkResolver.ts`, `playlistResolver.ts`, `batchLinkImporter.ts`, and `p2pSocketAdapter.ts`:
   - Reject any `soundcloud.com` / `www.soundcloud.com` / `m.soundcloud.com` URL where:
     - `segments[0]` (case-insensitive) is a reserved non-artist route: `discover`, `you`, `stream`, `search`, `charts`, `stations`, `settings`, `messages`, `notifications`, `upload`, `people`, `pages`, `terms-of-use`, `imprint`, `privacy`, `jobs`, `press`, `mobile`, `pro`, `creators`, `go`; OR
     - Any path segment contains `::` (e.g. `personalized-tracks::...` or `soundcloud:system-playlists:...` personalized station URNs); OR
     - Path is `/<artist>/sets` without a set slug (`segments.length === 2 && segments[1].toLowerCase() === 'sets'`), or `/<artist>/tracks`, `/<artist>/albums`, `/<artist>/reposts`, `/<artist>/followers`, `/<artist>/following`, `/<artist>/likes`, `/<artist>/comments` (profile listing tabs rather than a playable track or `/<artist>/sets/<setSlug>`).
   - Throw `new LinkResolutionError('Liên kết SoundCloud này là danh sách cá nhân hoá (Discover/You) hoặc trang danh mục cần đăng nhập riêng, không hỗ trợ nhúng phát chung. Hãy dán link bài hát hoặc playlist (Set) SoundCloud công khai.', 422)`.
2. **Canonicalization & Author Suffix Stripping**:
   - Canonicalize `www.soundcloud.com` and `m.soundcloud.com` to `https://soundcloud.com${cleanPathname}` (trimming trailing slashes while preserving any valid secret share token segment `/s-...` if present).
   - For `on.soundcloud.com/<code...>` short share links: if `fetchFn` is available, follow redirect (`method: 'GET'` or `'HEAD'` with timeout) to resolve the canonical `https://soundcloud.com/...` URL first and re-run the same reserved-route validation before oEmbed!
   - In `resolveMusicLink` (`linkResolver.ts`), just like `resolveSoundCloudSet`, strip trailing `" by <authorName>"` from SoundCloud oEmbed `title` when `authorName` is present (e.g. oEmbed `"Flickermood by Forss"` + `author_name: "Forss"` -> `title: "Flickermood"`, `artist: "Forss"`), while leaving titles without that suffix unchanged!
3. **Distinguish Explicit oEmbed `401`/`403`/`404` from Network Offline/Timeout**:
   - In `linkResolver.ts` and `playlistResolver.ts`, inspect the HTTP status from `https://soundcloud.com/oembed`:
     - If SoundCloud oEmbed responds with `401`, `403`, or `404`: throw `new LinkResolutionError('Bài nhạc hoặc playlist SoundCloud này ở chế độ riêng tư, không tồn tại hoặc không cho phép nhúng phát ngoài SoundCloud.', 422)`.
     - If `fetchFn` throws (offline, DNS failure, `AbortError` timeout) or returns `5xx` / `429`: gracefully fall back to slug-derived metadata for valid `<artist>/<track>` and `<artist>/sets/<setSlug>` URLs so offline resilience and existing offline fallback tests continue to pass.
4. **Client Batch & P2P Error Propagation**:
   - In `src/client/features/library/batchLinkImporter.ts`, handle all `4xx` JSON error responses from `/api/resolve-playlist` (`res.status >= 400 && res.status < 500` when body parses as JSON with `{ error: string }` or `res.status === 400 || res.status === 403 || res.status === 404 || res.status === 422`) by returning `{ ok: false, tracks: [], error }` immediately instead of falling through to `resolveSingleLinkClientFallback`! Also apply the reserved SoundCloud route check inside `resolveSingleLinkClientFallback` (returning `null` for `/discover/...`, `::`, etc.).
   - In `src/client/transport/p2pSocketAdapter.ts`, ensure `resolveMusicLinkFallbackClient` also rejects reserved/personalized SoundCloud routes (`discover`, `::`, etc.) and `resolveTrackForP2PCoordinator` re-throws `422`/`400`/`403` JSON `{ ok: false, error }` responses from `/api/resolve-link`.

### 5.2 Real Multi-Track Expansion for Public SoundCloud Sets (`resolveSoundCloudSet`)
- In `src/server/playlistResolver.ts` (`resolveSoundCloudSet`):
  1. Validate the URL is not a reserved/personalized route (Section 5.1).
  2. Query SoundCloud oEmbed (`https://soundcloud.com/oembed?format=json&url=...`). If `401`/`403`/`404`, throw `LinkResolutionError(..., 422)`.
  3. If oEmbed succeeds (or returns `data.tracks` in custom mocks), also attempt (when `embeddedTracks.length === 0` and `fetchFn` is available) to fetch the canonical SoundCloud Set HTML page (`cleanScUrl`) within `options.timeoutMs`:
     - Extract `window.__sc_hydration = [...];</script>` safely.
     - Locate the hydration entry with `hydratable === 'playlist'` and `data.tracks` array.
     - Filter/collect tracks up to `options.maxTracks` (default `50`), skipping tracks explicitly marked `policy === 'BLOCK'` or `streamable === false`.
     - For tracks in `data.tracks` that are stub objects `{ id: number }` lacking `permalink_url` / `title` (SoundCloud hydrates the first ~5 tracks inline and leaves remaining tracks as ID stubs): if `hydratable === 'apiClient'` provides `data.id` (`client_id`), batch-fetch `https://api-v2.soundcloud.com/tracks?ids=<commaIds>&client_id=<clientId>` (in chunks of up to 50 IDs within timeout) and map them back **in the exact original playlist order**!
     - Convert each resolved track to `ResolvedTrack`:
       - `url`: canonical `permalink_url` (`https://soundcloud.com/...`)
       - `title`: `item.title`
       - `artist`: `item.user?.username` (or `item.publisher_metadata?.artist` / set `authorName`)
       - `thumbnailUrl`: `item.artwork_url` || set `thumbnailUrl`
       - `durationSec`: `Math.round(item.duration / 1000)` when `item.duration > 0`
       - `sourceType`: `'soundcloud'`
       - `externalId`: path after `soundcloud.com/`
  4. **Graceful Fallback**: If HTML hydration is absent (e.g. existing unit tests mocking only oEmbed JSON, or HTML structure absent), fall back cleanly to returning the single verified Set `ResolvedTrack` (`url: cleanScUrl`, `title: setTitle`, `artist: resolvedArtist`, `thumbnailUrl`, `sourceType: 'soundcloud'`, `externalId: '${artistSlug}/sets/${setSlug}'`), because `SC.Widget` also natively plays public set URLs.

### 5.3 `SoundCloudAdapter` Error, Timeout, Seek & Autoplay-Block Hardening
- In `src/client/features/player/adapters/SoundCloudAdapter.ts`:
  1. Set `iframe.setAttribute('allow', 'autoplay; encrypted-media')`.
  2. Maintain `private failed = false` and `private hasPlayedOnce = false` (both reset on `load()`).
  3. **Widget Error & Load Timeout Handling**:
     - Increase `readyFallbackTimer` to `6000ms` (for slower networks), and if it fires while `!this.ready && !this.destroyed`:
       - Mark `this.failed = true`, `this.ready = false`, `this.wantsPlay = false`, `this.currentPositionSec = 0`, `this.pendingSeekSec = null`, stop polling, and call `this.callbacks.onError?.('Không thể tải trình phát SoundCloud cho liên kết này. Vui lòng kiểm tra lại link công khai.')` before `done()`.
     - When `events.ERROR` fires:
       - Mark `this.failed = true`, `this.ready = false`, `this.wantsPlay = false`, `this.currentPositionSec = 0`, `this.pendingSeekSec = null`, stop polling, and call `this.callbacks.onError?.('Không thể phát nguồn nhạc SoundCloud này (liên kết riêng tư, bị giới hạn hoặc không cho phép nhúng).')` before `done()`.
     - On `events.READY`:
       - If `typeof widget.getSounds === 'function'`, check `widget.getSounds((sounds) => ...)`: if `Array.isArray(sounds) && sounds.length === 0`, treat as unplayable (`this.failed = true`, `this.ready = false`, `this.wantsPlay = false`, stop polling, call `this.callbacks.onError?.('Danh sách hoặc bài nhạc SoundCloud này không có luồng âm thanh công khai để phát.')`).
       - Note: if `widget.getSounds` is not mocked in unit tests (e.g. `tests/client/player/adapters.test.ts`), guard with `typeof widget.getSounds === 'function'` so existing mocks work seamlessly!
  4. **No Fake Position Advancement + Accurate Mid-Track Join Seek**:
     - In `seekTo(positionSec)`:
       - If `this.destroyed || this.failed`, do nothing (`this.currentPositionSec = 0`, `this.pendingSeekSec = null`, return).
       - If `!this.ready`, store `this.pendingSeekSec = targetSec` (do NOT overwrite `this.currentPositionSec` while not ready).
       - If `this.widget && this.ready`, call `this.widget.seekTo(Math.round(targetSec * 1000))` and update `this.currentPositionSec = targetSec`. If `!this.hasPlayedOnce && targetSec > 0`, also remember `this.postPlaySeekSec = targetSec` so once `events.PLAY` fires the first time, if reported position differs by `> 1.0s`, re-apply `widget.seekTo(Math.round(postPlaySeekSec * 1000))` once!
     - In `getCurrentTime()`:
       - If `this.destroyed || this.failed`, return `0`.
       - Keep existing behavior (`!this.ready && this.pendingSeekSec !== null ? this.pendingSeekSec : this.currentPositionSec`) when not failed so `adapters.test.ts` expectations continue to pass.
  5. **Autoplay-Block Detection**:
     - If `typeof events.PLAY === 'string'`, bind `events.PLAY`: set `this.hasPlayedOnce = true`, clear any autoplay watchdog timer, and call `this.callbacks.onAutoplayResumed?.()`.
     - On `events.PLAY_PROGRESS`: also clear any autoplay watchdog timer and if `this.hasPlayedOnce === false && e.currentPosition > 0`, set `this.hasPlayedOnce = true` and call `this.callbacks.onAutoplayResumed?.()`.
     - When `play()` is called (or `if (this.wantsPlay) widget.play()` inside `READY`) and `typeof widget.isPaused === 'function'`, arm a `1600ms` watchdog timer (cleaned up in `pause()` / `cleanupWidget()`): if after `1600ms` `!this.destroyed && this.ready && !this.failed && this.wantsPlay && !this.hasPlayedOnce`, check `widget.isPaused((paused) => { if (!this.destroyed && this.ready && !this.failed && this.wantsPlay && paused) { this.callbacks.onAutoplayBlocked?.(); } })`.

### 5.4 `useSyncedPlayback` & `PlayerWorkspace` Anti-Fake-Playback Guard
1. **`src/client/features/player/useSyncedPlayback.ts`**:
   - Track `adapterErrorRef = useRef<string | null>(null)` updated synchronously inside `onError: (msg) => { adapterErrorRef.current = msg; setAdapterError(msg); }` and cleared (`adapterErrorRef.current = null; setAdapterError(null);`) on track change / empty track (and cleared if valid `onTimeUpdate` advances `pos > 0` while playing).
   - Right after `await adapter.load(track, initialTargetSec)`: if `opId !== loadOpSeqRef.current` return; if `adapterErrorRef.current !== null`, set `isLoadingTrackRef.current = false`, `setLocalPositionSec(0)`, `setAutoplayBlocked(false)`, and **return immediately without calling `adapter.seekTo(...)` or `adapter.play()`**!
   - In the same-track reconciliation branch, the 1000ms 3-tier NTP drift controller, the `visibilitychange` resume handler, and the 250ms UI refresh timer: if `adapterErrorRef.current !== null`, **return immediately** (never call `adapter.seekTo`, never call `adapter.play`, and never estimate/advance `localPositionSec`)!
   - Expose a `retryPlayback: () => void` callback on `UseSyncedPlaybackResult` (increments a retry counter state/dep or resets `loadedTrackIdRef.current = null`, clears `adapterError`, calls `unlockPlatformAudio()`, and re-triggers adapter `load()` for the current track) so the user can retry with 1 tap if a transient network glitch caused an adapter error.
2. **`src/client/features/player/PlayerWorkspace.tsx`**:
   - **Prominent Error Banner inside `now-playing-card`**:
     - Whenever `adapterError` is non-null, render a visible rose alert block right inside `now-playing-card` (`data-testid="player-error-banner"`, `role="alert"`), completely independent of `feedback` (so `'info'` notices like `"Đang phát đồng bộ..."` NEVER hide `adapterError`!).
     - Include clear Vietnamese text (`adapterError`) plus compact action buttons:
       - `data-testid="retry-playback-btn"` (`"Thử tải lại"` -> calls `retryPlayback()`).
       - When `canControl && queue.length > 0`, `data-testid="skip-errored-track-btn"` (`"Qua bài tiếp"` -> calls `handleSkipNext()`).
   - **Separate `add-music-bar` Feedback**:
     - In `add-music-bar`, render `{feedback && (...)}` (`data-testid="add-music-feedback"`, `role={feedback.kind === 'error' ? 'alert' : 'status'}`) for link-paste/import feedback only (removing the old `feedback ? feedback.text : adapterError` collision, and keeping `error` notices visible for `7000ms` instead of `4000ms` so link errors are easy to read).
   - **Honest Transport Button & Clock State when `adapterError !== null`**:
     - When `Boolean(adapterError)` is true on `currentTrack`:
       - `displayedPositionSec` must stay `0` (frozen, never ticking `00:01..00:03`).
       - `play-pause-btn` (`data-testid="play-pause-btn"`) must NOT show `"Tạm dừng"` as if audio is playing! Instead, when `adapterError` is non-null, render `<Play ... /> <span>{t('Thử phát lại')}</span>` (`aria-label={t('Thử phát lại')}`) and clicking `play-pause-btn` invokes `retryPlayback()` (with `unlockPlatformAudio()`). When `adapterError` is `null`, keep the exact existing `"Tạm dừng"` / `"Phát"` behavior and classes (`flex-1 ... sm:flex-none`).

## 6. Verification & Acceptance Criteria

Every acceptance criterion must be verified with concrete commands and attached evidence:

1. **Link & Playlist Resolution Unit Tests (Personalized/Discover/404 Rejection + Public SoundCloud Track & Multi-Track Public Set Expansion + Offline Fallback Preserved)**:
   - Verify `https://soundcloud.com/discover/sets/personalized-tracks::th-nh-h-ng-837478390:2417701245`, `/you/...`, `/stream`, `/search`, and explicit HTTP `404`/`403` oEmbed responses throw `LinkResolutionError` (`422`) across `resolveMusicLink`, `resolvePlaylistOrLinks`, `importBatchLinksClient`, and `p2pSocketAdapter`, while offline network errors on valid `<artist>/<track>` and `<artist>/sets/<slug>` URLs still fall back cleanly, and public SoundCloud set HTML hydration + `apiClient` stub lookup expands multi-track sets in order up to 50 tracks.
   - Command: `npx vitest run tests/server/linkResolver.test.ts tests/server/playlistResolver.test.ts tests/client/library/musicLibraryAndPlaylists.test.tsx tests/client/transport/p2pSocketAdapter.test.ts` (must exit `0`).
2. **SoundCloudAdapter, Anti-Fake-Playback UI & Service Worker Cache Bump Unit Tests**:
   - Verify `SoundCloudAdapter` (`ERROR`, 6s load timeout without `READY`, empty `getSounds`, post-`PLAY` seek, autoplay-blocked watchdog, and `T-26` `recoverAudioOutput`), `useSyncedPlayback` & `PlayerWorkspace` (`player-error-banner` visible immediately inside `now-playing-card` even when `feedback` is active, position stays `00:00` without fake ticking over `4s`, `play-pause-btn` shows `"Thử phát lại"` instead of `"Tạm dừng"` on error), and `public/sw.js` `CACHE_NAME` bumped to `'nnc-shell-v10'`.
   - Command: `npx vitest run tests/client/player/ tests/client/pwa/pwaInstallAndSw.test.tsx` (must exit `0`).
3. **Real-App Playwright E2E Verification (Broken Personalized URL + Runtime Widget Error + Real Public SoundCloud Track + Real Public SoundCloud Set)**:
   - Create `e2e/soundcloud-playback.spec.ts` covering:
     - **(a) Owner's broken URL**: pasting `https://soundcloud.com/discover/sets/personalized-tracks::th-nh-h-ng-837478390:2417701245` into the real app (both Socket.IO and Vercel P2P modes) shows a clear Vietnamese `role="alert"` error (`add-music-feedback`), adds `0` bogus tracks (`player-empty-state` remains intact), and never enters fake playback.
     - **(b) Runtime unplayable widget defense-in-depth**: if a track reaches `SoundCloudAdapter` and `SC.Widget` emits `ERROR` (or times out), `data-testid="player-error-banner"` (`role="alert"`) appears immediately inside `now-playing-card`, `play-pause-btn` shows `"Thử phát lại"` (NOT `"Tạm dừng"`), and `playback-time` remains `00:00 / 00:00` after waiting `3.5s` (never ticks to `00:03`).
     - **(c) Live Public SoundCloud Track (`https://soundcloud.com/forss/flickermood`)**: pasting into the real app resolves `"Flickermood"` / `"Forss"`, loads real `SC.Widget`, displays real non-zero duration (`03:33` / `03:34`), `adapterError` is absent, and real `PLAY_PROGRESS` advances `playback-time` past `00:01` with active audio playback; attach screenshot evidence!
     - **(d) Live Public SoundCloud Set (`https://soundcloud.com/forss/sets/soulhack`)**: pasting into the real app resolves the public set `"Soulhack"` into multiple real tracks in the room (playing Track 1 `"City Ports"` with real non-zero duration `02:22` and advancing `playback-time` past `00:01`, plus remaining tracks visible in `track-queue-list`); attach screenshot evidence!
   - Command: `npx playwright test e2e/soundcloud-playback.spec.ts` (must exit `0`, with screenshots attached via `agrid ticket evidence`).
4. **Full Typecheck, Unit Suite & Full Multi-Platform `verify:ui` Regression Gate**:
   - `npm run typecheck && npm test` and `npm run verify:ui` must exit `0` with `0` first-party console/page errors.
   - Clean temporary `dist/` and `test-results/` directories after attaching evidence and before running `agrid ticket submit` (per `.agentgrid/LESSONS.md` #1).
