# T-37: Shared Collaborative Whiteboard Engine, Data Contracts & Dual-Transport Room Sync (`Socket.IO` + `Vercel P2P`)

## Goal
Build the zero-cost, 100% deterministic data contracts, state reducer engine, and authoritative dual-transport synchronization (`Socket.IO` + `Vercel Serverless WebRTC P2P`) for **Collaborative Meeting Whiteboard ("Bảng trắng tương tác & Họp nhóm")**:
1. Shared TypeScript contracts in `src/shared/types.ts` supporting multi-page canvases, freehand/stylus pressure-aware strokes, geometric shapes/arrows, text labels, interactive Idea/Question/Opinion sticky cards (`💡 Ý tưởng`, `❓ Thắc mắc`, `💬 Ý kiến` with upvoting & Q&A resolution), presenter/lock configuration, and live ephemeral collaborator/laser cursors.
2. Pure deterministic whiteboard state engine & reducers in `src/shared/whiteboardEngine.ts` (zero paid APIs, safe in both Node.js and Browser/Vite without `node:crypto`-only imports).
3. Real-time room synchronization across **both** Node.js `Socket.IO` (`src/server/roomStore.ts`, `src/server/index.ts`) **and** Vercel Serverless WebRTC `P2P` (`src/client/transport/p2pSocketAdapter.ts`), plus `RoomContext` state & helper methods (`src/client/context/RoomContext.tsx`).

## Non-Goals (Handled in T-38 & T-39)
- Canvas/PointerEvent React UI components (`src/client/features/whiteboard/*`), `App.tsx` / `CommsPanel.tsx` launch buttons, `src/client/i18n/en.ts`, `public/sw.js`, and Playwright E2E belong to **T-38** and **T-39**. Do NOT modify UI components or `public/sw.js` in T-37.

## Constraints
- **Zero Paid APIs**: Do NOT add any paid service, external whiteboard SaaS, or heavy external library. Pure TypeScript only.
- **Backwards Compatibility**: `whiteboard?: RoomWhiteboardState` on `RoomSnapshot` and all new whiteboard helper methods on `RoomContextValue` MUST be optional (`?`) so all existing unit tests and standalone `<RoomContext.Provider>` test harnesses compile and pass without changes.
- **UTF-8 Vietnamese Diacritics**: Per `.agentgrid/LESSONS.md` §6, preserve exact UTF-8 Vietnamese diacritics in all user-facing error strings and formatting helpers (never write broken `?` placeholders via non-UTF-8 PowerShell pipes).
- **Clean Worktree Before Submit**: Per `.agentgrid/LESSONS.md` §1, remove any temporary `dist/` and `test-results/` before running `agrid ticket submit T-37`. Never run `git push` or `vercel --prod`.

---

## Detailed Technical Specification

### 1. Shared Data Contracts (`src/shared/types.ts`)
Add and export the following types and event signatures:

