# Ticket T-12 Spec — Mobile Unread Chat Message Counter Badge (`Socket.IO` & `Vercel P2P`)

## Context & Goal
On mobile / narrow viewports (`< 1024px`), the room workspace splits into tabs (`🎵 Nghe nhạc` and `💬 Trò chuyện & Voice`) while keeping both DOM subtrees mounted so audio and WebRTC never drop. Because small phone screens hide the chat pane while the user is viewing the Music/Playlist/Library tab, incoming chat messages must display a prominent, high-contrast **unread message count badge** (`1`, `2`, …, `99+`) on the `💬 Trò chuyện & Voice` tab button, and automatically reset to `0` (hiding the badge) as soon as the user taps into the `💬 Trò chuyện & Voice` tab.

Read `.agentgrid/FEATURES.md`, `src/client/App.tsx`, and `src/client/features/comms/ChatBox.tsx` before starting.

## Files & Areas to Touch
- `src/client/App.tsx` (unread message counter logic + prominent badge on `data-testid="mobile-tab-comms"`)
- `src/client/features/comms/ChatBox.tsx` (ensure smooth scroll-to-bottom via `ResizeObserver` when switching from hidden mobile tab to visible `comms` tab so unread messages are immediately in view)
- `tests/client/app/App.test.tsx` (unit tests for unread counter behavior)
- `e2e/listen-together.spec.ts` & `scripts/verify-ui.mjs` (extend Mobile E2E verification on both Socket.IO and P2P modes + save screenshot)

## Exact Functional & Visual Requirements
1. **Unread Message Counter Rules (`src/client/App.tsx`)**:
   - Works identically across **both** stateful `Socket.IO` mode and Vercel Stateless `WebRTC P2P DataChannel` mode (since both update `room.messages` in `useRoom()`).
   - Seed `seenMessageIds` with any `room.messages` already present when initially entering `activeRoomId` so pre-existing history/system join notices don't trigger false unread counts; reset `seenMessageIds` and `unreadChatCount = 0` when leaving or changing rooms.
   - Whenever new messages appear in `room.messages` whose `id` has not yet been seen:
     - Record `msg.id` in `seenMessageIds`.
     - Increment `unreadChatCount` by `1` **ONLY IF**:
       1. `mobileTab !== 'comms'` (user is currently on another tab such as `'player'`), AND
       2. `msg.kind === 'user'` (ignore `'system'` join/leave notices), AND
       3. `msg.senderId !== userId && (!socket?.id || msg.senderId !== socket.id)` (messages sent by the current user NEVER increment their own unread counter!).
   - **Reset on Viewing Chat Tab**:
     - When the user clicks `data-testid="mobile-tab-comms"` (or whenever `mobileTab === 'comms'`), immediately reset `unreadChatCount` to `0` and mark all current `room.messages` as seen — **without** unmounting `PlayerWorkspace` or `CommsPanel` and without interrupting `<audio>` playback or WebRTC Voice Chat!
2. **Badge Presentation on `data-testid="mobile-tab-comms"`**:
   - Replace the old static grey `room.messages.length` pill inside `mobile-tab-comms` with the unread badge:
     - **When `unreadChatCount === 0`**: render **NO** count badge inside `mobile-tab-comms` (`queryByTestId('mobile-comms-unread-badge')` MUST be `null`).
     - **When `unreadChatCount > 0`**: render a vivid, high-contrast rose/red badge (`data-testid="mobile-comms-unread-badge"`, `data-unread-count={unreadChatCount}`, `aria-label={`${unreadChatCount} tin nhắn chưa đọc`}`):
       - Display text: `unreadChatCount > 99 ? '99+' : String(unreadChatCount)`
       - Styling: standout pill (e.g. `inline-flex min-w-[20px] items-center justify-center rounded-full bg-rose-500 px-1.5 py-0.5 text-[11px] font-bold leading-none text-white shadow-md shadow-rose-500/40 ring-2 ring-slate-950`).
3. **Auto-Scroll on Tab Reveal (`ChatBox.tsx`)**:
   - Add a safe `ResizeObserver` (with `typeof ResizeObserver !== 'undefined'` guard for JSDOM) on `listRef` so when `CommsPanel` goes from `hidden` (`height = 0`) to `block` on mobile tab switch, `chat-message-list` scrolls right to the latest unread messages.
4. **Unit & Playwright E2E Verification**:
   - **Vitest (`tests/client/app/App.test.tsx`)**:
     - Badge is hidden (`null`) initially when `unreadChatCount === 0` (even if system join notices exist).
     - While on `mobile-tab-player`, receiving 2 peer `user` messages shows `mobile-comms-unread-badge` with `"1"` then `"2"`; self messages and `system` messages do NOT increment it; >99 peer messages display `"99+"`.
     - Clicking `mobile-tab-comms` resets `unreadChatCount` to `0` and hides `mobile-comms-unread-badge`, while keeping `PlayerWorkspace` & `CommsPanel` mounted.
   - **Playwright E2E (`e2e/listen-together.spec.ts` & `scripts/verify-ui.mjs`)**:
     - On Mobile viewport (`iPhone` / `Android`) in Scenario 1 (Socket.IO) AND on a mobile/tab-switched peer in Scenario 2 (Stateless Vercel P2P DataChannel):
       - User A (Mobile) is on `mobile-tab-player` while music plays; User B sends 2 chat messages -> assert `mobile-comms-unread-badge` is visible on User A with exact text `"2"` -> User A taps `mobile-tab-comms` -> assert `mobile-comms-unread-badge` disappears (`count === 0`), both messages are visible, `<audio>` never paused, and `0` console/page errors!

## Acceptance Criteria
1. `npm run typecheck`, `npm run build`, `npm test`, and `npm run verify:ui` all exit `0`.
2. Vitest unit tests verify `0` hidden state, peer message increments (`1`, `2`, `99+`), exclusion of self & `system` messages, and instant reset to `0` on switching to `mobile-tab-comms`.
3. Playwright E2E (`npm run verify:ui`) verifies mobile unread badge (`"2"` -> tap tab -> `0`/hidden) with uninterrupted audio/WebRTC and `0` console/page errors across Socket.IO and P2P modes.
