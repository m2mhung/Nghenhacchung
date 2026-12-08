# T-28: Voice-Chat Web Speech Recorder (`vi-VN`/`en-US`), Room-Wide Privacy Indicator, Editable Meeting Minutes & Task Assignment UI, Export & Playwright E2E

## Goal
Complete the user-facing MVP of **Voice-Chat Meeting Notes & Task Assignment Minutes ("Biên bản họp phân giao nhiệm vụ")** on top of `T-27`:
1. Start/stop **"📝 Ghi biên bản"** directly from the Voice Chat UI (`VoiceChatBar`), capturing what each unmuted Voice Chat participant says via the browser's free on-device **Web Speech API** (`SpeechRecognition` / `webkitSpeechRecognition`, `vi-VN` / `en-US`) labelled with speaker name + timestamp and shared live with everyone in the room.
2. Show a clear, unmistakable **`"🔴 Đang ghi biên bản"`** privacy indicator to **everyone in the room** (in `VoiceChatBar`, in the sticky room header, and on mobile tabs) whenever recording is active.
3. Degrade gracefully on browsers where Web Speech API is unavailable or restricted during active WebRTC mic capture (such as iOS Safari / Standalone PWA or Firefox) — **zero console errors, zero disruption to WebRTC Voice Chat, music auto-ducking (`T-20`), or post-Voice-Leave loudspeaker volume recovery (`T-26`)**, with an always-available quick manual note input so every participant can still contribute notes.
4. Provide a clean, responsive **`MeetingMinutesModal`** (`375px` mobile to `1920px` desktop, portaled to `document.body` with `role="dialog" aria-modal="true"`) where users can view and edit the organized minutes (title, summary, discussion points, decisions), add/edit/reassign tasks (assignee selector with room participants + due date + status), and copy or export `.md` Markdown.
5. Verify end-to-end with unit tests and a real 2-browser Playwright E2E suite (`e2e/voice-meeting-notes.spec.ts`) across both Socket.IO and Vercel Serverless P2P modes.

## Dependencies
- Depends on **T-27** (`src/shared/types.ts`, `src/shared/meetingMinutesEngine.ts`, Socket.IO + P2P `meeting:*` sync, and `RoomContext` helpers).

## Constraints
- **Zero Paid APIs**: Use ONLY browser `SpeechRecognition` / `webkitSpeechRecognition` + manual quick-note input and `T-27`'s local rule-based minutes engine.
- **Audio Session & Voice Chat Safety (`.agentgrid/LESSONS.md` §2 & §5)**:
  - NEVER touch `navigator.audioSession.type`, `sharedAudioContext`, `audioDuckingFactor`, or `useVoiceChat`'s `MediaStreamTrack`s from `useVoiceMeetingRecorder`.
  - Leaving Voice Chat (`Rời Voice`) MUST still synchronously execute `T-26` `recoverPlatformAudioAfterVoiceExit` and keep music playing at 100% volume!
  - Muting mic (`isMuted === true`) or leaving Voice Chat (`inVoice === false`) or triggering Sleep Timer shutdown MUST immediately stop local `SpeechRecognition` so muted audio is never transcribed.
- **Clean Worktree Before Submit (`.agentgrid/LESSONS.md` §1)**: Delete temporary `dist/` and `test-results/` (after attaching screenshots via `agrid ticket evidence`) before running `agrid ticket submit T-28`. Never run `git push` or `vercel --prod`.

---

## Detailed Technical Specification

### 1. Web Speech Recorder Hook (`src/client/features/meeting-notes/useVoiceMeetingRecorder.ts`)
- Dynamically detect constructor at runtime:
  `getSpeechRecognitionConstructor(win = window)` returning `win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null`.
