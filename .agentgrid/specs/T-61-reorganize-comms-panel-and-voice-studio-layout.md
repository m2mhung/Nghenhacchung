# T-61: Reorganize `CommsPanel` & `VoiceChatBar` Top Control Hierarchy into a Cohesive, Compact Studio Layout (`375px`–`1920px`)

## Context & Visual Problems Identified from `.agentgrid/inbox/paste-20261223-123537.png`
In `.agentgrid/inbox/paste-20261223-123537.png`, the top control cluster of `CommsPanel` (`Voice Chat & Chắt chít`) above `<ChatBox>` currently sprawls across **9 mismatched horizontal rows (~`533 CSS px` / `1066 device px` tall)** with poor visual grouping and inconsistent button styles:
1. **Upside-down Voice Call hierarchy**: `[✨ Khử ồn & Cân bằng giọng]` sits alone on an entire half-empty row **above** the primary `[📞 Tham gia Voice Chat]` CTA when not in a call.
2. **Bloated 2-row Audio Mixer + Orphan Broadcast Button**: `🔊 Âm lượng Voice` takes a full row, `[🟢] Tự giảm nhạc khi nói` + `[🖥 Chia sẻ âm thanh Tab]` take another tall row.
3. **Mismatched Meeting Notes stuffed inside the Voice card**: `[📝 Ghi biên bản]`, `[📋 Biên bản 7 mục · 1 việc]`, and `[📺 Ghi chú Tab / Live]` sit inside `VoiceChatBar` using 3 different widths and clashing background colors (`bg-slate-900` vs bright `bg-indigo-950`).
4. **Giant stretched `comms-tools` buttons (`studio.css`)**: `.comms-tools > span:first-child > button { flex: 1 1 0; min-height: 40px }` stretches the auxiliary `[🔄 Đổi cam]` flip-camera sub-action into a giant 1/3-width banner equal to `Camera 1` and `Chia sẻ màn hình`, followed by two more giant `40px` 50%-width bars for `[🎨 Bảng trắng]` and `[📁 Kho file]`.

**Goal:** Reorganize and compact the `CommsPanel` top control cluster into a clean, cohesive **3-zone Studio hierarchy** (Header + Participants → Focused Voice & Audio Mixer Card → Unified Studio Broadcast, Workspace & Meeting Notes Card) with uniform `32px` desktop (`36–38px` mobile) pill styling, cutting idle top-cluster height on desktop from `~530px` down to `<= 320px` so `<ChatBox>` gains `+200px` of vertical breathing room while keeping **100% of existing controls, `data-testid`s, accessible names, and text assertions directly visible & 1-click accessible**.

## Allowed Files Scope (100% Disjoint from `T-60`)
- `src/client/features/comms/CommsPanel.tsx`
- `src/client/features/comms/VoiceChatBar.tsx`
- `src/client/features/comms/VideoStageDock.tsx`
- `src/client/features/meeting-notes/MeetingNotesStrip.tsx`
- `src/client/features/whiteboard/studio.css`
- `tests/client/comms/commsLayoutAndHeaderCompact.test.tsx`
- `e2e/m13-layout-and-audio-resilience.spec.ts`

## Non-Goals & Strict Constraints
- Do **NOT** modify `src/client/features/library/LibraryPanel.tsx`, `src/client/i18n/en.ts`, `package.json`, or `public/sw.js` (handled in `T-60`).
- Do **NOT** hide `voice-dsp-toggle-btn`, `voice-volume-slider`, `auto-duck-toggle`, `share-tab-audio-btn`, `meeting-record-toggle-btn`, `meeting-open-modal-btn`, `meeting-livestream-record-btn`, `toggle-camera-btn`, `flip-camera-btn`, `toggle-screen-share-btn`, `WhiteboardRoom`, or `VaultButton` inside a collapsed accordion or closed popover — every existing unit & Playwright E2E test interacts with these controls directly!
- Preserve `voice-dsp-toggle-btn` `textContent` containing `'Khử ồn & Cân bằng giọng'` (`tests/client/comms/voiceDspAudioWorklet.test.tsx`) and `share-tab-audio-btn` `textContent` containing `'Chia sẻ âm thanh Tab'` / `'Dừng chia sẻ Tab'` (`tests/client/comms/VoiceAndTabWebRTC.test.tsx`).
- Preserve UTF-8 Vietnamese diacritics strictly (`.agentgrid/LESSONS.md` §6) and clean `dist/` + `test-results/` before `agrid ticket submit` (`.agentgrid/LESSONS.md` §1).

