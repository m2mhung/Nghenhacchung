# T-31: Offline & Live-Stream Take-Note Workspace (Landing Page + In-Room Tab/Live-Stream Capture, Local File Transcription, Offline Mic Fallback, PWA SW v11 & Playwright E2E)

## Goal
Deliver the complete user-facing **Offline Take-Note & Live-Stream Video Transcription** experience on top of `T-30` (`Milestone M7`):
1. **Take Notes from Any Live Stream / Video Tab (`📺 Tab / Live Stream`)**:
   - Capture live audio directly from any browser tab playing a Live Stream or video (YouTube Live, TikTok/Facebook Live, Twitch, Google Meet/Zoom, online lecture) via `navigator.mediaDevices.getDisplayMedia({ video: true, audio: true })` (or tap `window.__ngheNhacTabAudioStream` without re-prompting when the user is already sharing tab audio in the room!).
   - Transcribe speech chunks continuously on-device via `T-30`'s `startMediaStreamPcm16kCapture` + `offlineWhisperEngine`, append `[HH:MM:SS] 📺 Live Stream: ...` entries in real time, sync across all room peers (`Socket.IO` & `Vercel P2P`), and extract organized Meeting Minutes & Action Tasks automatically — **even while wearing headphones, without opening the microphone or disturbing music playback!**
2. **Transcribe Local Audio/Video Files Offline (`📁 File Audio / Video`)**:
   - Let users pick any local `.wav`, `.mp3`, `.m4a`, `.webm`, `.ogg`, or `.mp4` recording in `MeetingMinutesModal`, decode & transcribe 100% on-device with a live `%` progress bar, append entries, and auto-generate structured minutes & task assignments.
3. **100% Offline Operation (Standalone Offline Studio on `/` + Offline Mic Fallback + PWA SW `v11`)**:
   - Add a prominent **`"📝 Ghi chú Offline & Live Stream"`** button (`data-testid="open-offline-notes-btn"`) directly on the Landing Page (`/`) so users can open the full Take-Note & Meeting Minutes Studio **with zero internet connection and without creating/joining an online room**, backed by `offlineNotesStore` (`IndexedDB`/`localStorage`)!
   - When inside a room or offline studio, allow `🎙 Mic` capture to use **Offline AI (Whisper)** either explicitly selected by the user or automatically when offline (`!navigator.onLine`) / when browser `Web Speech API` is unavailable or fails with `'network'` — while strictly preserving `T-26` loudspeaker volume recovery (`LESSONS.md` §5)!
   - Show a clean **Offline AI Model Bar** (`data-testid="offline-stt-model-bar"`) with 1-click `"⬇ Tải gói AI Offline (~40MB)"` (`data-testid="offline-stt-download-btn"`), download progress `%`, and `"Sẵn sàng Offline ✅"` badge.
   - Bump `public/sw.js` `CACHE_NAME` to `'nnc-shell-v11'` so reloading the PWA while **100% offline (`context.setOffline(true)`)** boots cleanly and runs Offline Take-Note end-to-end with `0` console errors!

## Dependencies
- Depends on **T-30** (`audioPcmChunker.ts`, `offlineNotesStore.ts`, `offlineWhisperEngine.ts`, `/assets/ort/` WASM bundling, and extended `MeetingTranscriptSource`).

## Constraints
- **Zero Paid APIs**: 100% on-device browser execution.
- **Audio Session & Loudspeaker Volume Safety (`.agentgrid/LESSONS.md` §2 & §5)**:
  - `📺 Tab / Live Stream` (`getDisplayMedia`) and `📁 File Audio / Video` (`decodeMediaFileToPcm16kChunks`) MUST NEVER call `getUserMedia`, NEVER touch `navigator.audioSession.type`, NEVER mutate `sharedAudioContext`, and NEVER alter `audioDuckingFactor`.
  - If standalone `🎙 Mic Offline` opens a microphone stream (`getUserMedia`) when the user is NOT in Voice Chat (`!inVoice`), stopping `🎙 Mic Offline` MUST stop the mic tracks cleanly and invoke `recoverPlatformAudioAfterVoiceExit('gesture-sync')` + `'post-settle'` so iOS Safari/PWA loudspeaker volume never drops (`T-26`). When `inVoice === true` and `isMuted === true`, mic transcription MUST immediately pause so muted speech is never recorded.