```ts
export type WhiteboardTool =
  | 'pen'
  | 'highlighter'
  | 'line'
  | 'arrow'
  | 'rect'
  | 'ellipse'
  | 'text'
  | 'sticky'
  | 'eraser'
  | 'pan'
  | 'laser';

export type WhiteboardBackground = 'dark-grid' | 'light-grid' | 'plain-dark' | 'plain-light';
export type WhiteboardStickyCategory = 'idea' | 'question' | 'opinion';

export interface WhiteboardPoint {
  x: number;
  y: number;
  /** Optional stylus/pen pressure in [0.05, 1.0]. */
  p?: number;
}

export interface WhiteboardElementBase {
  id: string;
  authorId: string;
  authorName: string;
  createdAt: number;
  updatedAt: number;
}

export interface WhiteboardStrokeElement extends WhiteboardElementBase {
  kind: 'stroke';
  mode: 'pen' | 'highlighter';
  points: WhiteboardPoint[];
  color: string;
  width: number;
  opacity: number;
}

export interface WhiteboardShapeElement extends WhiteboardElementBase {
  kind: 'shape';
  shape: 'line' | 'arrow' | 'rect' | 'ellipse';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: string;
  width: number;
  fill?: string | null;
}

export interface WhiteboardTextElement extends WhiteboardElementBase {
  kind: 'text';
  x: number;
  y: number;
  text: string;
  color: string;
  fontSize: number;
}

export interface WhiteboardStickyElement extends WhiteboardElementBase {
  kind: 'sticky';
  category: WhiteboardStickyCategory;
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
  color?: string;
  /** List of participant userIds who upvoted (+1) this card. */
  votes: string[];
  /** Whether a question/topic has been answered/resolved. */
  resolved: boolean;
  /** Optional concise answer / resolution note. */
  answer?: string;
  answeredBy?: string;
}

export type WhiteboardElement =
  | WhiteboardStrokeElement
  | WhiteboardShapeElement
  | WhiteboardTextElement
  | WhiteboardStickyElement;

export interface WhiteboardPage {
  id: string;
  title: string;
  elements: WhiteboardElement[];
  createdAt: number;
}

export interface RoomWhiteboardState {
  activePageId: string;
  pages: WhiteboardPage[];
  background: WhiteboardBackground;
  /** When true, the whiteboard is actively shared/presented to the whole room so every member sees it automatically. Default false. */
  isShared: boolean;
  sharedBy?: string | null;
  sharedByUserId?: string | null;
  sharedAt?: number | null;
  /** When false (default), everyone in the room can draw & collaborate ("Cho phép mọi người cùng tham gia"). When true, only Host/DJ/active sharer can draw/edit (members can still view & upvote sticky cards). */
  locked: boolean;
  presenterName?: string | null;
  updatedAt: number;
  updatedBy?: string;
}
```

- Add `whiteboard?: RoomWhiteboardState;` to `RoomSnapshot`.
- Add payload & ack interfaces:
  - `WhiteboardElementUpsertPayload { pageId?: string; element: WhiteboardElement }`
  - `WhiteboardElementDeletePayload { pageId?: string; elementId: string }`
  - `WhiteboardStickyVotePayload { pageId?: string; elementId: string }`
  - `WhiteboardStickyResolvePayload { pageId?: string; elementId: string; resolved: boolean; answer?: string }`
  - `WhiteboardUndoPayload { pageId?: string }`
  - `WhiteboardPageAddPayload { title?: string }`
  - `WhiteboardPageSelectPayload { pageId: string }`
  - `WhiteboardPageDeletePayload { pageId: string }`
  - `WhiteboardClearPagePayload { pageId?: string }`
  - `WhiteboardSetConfigPayload { isShared?: boolean; locked?: boolean; background?: WhiteboardBackground; presenterName?: string | null }`
  - `WhiteboardCursorPayload { pageId: string; x: number; y: number; tool?: 'cursor' | 'laser' | 'pen'; isDrawing?: boolean; pointerType?: 'mouse' | 'pen' | 'touch'; color?: string }`
  - `WhiteboardCursorBroadcastPayload extends WhiteboardCursorPayload { socketId: string; userId: string; nickname: string; updatedAt: number }`
  - `WhiteboardActionAck { ok: boolean; whiteboard?: RoomWhiteboardState; element?: WhiteboardElement; removedElementId?: string; error?: string }`
- Add to `ClientToServerEvents`:
  - `'whiteboard:element-upsert': (payload: WhiteboardElementUpsertPayload, ack?: (res: WhiteboardActionAck) => void) => void;`
  - `'whiteboard:element-delete': (payload: WhiteboardElementDeletePayload, ack?: (res: WhiteboardActionAck) => void) => void;`
  - `'whiteboard:sticky-vote': (payload: WhiteboardStickyVotePayload, ack?: (res: WhiteboardActionAck) => void) => void;`
  - `'whiteboard:sticky-resolve': (payload: WhiteboardStickyResolvePayload, ack?: (res: WhiteboardActionAck) => void) => void;`
  - `'whiteboard:undo': (payload: WhiteboardUndoPayload, ack?: (res: WhiteboardActionAck) => void) => void;`
  - `'whiteboard:page-add': (payload: WhiteboardPageAddPayload, ack?: (res: WhiteboardActionAck) => void) => void;`
  - `'whiteboard:page-select': (payload: WhiteboardPageSelectPayload, ack?: (res: WhiteboardActionAck) => void) => void;`
  - `'whiteboard:page-delete': (payload: WhiteboardPageDeletePayload, ack?: (res: WhiteboardActionAck) => void) => void;`
  - `'whiteboard:clear-page': (payload: WhiteboardClearPagePayload, ack?: (res: WhiteboardActionAck) => void) => void;`
  - `'whiteboard:set-config': (payload: WhiteboardSetConfigPayload, ack?: (res: WhiteboardActionAck) => void) => void;`
  - `'whiteboard:cursor': (payload: WhiteboardCursorPayload, ack?: (res: { ok: boolean }) => void) => void;`