- Inputs: `{ isRecording: boolean; lang: MeetingSpeechLang; inVoice: boolean; isMuted: boolean; isSleeping?: boolean; onFinalTranscript: (text: string) => void }`.
- Outputs:
  - `isSpeechSupported: boolean` (true if constructor exists)
  - `isListening: boolean` (true while local recognition session is actively listening)
  - `interimText: string` (live partial utterance preview for local speaker feedback)
  - `degradedNotice: string | null` (friendly Vietnamese message when unsupported or blocked by browser/OS mic exclusivity, e.g. `"Trình duyệt này chưa hỗ trợ nhận diện giọng nói tự động khi đang gọi Voice — bạn vẫn xem biên bản trực tiếp và nhập ghi chú nhanh bên dưới."`)
- **Lifecycle & Safety Rules**:
  1. Only run recognition when `isRecording && inVoice && !isMuted && !isSleeping && isSpeechSupported && !sessionBlocked`.
  2. Reset `sessionBlocked = false` and `degradedNotice = null` whenever a new recording session starts (`isRecording` transitions `false -> true`) or when the user unmutes/rejoins voice cleanly.
  3. Configure `rec.continuous = true`, `rec.interimResults = true`, `rec.lang = lang || 'vi-VN'`.
  4. On `onresult`:
     - Concatenate finalized segments (`res.isFinal === true`), trim, clear `interimText`, and invoke `onFinalTranscript(finalText)`.
     - Update `interimText` with any current non-final segment (`!res.isFinal`).
  5. On `onerror`:
     - `'no-speech'` or `'aborted'`: ignore silently (normal pause between sentences or intentional stop).
     - `'not-allowed'`, `'service-not-allowed'`, `'audio-capture'`, `'language-not-supported'`, or `'network'`: set `sessionBlocked = true`, set friendly `degradedNotice`, stop retrying, and **do NOT log `console.error`**.
  6. On `onend`:
     - Clear `isListening = false`.
     - If still `isRecording && inVoice && !isMuted && !isSleeping && !sessionBlocked`: guard against rapid empty restart loops (if `onend` fired `< 350ms` after `start()` 3 consecutive times without any `onresult`, set `sessionBlocked = true` and set `degradedNotice` so iOS WebKit mic contention degrades cleanly without looping), otherwise schedule `rec.start()` after `250ms` (wrapped in `try/catch`).
  7. On cleanup / mute / `leaveVoice` / `isRecording=false` / `isSleeping=true`: cancel any pending restart timer, clear `interimText`, and call `rec.abort()` (or `rec.stop()`) safely inside `try/catch`.

---

### 2. Compact Meeting Notes Strip in Voice Chat (`src/client/features/meeting-notes/MeetingNotesStrip.tsx`, `VoiceChatBar.tsx`, `CommsPanel.tsx`, `App.tsx`)
1. **Inside `VoiceChatBar` (or rendered directly inside `VoiceChatBar` / `CommsPanel` right beneath Voice controls)**:
   - Compact action row (fits cleanly at `375px` mobile width with `min-h-[40px]` touch targets and WCAG AA contrast `>= 4.5:1`):
     - **`data-testid="meeting-record-toggle-btn"`**:
       - When `!meetingNotes.isRecording`: `"📝 Ghi biên bản"` (starts recording via `meeting:start`).
       - When `meetingNotes.isRecording`: pulsing rose button `"⏹ Dừng ghi & Lập biên bản"` (calls `meeting:stop({ autoGenerate: true })` and opens `MeetingMinutesModal` on `'minutes'` tab so the team immediately sees the organized minutes & task assignments!).
     - **`data-testid="meeting-open-modal-btn"`**:
       - Label `"📋 Biên bản"` with count badge when entries or tasks exist (e.g. `3 mục · 2 việc`), opening `MeetingMinutesModal`.
   - **Room-Wide Privacy Banner (`data-testid="meeting-recording-banner"`)** whenever `meetingNotes.isRecording === true`:
     - Visible to **every participant in the room** (whether in Voice Chat or just listening!).
     - Displays pulsing red indicator + `"Đang ghi biên bản · Bắt đầu bởi ${startedBy}"`.
     - Displays concise local capture state:
       - If `inVoice && !isMuted && isListening`: `"🎙 Đang ghi lời bạn nói (${lang})"`
       - If `inVoice && isMuted`: `"🔇 Mic đang tắt — tạm dừng ghi lời bạn"`
       - If `!inVoice`: `"💬 Tham gia Voice Chat để ghi giọng nói, hoặc mở Biên bản để gõ ghi chú"`
       - If `degradedNotice`: shows `degradedNotice` cleanly.
     - Shows `interimText` (if local user is mid-sentence) or the most recent transcript entry (`[HH:MM] <speakerName>: <text>`) so everyone sees live note-taking in action!