---

## Detailed Technical Specification

### 1. Zone 1 — Compact Header & Participant Chips (`src/client/features/comms/CommsPanel.tsx`)
1. **Header Row (`data-testid="comms-panel-header"`)**:
   - Single compact row: `flex shrink-0 flex-nowrap items-center justify-between gap-2 border-b border-slate-800/80 pb-1.5`
   - Left: `<Mic className="h-4 w-4 shrink-0 text-emerald-400" />` + `<span className="truncate text-xs font-bold tracking-tight text-slate-100 sm:text-sm">{t('Voice Chat & Chắt chít')}</span>`.
   - Right: compact pill `<span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-slate-800 bg-slate-950/70 px-2 py-0.5 text-[11px] font-medium text-slate-300"><Users className="h-3 w-3 text-indigo-400" /><span>{participants.length}{' '}{t('thành viên')}</span></span>`.
2. **Participant Strip (`data-testid="participants-list"`)**:
   - Tighten container to `flex max-h-16 shrink-0 flex-wrap items-center gap-1 overflow-y-auto rounded-xl border border-slate-800/70 bg-slate-950/55 px-2 py-1`.
   - Tighten each `participant-chip-${p.socketId}` pill padding from `px-2.5 py-1.5 text-xs` to `px-2 py-0.5 text-[11px] leading-tight` while preserving every `data-*` attribute, role badge, `+ DJ` / `Huỷ DJ` button, and mic/deafen/tab status indicator.

### 2. Zone 2 — Focused Voice Call & Audio Mixer Card (`src/client/features/comms/VoiceChatBar.tsx`)
1. **Card Shell (`data-testid="voice-status-bar"`)**:
   - Compact padding & gap: `flex shrink-0 flex-col gap-1.5 rounded-xl border border-slate-800/90 bg-slate-950/65 p-2`.
   - Keep `VoiceChatBarProps` 100% backward-compatible; add optional `hideTabShareButton?: boolean` (default `false`). Keep `<div ref={audioContainerRef} />`, `<audio ref={remoteTabAudioRef} data-testid="tab-audio-player" />`, `voice-error-banner`, `mobile-tab-audio-note`, `tab-audio-status`, and `tab-audio-hint` inside `VoiceChatBar` so all audio lifecycle and status banners continue working identically.
