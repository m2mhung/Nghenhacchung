# T-27: Shared Meeting Notes Engine, Rule-Based VI/EN Minutes & Task Extractor, and Dual-Transport Room Sync (`Socket.IO` + `Vercel P2P`)

## Goal
Build the zero-cost, 100% on-device/in-app foundation for **Voice-Chat Meeting Notes & Task Assignment Minutes ("Biên bản họp phân giao nhiệm vụ")**:
1. Shared TypeScript data contracts in `src/shared/types.ts`.
2. Pure deterministic Vietnamese + English transcript-to-minutes & task-assignment heuristic engine + Markdown/Text exporter + room-state reducer helpers in `src/shared/meetingMinutesEngine.ts` (**zero paid APIs, zero external network requests**).
3. Authoritative real-time room synchronization across **both** Node.js `Socket.IO` (`src/server/roomStore.ts`, `src/server/index.ts`) **and** Vercel Serverless WebRTC `P2P` (`src/client/transport/p2pSocketAdapter.ts`), plus `RoomContext` state & helper methods (`src/client/context/RoomContext.tsx`).

## Non-Goals (Handled in T-28)
- Browser `SpeechRecognition` / `webkitSpeechRecognition` capture hook and React UI components (`VoiceChatBar`, `CommsPanel`, `MeetingMinutesModal`, `App.tsx`, `public/sw.js`) belong to **T-28**. Do NOT modify UI components in T-27.

## Constraints
- **Zero Paid APIs**: Do NOT call OpenAI, Gemini, Whisper, Anthropic, or any external HTTP service. Everything in `meetingMinutesEngine.ts` must be 100% deterministic, rule-based TypeScript.
- **Backwards Compatibility**: `meetingNotes?: RoomMeetingNotesState` on `RoomSnapshot` and the new helper methods on `RoomContextValue` MUST be optional (`?`) so all existing unit tests and standalone `<RoomContext.Provider>` test harnesses compile and pass without changes.
- **Clean Worktree Before Submit**: Per `.agentgrid/LESSONS.md` §1, remove temporary `dist/` and `test-results/` before running `agrid ticket submit T-27`. Never run `git push` or `vercel --prod`.

---

## Detailed Technical Specification

### 1. Shared Data Contracts (`src/shared/types.ts`)
Add and export the following types and event signatures:

```ts
export type MeetingSpeechLang = 'vi-VN' | 'en-US';
export type MeetingTranscriptSource = 'speech' | 'manual';
export type MeetingTaskStatus = 'todo' | 'in-progress' | 'done';

export interface MeetingTranscriptEntry {
  id: string;
  speakerId: string;
  speakerName: string;
  text: string;
  createdAt: number;
  source: MeetingTranscriptSource;
}

export interface MeetingTaskItem {
  id: string;
  title: string;
  assignee: string;
  dueDate: string;
  status: MeetingTaskStatus;
  sourceEntryId?: string;
}

export interface MeetingMinutesDocument {
  title: string;
  summary: string;
  discussionPoints: string[];
  decisions: string[];
  tasks: MeetingTaskItem[];
  generatedAt: number | null;
  updatedAt: number | null;
  updatedBy?: string;
}

export interface RoomMeetingNotesState {
  isRecording: boolean;
  lang: MeetingSpeechLang;
  startedAt: number | null;
  startedBy: string | null;
  stoppedAt: number | null;
  stoppedBy: string | null;
  entries: MeetingTranscriptEntry[];
  minutes: MeetingMinutesDocument;
}
```

- Add `meetingNotes?: RoomMeetingNotesState;` to `RoomSnapshot`.
- Add payload & ack interfaces:
  - `MeetingStartPayload { lang?: MeetingSpeechLang }`
  - `MeetingStopPayload { autoGenerate?: boolean }`
  - `MeetingEntryAddPayload { text: string; source?: MeetingTranscriptSource; speakerName?: string; createdAt?: number }`
  - `MeetingMinutesUpdatePayload { title?: string; summary?: string; discussionPoints?: string[]; decisions?: string[]; tasks?: MeetingTaskItem[] }`
  - `MeetingActionAck { ok: boolean; meetingNotes?: RoomMeetingNotesState; entry?: MeetingTranscriptEntry; deduplicated?: boolean; error?: string }`