2. **Room Header & Mobile Tab Visibility (`src/client/App.tsx`)**:
   - Whenever `room?.meetingNotes?.isRecording === true`:
     - Render a compact pulsing rose pill **`data-testid="header-meeting-recording-pill"`** (`"🔴 Đang ghi biên bản"`) in the sticky room header (clicking switches mobile view to `'comms'` and opens `MeetingMinutesModal` via a custom DOM event or shared state/prop).
     - Show a pulsing red recording dot on `data-testid="mobile-tab-comms"` so mobile users on the `🎵 Nghe nhạc` tab always have unmistakable visual notice that recording is active.

---

### 3. Editable Meeting Minutes & Task Assignment Modal (`src/client/features/meeting-notes/MeetingMinutesModal.tsx`)
- Rendered via `createPortal(..., document.body)` with `role="dialog"`, `aria-modal="true"`, `data-testid="meeting-minutes-modal"` (so `YouTubeAdapter` automatically hides `#nnc-yt-singleton-host` behind the dialog and no `backdrop-blur` ancestor clips it!).
- Responsive layout: comfortable scrollable modal (`max-w-3xl` centered on desktop `>= 640px`, bottom/full sheet `inset-x-2.5` on `375px` mobile with `0px` horizontal overflow).
- **Header & Action Toolbar**:
  - Live Start/Stop button (`data-testid="modal-meeting-record-btn"`).
  - Speech language selector (`data-testid="meeting-lang-select"`: `Tiếng Việt (vi-VN)` / `English (en-US)`).
  - **`data-testid="meeting-generate-btn"`**: `"✨ Sắp xếp & Giao việc"` (calls `meeting:generate` to re-run structured minutes & task extraction from transcript entries).
  - **`data-testid="meeting-copy-md-btn"`**: `"📋 Sao chép Markdown"` (formats via `formatMeetingMinutesMarkdown` and copies via `navigator.clipboard.writeText`, showing `"Đã sao chép!"` feedback `data-testid="meeting-copied-badge"`).
  - **`data-testid="meeting-export-md-btn"`**: `"⬇ Tải biên bản (.md)"` (triggers browser Blob download `bien-ban-hop-${roomId}.md`).
  - **`data-testid="meeting-clear-btn"`**: `"Xoá làm mới"` (calls `meeting:clear`).
- **2 Segmented Views**:
  1. **`data-testid="meeting-tab-minutes"` (`"📋 Biên bản & Giao việc"`)**:
     - Editable **Tiêu đề biên bản** (`data-testid="minutes-title-input"`).
     - Editable **1. Tóm tắt cuộc họp** (`data-testid="minutes-summary-input"`).
     - Editable **2. Nội dung trao đổi chính** (`data-testid="minutes-discussion-input"`, one bullet per line).
     - Editable **3. Quyết định & Thống nhất** (`data-testid="minutes-decisions-input"`, one decision per line).
     - Interactive **4. Bảng phân giao nhiệm vụ** (`data-testid="minutes-task-table"`):
       - Button `data-testid="minutes-add-task-btn"` (`"+ Thêm nhiệm vụ"`).
       - For each task `idx`:
         - Task description input (`data-testid="task-title-input-${idx}"`)
         - Assignee selector/input (`data-testid="task-assignee-input-${idx}"` + quick-pick `<select data-testid="task-assignee-select-${idx}">` populated with all current room `participants` nicknames + `"Chưa phân công"` + current custom assignee if outside room, so reassigning to a teammate is 1 click AND custom names remain editable!)
         - Due date input (`data-testid="task-due-input-${idx}"`, placeholder `"VD: Thứ 6, 15/12..."`)
         - Status selector (`data-testid="task-status-select-${idx}"`: `todo` = `"Chưa làm"`, `in-progress` = `"Đang làm"`, `done` = `"Hoàn thành"`)
         - Delete button (`data-testid="task-delete-btn-${idx}"`)
     - **Real-Time Collaborative Sync**: Edits emit `meeting:minutes-update` (immediate on select/status/add/delete/blur, debounced `350ms` while typing so teammates see live updates without clobbering the active focused field).
  2. **`data-testid="meeting-tab-transcript"` (`"🎙 Nhật ký trao đổi (${entries.length})"`)**:
     - Chronological list of transcript items (`data-testid="transcript-entry-item"`): formatted timestamp `HH:MM:SS`, speaker badge, source badge (`🎙 Giọng nói` / `✍️ Ghi chú`), and text.
     - Live interim speech line (`data-testid="transcript-interim-preview"`) when actively speaking.
     - Quick manual note form (`data-testid="meeting-manual-note-input"` + `data-testid="meeting-manual-note-submit"`) allowing any participant to type and append a timestamped note directly.

