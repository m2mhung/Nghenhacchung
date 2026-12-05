# Ticket T-7 Spec — Cross-Platform Mobile (iOS Safari, Android Chrome) & Desktop (macOS, Windows) UX (Nhánh B)

## Context & Goal
Ensure **NgheNhacChung** works smoothly across **iOS Safari (iPhone/iPad)**, **Android Chrome**, **macOS (Safari/Chrome)**, and **Windows (Edge/Chrome)**:
1. Handle strict mobile autoplay & background audio policies on iOS Safari and Android (`AudioContext.resume()` unlock on 1-tap gesture, `playsInline` / `webkit-playsinline` on all `<audio>` & YouTube `playsinline: 1`).
2. Integrate `navigator.mediaSession` so mobile & desktop lock screens / AirPods / media keys show track title/artist and control synced room Play/Pause/Seek/Next.
3. Responsive touch ergonomics (`100dvh`, iOS notch/home-indicator `safe-area-inset-*`, touch-friendly 44px controls).
4. Smart `getDisplayMedia` capability detection: Windows & macOS desktop browsers can broadcast Tab Audio; iOS/Android mobile browsers cleanly receive & play incoming Tab Audio + play/control all YouTube/SoundCloud/MP3/P2P-uploaded tracks + Voice/Text chat, while displaying a clear Vietnamese explanation instead of a broken button when mobile browsers lack `getDisplayMedia`.

Read `.agentgrid/specs/architecture.md` and `src/shared/types.ts` before starting.

## Strict File Boundaries (Parallel Worktree Safety with T-5 and T-6)
- **ONLY create/modify**:
  - `src/client/lib/platformAudio.ts`
  - `src/client/features/player/**`
  - `src/client/features/comms/**`
  - `src/client/App.tsx`
  - `src/client/index.css`
  - `index.html` (only if adding `viewport-fit=cover` / mobile web-app meta tags)
  - `tests/client/platform/crossPlatformMobile.test.tsx`
- **DO NOT touch** `package.json`, `package-lock.json`, `vercel.json`, `api/**`, `src/server/**`, `src/shared/**`, `src/client/context/RoomContext.tsx`, `src/client/transport/**`, `e2e/**`, `playwright.config.ts`, or `scripts/verify-ui.mjs`! (`T-5` and `T-6` run in parallel on those files!)

## Functional & Technical Requirements

### 1. Platform Audio Unlocker & `MediaSession` Integration (`src/client/lib/platformAudio.ts`)
- **`unlockPlatformAudio()`**:
  - Lazily creates/reuses a shared `AudioContext` (`window.AudioContext || window.webkitAudioContext`), calls `ctx.resume()` if `'suspended'`, and plays a 1-frame silent buffer on first user gesture so iOS Safari unlocks both Web Audio (`AnalyserNode` in Voice Chat) and `<audio>` / iframe media playback!
  - Tracks `isAudioUnlocked()` state and notifies listeners.
- **`detectPlatformCapabilities(nav?, ua?)`**:
  - Detects `isIOS`, `isAndroid`, `isMobile`, ` isMacOS`, `isWindows`, `canCaptureTabAudio` (`typeof nav?.mediaDevices?.getDisplayMedia === 'function' && !isIOS && !isAndroid`), and `canVoiceChat` (`typeof nav?.mediaDevices?.getUserMedia === 'function'`).
- **`syncMediaSession(...)`**:
  - Safely checks `'mediaSession' in navigator`.
  - Updates `navigator.mediaSession.metadata = new MediaMetadata({ title, artist, album: 'Nghe Nhạc Chung', artwork })` and `playbackState` (`'playing'` | `'paused'` | `'none'`).
  - Registers action handlers (`play`, `pause`, `nexttrack`, `seekto`) wired to room playback controls (`playback:play`, `playback:pause`, `playback:next`, `playback:seek`) and `setPositionState` safely wrapped in `try/catch`!

### 2. Mobile-First Audio & Player Enhancements (`src/client/features/player/**`)
- **`Html5AudioAdapter.ts`**:
  - Sets `audio.playsInline = true`, `audio.setAttribute('playsinline', 'true')`, `audio.setAttribute('webkit-playsinline', 'true')`.
  - P2P file URL hook: before setting `audio.src`, resolves `const resolvedUrl = (window as any).__nncResolveP2PAudioUrl?.(url) ?? url;` so P2P-streamed local audio files (`p2p-audio://...`) resolve seamlessly to reconstructed `Blob` URLs on iOS/Android/Desktop!