- Add to `ClientToServerEvents`:
  - `'meeting:start': (payload: MeetingStartPayload, ack?: (res: MeetingActionAck) => void) => void;`
  - `'meeting:stop': (payload: MeetingStopPayload, ack?: (res: MeetingActionAck) => void) => void;`
  - `'meeting:entry-add': (payload: MeetingEntryAddPayload, ack?: (res: MeetingActionAck) => void) => void;`
  - `'meeting:generate': (payload: Record<string, never>, ack?: (res: MeetingActionAck) => void) => void;`
  - `'meeting:minutes-update': (payload: MeetingMinutesUpdatePayload, ack?: (res: MeetingActionAck) => void) => void;`
  - `'meeting:clear': (payload: Record<string, never>, ack?: (res: MeetingActionAck) => void) => void;`
- Add to `ServerToClientEvents`:
  - `'meeting:updated': (meetingNotes: RoomMeetingNotesState) => void;`

---

### 2. Pure Engine & State Reducers (`src/shared/meetingMinutesEngine.ts`)
Create `src/shared/meetingMinutesEngine.ts` (pure TypeScript, safe in both Node and Browser, using Web/Node-compatible UUID/ID generation without `node:crypto`-only imports so Vite bundles it cleanly for client P2P!).

1. **Defaults & Cloning**:
   - `MAX_MEETING_ENTRIES = 500`, `MAX_MEETING_ENTRY_CHARS = 600`, `MAX_MEETING_TASKS = 100`, `SPEECH_DEDUPE_WINDOW_MS = 2500`.
   - `createDefaultMeetingMinutes(roomName?: string): MeetingMinutesDocument`
   - `createDefaultRoomMeetingNotes(roomName?: string): RoomMeetingNotesState`
   - `cloneRoomMeetingNotes(state?: RoomMeetingNotesState | null, roomName?: string): RoomMeetingNotesState`

2. **Authoritative State Reducers** (used identically by `RoomStore` and `P2PRoomCoordinator`):
   - `applyMeetingStart(current, caller: { userId: string; nickname: string }, payload?: MeetingStartPayload, nowMs?: number)`:
     - Sets `isRecording = true`, `lang = payload?.lang === 'en-US' ? 'en-US' : (payload?.lang === 'vi-VN' ? 'vi-VN' : current.lang || 'vi-VN')`, `startedAt = current.isRecording && current.startedAt ? current.startedAt : nowMs`, `startedBy = caller.nickname`, `stoppedAt = null`, `stoppedBy = null`.
   - `applyMeetingEntryAdd(current, caller: { userId: string; nickname: string }, payload: unknown, nowMs?: number)`:
     - Validates `text` (trimmed, collapsed internal newlines/spaces cleanly, max `600` chars; returns `{ ok: false, error: 'Nội dung ghi chú trống.' }` if empty).
     - `source`: `'manual'` if `payload.source === 'manual'`, otherwise `'speech'`.
     - **Privacy enforcement**: If `source === 'speech'` and `!current.isRecording`, return `{ ok: false, error: 'Phiên ghi biên bản chưa bắt đầu.' }`. (`'manual'` entries are permitted whether recording is active or stopped so users can append missed notes while reviewing).
     - **Duplicate Web Speech guard**: If `source === 'speech'`, check the most recent entry from the same `speakerId`: if normalized lowercase text matches identically and `Math.abs(timestamp - prev.createdAt) <= 2500`, return `{ ok: true, deduplicated: true, entry: prev, meetingNotes: cloneRoomMeetingNotes(current) }`.
     - Appends `entry` (`speakerId: caller.userId`, `speakerName: sanitized speakerName || caller.nickname`, `createdAt: safe timestamp`, `source`), capping `entries` at last `500`.
   - `applyMeetingStop(current, caller: { userId: string; nickname: string }, participants: Array<{ nickname: string }>, payload?: MeetingStopPayload, nowMs?: number)`:
     - Sets `isRecording = false`, `stoppedAt = nowMs`, `stoppedBy = caller.nickname`.
     - If `payload?.autoGenerate !== false` and `current.entries.length > 0`, runs `generateMeetingMinutesFromTranscript(current.entries, participants, { lang: current.lang, roomTitle: current.minutes.title, existingTasks: current.minutes.tasks, nowMs, updatedBy: caller.nickname })` and updates `minutes`.
   - `applyMeetingGenerate(current, caller: { nickname: string }, participants: Array<{ nickname: string }>, nowMs?: number)`:
     - If `current.entries.length === 0`, returns `{ ok: false, error: 'Chưa có nội dung trao đổi nào để lập biên bản.' }`.
     - Generates structured `minutes` from `current.entries` and `participants`, preserving existing `'done'` / `'in-progress'` status for tasks with matching normalized title + assignee.
   - `applyMeetingMinutesUpdate(current, caller: { nickname: string }, patch: unknown, nowMs?: number)`:
     - Sanitizes and applies partial updates to `title` (max 140 chars), `summary` (max 3000 chars), `discussionPoints` (max 40 items, trimmed non-empty strings max 400 chars), `decisions` (max 30 items, max 400 chars), and `tasks` (max 100 items, validating `id`, `title` max 240 chars, `assignee` max 64 chars defaulting to `'Chưa phân công'`, `dueDate` max 64 chars, `status` in `'todo' | 'in-progress' | 'done'`). Sets `updatedAt = nowMs`, `updatedBy = caller.nickname`.
   - `applyMeetingClear(current, caller: { nickname: string }, roomName?: string)`:
     - Resets `isRecording = false`, `entries = []`, `startedAt = null`, `startedBy = null`, `stoppedAt = null`, `stoppedBy = null`, and `minutes = createDefaultMeetingMinutes(roomName)`.