- **Responsive Mobile & Desktop Layout (`375px`–`1920px`)**:
  - Zero horizontal overflow (`scrollWidth <= innerWidth` at `375px`), touch targets `>= 40px`, WCAG AA contrast `>= 4.5:1`.
  - On mobile platforms where `detectPlatformCapabilities().supportsDisplayMediaAudio` is `false` (iOS/Android browsers do not expose `getDisplayMedia` tab audio), disable or hide the `📺 Tab / Live Stream` capture button gracefully with a clear hint pointing to `📁 File Audio / Video` or Desktop Tab capture, with `0` runtime errors.
- **Clean Worktree Before Submit (`.agentgrid/LESSONS.md` §1)**: Attach real Playwright E2E screenshots via `agrid ticket evidence T-31 file ...`, then delete `dist/` and `test-results/` before running `agrid ticket submit T-31`. Never run `git push` or `vercel --prod`.

---

## Detailed Technical Specification

### 1. Multi-Source Capture Hook (`src/client/features/meeting-notes/useMultiSourceMeetingCapture.ts`)
Create a clean orchestration hook combining `useVoiceMeetingRecorder` (online Web Speech API) with `T-30`'s `offlineWhisperEngine` + `startMediaStreamPcm16kCapture` + `decodeMediaFileToPcm16kChunks`:
- **Capture Source Modes (`MeetingCaptureMode`)**:
  - `'voice-mic'`: Default inside rooms when online & Web Speech supported; automatically falls back to `'offline-mic'` when `!navigator.onLine`, when Web Speech is unsupported, or when user selects Offline AI engine!
  - `'offline-mic'`: Captures microphone audio -> 16kHz VAD chunker -> `offlineWhisperEngine.transcribePcm16k` -> emits `{ text, source: 'offline-mic' }`. Respects mute (`!isMuted`) and `isSleeping === false`!
  - `'livestream-tab'`:
    - Checks if `window.__ngheNhacTabAudioStream` already has an active (`readyState === 'live'`) audio track:
      - If yes (user is already sharing Tab Audio in the room!), taps that `MediaStream` directly **without** calling `getDisplayMedia` again and **without** stopping its tracks when note-taking stops!
      - Otherwise calls `navigator.mediaDevices.getDisplayMedia({ video: true, audio: true })`:
        - If user cancels (`NotAllowedError` / `AbortError`), exits quietly without `console.error`.
        - If `stream.getAudioTracks().length === 0`, stops all tracks on `stream` immediately and sets friendly `captureNotice`: `"Chưa có âm thanh từ Tab — hãy tích chọn 'Chia sẻ âm thanh tab' (Share tab audio) khi chọn cửa sổ Live Stream!"` (`data-testid="livestream-no-audio-notice"`).
        - If audio track exists: extracts track label (e.g. `audioTrack.label`), immediately stops any video tracks on this dedicated capture stream (`for (const vt of stream.getVideoTracks()) vt.stop()`) so zero CPU/GPU is wasted on unused video frames, listens to `audioTrack.onended` to auto-stop cleanly when the user closes the tab, and feeds `new MediaStream([audioTrack])` into `startMediaStreamPcm16kCapture` -> `offlineWhisperEngine.transcribePcm16k` -> emits `{ text, source: 'livestream', speakerName: '📺 Live Stream' }`!
- **Local File Transcription Action**:
  - `transcribeAudioVideoFile(file: File)`:
    - Prepares `offlineWhisperEngine` if not yet ready, decodes `file` via `decodeMediaFileToPcm16kChunks(file)`, iterates chunks sequentially updating `fileProgress: { fileName: string; current: number; total: number; percent: number } | null` (supports cancellation on unmount/abort), and emits each non-empty chunk via `onTranscriptEntry({ text, source: 'file', speakerName: '📁 ' + truncatedFileName })`, then triggers `onAutoGenerateMinutes()` when all chunks complete!
- **Offline Model Management**:
  - Exposes `modelStatus: 'idle' | 'downloading' | 'ready' | 'error'`, `modelProgressPct: number`, `modelError: string | null`, and `downloadOfflineModel()`.