2. **Row 1 — Call CTA + Mic DSP Unified (`data-testid="voice-primary-row"`)**:
   - **When `!inVoice` (Idle)**:
     - Remove the standalone top row that previously rendered `voice-dsp-toggle-btn` above `voice-join-btn`.
     - Render **`voice-join-btn` (`flex-1`)** and **`voice-dsp-toggle-btn` (`shrink-0`, when `onToggleVoiceDsp` is defined)** side-by-side on **1 single horizontal row** (`flex flex-nowrap items-center gap-1.5`):
       - `voice-join-btn`: `inline-flex min-h-[38px] sm:min-h-[34px] min-w-0 flex-1 cursor-pointer touch-manipulation items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-gradient-to-r from-emerald-500 to-teal-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm shadow-emerald-500/20 transition hover:from-emerald-400 hover:to-teal-500 disabled:opacity-60`.
       - `voice-dsp-toggle-btn`: `inline-flex min-h-[38px] sm:min-h-[34px] max-w-[46%] shrink-0 cursor-pointer items-center gap-1 overflow-hidden whitespace-nowrap rounded-lg border border-slate-700/90 bg-slate-900/90 px-2.5 py-1 text-[11px] font-medium text-slate-300 transition hover:border-slate-600 aria-pressed:border-teal-500/60 aria-pressed:bg-teal-500/15 aria-pressed:text-teal-200`, `title={t('Khử ồn & Cân bằng giọng')}`, containing `<span aria-hidden="true">✨</span><span className="truncate">{t('Khử ồn & Cân bằng giọng')}</span>`.
   - **When `inVoice` (Active Call)**:
     - **Status & Call Exit Row**: `flex flex-nowrap items-center justify-between gap-1.5` with live pulsing dot + `Voice trực tiếp · ...` status text on left and compact `voice-reconnect-btn` (`min-h-[30px] px-2 py-1 text-[11px]`) + `voice-leave-btn` (`min-h-[30px] px-2.5 py-1 text-[11px]`) on right. Keep `voice-degraded-banner` right beneath when `isDegraded`.
     - **Unified Audio Controls Row**: `grid gap-1.5 ${onToggleVoiceDsp ? 'grid-cols-3' : 'grid-cols-2'}` placing **`voice-mute-btn`**, **`voice-deafen-btn`**, and **`voice-dsp-toggle-btn`** (all `min-h-[36px] sm:min-h-[32px] rounded-lg px-2 py-1 text-[11px] font-semibold` with `min-w-0 truncate` labels) on **1 balanced horizontal row**!
     - **Single DSP Telemetry Readout (`onToggleVoiceDsp && inVoice`)**: render **one** compact status strip `<div className="flex items-center justify-between px-0.5 text-[11px] leading-tight text-slate-400"><span data-testid="voice-dsp-status" className="truncate tabular-nums text-slate-300">...</span></div>` (exact existing text logic: `!voiceDspEnabled ? t('Đã tắt khử ồn') : voiceDspMode !== 'wasm-worklet' ? t('Mic gốc') : <>Rust WASM...</>`).
3. **Row 2 — Single-Row Voice Audio Mixer (`data-testid="voice-mixer-row"`)**:
   - Place `voice-volume-slider` and `auto-duck-toggle` on **1 single compact horizontal row** on `sm:`+ (`flex flex-wrap items-center justify-between gap-x-2.5 gap-y-1 border-t border-slate-800/80 pt-1.5 sm:flex-nowrap`):
     - Left (`flex min-w-[145px] flex-1 items-center gap-1.5 text-[11px] text-slate-300`): `<Volume2 className="h-3.5 w-3.5 shrink-0 text-indigo-400" />`, `<span className="shrink-0 text-slate-400">{t('Âm lượng Voice')}</span>`, `<input data-testid="voice-volume-slider" ... className="nnc-touch-range h-1.5 min-w-[64px] flex-1 cursor-pointer touch-manipulation accent-indigo-500" />`, `<span className="w-8 shrink-0 text-right font-mono text-[11px] text-slate-300">{volumePercent}%</span>`.
     - Right: compact `auto-duck-toggle` (`inline-flex min-h-[30px] shrink-0 cursor-pointer touch-manipulation items-center gap-1.5 py-0.5 text-[11px] text-slate-300 transition hover:text-white`) + optional `share-tab-audio-btn` ONLY when `!hideTabShareButton && showDesktopTabShareButton`.

### 3. Zone 3 — Unified Studio Broadcast, Workspace & Meeting Notes Card (`CommsPanel.tsx`, `VideoStageDock.tsx`, `MeetingNotesStrip.tsx`, `studio.css`)
In `CommsPanel.tsx`, pass `hideTabShareButton` to `<VoiceChatBar>` (do not pass `meetingNotesSlot` into `<VoiceChatBar>`) and group all broadcast, collaboration, and meeting-note tools cleanly inside `<div data-testid="comms-tools" className="comms-tools flex shrink-0 flex-col gap-1.5 rounded-xl border border-slate-800/80 bg-slate-950/55 p-2">`:

1. **Row A — Live Media & Broadcast Strip (`data-testid="comms-media-row"`)**:
   - Container: `flex flex-wrap items-center gap-1.5 sm:flex-nowrap` containing `{!boardOpen && <VideoControls video={video} />}` and (when `canCaptureTabAudio || tabShare.isSharingLocalTab`) the desktop **`share-tab-audio-btn`** (`Chia sẻ âm thanh Tab` / `Dừng chia sẻ Tab`, `data-sharing={tabShare.isSharingLocalTab ? 'true' : 'false'}`).
   - In `VideoStageDock.tsx` (`VideoControls`) & `studio.css`:
     - Update `flip-camera-btn` when `!board`: render `🔄` + `<span className="sr-only">{t('Đổi cam')}</span>` with `title={t('Đổi cam')}` and `aria-label={t('Đổi cam')}`, and mark `flip-camera-btn` (and `screen-share-mode-toggle`) as `flex-none` compact pills so `🔄` sits neatly right beside `📷 Camera` (`32px × 32px` icon button) instead of stretching to 1/3 panel width!
     - Style primary broadcast buttons (`toggle-camera-btn`, `toggle-screen-share-btn`, `share-tab-audio-btn`) uniformly inside `.comms-tools` (`min-height: 36px` on `<640px`, `min-height: 32px` on `>=640px`, `border-radius: 8px`, `padding: 4px 10px`, `font-size: 11.5px`, `flex: 1 1 0`, `min-width: 0`, `overflow: hidden`, `text-overflow: ellipsis`).
2. **Row B — Collaboration Workspace Strip (`data-testid="comms-workspace-row"`)**:
   - `grid grid-cols-2 gap-1.5` containing `<WhiteboardRoom ... />` (`🎨 Bảng trắng`) and `<VaultButton ... />` (`📁 Kho file`), both matching the sleek `32px` desktop (`36px` mobile) `rounded-lg` studio pill style.
3. **Row C — Meeting Notes & Live Transcript Strip (`MeetingNotesStrip.tsx`)**:
   - Render `<MeetingNotesStrip ... />` inside `comms-tools` right below `comms-workspace-row` with a subtle divider (`border-t border-slate-800/75 pt-1.5`).
   - In `MeetingNotesStrip.tsx`:
     - Unify all 3 buttons (`meeting-record-toggle-btn`, `meeting-open-modal-btn`, `meeting-livestream-record-btn`) onto **1 clean horizontal row** on `sm:`+ (`flex min-w-0 flex-wrap items-center gap-1.5 sm:flex-nowrap`) with **consistent height & surface** (`min-h-[36px] sm:min-h-[32px] rounded-lg border border-slate-700/80 bg-slate-900/90 px-2.5 py-1 text-[11px] font-semibold text-slate-100 hover:border-indigo-500/50 hover:bg-slate-800`, and `border-rose-400/60 bg-rose-600 text-white` when `isRecording === true`), replacing the jarring bright `bg-indigo-950` mismatch while keeping `meeting-counts-badge`, `captureFeedback`, and `meeting-recording-banner` 100% intact.

### 4. Unit & Playwright E2E Verification
1. **`tests/client/comms/commsLayoutAndHeaderCompact.test.tsx`**:
   - Add tests verifying:
     - When `!inVoice`: `voice-join-btn` and `voice-dsp-toggle-btn` render inside `voice-primary-row` (`flex-nowrap`), `voice-volume-slider` and `auto-duck-toggle` render inside `voice-mixer-row` (`sm:flex-nowrap`), and `comms-tools` organizes `comms-media-row` (`toggle-camera-btn`, `toggle-screen-share-btn`, `share-tab-audio-btn`), `comms-workspace-row` (`Bảng trắng`, `Kho file`), and `MeetingNotesStrip` (`meeting-record-toggle-btn`, `meeting-open-modal-btn`, `meeting-livestream-record-btn`).
     - When `inVoice`: `voice-mute-btn`, `voice-deafen-btn`, and `voice-dsp-toggle-btn` sit in a unified 3-column grid with `voice-dsp-status` visible.