- Add to `ServerToClientEvents`:
  - `'whiteboard:updated': (whiteboard: RoomWhiteboardState) => void;`
  - `'whiteboard:cursor': (cursor: WhiteboardCursorBroadcastPayload) => void;`

---

### 2. Pure Whiteboard Engine & Reducers (`src/shared/whiteboardEngine.ts`)
Create `src/shared/whiteboardEngine.ts` (isomorphic TypeScript safe in both Node and Browser):

1. **Constants & Bounds**:
   - `WHITEBOARD_VIRTUAL_WIDTH = 3200`, `WHITEBOARD_VIRTUAL_HEIGHT = 2000`
   - `WHITEBOARD_COORD_MIN = -800`, `WHITEBOARD_COORD_MAX = 4000`
   - `MAX_WHITEBOARD_PAGES = 10`
   - `MAX_ELEMENTS_PER_PAGE = 500`
   - `MAX_POINTS_PER_STROKE = 600`
   - `MAX_STICKY_TEXT_CHARS = 500`, `MAX_STICKY_ANSWER_CHARS = 400`, `MAX_TEXT_ELEMENT_CHARS = 300`, `MAX_PAGE_TITLE_CHARS = 60`

2. **Defaults, Cloning & Point Simplification**:
   - `createDefaultWhiteboardPage(index?: number, nowMs?: number): WhiteboardPage` (default `id: 'page-1'`, `title: 'Trang 1'`).
   - `createDefaultRoomWhiteboard(nowMs?: number): RoomWhiteboardState` (1 initial page `'page-1'` titled `'Trang 1'`, `activePageId: 'page-1'`, `background: 'dark-grid'`, `isShared: false`, `sharedBy: null`, `sharedByUserId: null`, `sharedAt: null`, `locked: false`, `presenterName: null`).
   - `cloneRoomWhiteboard(state?: RoomWhiteboardState | null, nowMs?: number): RoomWhiteboardState` (deep clones pages, elements, points, and votes; normalizes missing/malformed state safely to defaults, including `isShared: Boolean(state?.isShared)`).
   - `simplifyStrokePoints(points: WhiteboardPoint[], minDist = 1.2, maxPoints = MAX_POINTS_PER_STROKE): WhiteboardPoint[]`:
     - Filters non-finite points, clamps `x` and `y` to `[WHITEBOARD_COORD_MIN, WHITEBOARD_COORD_MAX]` rounded to 1 decimal (`Math.round(v * 10) / 10`), clamps optional `p` to `[0.05, 1]` rounded to 2 decimals.
     - Drops consecutive points closer than `minDist` (always preserving the first and last point; single-dot taps with 1 point are preserved so dots render!).
     - If length still exceeds `maxPoints`, downsamples evenly while keeping index `0` and the last point.

3. **Permissions (`canEditWhiteboard`)**:
   - `export interface WhiteboardCaller { userId: string; nickname: string; role: ParticipantRole }`
   - `canEditWhiteboard(state: RoomWhiteboardState, role: ParticipantRole, callerUserId?: string): { ok: true } | { ok: false; error: string }`:
     - When `!state.locked`: returns `{ ok: true }` for `'host'`, `'dj'`, and `'member'` (everyone can draw & exchange ideas directly on the shared board!).
     - When `state.locked`: returns `{ ok: true }` for `'host'`, `'dj'`, AND the active board sharer (`Boolean(callerUserId && state.isShared && state.sharedByUserId === callerUserId)`), and `{ ok: false, error: 'Bảng trắng đang khoá — chỉ Chủ phòng, DJ hoặc người chia sẻ mới được vẽ và chỉnh sửa.' }` for other `'member'` participants.