### 2. UI Enhancements in `MeetingNotesStrip.tsx`, `MeetingMinutesModal.tsx` & `CommsPanel.tsx`
1. **`MeetingNotesStrip.tsx` (Inside Room `VoiceChatBar`)**:
   - Keep existing `data-testid="meeting-record-toggle-btn"` and `data-testid="meeting-open-modal-btn"` 100% compatible with `T-28` E2E tests!
   - Add a compact quick-action button **`data-testid="meeting-livestream-record-btn"`** (`"📺 Ghi chú Tab / Live"`) on desktop platforms supporting `getDisplayMedia` (`supportsDisplayMediaAudio === true`):
     - Clicking starts recording (calls `meeting:start` if not already recording) and activates `'livestream-tab'` capture immediately in one user gesture (critical so `getDisplayMedia` runs synchronously inside the click gesture!).
     - When actively capturing a Tab / Live Stream, displays active status in `meeting-recording-banner` (`"📺 Đang nghe & chép lời Tab / Live Stream"`).
2. **`MeetingMinutesModal.tsx` (Shared by In-Room & Landing-Page Standalone Offline Studio)**:
   - Add a clean **Capture Source & Offline AI Bar** below the header toolbar:
     - **Source Mode Pills (`data-testid="capture-mode-voice"`, `data-testid="capture-mode-livestream"`, `data-testid="capture-mode-offline-mic"`)**:
       - `🎙 Giọng nói` | `📺 Tab / Live Stream` (with desktop capability guard) | `🎙 Mic Offline (AI)`
     - **Local File Transcribe Button (`data-testid="meeting-file-upload-btn"` + hidden `<input type="file" accept="audio/*,video/*,.wav,.mp3,.m4a,.webm,.ogg,.mp4" data-testid="meeting-file-input" />`)**:
       - Label: `"📁 Chép lời File Audio/Video"`.
       - While processing a file, shows progress bar & label `data-testid="meeting-file-progress"` (`"Đang chép lời <tên file>: X/Y đoạn (ZZ%)..."`).
     - **Offline AI Model Readiness Strip (`data-testid="offline-stt-model-bar"`)**:
       - Shows status badge (`data-testid="offline-stt-status-badge"`): `"AI Offline: Sẵn sàng ✅"` when ready, `"Đang tải gói AI Offline: XX%"` when downloading, or `"AI Offline (~40MB): Chưa tải"` + button `data-testid="offline-stt-download-btn"` (`"⬇ Tải gói Offline"`).
       - Shows offline network badge `"📴 Đang chạy Offline — tự lưu trên thiết bị"` when `!navigator.onLine` or in standalone offline mode!
   - In **`🎙 Nhật ký trao đổi` tab (`meeting-tab-transcript`)**:
     - Render accurate source badges using `getMeetingSourceBadgeLabelVi(entry.source)` (`🎙 Giọng nói`, `📺 Live Stream`, `📁 File ghi âm`, `🎙 Mic Offline`, `✍️ Ghi chú`).
   - Persist in-room `effectiveMeetingNotes` automatically to `offlineNotesStore` (`saveOfflineMeetingNotes(notes, 'room:' + roomId)`) whenever entries/minutes update so an accidental offline drop or refresh never loses notes.

### 3. Standalone Offline & Live-Stream Studio on Landing Page (`src/client/App.tsx` + `StandaloneOfflineNotesHost.tsx`)
- Build `src/client/features/meeting-notes/StandaloneOfflineNotesHost.tsx`:
  - Self-contained state machine wrapping `MeetingMinutesModal` + `useMultiSourceMeetingCapture` + `offlineNotesStore` (`STANDALONE_OFFLINE_SESSION_KEY = 'standalone-offline'`) + local `applyMeetingStart` / `applyMeetingStop` / `applyMeetingEntryAdd` / `applyMeetingGenerate` / `applyMeetingMinutesUpdate` / `applyMeetingClear` from `src/shared/meetingMinutesEngine.ts`!
  - Works **100% locally with zero socket, zero server, and zero internet connection**.
- On the Landing Page (`/` when `!room` in `src/client/App.tsx`):
  - Add a clear, attractive button **`data-testid="open-offline-notes-btn"`** (`"📝 Ghi chú Offline & Live Stream"`) with subtitle/tooltip (`"Chép lời Tab video, file ghi âm hoặc mic không cần mạng"`), opening `StandaloneOfflineNotesHost` directly!

