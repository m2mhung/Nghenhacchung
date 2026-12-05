# Bản đồ tính năng (Feature Map)

Bộ nhớ cô đọng về sản phẩm cho mọi agent: dự án có gì, phục vụ việc gì, dùng thế nào,
nằm ở đâu trong code, và kiểm chứng bằng cách nào. Đọc file này trước khi làm ticket.

**MOA cập nhật file này sau mỗi ticket được duyệt** (`agrid status` cảnh báo khi nó cũ).
Ngắn gọn: mỗi tính năng một dòng; chi tiết để ở spec (`.agentgrid/specs/`) và code.

## Tính năng

| Tính năng | Phục vụ việc gì | Cách dùng / truy cập | File chính | Kiểm chứng bằng | Ticket |
|---|---|---|---|---|---|
| Phòng nghe nhạc & đồng bộ Socket.IO + NTP | Tạo/vào phòng, quản lý hàng chờ, đồng bộ play/pause/seek theo đồng hồ server, chat, thả cảm xúc và signaling WebRTC | `POST /api/rooms`, Socket.IO `room:join`, `sync:ping`, `queue:*`, `playback:*`, `chat:*`, `voice:*`, `tab-audio:*` | `src/server/index.ts`, `src/server/roomStore.ts`, `src/shared/types.ts`, `src/client/context/RoomContext.tsx` | `npx vitest run tests/server/roomSyncAndSignaling.test.ts` | T-1 |
| Giải mã link nhạc đa nguồn (Link Resolver) | Phân tích link YouTube, YouTube Music, SoundCloud, link audio trực tiếp (`.mp3/.wav/.m4a/.ogg`) & lấy metadata oEmbed (có fallback offline) | `POST /api/resolve-link` hoặc Socket `queue:add` | `src/server/linkResolver.ts` | `npx vitest run tests/server/linkResolver.test.ts` | T-1 |
| Audio Stream Proxy chống SSRF & Upload nhạc | Proxy phát nhạc hỗ trợ HTTP `Range` (`206`) cho link ngoài bị chặn CORS, ghim IP sau DNS chống SSRF/rebinding; tải file nhạc lên phòng; tạo 3 bản nhạc WAV mẫu | `GET /api/proxy-audio?url=...`, `POST /api/rooms/:roomId/upload`, `GET /api/demo-tracks` | `src/server/audioProxy.ts`, `src/server/demoTracks.ts` | `npx vitest run tests/server/audioProxy.test.ts` | T-1 |
| Onboarding link mời `?room=` & Giao diện Studio Vinyl Lounge | Vào phòng bằng mã hoặc dán nguyên URL mời `?room=`, sao chép link mời 1 chạm, đổi biệt danh, banner kết nối lại, bố cục desktop 2 cột & mobile chuyển tab không unmount âm thanh/WebRTC | Trang chủ `/` và `/?room=<roomId>` | `src/client/App.tsx`, `src/client/index.css`, `README.md` | `npx vitest run tests/client/app/App.test.tsx` | T-4 |

## Cách chạy và kiểm tra

- Cài đặt: `npm install`
- Chạy app dev: `npm run dev`
- Build & chạy bản thật: `npm run build && npm start` (mặc định `http://localhost:3000`)
- Chạy kiểm tra kiểu & test: `npm run typecheck && npm test`
- Kiểm tra thủ công (màn hình, lệnh, dữ liệu mẫu): Mở 2 tab trình duyệt vào `http://localhost:3000`, tạo phòng và mở link mời `?room=...` ở tab thứ hai; kiểm tra API qua `GET /api/health` và `GET /api/demo-tracks`.

## Lưu ý / trạng thái cần biết

- Chạy lệnh `agrid` đặc quyền từ terminal bên ngoài các ô AgentGrid cần bật `"api": { "allowAnonymousOwner": true }` trong `settings.json` (mặc định `false`).
- Hợp đồng kiểu dữ liệu dùng chung khoá cứng tại `src/shared/types.ts`; context kết nối phòng dùng chung tại `src/client/context/RoomContext.tsx`.
