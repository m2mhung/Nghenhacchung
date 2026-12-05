# Ticket T-5 Spec — Real-App 2-Browser Playwright E2E & CLI Verification (`npm run verify:ui`)

## Context & Goal
Implement and execute the mandatory **Real-App Multi-Browser CLI Verification (`npm run verify:ui`)** required by `.agentgrid/RULES.md` §7 ("CLI kiểm chứng: dự án có giao diện cần một lệnh chạy app thật trên dữ liệu tạm, đi hết luồng chính, rồi lưu ảnh chụp và lỗi console. Thoát khác 0 nếu có lỗi"), verifying the integrated system (`T-1` + `T-2` + `T-3` + `T-4`) across **two simultaneous Chromium browser instances** representing two remote listeners (`Minh` and `Lan`).

## Dependencies
Requires `T-1`, `T-2`, `T-3`, and `T-4` merged onto `main`.

## Files & Areas to Touch
- `scripts/verify-ui.mjs`
- `playwright.config.ts`, `e2e/listen-together.spec.ts`
- `package.json` (add `"verify:ui": "node scripts/verify-ui.mjs"`)
- Any minimal integration glue in `src/client/` ONLY if discovered during real 2-browser E2E testing.

## Verification Flow Requirements (`npm run verify:ui`)
1. Builds production client (`npm run build`) and boots the real server (`createAppServer` or `npm start`) on a dynamic ephemeral port with an isolated temp upload directory.
2. Launches **two separate Chromium browser contexts** (`Host "Minh"` and `Guest "Lan"`) with flags:
   `--autoplay-policy=no-user-gesture-required`, `--use-fake-ui-for-media-stream`, `--use-fake-device-for-media-stream`.
   (Ensure Chromium is installed via `npx playwright install chromium` if not cached.)
3. Attaches `pageerror` and `console` (`type === 'error'`) listeners to BOTH pages; fails (`exit 1`) if any error occurs!
4. Walks through and asserts all 4 core user journeys across both endpoints simultaneously:
   - **Room Creation & Invite Link Join**: Minh creates room -> Lan joins via `?room=<roomId>` invite URL -> both browsers show `2` online participants (`online-count`).
   - **Synced Music Link Playback & Seek**: Minh pastes `http://127.0.0.1:<port>/demo-tracks/dem-mua-sai-gon.wav` into `music-url-input` and clicks `play-now-btn` -> after ~1.5s, BOTH browsers' `<audio>` elements are actively playing (`paused === false`, `currentTime > 0.4`) and synced (`Math.abs(hostTime - guestTime) < 1.0`). Minh seeks to `8s` -> within 1.5s Lan's `<audio>.currentTime >= 7.3`. Minh adds a YouTube link (`https://youtu.be/jfKfPfyJRdk`) via `add-queue-btn` -> appears in both browsers' `track-queue-list`.
   - **Real-Time Text Chat & Floating Reactions**: Minh sends `"Nghe đoạn guitar này chill ghê!"`; Lan sees it, replies `"Chuẩn luôn, nghe rõ nét hai bên!"`, and clicks reaction `❤️`; Minh sees Lan's reply in `chat-message-list`.
   - **Real WebRTC P2P Voice Chat & Mic Mute Sync**: Minh clicks `voice-join-btn`; Lan clicks `voice-join-btn` -> within 6s BOTH browsers reach `data-voice-connected-peers="1"` (real WebRTC ICE/DTLS peer connection established!). Minh toggles `voice-mute-btn` -> Lan's `participants-list` reflects Minh's muted state.
5. Saves 4 non-empty PNG screenshots (`01-landing.png`, `02-host-playing-synced.png`, `03-guest-synced-and-chat.png`, `04-voice-webrtc-connected.png`) in `test-results/verify-ui/`, prints structured verification report, closes browsers & server cleanly, and exits `0` (non-zero on any failure).

## Acceptance Criteria
1. `npm run typecheck`, `npm run build`, and `npm test` all exit `0`.
2. `npm run verify:ui` exits `0` with 0 console errors, 0 page errors, real 2-browser audio sync + seek sync + queue + text chat + WebRTC voice P2P verified, and generates all 4 PNG screenshots in `test-results/verify-ui/`.
