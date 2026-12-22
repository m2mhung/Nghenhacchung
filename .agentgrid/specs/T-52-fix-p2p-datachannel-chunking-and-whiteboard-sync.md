# T-52 [BUG]: Fix Whiteboard Intermittent Desync & >64KB WebRTC DataChannel Packet Drop (`12KB` Wire Chunking, Incremental Live-Stroke Streaming, Monotonic Merge & `<1.5s` Digest Self-Healing)

## Bug Report & Root Causes Identified from Live Production Screenshot
In live 2-peer usage on `https://nghenhacchung.vercel.app` (`#007 · 2 trực tuyến`, `.agentgrid/inbox/paste-20261222-094830.png`):
- Left peer had `🟢 Đang chia sẻ · Dừng` (`isShared: true`) and ~12 long freehand curved loops.
- Right peer still saw the live `Hưng` remote cursor (`whiteboard:cursor`, ~150 bytes), yet stopped receiving new strokes after the 4th loop AND still showed `📢 Chia sẻ cho cả phòng` (`isShared: false`)!

### Four Concrete Root Causes Found in Code:
1. **Unchunked WebRTC `RTCDataChannel` / PeerJS JSON Frames Exceeding Browser SCTP `maxMessageSize` (`16 KB – 64 KB`)**:
   - In `src/client/transport/p2pSocketAdapter.ts`, both `createPeerJsDriver` (`wrapDataConnection`, `serialization: 'json'`) and `createLocalWebRtcDriver` (`createManagedRtcConnection`) send each `P2PWireMessage` as a single unfragmented `rawConn.send(data)` / `dc.send(jsonStr)` SCTP message!
   - Worse, `wrapDataConnection.send` had no `try/catch` or chunking, and `createLocalWebRtcDriver.flushSendQueue` shifted `nextPayload` BEFORE `dc.send(nextPayload)` and permanently dropped it on error!
   - As soon as 4–5 freehand loops accumulated ~33 KB of points, any `whiteboard:updated` or `whiteboard:set-config` message exceeded `64 KB` (`65,536` bytes SCTP limit) and silently failed/dropped forever, while tiny `150-byte` `whiteboard:cursor` messages kept succeeding!
2. **4x Full-Whiteboard Payload Explosion Every 80ms During Pen Dragging**:
   - While dragging a stroke (`Board.tsx` 80ms live preview), `p2pSocketAdapter.ts` broadcast `wireMsg` containing `payload: FULL_WHITEBOARD` **plus** `replicaSnapshot: FULL_ROOM_SNAPSHOT` (a 2nd copy of the full whiteboard!), returned a 3rd full copy in `rpc:ack`, and then called `syncReplicaToAllGuests()` sending a 4th full copy!
3. **Stale Mid-Stroke `ack` Overwrite & Uncoalesced In-Flight Sends (`RoomContext.tsx` & `Board.tsx`)**:
   - `Board.tsx` fired overlapping `upsertWhiteboardElement` RPCs every 80ms and cleared `draft.current = null` synchronously on `pointerup` before the final `ack` arrived.
   - `RoomContext.tsx` blindly executed `setRoom({ ...prev, whiteboard: ack.whiteboard })` on every returning `ack`, allowing an older `t=80ms` ack to overwrite a peer's concurrent stroke or a `t=200ms` finished stroke!
4. **No Digest Reconciliation / Self-Healing (`whiteboard:sync-state`)**:
   - If any packet was missed during a transient network/ICE blip, peers had no digest check to detect divergence (`updatedAt` / `elementCount` / `isShared`) and pull the authoritative `RoomWhiteboardState`.

## Non-Goals (Handled in T-53)
- Do NOT bump `package.json` `"version"` or `public/sw.js` `CACHE_NAME`, and do NOT edit `e2e/*` in T-52 (handled in T-53).

---

## Detailed Technical Specification