### 4. Offline Transport Deferral (`src/client/transport/createAdaptiveSocket.ts` & `src/client/context/RoomContext.tsx`) & PWA Service Worker Upgrade (`public/sw.js` -> `'nnc-shell-v11'`)
- **Defer Network Transport Probing While Offline**:
  - When `typeof navigator !== 'undefined' && navigator.onLine === false` (except for `requestedMode === 'p2p-local'`, which uses local `BroadcastChannel` without network I/O), `createAdaptiveSocket` / `RoomProvider` MUST defer `/api/health` probing and Socket.IO / PeerJS network connection startup until connectivity returns (`window` `'online'` event, or when `navigator.onLine` becomes `true`), cleaning up listeners on `disconnect()` / unmount. This prevents spurious `ERR_INTERNET_DISCONNECTED` `/api/health` and WebSocket errors during offline PWA reloads while automatically resuming normal room transport as soon as the browser goes back online.
- Bump `CACHE_NAME` from `'nnc-shell-v10'` to `'nnc-shell-v11'` in `public/sw.js` and update `tests/client/pwa/pwaInstallAndSw.test.tsx`.
- Note: `public/sw.js` already caches `/` (`/index.html`) and `/assets/*` (which covers Vite JS/CSS chunks, lazy worker chunks, and `/assets/ort/*` WASM assets!). When `downloadOfflineModel()` runs (or on app boot when online), pre-warm the lazy worker chunk / `/assets/ort/*` if needed so reloading `/` while `context.setOffline(true)` has every required JS/CSS/WASM asset cached locally!

### 5. Unit Tests & Real-App Playwright E2E (`e2e/offline-livestream-notes.spec.ts`)
1. **Unit Tests (`tests/client/meeting-notes/offlineAndLivestreamUi.test.tsx`)**:
   - Landing page renders `open-offline-notes-btn` and opens `MeetingMinutesModal` in standalone offline mode, persists manual & file-transcribed notes via `offlineNotesStore`, and extracts structured minutes & tasks.
   - `📺 Tab / Live Stream` capture shows `livestream-no-audio-notice` when `getDisplayMedia` returns a video-only stream (`0` audio tracks) and stops the video track immediately.
   - `📺 Tab / Live Stream` capture with an audio track feeds `startMediaStreamPcm16kCapture` -> `offlineWhisperEngine` and appends `source: 'livestream'` entries without touching `navigator.audioSession` or `getUserMedia`.
   - `📁 File Audio / Video` upload decodes a real generated `.wav` `File`, shows `meeting-file-progress`, appends `source: 'file'` transcript entries, and auto-generates minutes & tasks.
2. **Playwright E2E (`e2e/offline-livestream-notes.spec.ts`)**:
   - Test on the real built app (both Stateful Express+Socket.IO AND Stateless Vercel P2P `?transport=p2p-local` for room sync, plus true offline `context.setOffline(true)`):
   - **E2E Test 1 — True Offline PWA Reload + Standalone Offline File & Mic Take-Note (`context.setOffline(true)`)**:
     1. Visit `/` once with deterministic `window.__nncOfflineSttMock` registered via `context.addInitScript`, wait for Service Worker registration (`navigator.serviceWorker.ready`), click `open-offline-notes-btn` and click `offline-stt-download-btn` -> badge shows `"Sẵn sàng"` (`ready`).
     2. Switch browser context to **100% offline**: `await context.setOffline(true)` and reload the page (`await page.reload()`)!
     3. Verify page boots cleanly offline (`0` console/page errors), open `open-offline-notes-btn`, upload a real synthesized `16kHz` PCM `.wav` file containing non-silent speech bursts via `meeting-file-input` -> real WAV decoder + chunker slices the audio, mock Whisper engine returns `"Chúng ta thống nhất lịch đào tạo nội bộ vào sáng thứ 4. Giao cho Hùng gửi slide bài giảng trước thứ 3."` -> entry appears with `📁 File ghi âm` badge, minutes & task (`Hùng`, due `thứ 3`) auto-populate!
     4. Reload page again while still **offline** (`context.setOffline(true)`) -> re-open `open-offline-notes-btn` -> verify transcript entry and task assigned to `Hùng` are **100% preserved** from `offlineNotesStore`, and clicking `meeting-copy-md-btn` copies full Markdown!
   - **E2E Test 2 — Live Stream / Tab Audio Real-Time Take-Note Synced Across Room (`Socket.IO` & `Vercel P2P`)**:
     1. Host (`Minh`, Desktop `1280x800`) and Guest (`Lan`, Mobile `375x812`) join the same room while a demo WAV track is playing.
     2. Inject a real Web Audio `MediaStream` (oscillator burst `1.5s` speech envelope + `0.8s` silence pause) returned by `navigator.mediaDevices.getDisplayMedia` on `Minh`'s page + deterministic `__nncOfflineSttMock`.
     3. `Minh` clicks `meeting-livestream-record-btn` (`"📺 Ghi chú Tab / Live"`) -> real `AudioContext` + `StreamingSpeechChunker` captures the live stream audio burst and flushes the `16kHz` PCM chunk on the silence boundary -> transcript entry `"Chốt lịch livestream ra mắt sản phẩm vào tối thứ 6. Giao cho Lan chuẩn bị kịch bản livestream trước thứ 5."` with `📺 Live Stream` badge appears in real time on **both** `Minh` (Desktop) and `Lan` (`375px` Mobile, `scrollWidth <= innerWidth`)!
     4. `Minh` clicks `meeting-record-toggle-btn` (`"⏹ Dừng ghi & Lập biên bản"`) -> `MeetingMinutesModal` opens with auto-extracted Decision and Task assigned to `Lan` (`thứ 5`), synced to `Lan`'s mobile modal, while music playback on both browsers remains uninterrupted at `100%` volume (`audio.volume === 1`, `audio.paused === false`) with `0` console/page errors!
   - Save clear screenshots of Standalone Offline Studio & Live-Stream Take-Note Modal, attach via `agrid ticket evidence T-31 file ...`, and clean `dist/` + `test-results/` before submitting.

