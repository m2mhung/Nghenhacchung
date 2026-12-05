# Ticket T-4 Spec — Room Onboarding/Invite Polish & Multi-Browser Playwright CLI Verification

## Context & Goal
Unify all completed modules (`src/server/`, `PlayerWorkspace`, `CommsPanel`) into a cohesive, responsive, studio-grade Vietnamese listening lounge (`src/client/App.tsx`), and build the mandatory **Real-App Multi-Browser CLI Verification (`npm run verify:ui`)** required by `.agentgrid/RULES.md` §7.

Read `.agentgrid/specs/architecture.md`, `.agentgrid/RULES.md` (§7), and `.agentgrid/FEATURES.md` before starting.

## Dependencies
Requires `T-1`, `T-2`, and `T-3` merged onto `main`.

## Files & Areas to Touch
- `src/client/App.tsx`, `src/client/index.css`, `src/client/context/RoomContext.tsx` (if minor reconnection/URL sync needed)
- `playwright.config.ts`, `e2e/listen-together.spec.ts`, `scripts/verify-ui.mjs`
- `package.json` (add `"verify:ui": "node scripts/verify-ui.mjs"`)
- `README.md` (clear Vietnamese setup, usage, LAN/tunnel sharing tips for listening across two devices/networks, and verification commands)

## Functional & Polish Requirements
1. **Seamless Invite Link & Room Onboarding (`App.tsx`)**:
   - Landing screen when no active room joined:
     - If URL has `?room=<roomId>`: pre-fills room code and shows prominent `"Vào phòng <roomId> & Bật âm thanh"` (`data-testid="join-room-submit"`) after entering nickname (`data-testid="nickname-input"`, remembered in `localStorage`). Remember: clicking `"Vào phòng"` is a real user gesture that unlocks browser audio playback!
     - Otherwise: `"Tạo phòng nghe nhạc mới"` (`data-testid="create-room-btn"`) or enter an existing room code / invite link (`data-testid="room-code-input"`).
   - Inside Room Header:
     - Room badge (`roomId`), live participant count (`data-testid="online-count"`), editable nickname popover, `"Sao chép link mời"` button (`data-testid="copy-invite-btn"`) copying `${window.location.origin}/?room=${roomId}` with `"Đã sao chép link phòng!"` confirmation toast, and `"Rời phòng"` button.
     - Socket reconnection banner if connection drops temporarily, auto-rejoining the room on reconnect so playback re-syncs seamlessly!
   - Responsive Studio Layout:
     - Desktop (`>= 1024px`): 2-column Vinyl Lounge layout — Left/Main (`65%`) `PlayerWorkspace`, Right (`35%`) `CommsPanel` (Voice Chat bar pinned at top + Participants + Live Chat & Reactions).
     - Mobile (`< 1024px`): Persistent sticky Now-Playing + Voice mini-bar with smooth switching or stacked view so mobile users can chat while music & voice keep running uninterrupted (NEVER unmount `PlayerWorkspace` or `CommsPanel` when switching mobile tabs, use CSS visibility/hidden so `<audio>`, YouTube iframe, and WebRTC connections stay alive!).
2. **Real-App Multi-Browser CLI Verification (`scripts/verify-ui.mjs` / `npm run verify:ui`)**:
   Per `.agentgrid/RULES.md` §7 ("CLI kiểm chứng: dự án có giao diện cần một lệnh chạy app thật trên dữ liệu tạm, đi hết luồng chính, rồi lưu ảnh chụp và lỗi console. Thoát khác 0 nếu có lỗi"):
   - Builds the app (if needed) and starts the real server on a dynamically chosen free port with temporary storage.
   - Launches **two independent Playwright Chromium browser contexts** (`Host "Minh"` and `Guest "Lan"`) configured with Chromium flags:
     `--autoplay-policy=no-user-gesture-required`, `--use-fake-ui-for-media-stream`, `--use-fake-device-for-media-stream`.
   - Captures `page.on('pageerror')` and `page.on('console', msg => msg.type() === 'error')` on BOTH pages — fails (`exit 1`) if ANY uncaught error or console error occurs!
   - Executes and asserts the complete 2-endpoint user story:
     1. **Room Creation & Invite Join**: Minh enters nickname `"Minh"`, clicks `"Tạo phòng nghe nhạc mới"`. Reads invite URL `?room=...`. Lan opens that exact invite URL in Browser B, enters `"Lan"`, clicks `"Vào phòng"`. Both browsers assert `online-count` shows `2`.
     2. **Synced Music Link Streaming**: Minh pastes a real audio link (`http://127.0.0.1:<port>/demo-tracks/dem-mua-sai-gon.wav`) into `music-url-input` and clicks `play-now-btn`. Wait ~1.5s and evaluate `<audio>` element state in BOTH Browser A and Browser B:
        - Both `<audio>` elements have `paused === false` and `currentTime > 0.5`.
        - Drift check: `Math.abs(hostTime - guestTime) < 1.0` second!
        - Minh seeks to `8` seconds -> within 1.5s, Lan's `<audio>.currentTime` is `>= 7.5`!
        - Minh also adds a YouTube URL (`https://youtu.be/jfKfPfyJRdk`) to the queue (`add-queue-btn`) -> both browsers show the YouTube track in `track-queue-list`!
     3. **Text Chat & Emoji Reactions**: Minh sends `"Nghe đoạn guitar này chill ghê!"`; Lan sees it in `chat-message-list` and replies `"Chuẩn luôn, nghe rõ nét hai bên!"` + clicks reaction `❤️`; Minh sees Lan's reply!
     4. **WebRTC Voice Chat Between Two Endpoints**: Minh clicks `voice-join-btn`; Lan clicks `voice-join-btn`. Within 5s, BOTH Browser A and Browser B reach `data-voice-connected-peers="1"` (real WebRTC P2P ICE + DTLS connection established between the two Chromium instances!). Minh clicks `voice-mute-btn` -> Lan's participant list shows Minh muted!
   - Saves 4 PNG screenshots (`01-landing.png`, `02-host-playing-synced.png`, `03-guest-synced-and-chat.png`, `04-voice-webrtc-connected.png`) into an output folder (default `test-results/verify-ui/`), prints summary JSON/table, cleanly shuts down browsers & server, and exits `0` (or non-zero on any failure).

## Acceptance Criteria
1. `npm run typecheck`, `npm run build`, and `npm test` all exit `0`.
2. `npm run verify:ui` exits `0`, completing the full 2-browser synced music + seek sync + queue + chat + WebRTC P2P voice chat flow with **0 console errors, 0 page errors**, and generating all 4 non-empty PNG screenshots.
3. Mobile tab responsiveness preserves mounted `PlayerWorkspace` and `CommsPanel` DOM trees (verified in unit or E2E test so switching mobile views never drops audio or WebRTC).
4. `README.md` documents installation, running locally, sharing across two machines/friends, running unit tests, and running `npm run verify:ui`.
