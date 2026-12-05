# Ticket T-4 Spec — Room Invite Onboarding, Responsive Studio Lounge Layout & Documentation

## Context & Goal
Upgrade the room onboarding, invite-link sharing, reconnection banner, and responsive desktop/mobile studio lounge shell (`src/client/App.tsx`, `src/client/index.css`, `tests/client/app/`, and `README.md`) **in parallel** with `T-2` (`player/`) and `T-3` (`comms/`).

Read `.agentgrid/specs/architecture.md`, `src/shared/types.ts`, and `src/client/context/RoomContext.tsx` before starting.

## Strict File Boundaries (Parallel Worktree Safety with T-2 and T-3)
- **ONLY create/modify files inside**:
  - `src/client/App.tsx`
  - `src/client/index.css`
  - `tests/client/app/**`
  - `README.md`
- **DO NOT touch** `package.json`, `package-lock.json`, `src/server/**`, `src/shared/**`, `src/client/context/RoomContext.tsx`, `src/client/features/player/**`, or `src/client/features/comms/**`! (`T-2` and `T-3` run simultaneously in parallel worktrees.)
- Keep importing and rendering `<PlayerWorkspace />` from `./features/player/PlayerWorkspace` and `<CommsPanel />` from `./features/comms/CommsPanel` with zero prop changes required (both consume `useRoom()`).

## Functional & UX Requirements (Vietnamese UI)
1. **Landing & Invite-Link Onboarding (`src/client/App.tsx`)**:
   - Reads `?room=<roomId>` from `window.location.search` on mount and syncs `?room=<roomId>` via `window.history.replaceState` when inside a room (clearing `?room=` on leave).
   - Nickname input (`data-testid="nickname-input"`, persisted in `localStorage`).
   - When `?room=<roomId>` is present in URL: highlights the invited room code and shows primary CTA `"Vào phòng <roomId> & Bật âm thanh"` (`data-testid="join-room-submit"`).
   - Otherwise offers both:
     - `"Tạo phòng nghe nhạc mới"` (`data-testid="create-room-btn"`) — creates/joins a fresh room immediately.
     - Join existing room input (`data-testid="room-code-input"`) — accepts either a plain room code (`phong-ab12cd`) OR a full pasted invite URL (`http://.../?room=phong-ab12cd`, extracting `room` query param automatically!) + `"Vào phòng"` (`data-testid="join-room-submit"`).
2. **Active Room Header & Reconnection UX**:
   - Displays brand logo/title `"Nghe Nhạc Chung"`, room code badge (`data-testid="active-room-id"`), live online listener counter (`data-testid="online-count"`, showing exact integer or `"<N> người đang nghe"` containing the number `room.participants.length`), inline editable nickname control, `"Sao chép link mời"` button (`data-testid="copy-invite-btn"`) copying `${window.location.origin}/?room=${room.roomId}` with `"Đã sao chép link mời!"` toast, and `"Rời phòng"` button (`data-testid="leave-room-btn"`).
   - Connection health indicator: shows a subtle amber banner when socket is reconnecting without unmounting the room workspace.
3. **Responsive Studio Vinyl Lounge Layout (Zero Unmount on Mobile Tab Switch)**:
   - Warm dark studio aesthetic (deep slate/indigo surfaces, subtle vinyl ambient glow, crisp contrast, clean spacing).
   - Desktop (`>= 1024px` / `lg:`): 2-column layout (`PlayerWorkspace` ~62% left, `CommsPanel` ~38% right).
   - Mobile (`< 1024px`): Mobile view switcher buttons (`data-testid="mobile-tab-player"` `"🎵 Nghe nhạc"` and `data-testid="mobile-tab-comms"` `"💬 Trò chuyện & Voice"`).
   - **CRITICAL**: Use CSS visibility/display classes (`hidden lg:block` vs `block`) — **NEVER** conditionally unmount `<PlayerWorkspace />` or `<CommsPanel />` when toggling mobile tabs, so `<audio>`, YouTube/SoundCloud iframes, and WebRTC voice connections remain continuously alive!
4. **Documentation (`README.md`)**:
   - Clear Vietnamese documentation: overview, supported music link types (YouTube, SoundCloud, direct MP3/WAV/M4A/OGG, local file upload, live browser tab audio stream), Voice Chat + Auto-Ducking + Text Chat features, local installation & startup (`npm install`, `npm run dev`, `npm run build && npm start`), how two people across LAN or internet tunnel (e.g. Cloudflare Tunnel / ngrok / local IP) share the `?room=...` link, and test/verification commands (`npm test`, `npm run verify:ui`).

## Acceptance Criteria
1. `npm run typecheck` and `npm run build` exit `0`.
2. `npm test` (`vitest run`) exits `0`, including new tests in `tests/client/app/` verifying:
   - Parsing `?room=` invite URL on landing screen AND extracting room code when a full invite URL is pasted into `room-code-input`.
   - Mobile tab toggle (`mobile-tab-player` / `mobile-tab-comms`) keeps both `PlayerWorkspace` and `CommsPanel` mounted in the DOM simultaneously.
   - Copy invite link button (`copy-invite-btn`) writes `${origin}/?room=${roomId}` to `navigator.clipboard.writeText`.
3. `git diff --name-only main` touches ONLY `src/client/App.tsx`, `src/client/index.css`, `tests/client/app/**`, and `README.md`.