3. **Heuristic Vietnamese & English Minutes + Task Extractor (`generateMeetingMinutesFromTranscript`)**:
   - Helper `stripVietnameseDiacritics(input: string): string` (normalizes `Đ/đ -> d` and NFD accents so `"Hùng"` matches `"hung"`, `"Lan"` matches `"lan"`).
   - Splits transcript entries into clean clauses/sentences on `[.!?;\n]+` while keeping `speakerName` and `entry.id`.
   - Filters trivial filler clauses (`alo`, `ừ`, `à`, `ờ`, `ok`, `okay`, `dạ`, `vâng`, `nghe rõ không`, `test mic`, or `< 3` word chars).
   - **Participant & Assignee Resolution**:
     - Builds known candidate names from `participants.map(p => p.nickname)` + unique `entries.map(e => e.speakerName)`.
     - Detects tasks & assignees across Vietnamese & English patterns:
       1. Explicit delegation: `(?:giao cho|giao|phân công cho|phân công|nhờ)\s+([A-ZÀ-Ỹa-zà-ỹ0-9_-]{2,25})\s+(.+)` or `@([A-ZÀ-Ỹa-zà-ỹ0-9_-]{2,25})\s+(.+)` -> resolves captured name against known participants (case & accent insensitive) or title-cases the spoken name, and extracts the action title!
       2. Named subject responsibility: `<KnownParticipantName>\s+(?:sẽ|phụ trách|đảm nhận|chịu trách nhiệm|làm|xử lý|chuẩn bị|kiểm tra|gửi|hoàn thành|thiết kế|viết|sửa|tạo|review|deploy|test|kiểm thử)\s+(.+)` -> assigns to `<KnownParticipantName>`!
       3. First-person commitment: `\b(?:mình|tôi|em|tớ|anh|chị|i|i'll|i will)\s+(?:sẽ|nhận|phụ trách|đảm nhận|làm|xử lý|chuẩn bị|kiểm tra|gửi|hoàn thành|thiết kế|viết|sửa|review|take care of|handle|finish|prepare)\s+(.+)` -> assigns to `entry.speakerName`!
       4. Explicit prefix / general obligation: `^(?:nhiệm vụ|công việc|việc cần làm|cần làm|todo|task|action)\s*[:\-]\s*(.+)` or `\b(?:cần phải|phải hoàn thành|nhớ hoàn thành)\s+(.+)` -> assigns to matched participant name inside the clause if present, else `'Chưa phân công'` (`'Unassigned'` when `lang === 'en-US'`).
   - **Due Date Extraction (`extractDueDateMention`)**:
     - Extracts Vietnamese & English deadline phrases from the task sentence (and strips trailing boilerplate if needed while keeping the task title natural and readable):
       - Phrases like `trước\s+(?:ngày\s+)?([^\.,;]{2,28})`, `(?:hạn|deadline|chậm nhất)\s*(?:là|:)?\s*([^\.,;]{2,28})`, `(?:vào|trong)\s+(hôm nay|ngày mai|sáng mai|chiều mai|tối mai|chiều nay|tối nay|thứ\s*(?:hai|ba|tư|năm|sáu|bảy|[2-7])|chủ nhật|cuối tuần(?:\s+này)?|tuần\s+(?:này|sau|tới))`, standalone `(hôm nay|ngày mai|chiều nay|tối nay|chiều mai|sáng mai|thứ\s*(?:hai|ba|tư|năm|sáu|bảy|[2-7])|chủ nhật|cuối tuần|tuần sau)`, explicit dates `\b\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?\b` or `\b\d{4}-\d{2}-\d{2}\b`, or English `\b(?:by|before|due)\s+(today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|next week|end of week|\d{1,2}[/-]\d{1,2})\b`.
   - **Decisions (`decisions`)**:
     - Extracts substantive clauses containing decision cues (`chốt`, `thống nhất`, `quyết định`, `đồng ý`, `phê duyệt`, `chọn phương án`, `agreed`, `decided`, `approved`, `finalized`).
   - **Discussion Points (`discussionPoints`)**:
     - Collects substantive non-filler points formatted as `${speakerName}: ${clause}` (deduplicated, up to 12 items).
   - **Summary (`summary`)**:
     - Produces a clean 2–3 sentence summary in Vietnamese (or English if `lang === 'en-US'`) stating speakers involved, number of discussion turns, number of agreed decisions, and number of assigned tasks.