- **`YouTubeAdapter.ts`**:
  - Ensures `playerVars` includes `playsinline: 1`, `enablejsapi: 1`, `origin: window.location.origin`.
- **`PlayerWorkspace.tsx` & `useSyncedPlayback.ts`**:
  - Prominent 1-tap iOS/Android unlock banner (`data-testid="unlock-audio-btn"`, `"🔊 Bật âm thanh & đồng bộ ngay"`) whenever browser blocks autoplay (`NotAllowedError` or un-interacted join with active playing track): clicking calls `await unlockPlatformAudio()`, resumes the active adapter, and seeks immediately to live `targetSec`!
  - Calls `syncMediaSession(...)` whenever `currentTrack` or `isPlaying` changes.
  - Touch-friendly controls (`min-h-[44px]` buttons, `touch-manipulation`, smooth range input on mobile touchscreens).

### 3. Cross-Platform Voice & Smart Tab Audio UX (`src/client/features/comms/**`)
- Remote WebRTC voice `<audio>` and incoming tab-stream `<audio>` elements MUST set `playsInline = true` and `webkit-playsinline="true"` + call `unlockPlatformAudio()` on `"Tham gia Voice Chat"` so iOS Safari plays remote WebRTC audio reliably!
- **Smart `getDisplayMedia` UI in `VoiceChatBar.tsx` / `CommsPanel.tsx`**:
  - On Desktop (`canCaptureTabAudio === true`, e.g. Windows Edge/Chrome, macOS Chrome/Edge/Safari): renders the active `"Chia sẻ âm thanh Tab"` button (`data-testid="share-tab-audio-btn"`), with macOS/Windows tip if audio track is missing.
  - On Mobile (`canCaptureTabAudio === false`, e.g. iOS Safari / Android Chrome): hides/disables the unsupported capture button and renders a clear, helpful compact info note (`data-testid="mobile-tab-audio-note"`): `"Trên điện thoại, bạn vẫn nghe trực tiếp âm thanh Tab phát từ máy tính, dán mọi link nhạc YouTube/SoundCloud/MP3, tải file nhạc & Voice/Text chat."` — while **100% preserving incoming `tab-audio:*` WebRTC listener playback** when a desktop peer shares Tab Audio!

### 4. Viewport, Safe-Area & Gesture Unlock (`index.html`, `src/client/App.tsx`, `src/client/index.css`)
- `index.html`: ensure `<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />`.
- `App.tsx` & `index.css`:
  - Root container uses `min-h-[100dvh]` (fallback `min-h-screen`) and safe-area padding (`pt-[env(safe-area-inset-top)]`, `pb-[env(safe-area-inset-bottom)]`) so iOS Safari dynamic address bar & home indicator never clip chat input or player controls!
  - Calls `unlockPlatformAudio()` synchronously inside `"Tạo phòng nghe nhạc mới"` (`create-room-btn`) and `"Vào phòng"` (`join-room-submit`) click handlers so iOS Safari unlocks audio on room entry!
  - Preserves existing `data-testid` attributes and zero-unmount mobile tab switching (`hidden lg:block`).

## Acceptance Criteria
1. `npm run typecheck` and `npm run build` exit `0`.
2. `npm test` (`vitest run`) exits `0`, including `tests/client/platform/crossPlatformMobile.test.tsx` verifying:
   - `detectPlatformCapabilities` accurately classifies iOS Safari, Android Chrome, macOS, and Windows (enabling `canCaptureTabAudio` on desktop with `getDisplayMedia`, disabling capture on mobile while keeping `mobile-tab-audio-note` visible).
   - `unlockPlatformAudio()` resumes suspended `AudioContext` (`webkitAudioContext` fallback supported) and plays unlock buffer without throwing.
   - `<audio>` elements carry `playsinline` & `webkit-playsinline="true"`, and `Html5AudioAdapter` resolves `window.__nncResolveP2PAudioUrl` when present.
   - `navigator.mediaSession` metadata and `play`/`pause`/`nexttrack`/`seekto` handlers dispatch corresponding room socket events.
3. `git diff --name-only main` touches ONLY the files listed in Strict File Boundaries above.
