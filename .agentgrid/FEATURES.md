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
| Trình phát nhạc đa nguồn đồng bộ NTP & Hàng chờ cộng tác | Dán link YouTube / SoundCloud / MP3-WAV, tải file nhạc hoặc chọn nhạc mẫu để hai đầu nghe đồng bộ (tự bù lệch >0.65s), mở khoá autoplay, chỉnh âm lượng độc lập kết hợp ducking & quản lý hàng chờ | Khung trái `Trình phát nhạc đồng bộ` trong phòng nghe | `src/client/features/player/PlayerWorkspace.tsx`, `src/client/features/player/useSyncedPlayback.ts`, `src/client/features/player/adapters/` | `npx vitest run tests/client/player/` | T-2 |
| Text Chat, Thả cảm xúc & Voice Chat WebRTC P2P + Chia sẻ âm thanh Tab | Chat tin nhắn thời gian thực, cảm xúc bay, đàm thoại WebRTC P2P (khử vọng, mute/deafen, tự giảm nhạc 28% khi nói, vòng sáng giọng nói) & phát trực tiếp âm thanh Tab trình duyệt (`getDisplayMedia`) | Khung phải `Voice Chat & Chắt chít` trong phòng nghe | `src/client/features/comms/CommsPanel.tsx`, `src/client/features/comms/useVoiceChat.ts`, `src/client/features/comms/useTabAudioShare.ts`, `src/client/features/comms/ChatBox.tsx` | `npx vitest run tests/client/comms/` | T-3 |
| Onboarding link mời `?room=` & Giao diện Studio Vinyl Lounge | Vào phòng bằng mã hoặc dán nguyên URL mời `?room=`, sao chép link mời 1 chạm, đổi biệt danh, banner kết nối lại, bố cục desktop 2 cột & mobile chuyển tab không unmount âm thanh/WebRTC | Trang chủ `/` và `/?room=<roomId>` | `src/client/App.tsx`, `src/client/index.css`, `README.md` | `npx vitest run tests/client/app/App.test.tsx` | T-4 |
| CLI Kiểm chứng E2E Đa nền tảng & Vercel Serverless P2P (`verify:ui`) | Chạy bản build production kiểm chứng kịch bản 1 (Desktop + iPhone Safari + Android Chrome đồng bộ nhạc, chuyển tab không ngắt tiếng/WebRTC Voice) và kịch bản 2 (Vercel Stateless `api/*.ts` + WebRTC `RTCDataChannel` P2P truyền file 64KB chunks) | `npm run verify:ui` | `scripts/verify-ui.mjs`, `e2e/listen-together.spec.ts`, `e2e/vercelStatelessServer.ts` | `npm run verify:ui` | T-5, T-8 |
| Vercel Serverless Fluid Compute & Đồng bộ Phòng/File WebRTC P2P | Triển khai 0 chi phí lên Vercel không cần RAM/ổ đĩa server: Serverless `api/*.ts` chống SSRF ghim DNS, build sẵn 3 file WAV tĩnh, điều phối phòng qua `PeerJS` `RTCDataChannel` (tự bầu lại host) & truyền file nhạc MP3/WAV cục bộ theo chunk 64KB | Tự kích hoạt khi `/api/health` trả `mode: "serverless"` hoặc thêm `?transport=p2p` / `?transport=p2p-local` | `vercel.json`, `api/`, `src/client/transport/`, `scripts/generate-static-demo-tracks.mjs` | `npx vitest run tests/server/vercelFunctions.test.ts tests/client/transport/p2pSocketAdapter.test.ts` | T-6 |
| Tương thích Đa nền tảng Mobile (iOS Safari, Android) & Desktop (macOS, Windows) | Mở khoá `AudioContext`/autoplay 1 chạm, `playsInline`/`webkit-playsinline`, điều khiển khoá màn hình `navigator.mediaSession`, `100dvh` + `safe-area-inset` và nhận diện thông minh `getDisplayMedia` trên máy tính vs điện thoại | Tự động nhận diện nền tảng khi vào trang chủ & phòng nghe | `src/client/lib/platformAudio.ts`, `src/client/features/player/`, `src/client/features/comms/`, `src/client/App.tsx` | `npx vitest run tests/client/platform/crossPlatformMobile.test.tsx` | T-7 |
| Tài nguyên PWA cài đặt ra Màn hình chính & Service Worker | Manifest standalone, bộ icon PNG 192/512/maskable/apple-touch-icon, Service Worker cache app-shell (bỏ qua `/api/*`, `/socket.io/*`, `Range`) & nút `Cài App` (Android/Desktop `beforeinstallprompt` + hướng dẫn iOS Safari) | `/manifest.webmanifest`, `/sw.js`, `/icons/*`, component `InstallAppControl` | `public/manifest.webmanifest`, `public/sw.js`, `public/icons/`, `src/client/features/pwa/` | `npx vitest run tests/client/pwa/pwaInstallAndSw.test.tsx` | T-9 |
| Thư viện bền vững, Playlist (Shuffle/Loop), Giải mã Playlist & Thống kê lượt nghe | Lưu bài hát/playlist bền vững trên IndexedDB + `localStorage`, giải mã YouTube Playlist `?list=...` / nhiều link nhiều dòng, chế độ Tuần tự / Shuffle / Loop, đếm `"Đã nghe X lần"` + Top bài nghe nhiều & Xuất/Nhập JSON | `POST /api/resolve-playlist` và module `LibraryPanel` | `src/server/playlistResolver.ts`, `api/resolve-playlist.ts`, `src/client/features/library/` | `npx vitest run tests/server/playlistResolver.test.ts tests/client/library/musicLibraryAndPlaylists.test.tsx` | T-10 |

## Cách chạy và kiểm tra

- Cài đặt: `npm install`
- Chạy app dev: `npm run dev`
- Build & chạy bản thật: `npm run build && npm start` (mặc định `http://localhost:3000`; `npm run build` tự tạo `dist/client/demo-tracks/*.wav` cho Vercel CDN)
- Chạy kiểm tra kiểu & unit test: `npm run typecheck && npm test` (15 test files, 79 tests)
- Chạy CLI kiểm chứng E2E đa nền tảng + P2P Serverless: `npm run verify:ui` (lưu ảnh chụp tại `test-results/verify-ui/`, thoát khác 0 nếu có lỗi)

## Lưu ý / trạng thái cần biết

- Chạy lệnh `agrid` đặc quyền từ terminal bên ngoài các ô AgentGrid cần bật `"api": { "allowAnonymousOwner": true }` trong `settings.json` (mặc định `false`).
- Hợp đồng kiểu dữ liệu dùng chung khoá cứng tại `src/shared/types.ts`; context kết nối phòng dùng chung tại `src/client/context/RoomContext.tsx`.