---

### 4. Service Worker Bump & Automated Tests
1. **`public/sw.js` & `tests/client/pwa/pwaInstallAndSw.test.tsx`**:
   - Bump `CACHE_NAME` from `'nnc-shell-v8'` to `'nnc-shell-v9'` and update the corresponding assertion in `tests/client/pwa/pwaInstallAndSw.test.tsx`.
2. **Unit Tests (`tests/client/meeting-notes/voiceMeetingNotes.test.tsx`)**:
   - Test `useVoiceMeetingRecorder` with mocked `SpeechRecognition` / `webkitSpeechRecognition`:
     - Only starts when `isRecording && inVoice && !isMuted`; immediately aborts on mute or `leaveVoice()`.
     - Emits finalized speech segments; displays interim text.
     - Graceful fallback when `SpeechRecognition` is `undefined` or emits `not-allowed` / `audio-capture` error (friendly `degradedNotice`, 0 `console.error`).
     - Verified non-interference with `T-26` post-Voice-Leave `navigator.audioSession.type` `'playback'` recovery.
   - Test `MeetingMinutesModal` & `CommsPanel` integration:
     - Room-wide `meeting-recording-banner` visibility when `isRecording === true`.
     - Viewing generated minutes, reassigning task via `task-assignee-select-0`, updating due date & status, adding a new task, and copying Markdown via `meeting-copy-md-btn`.
3. **Real-App 2-Browser Playwright E2E (`e2e/voice-meeting-notes.spec.ts`)**:
   - Test **both** Stateful Express+Socket.IO mode AND Stateless Vercel P2P mode (`?transport=p2p-local`)!
   - Inject a deterministic mock `window.SpeechRecognition` via `context.addInitScript` that exposes a helper `window.__nncEmitMockSpeech(text, isFinal)` so real Chromium Voice Chat + real audio playback + real Web Speech recognition lifecycle are tested deterministically end-to-end:
     1. Host (`Minh`, Desktop `1280x800`) and Guest (`Lan`, Mobile `375x812`) join the same room, start playing a demo WAV track, and both join Voice Chat (`connectedCount >= 1`).
     2. `Minh` clicks `meeting-record-toggle-btn` (`"📝 Ghi biên bản"`) -> **both** `Minh` and `Lan` (on `375px` mobile with `scrollWidth <= innerWidth`) see `meeting-recording-banner` and `header-meeting-recording-pill`.
     3. `Minh` speaks `"Chúng ta chốt ra mắt tính năng mới vào tuần này. Giao cho Lan chuẩn bị tài liệu hướng dẫn trước thứ 6."` and `Lan` speaks `"Mình sẽ kiểm tra giao diện mobile vào ngày mai."` -> both transcript entries appear on both browsers with speaker names & timestamps.
     4. `Minh` mutes mic -> `SpeechRecognition` stops listening while muted (`🔇 Mic đang tắt`).
     5. `Minh` clicks `meeting-record-toggle-btn` (`"⏹ Dừng ghi & Lập biên bản"`) -> `MeetingMinutesModal` opens showing auto-organized Summary, Decision (`chốt ra mắt tính năng mới...`), and Task Table with `Lan` assigned to both tasks and due dates (`thứ 6` and `ngày mai`).
     6. `Lan` opens `MeetingMinutesModal` on mobile (`375px`, zero horizontal overflow), reassigns task 0 to `Minh` (`task-assignee-select-0`) and marks status `in-progress` -> `Minh` sees assignee `Minh` and `in-progress` synced in real time, clicks `meeting-copy-md-btn`, and clipboard/exported Markdown contains `# Biên bản họp` + `| 1 |` task row assigned to `Minh`!
     7. Both leave Voice Chat -> music remains playing uninterrupted at `100%` volume (`audio.volume === 1`, `audio.paused === false`), with `0` console errors and `0` page errors.
   - Save clear E2E screenshot evidence (e.g. recording banner + populated meeting minutes & task assignment modal on desktop & mobile) and attach to `T-28` via `agrid ticket evidence` before cleaning `dist/` and `test-results/`.