4. **Markdown & Plain-Text Exporters**:
   - `formatMeetingMinutesMarkdown(state: RoomMeetingNotesState, options?: { roomId?: string; roomName?: string; includeTranscript?: boolean }): string`
     - Renders `# <minutes.title || 'Biên bản họp & Phân giao nhiệm vụ'>`, room/date/speakers metadata, `## 1. Tóm tắt cuộc họp`, `## 2. Nội dung trao đổi chính`, `## 3. Quyết định & Thống nhất`, `## 4. Bảng phân giao nhiệm vụ` (Markdown table `| STT | Nhiệm vụ | Người phụ trách | Hạn hoàn thành | Trạng thái |`), and when `includeTranscript !== false` and `entries.length > 0`, `## 5. Nhật ký trao đổi Voice Chat` (`- [HH:MM:SS] **<speakerName>**: <text>`).
   - `formatMeetingMinutesText(state: RoomMeetingNotesState, options?: { roomId?: string; roomName?: string }): string`

---

### 3. Dual-Transport Room Sync & `RoomContext`
1. **`src/server/roomStore.ts` & `src/server/index.ts`**:
   - Store `meetingNotes: RoomMeetingNotesState` in `InternalRoom` (initialized via `createDefaultRoomMeetingNotes(name)`), include a deep clone in `toSnapshot(room)`.
   - Add methods on `RoomStore`: `startMeeting`, `stopMeeting`, `addMeetingEntry`, `generateMeetingMinutes`, `updateMeetingMinutes`, `clearMeetingNotes`.
   - When `startMeeting` transitions `isRecording` from `false` to `true`, also append & broadcast a `system` chat message: `"🔴 <nickname> đã bắt đầu ghi biên bản cuộc họp."`.
   - When `stopMeeting` transitions `isRecording` from `true` to `false`, also append & broadcast a `system` chat message: `"📋 <nickname> đã dừng ghi và lập biên bản cuộc họp."`.
   - Wire all 6 socket events in `src/server/index.ts` (`meeting:start`, `meeting:stop`, `meeting:entry-add`, `meeting:generate`, `meeting:minutes-update`, `meeting:clear`), emitting `io.to(roomId).emit('meeting:updated', res.meetingNotes)` (and `io.to(roomId).emit('chat:message', res.systemMessage)` when present) and returning `ack?.(res)`.