2. **`e2e/m13-layout-and-audio-resilience.spec.ts`**:
   - Add/extend a real-browser Playwright geometry check across Desktop (`1536×864`, `1280×800`) and Mobile (`375×812`) verifying:
     - Idle `!inVoice`: `voice-join-btn` and `voice-dsp-toggle-btn` sit strictly on **1 single horizontal row** (`|ΔcenterY| <= 4px`, zero overlap); on desktop (`>= 640px`), `voice-volume-slider` and `auto-duck-toggle` sit on **1 single horizontal row** (`|ΔcenterY| <= 6px`); when Camera is toggled ON, `flip-camera-btn` stays compact (`box.width <= 46px`) beside `toggle-camera-btn` on the same row as `toggle-screen-share-btn` and `share-tab-audio-btn`; all 3 meeting buttons (`meeting-record-toggle-btn`, `meeting-open-modal-btn`, `meeting-livestream-record-btn`) sit on **1 single horizontal row** on desktop (`|ΔcenterY| <= 4px`); total height from `comms-panel` top to `chat-message-list` top on `1536×864` idle desktop is compact (`<= 340px`, leaving generous height for `<ChatBox>` without scrolling!); and zero horizontal overflow (`commsPanel.scrollWidth <= commsPanel.clientWidth`).
   - Capture and attach crisp desktop (`1536×864` / `1280×800`, both idle with active camera + meeting counts matching `paste-20261223-123537.png` AND active 3-way Voice) + mobile (`375×812`) screenshots via `agrid ticket evidence`.

---

## Acceptance Criteria (All Must Pass & Be Verified)
1. **AC1 — Cohesive 3-Zone `CommsPanel` & `VoiceChatBar` Layout + Unit Tests**:
   - `voice-join-btn` + `voice-dsp-toggle-btn` share 1 horizontal row when idle (and 3-column `Mic` / `Nghe Voice` / `Khử ồn` grid when in Voice); `voice-volume-slider` + `auto-duck-toggle` share 1 compact mixer row; `comms-tools` cleanly groups Media Broadcast (`Camera` + compact `🔄` icon `flip-camera-btn`, `Chia sẻ màn hình`, `Chia sẻ âm thanh Tab`), Workspace (`Bảng trắng`, `Kho file`), and uniform 1-row `MeetingNotesStrip` (`Ghi biên bản`, `Biên bản`, `Ghi chú Tab / Live`), preserving 100% of existing `data-testid`s and text contracts.
   - Verify with: `npx vitest run tests/client/comms/ tests/client/meeting-notes/ tests/client/whiteboard/` (exit 0).
2. **AC2 — Real-Browser Playwright E2E Geometry & Multi-Feature Regression Gate + Screenshots**:
   - `e2e/m13-layout-and-audio-resilience.spec.ts` asserts 1-row alignment (`voice-primary-row`, `voice-mixer-row`, `comms-media-row` with compact `flip-camera-btn` `<= 46px`, 1-row `MeetingNotesStrip`, idle top-cluster height `<= 340px` at `1536×864`, zero overflow) and passes alongside `e2e/webrtc-video-and-screen-share.spec.ts`, `e2e/rust-wasm-voice-dsp.spec.ts`, `e2e/offline-livestream-notes.spec.ts`, and `e2e/voice-meeting-notes.spec.ts` with 0 console/page errors; attach desktop & mobile screenshots via `agrid ticket evidence`.
   - Verify with: `npm run build && npx playwright test e2e/m13-layout-and-audio-resilience.spec.ts e2e/webrtc-video-and-screen-share.spec.ts e2e/rust-wasm-voice-dsp.spec.ts e2e/offline-livestream-notes.spec.ts` (exit 0).
3. **AC3 — Full Typecheck, Full Vitest Suite & Clean Worktree**:
   - `npm run typecheck && npm test` exits `0` across all 55 Vitest files, and `dist/` + `test-results/` are cleaned before `agrid ticket submit`.
   - Verify with: `npm run typecheck && npm test` (exit 0).