4. **Authoritative Reducers** (used identically by `RoomStore` and `P2PRoomCoordinator`):
   - `applyWhiteboardElementUpsert(current, caller: WhiteboardCaller, payload: unknown, nowMs?: number)`:
     - Checks `canEditWhiteboard(current, caller.role)`.
     - Resolves target page (`payload.pageId` or `current.activePageId`). Returns `{ ok: false, error: 'Không tìm thấy trang bảng trắng.' }` if invalid.
     - Validates & sanitizes `element` by `kind`:
       - `'stroke'`: `mode` in `'pen' | 'highlighter'`, `points` simplified via `simplifyStrokePoints` (must have `>= 1` valid point), `color` safe CSS hex/rgb string (max 32 chars, fallback `'#f8fafc'`), `width` clamped `1..48`, `opacity` clamped `0.15..1`.
       - `'shape'`: `shape` in `'line' | 'arrow' | 'rect' | 'ellipse'`, `x1,y1,x2,y2` clamped, `color` sanitized, `width` clamped `1..32`, optional `fill`.
       - `'text'`: non-empty trimmed `text` (max `300` chars), clamped `x,y`, `fontSize` clamped `12..72`, `color` sanitized.
       - `'sticky'`: `category` in `'idea' | 'question' | 'opinion'`, non-empty trimmed `text` (max `500` chars), clamped `x,y`, `width` clamped `160..480` (default `240`), `height` clamped `110..420` (default `160`), `resolved` boolean, optional `answer` (max `400` chars).
     - **Author & Ownership Security**:
       - When inserting a new element: sets `authorId = caller.userId`, `authorName = caller.nickname`, `createdAt = nowMs`, `updatedAt = nowMs`. Enforces `MAX_ELEMENTS_PER_PAGE` (if full and id is new, returns `{ ok: false, error: 'Trang bảng trắng đã đạt giới hạn 500 phần tử — hãy thêm trang mới.' }`).
       - When updating an existing element (`id` matches):
         - Preserves original `authorId`, `authorName`, `createdAt`, and (for `'sticky'`) preserves existing `votes` array unless explicitly maintained, updating position/text/answer and `updatedAt = nowMs`.
         - If `caller.role === 'member'` and `existing.authorId !== caller.userId`, only allow moving/editing own elements (`existing.authorId === caller.userId`), returning `{ ok: false, error: 'Bạn chỉ có thể sửa hoặc xoá mục do chính mình tạo.' }` otherwise (`'host'` and `'dj'` may move/edit any element to organize the board!).
   - `applyWhiteboardElementDelete(current, caller: WhiteboardCaller, payload: unknown, nowMs?: number)`:
     - Checks `canEditWhiteboard(current, caller.role)`.
     - Finds element on target page. If `'member'` and `element.authorId !== caller.userId`, returns `{ ok: false, error: 'Bạn chỉ có thể sửa hoặc xoá mục do chính mình tạo.' }` (`'host'` and `'dj'` can erase/delete any element).
     - Removes element and updates `updatedAt`, `updatedBy`.
   - `applyWhiteboardStickyVote(current, caller: WhiteboardCaller, payload: unknown, nowMs?: number)`:
     - Allowed for ALL room participants (`'host'`, `'dj'`, `'member'`) **even when `current.locked === true`** so attendees can always vote on ideas/questions!
     - Toggles `caller.userId` in `sticky.votes` (adds if absent, removes if already voted; max 200 voter IDs).
   - `applyWhiteboardStickyResolve(current, caller: WhiteboardCaller, payload: unknown, nowMs?: number)`:
     - Allowed when `!current.locked` (any participant answering/resolving Q&A in an open meeting, or the card's author / `'host'` / `'dj'`), and when `current.locked` allowed for `'host'` / `'dj'` or the card's original `authorId`.
     - Updates `sticky.resolved = Boolean(payload.resolved)`, `sticky.answer = sanitizedAnswer`, and `sticky.answeredBy = caller.nickname` (when `resolved` or `answer` non-empty).
   - `applyWhiteboardUndo(current, caller: WhiteboardCaller, payload?: unknown, nowMs?: number)`:
     - Checks `canEditWhiteboard(current, caller.role)`.
     - Finds the last element on target page where `el.authorId === caller.userId` (searching from end of `page.elements` / highest `createdAt`) and removes it, returning `removedElementId`. If none found, returns `{ ok: false, error: 'Không còn nét vẽ hoặc thẻ nào của bạn trên trang này để hoàn tác.' }`.
   - `applyWhiteboardPageAdd(current, caller: WhiteboardCaller, payload?: unknown, nowMs?: number)`:
     - Checks `canEditWhiteboard(current, caller.role)`.
     - Enforces `MAX_WHITEBOARD_PAGES` (`10`). Appends new page (`Trang ${pages.length + 1}` or sanitized `payload.title`) and switches `activePageId` to the new page.
   - `applyWhiteboardPageSelect(current, caller: WhiteboardCaller, payload: unknown, nowMs?: number)`:
     - Checks `canEditWhiteboard(current, caller.role)`.
     - Validates `pageId` exists in `current.pages` and sets `activePageId = pageId`.
   - `applyWhiteboardPageDelete(current, caller: WhiteboardCaller, payload: unknown, nowMs?: number)`:
     - Checks `canEditWhiteboard(current, caller.role)`. If `caller.role === 'member'` and `current.locked`, reject.
     - Cannot delete the last remaining page (`pages.length <= 1` -> `{ ok: false, error: 'Bảng trắng phải có ít nhất 1 trang.' }`). Removes page and updates `activePageId` to an adjacent page if active page was deleted.
   - `applyWhiteboardClearPage(current, caller: WhiteboardCaller, payload?: unknown, nowMs?: number)`:
     - Checks `canEditWhiteboard(current, caller.role)`. Clears `elements = []` on target page.
   - `applyWhiteboardSetConfig(current, caller: WhiteboardCaller, payload: unknown, nowMs?: number)`:
     - **Room-Wide Share (`payload.isShared`)**:
       - When `payload.isShared === true`: allowed when `!current.locked` (any participant in an open meeting can share the board to everyone!) OR when `caller.role === 'host' || caller.role === 'dj'` OR `current.sharedByUserId === caller.userId`. Sets `isShared = true`, `sharedBy = caller.nickname`, `sharedByUserId = caller.userId`, `sharedAt = nowMs` (always updated when starting a share or taking over share so teammates' UI auto-opens the shared board), and defaults `presenterName = caller.nickname` if not specified.
       - When `payload.isShared === false`: allowed for `caller.role === 'host' || caller.role === 'dj'` OR the active sharer (`current.sharedByUserId === caller.userId`), returning `{ ok: false, error: 'Chỉ Chủ phòng, DJ hoặc người đang chia sẻ mới được dừng chia sẻ bảng trắng.' }` otherwise. Clears `isShared = false`, `sharedBy = null`, `sharedByUserId = null`, `sharedAt = null`, `presenterName = null`.
     - **Allow Others to Collaborate (`payload.locked`)**:
       - If `payload.locked !== undefined` and `payload.locked !== current.locked`: allowed for `caller.role === 'host' || caller.role === 'dj'` OR the active sharer (`Boolean(nextIsShared && nextSharedByUserId === caller.userId)`), returning `{ ok: false, error: 'Chỉ Chủ phòng, DJ hoặc người đang chia sẻ mới được đổi quyền tham gia vẽ trên bảng trắng.' }` otherwise.
     - If `payload.background !== undefined`: checks `canEditWhiteboard` (using new lock/share state), validates `background` in `'dark-grid' | 'light-grid' | 'plain-dark' | 'plain-light'`.
     - If `payload.presenterName !== undefined`: checks `canEditWhiteboard`, sets `presenterName`.
     - Also returns `shareTransition?: 'started' | 'stopped' | null` so `RoomStore` and `P2PRoomCoordinator` can broadcast a room `system` `ChatMessage`:
       - On `'started'`: if `!next.locked`, `"🎨 <nickname> đang chia sẻ Bảng trắng tương tác — mọi người đều thấy và có thể cùng tham gia vẽ, trao đổi ngay trên bảng!"`; if `next.locked`, `"🎨 <nickname> đang chia sẻ Bảng trắng tương tác cho cả phòng cùng xem."`
       - On `'stopped'`: `"📋 <nickname> đã kết thúc phiên chia sẻ Bảng trắng."`
   - `sanitizeWhiteboardCursor(caller: { socketId: string; userId: string; nickname: string }, payload: unknown, nowMs?: number): WhiteboardCursorBroadcastPayload | null`:
     - Validates finite `x, y` clamped to `[WHITEBOARD_COORD_MIN, WHITEBOARD_COORD_MAX]`, `pageId` non-empty string, `tool` in `'cursor' | 'laser' | 'pen'`, optional `pointerType` in `'mouse' | 'pen' | 'touch'`, optional `isDrawing`, sanitized `color`. Returns `null` if malformed.
   - `formatWhiteboardIdeasForMeetingNotes(state: RoomWhiteboardState): string`:
     - Collects all `'sticky'` elements across all pages in `state.pages`. If none, returns `''`.
     - Sorts by `votes.length` descending, then `createdAt` ascending.
     - Formats concise Vietnamese summary lines (each max 580 chars or joined cleanly within `MAX_MEETING_ENTRY_CHARS = 600`) with category tags `[Ý tưởng]`, `[Thắc mắc - Đã giải đáp]` / `[Thắc mắc - Chờ giải đáp]`, `[Ý kiến]`, author, vote count (`+N`), and answer if present, suitable for pushing directly into `meeting:entry-add` (`source: 'manual'`).

---

### 3. Dual-Transport Room Sync (`Socket.IO` + `Vercel P2P`) & `RoomContext`
1. **`src/server/roomStore.ts` & `src/server/index.ts`**:
   - Add `whiteboard: RoomWhiteboardState` to `InternalRoom` (initialized via `createDefaultRoomWhiteboard()`), and include `whiteboard: cloneRoomWhiteboard(room.whiteboard)` in `toSnapshot(room)`.
   - Resolve the caller's effective `ParticipantRole` (`host` / `dj` / `member`) consistently with existing room role rules in `RoomStore`.
   - Expose methods on `RoomStore` for all 10 stateful actions (`upsertWhiteboardElement`, `deleteWhiteboardElement`, `voteWhiteboardSticky`, `resolveWhiteboardSticky`, `undoWhiteboard`, `addWhiteboardPage`, `selectWhiteboardPage`, `deleteWhiteboardPage`, `clearWhiteboardPage`, `setWhiteboardConfig`) plus `buildWhiteboardCursor(socketId, payload)`.
   - Wire all 11 `whiteboard:*` socket events in `src/server/index.ts`:
     - Stateful actions emit `io.to(res.roomId).emit('whiteboard:updated', res.whiteboard)` and invoke `ack?.(...)`.
     - `'whiteboard:cursor'` broadcasts `socket.to(res.roomId).emit('whiteboard:cursor', res.cursor)` (ephemeral, never mutates `RoomSnapshot`) and invokes `ack?.({ ok: true })`.
2. **`src/client/transport/p2pSocketAdapter.ts`**:
   - Add `whiteboard: RoomWhiteboardState` to `CoordinatorState` in `P2PRoomCoordinator` (preserving `seedSnapshot?.whiteboard` via `cloneRoomWhiteboard(seedSnapshot?.whiteboard)` during P2P host failover / promotion!).
   - Include `whiteboard: cloneRoomWhiteboard(this.state.whiteboard)` in `getSnapshot()` and `cloneRoomSnapshot()`.
   - Implement the exact same 10 stateful whiteboard methods + cursor builder on `P2PRoomCoordinator` and wire all 11 `whiteboard:*` cases in `executeCoordinatorAction` (`broadcastFromHost('whiteboard:updated', res.whiteboard)` for state changes; `broadcastFromHost('whiteboard:cursor', res.cursor)` for cursor updates!).
3. **`src/client/context/RoomContext.tsx`**:
   - Subscribe to `sock.on('whiteboard:updated', handleWhiteboardUpdated)` -> updates `room` state `{ ...prev, whiteboard }` (and clean up in `sock.off`).
   - Expose optional convenience methods on `RoomContextValue`:
     - `upsertWhiteboardElement?: (payload: WhiteboardElementUpsertPayload) => Promise<WhiteboardActionAck>;`
     - `deleteWhiteboardElement?: (payload: WhiteboardElementDeletePayload) => Promise<WhiteboardActionAck>;`
     - `voteWhiteboardSticky?: (payload: WhiteboardStickyVotePayload) => Promise<WhiteboardActionAck>;`
     - `resolveWhiteboardSticky?: (payload: WhiteboardStickyResolvePayload) => Promise<WhiteboardActionAck>;`
     - `undoWhiteboard?: (payload?: WhiteboardUndoPayload) => Promise<WhiteboardActionAck>;`
     - `addWhiteboardPage?: (payload?: WhiteboardPageAddPayload) => Promise<WhiteboardActionAck>;`
     - `selectWhiteboardPage?: (pageId: string) => Promise<WhiteboardActionAck>;`
     - `deleteWhiteboardPage?: (pageId: string) => Promise<WhiteboardActionAck>;`
     - `clearWhiteboardPage?: (pageId?: string) => Promise<WhiteboardActionAck>;`
     - `setWhiteboardConfig?: (payload: WhiteboardSetConfigPayload) => Promise<WhiteboardActionAck>;`
     - `sendWhiteboardCursor?: (payload: WhiteboardCursorPayload) => void;`

---

## Files Allowed vs Forbidden
- **Allowed**:
  - `src/shared/types.ts`
  - `src/shared/whiteboardEngine.ts` (new)
  - `src/server/roomStore.ts`
  - `src/server/index.ts`
  - `src/client/transport/p2pSocketAdapter.ts`
  - `src/client/context/RoomContext.tsx`
  - `tests/shared/whiteboardEngine.test.ts` (new)
  - `tests/server/whiteboardSync.test.ts` (new)
- **Forbidden**:
  - Do NOT modify `src/client/features/*`, `src/client/App.tsx`, `src/client/i18n/*`, `public/sw.js`, `package.json`, or `e2e/*` (reserved for T-38 & T-39).

## Acceptance Criteria & Verification Commands
1. **Deterministic Whiteboard Engine (`whiteboardEngine.ts`)**:
   - Validates & clamps coordinates/pressures, simplifies dense freehand/stylus point streams while preserving single-dot taps and endpoints, enforces `MAX_WHITEBOARD_PAGES` (10) and `MAX_ELEMENTS_PER_PAGE` (500), enforces open-board vs locked-board permissions (`host`/`dj` vs `member`, element ownership on member edit/delete, member voting allowed even while board is locked), supports per-user undo without removing teammates' elements, manages multi-page add/select/delete/clear, toggles sticky votes & Q&A answers, and formats sticky cards cleanly for meeting notes.
   - Verify: `npx vitest run tests/shared/whiteboardEngine.test.ts` exits `0`.
2. **Dual-Transport Room Synchronization (`Socket.IO` + `Vercel P2P` + Host Failover)**:
   - All `whiteboard:*` actions (`element-upsert`, `element-delete`, `sticky-vote`, `sticky-resolve`, `undo`, `page-add`, `page-select`, `page-delete`, `clear-page`, `set-config`, and ephemeral `cursor` broadcast) synchronize in real time across multiple participants on **both** `createAppServer` (Socket.IO) and `P2PRoomCoordinator` / `createP2PSocketAdapter` (including late-joiner `RoomSnapshot` hydration and P2P host failover preservation).
   - Verify: `npx vitest run tests/server/whiteboardSync.test.ts tests/client/transport/p2pSocketAdapter.test.ts` exits `0`.
3. **Full Typecheck & Existing Test Suite Regression Gate**:
   - `npm run typecheck && npm test` exits `0` with zero regressions across all existing test files, UTF-8 Vietnamese diacritics are intact (`git diff` has zero garbled `?` replacements), and temporary `dist/` / `test-results/` directories are absent before `agrid ticket submit T-37`.