2. **`src/client/transport/p2pSocketAdapter.ts`**:
   - Add `meetingNotes: RoomMeetingNotesState` to `CoordinatorState` in `P2PRoomCoordinator` (preserving `seedSnapshot?.meetingNotes` during host failover / promotion!).
   - Include `meetingNotes: cloneRoomMeetingNotes(this.state.meetingNotes, this.state.name)` in `getSnapshot()` and `cloneRoomSnapshot()`.
   - Implement the exact same 6 `meeting:*` actions on `P2PRoomCoordinator` and inside `executeCoordinatorAction` (`broadcastFromHost('meeting:updated', ...)` + `broadcastFromHost('chat:message', systemMessage)` on start/stop transitions!).
3. **`src/client/context/RoomContext.tsx`**:
   - Subscribe to `sock.on('meeting:updated', handleMeetingUpdated)` -> updates `room` state `{ ...prev, meetingNotes }`.
   - Expose optional convenience methods on `RoomContextValue`:
     - `startMeetingRecording?: (lang?: MeetingSpeechLang) => Promise<MeetingActionAck>;`
     - `stopMeetingRecording?: (autoGenerate?: boolean) => Promise<MeetingActionAck>;`
     - `addMeetingTranscriptEntry?: (payload: MeetingEntryAddPayload) => Promise<MeetingActionAck>;`
     - `generateMeetingMinutes?: () => Promise<MeetingActionAck>;`
     - `updateMeetingMinutes?: (patch: MeetingMinutesUpdatePayload) => Promise<MeetingActionAck>;`
     - `clearMeetingNotes?: () => Promise<MeetingActionAck>;`

---

## Files Allowed vs Forbidden
- **Allowed**:
  - `src/shared/types.ts`
  - `src/shared/meetingMinutesEngine.ts` (new)
  - `src/server/roomStore.ts`
  - `src/server/index.ts`
  - `src/client/transport/p2pSocketAdapter.ts`
  - `src/client/context/RoomContext.tsx`
  - `tests/shared/meetingMinutesEngine.test.ts` (new)
  - `tests/server/meetingNotesSync.test.ts` (new)
- **Forbidden**:
  - Do NOT touch `src/client/features/*`, `src/client/App.tsx`, `public/sw.js`, or `e2e/*` (reserved for T-28).
  - Do NOT add any paid SDK or external API dependency.

## Acceptance Criteria & Verification Commands
1. **Heuristic VI/EN Minutes & Task Assignment Engine (`meetingMinutesEngine.ts`)**:
   - Extracts clean summary, discussion points, decisions (`chốt`, `thống nhất`, `quyết định`, `agreed`), and task rows (explicit `giao cho <Tên>`, `<Tên> phụ trách/sẽ ...`, accent-insensitive participant matching, first-person `mình sẽ ...` assigned to speaker, unassigned fallback `'Chưa phân công'`, and Vietnamese/English due dates like `thứ 6`, `ngày mai`, `15/12`), enforces privacy (`'speech'` rejected when `!isRecording`), deduplicates consecutive duplicate speech finals within `2.5s`, and formats valid Markdown & plain text with a Markdown task table.
   - Verify: `npx vitest run tests/shared/meetingMinutesEngine.test.ts` exits `0`.
2. **Dual-Transport Room Synchronization (`Socket.IO` + `Vercel P2P` + Host Failover)**:
   - `meeting:start`, `meeting:entry-add`, `meeting:stop` (auto-generating minutes + system chat notices), `meeting:generate`, `meeting:minutes-update` (editing & reassigning tasks), and `meeting:clear` sync in real time across multiple participants on **both** `createAppServer` (Socket.IO) and `P2PRoomCoordinator` / `createP2PSocketAdapter` (including late-joiner `RoomSnapshot` and P2P host failover preservation).
   - Verify: `npx vitest run tests/server/meetingNotesSync.test.ts tests/client/transport/p2pSocketAdapter.test.ts` exits `0`.
3. **Full Typecheck & Existing Test Suite Regression Gate**:
   - `npm run typecheck && npm test` exits `0` with zero regressions across all existing test files, and temporary `dist/` / `test-results/` directories are absent before `agrid ticket submit T-27`.