### 1. Transparent `12 KB` Wire-Level Chunking & Backpressure-Safe Send (`src/client/transport/p2pSocketAdapter.ts`)
1. Implement a shared wire framing helper (used by **both** `createPeerJsDriver`'s `wrapDataConnection` AND `createLocalWebRtcDriver`'s `createManagedRtcConnection`, with configurable `maxChunkChars` defaulting to `12_000` — safely below every browser's strictest `16 KB` WebRTC SCTP `maxMessageSize` floor!):
   - When `JSON.stringify(data)` length exceeds `maxChunkChars` (`12_000` chars):
     - Split the UTF-8 JSON string into ordered slices of `<= 12_000` chars and send frames:
       `{ __nncWireChunk: 1, msgId: string, index: number, total: number, slice: string }`.
   - Wrap all underlying `rawConn.send(...)` / `dc.send(...)` calls in a safe FIFO queue with `bufferedAmount` backpressure check (checking `dc.bufferedAmount` or `(rawConn as { dataChannel?: RTCDataChannel }).dataChannel?.bufferedAmount`, pausing & scheduling retry via `onbufferedamountlow` + `setTimeout(..., 16)` if `bufferedAmount > 512 * 1024` or if `send()` throws transient buffer-full errors, instead of shifting & dropping the frame or crashing a broadcast loop!).
   - On the receiving `on('data')` / `dc.onmessage` side:
     - Detect `{ __nncWireChunk: 1, msgId, index, total, slice }`, buffer chunks per `msgId` (evicting incomplete assemblies older than `30_000 ms` or exceeding `64` concurrent assemblies), and once all `total` chunks arrive, `JSON.parse` the joined string and deliver the reconstructed `P2PWireMessage` to `dataHandlers`!
     - Keep unchunked `< 12 KB` messages (`sync:ping`, `whiteboard:cursor`, `whiteboard:element-patch`, chat) zero-overhead single frames!

### 2. Incremental Live-Stroke Streaming (`whiteboard:element-patch`) & Zero Duplicate Snapshot Bloat
1. In `src/shared/types.ts`:
   - Add optional `stream?: boolean` to `WhiteboardElementUpsertPayload` (`true` for mid-drag 80ms preview ticks, `false`/omitted for final `pointerup` / sticky / text commits).
   - Add server-to-client event `'whiteboard:element-patch': (payload: { pageId: string; element: WhiteboardElement; updatedAt: number }) => void` to `ServerToClientEvents`.
   - Add client-to-server event `'whiteboard:sync-state': (payload?: Record<string, never>, ack?: (res: WhiteboardActionAck) => void) => void` to `ClientToServerEvents`.
   - Add optional digest fields to `WhiteboardCursorPayload` & `WhiteboardCursorBroadcastPayload`:
     `wbUpdatedAt?: number; wbElementCount?: number; wbIsShared?: boolean; wbActivePageId?: string;`.
2. In `src/server/index.ts` AND `src/client/transport/p2pSocketAdapter.ts`:
   - When handling `whiteboard:element-upsert`:
     - Always update authoritative state via `roomStore.upsertWhiteboardElement` / `hostCoordinator.upsertWhiteboardElement` so the server/host always holds the latest points!
     - If `payload?.stream === true` (mid-drag preview tick):
       - Broadcast lightweight `'whiteboard:element-patch'` (`{ pageId: targetPageId, element: res.element, updatedAt: res.whiteboard.updatedAt }`, `~1 KB`, `excludeSocketId: senderSocketId` / `socket.to(roomId)`) instead of broadcasting the entire multi-page `RoomWhiteboardState`!
       - Return a lean ack `{ ok: true, element: res.element }` (no full `whiteboard` clone needed on mid-drag preview acks!).
     - If `payload?.stream` is falsy (final `pointerup` stroke commit, shape commit, sticky, text, or direct API/test calls):
       - Broadcast `'whiteboard:updated'` with `res.whiteboard` AND return `buildWhiteboardActionAck(res)` (100% backward-compatible with all existing tests in `tests/server/whiteboardSync.test.ts`!).
   - In `p2pSocketAdapter.ts`:
     - In `broadcastFromHost`: when `event === 'whiteboard:updated'`, do NOT duplicate a second full copy of `whiteboard` inside `wireMsg.replicaSnapshot` — instead update `lastKnownSnapshot.whiteboard = cloneRoomWhiteboard(payload)` directly on guests when receiving `'whiteboard:updated'` (and apply `'whiteboard:element-patch'` to `lastKnownSnapshot.whiteboard` on guests too!) so failover state stays 100% up-to-date with **half the wire bytes**!
     - Debounce `syncReplicaToAllGuests()` (`300ms`) or skip redundant `syncReplicaToAllGuests()` immediately after actions that already broadcast `replicaSnapshot` / `whiteboard:updated` / `whiteboard:element-patch`!
   - Implement `'whiteboard:sync-state'` on both `src/server/index.ts` and `p2pSocketAdapter.ts`: returns `{ ok: true, whiteboard: currentRoomWhiteboard }` to the requester!

### 3. Monotonic Merge, Optimistic Commit, Coalesced Stroke Sender & `<1.5s` Digest Self-Healing (`RoomContext.tsx`, `Board.tsx`, `WhiteboardModal.tsx`)
1. **`src/client/context/RoomContext.tsx`**:
   - Track `latestWhiteboardUpdatedAtRef` (reset on room change / `room:state`).
   - Handle `'whiteboard:element-patch'`: upsert `payload.element` into `pageId` in `room.whiteboard` without clobbering any other concurrent elements!
   - When handling `ack.whiteboard` from any `whiteboard:*` RPC (and `'whiteboard:updated'`):
     - Guard against stale out-of-order `ack.whiteboard`: never allow an older `ack.whiteboard` (`ack.whiteboard.updatedAt < prev.whiteboard.updatedAt`) to overwrite newer state!
   - Expose `requestWhiteboardSync?: () => Promise<WhiteboardActionAck>` (emitting `'whiteboard:sync-state'` and updating `room.whiteboard` if newer or if `isShared`/`locked`/`activePageId`/element count differs).
   - Optimistically upsert local non-stream (`!payload.stream`) committed elements into `room.whiteboard` immediately when `upsertWhiteboardElement` is called (rolling back only if `ack.ok === false`), so lifting the pen on `Board.tsx` (`draft.current = null`) has **zero** 1-frame disappearance!
2. **`src/client/features/whiteboard/Board.tsx` & `WhiteboardModal.tsx`**:
   - **Coalesced Mid-Stroke Streaming + Guaranteed Final Commit**:
     - During `move(e)` (`!final`), send `{ pageId, element, stream: true }` ONLY if no mid-stroke `stream: true` request for this stroke is currently in flight (at most 1 in-flight preview packet at a time!).
     - On `pointerup` (`final === true`), ALWAYS send `{ pageId, element, stream: false }` (final authoritative commit), and if the ack fails or times out (`2000ms`), retry once automatically!
   - **Automatic `<1.5s` Digest Self-Healing**:
     - Include `{ wbUpdatedAt: b.updatedAt, wbElementCount, wbIsShared: b.isShared, wbActivePageId: b.activePageId }` in `sendWhiteboardCursor` payloads, AND when receiving `whiteboard:cursor` (or on a `2500ms` reconciliation interval while inside a room with an open or shared whiteboard), if a peer's reported `wbUpdatedAt > localUpdatedAt` or `wbElementCount !== localElementCount` or `wbIsShared !== b.isShared` persists for `>= 700ms`, call `r.requestWhiteboardSync?.()` to pull the authoritative board state!
     - Note: Run the `isShared` / digest check at `WhiteboardRoom` level (not only inside open `Studio`!) so even a peer whose modal hasn't auto-opened yet because `whiteboard:set-config` was delayed self-heals `b.isShared === true` and auto-opens the shared board!

---

## Files Allowed vs Forbidden
- **Allowed**:
  - `src/shared/types.ts`
  - `src/shared/whiteboardEngine.ts` (if helper for digest / element patch merge is useful)
  - `src/server/roomStore.ts`
  - `src/server/index.ts`
  - `src/client/transport/p2pSocketAdapter.ts`
  - `src/client/context/RoomContext.tsx`
  - `src/client/features/whiteboard/Board.tsx`
  - `src/client/features/whiteboard/WhiteboardModal.tsx`
  - `tests/server/whiteboardSync.test.ts` (additions only — do NOT weaken/delete existing tests!)
  - `tests/client/transport/p2pWhiteboardChunkingAndHeal.test.ts` (new)
- **Forbidden**:
  - Do NOT touch `package.json`, `public/sw.js`, `rust/*`, or `e2e/*` in T-52.

## Acceptance Criteria & Verification Commands
1. **Transparent `12 KB` P2P Wire Chunking Under Strict `16 KB` `maxMessageSize` Limit**:
   - In `tests/client/transport/p2pWhiteboardChunkingAndHeal.test.ts`, simulate a PeerJS / `RTCDataChannel` connection that **throws an error if any single `send()` frame exceeds `16,384` bytes (`16 KB`)**!
   - Draw `15` large `350-point` freehand strokes (`> 120 KB` total whiteboard JSON) + toggle `isShared: true` (`🟢 Đang chia sẻ · Dừng`) -> verify **100% of all 15 strokes AND `isShared: true` arrive intact on the remote peer with `0` dropped elements**!
2. **Concurrent 2-Peer Drawing, Stale-Ack Guard & `<1.5s` Digest Self-Healing (`Socket.IO` + `P2P`)**:
   - Verify mid-drag `stream: true` emits lean `whiteboard:element-patch` without losing any points on final `pointerup` commit, delayed mid-stroke acks never overwrite concurrent peer strokes, and a simulated dropped packet self-heals via `whiteboard:sync-state` within `< 1.5s` (including auto-syncing `isShared: true` in `WhiteboardRoom`)!
   - Verify: `npx vitest run tests/client/transport/p2pWhiteboardChunkingAndHeal.test.ts tests/server/whiteboardSync.test.ts tests/client/whiteboard/` exits `0`.
3. **Typecheck, Full Unit Test Suite & Build Gate**:
   - `npm run typecheck && npm test && npm run build` exits `0` across all Vitest files with clean worktree (`dist/` and `test-results/` removed before `agrid ticket submit T-52`).