---

## Files Allowed vs Forbidden
- **Allowed**:
  - `src/client/features/meeting-notes/*` (new)
  - `src/client/features/comms/VoiceChatBar.tsx`
  - `src/client/features/comms/CommsPanel.tsx`
  - `src/client/App.tsx`
  - `src/client/i18n/*` (if adding EN translations)
  - `public/sw.js`
  - `tests/client/meeting-notes/voiceMeetingNotes.test.tsx` (new)
  - `tests/client/pwa/pwaInstallAndSw.test.tsx`
  - `e2e/voice-meeting-notes.spec.ts` (new)
- **Forbidden**:
  - Do NOT break or alter `PlayerWorkspace.tsx`, `LibraryPanel.tsx`, `useVoiceChat.ts` WebRTC/recovery/ducking logic, or `platformAudio.ts` `T-26` audio recovery.
  - Do NOT introduce any paid API or external network call.
  - Clean `dist/` and `test-results/` before `agrid ticket submit T-28`.

## Acceptance Criteria & Verification Commands
1. **Privacy-Safe Web Speech Recorder & Graceful Cross-Browser Fallback**:
   - `useVoiceMeetingRecorder` captures `vi-VN`/`en-US` speech only when `isRecording && inVoice && !isMuted`, stops immediately on mute / leave voice / sleep timer, displays room-wide `"Đang ghi biên bản"` banner (`meeting-recording-banner` & `header-meeting-recording-pill`) to all room members, degrades gracefully with manual quick-note fallback and `0` console errors when `SpeechRecognition` is unavailable or blocked, and preserves `T-26` post-Voice-Leave `100%` music volume recovery.
   - Verify: `npx vitest run tests/client/meeting-notes/ tests/client/comms/ tests/client/pwa/pwaInstallAndSw.test.tsx` exits `0`.
2. **Editable Meeting Minutes, Task Reassignment & Markdown Export UI (`375px`–`1920px`)**:
   - `MeetingMinutesModal` (`role="dialog" aria-modal="true"` portaled to `document.body`) displays and syncs edits to title, summary, discussion points, decisions, and task assignment table (add/edit/delete task, reassign participant via `task-assignee-select-*`, edit due date & status) across all peers in real time, and supports 1-click Copy Markdown & `.md` download with zero horizontal overflow at `375px`.
   - Verify: `npx playwright test e2e/voice-meeting-notes.spec.ts` exits `0` (covering both Socket.IO and Vercel P2P modes + desktop & `375px` mobile viewports, with screenshots attached as ticket evidence).
3. **Full Regression & Production Verification Gate**:
   - `public/sw.js` `CACHE_NAME` bumped to `'nnc-shell-v9'`; `npm run typecheck && npm test` and `npm run verify:ui` exit `0` with `0` console/page errors, and `dist/` + `test-results/` are cleaned before `agrid ticket submit T-28`.