---

## Files Allowed vs Forbidden
- **Allowed**:
  - `src/client/features/meeting-notes/*`
  - `src/client/features/comms/CommsPanel.tsx`
  - `src/client/features/comms/VoiceChatBar.tsx` (if minor prop pass-through needed)
  - `src/client/context/RoomContext.tsx` (for offline transport startup/reconnect handling)
  - `src/client/transport/createAdaptiveSocket.ts` (to defer `/api/health` & Socket.IO/PeerJS network startup while `navigator.onLine === false`, except `p2p-local`, and auto-resume on `'online'`)
  - `src/client/App.tsx`
  - `src/client/i18n/*`
  - `public/sw.js`
  - `tests/client/pwa/pwaInstallAndSw.test.tsx`
  - `tests/client/transport/*` (if adding offline deferral unit tests)
  - `tests/client/meeting-notes/offlineAndLivestreamUi.test.tsx` (new)
  - `e2e/offline-livestream-notes.spec.ts` (new)
- **Forbidden**:
  - Do NOT alter `vercel.json`, `api/*.ts`, `PlayerWorkspace.tsx`, `useVoiceChat.ts` WebRTC mesh recovery, or `platformAudio.ts` `T-26` audio recovery implementation.
  - Clean `dist/` and `test-results/` before `agrid ticket submit T-31`.

## Acceptance Criteria & Verification Commands
1. **Standalone Offline Take-Note Studio & Local File Transcription (`IndexedDB`/`localStorage` + SW `v11`)**:
   - Landing page button `open-offline-notes-btn` opens the full Take-Note & Meeting Minutes Studio without internet or room creation; `public/sw.js` bumped to `'nnc-shell-v11'`; reloading the page while `context.setOffline(true)` boots cleanly, transcribes local `.wav` audio files via `meeting-file-input` with progress feedback, auto-extracts tasks/decisions, persists across offline reloads, and exports Markdown with `0` console errors.
   - Verify: `npx vitest run tests/client/meeting-notes/ tests/client/pwa/pwaInstallAndSw.test.tsx` exits `0`.
2. **Live-Stream / Tab Audio Capture (`getDisplayMedia` / Active Tab Tap) & Dual-Transport Room Sync (`375px`–`1920px`)**:
   - `📺 Tab / Live Stream` capture transcribes live Web Audio `MediaStream` speech chunks into `source: 'livestream'` entries synced across `Socket.IO` and `Vercel P2P` peers, gracefully handles missing tab audio (`livestream-no-audio-notice`), preserves `100%` music playback volume & `T-26` audio-session safety, and renders cleanly from `375px` mobile (`scrollWidth <= innerWidth`) to `1920px` desktop.
   - Verify: `npx playwright test e2e/offline-livestream-notes.spec.ts e2e/voice-meeting-notes.spec.ts` exits `0` (with screenshots attached via `agrid ticket evidence`).
3. **Full Regression & Production Verification Gate**:
   - `npm run typecheck && npm test` and `npm run verify:ui` (all project E2E suites) exit `0` with `0` console/page errors, and `dist/` + `test-results/` are deleted before `agrid ticket submit T-31`.
