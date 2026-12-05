# Bản đồ tính năng (Feature Map)

Bộ nhớ cô đọng về sản phẩm cho mọi agent: dự án có gì, phục vụ việc gì, dùng thế nào,
nằm ở đâu trong code, và kiểm chứng bằng cách nào. Đọc file này trước khi làm ticket.

**MOA cập nhật file này sau mỗi ticket được duyệt** (`agrid status` cảnh báo khi nó cũ).
Ngắn gọn: mỗi tính năng một dòng; chi tiết để ở spec (`.agentgrid/specs/`) và code.

## Tính năng

| Tính năng | Phục vụ việc gì | Cách dùng / truy cập | File chính | Kiểm chứng bằng | Ticket |
|---|---|---|---|---|---|
| Phòng nghe nhạc N người, Vai trò & Đồng bộ Socket.IO + NTP | Tạo/vào phòng N người nghe, phân quyền `Chủ phòng` / `DJ` / `Thành viên` (mặc định mở cộng tác, có nút gạt khoá quyền điều khiển), nhãn `"Chọn bởi: <Tên>"`, đồng bộ NTP loại nhiễu RTT | `POST /api/rooms`, Socket.IO `room:join`, `sync:ping`, `room:control-mode`, `room:set-role`, `queue:*`, `playback:*` | `src/server/index.ts`, `src/server/roomStore.ts`, `src/shared/types.ts`, `src/client/context/RoomContext.tsx` | `npx vitest run tests/server/roomSyncAndSignaling.test.ts` | T-1, T-11 |
| Giải mã link lẻ, YouTube Playlist (`?list=...`), SoundCloud Set & Nhiều link | Phân tích link lẻ hoặc nạp cả danh sách YouTube Playlist / SoundCloud Set / danh sách nhiều dòng (tối đa 50 bài/lần) kèm metadata oEmbed & fallback offline | `POST /api/resolve-link`, `POST /api/resolve-playlist` hoặc ô nhập link chính | `src/server/linkResolver.ts`, `src/server/playlistResolver.ts`, `api/resolve-link.ts`, `api/resolve-playlist.ts` | `npx vitest run tests/server/linkResolver.test.ts tests/server/playlistResolver.test.ts` | T-1, T-10, T-11 |
| Audio Stream Proxy chống SSRF & Upload nhạc | Proxy phát nhạc hỗ trợ HTTP `Range` (`206`) cho link ngoài bị chặn CORS, ghim IP sau DNS chống SSRF/rebinding; tải file nhạc lên phòng; tạo 3 bản nhạc WAV mẫu | `GET /api/proxy-audio?url=...`, `POST /api/rooms/:roomId/upload`, `GET /api/demo-tracks` | `src/server/audioProxy.ts`, `api/proxy-audio.ts`, `src/server/demoTracks.ts` | `npx vitest run tests/server/audioProxy.test.ts` | T-1, T-6 |
| Trình phát đa nguồn & Đồng bộ NTP 3 ngưỡng mượt (`0.97x–1.03x`) | Phát đồng bộ YouTube / SoundCloud / MP3-WAV / File tải lên / Tab stream với bộ điều tốc 3 ngưỡng (`<80ms` giữ `1.0x`; `80–600ms` chỉnh mượt `playbackRate` `0.97x–1.03x` không giật tiếng; `>600ms` `seekTo` tức thì) | Khung trái `Trình phát nhạc đồng bộ` trong phòng nghe | `src/client/features/player/PlayerWorkspace.tsx`, `src/client/features/player/syncMath.ts`, `src/client/features/player/useSyncedPlayback.ts`, `src/client/features/player/adapters/` | `npx vitest run tests/client/player/` | T-2, T-11 |
| Text Chat, Thả cảm xúc & Voice Chat WebRTC P2P + Chia sẻ âm thanh Tab | Chat tin nhắn thời gian thực, cảm xúc bay, đàm thoại WebRTC P2P (khử vọng, mute/deafen, tự giảm nhạc 28% khi nói, vòng sáng giọng nói) & phát trực tiếp âm thanh Tab trình duyệt (`getDisplayMedia`) | Khung phải `Voice Chat & Chắt chít` trong phòng nghe | `src/client/features/comms/CommsPanel.tsx`, `src/client/features/comms/useVoiceChat.ts`, `src/client/features/comms/useTabAudioShare.ts`, `src/client/features/comms/ChatBox.tsx` | `npx vitest run tests/client/comms/` | T-3 |
| Onboarding link mời `?room=` & Giao diện Studio Vinyl Lounge | Vào phòng bằng mã hoặc dán nguyên URL mời `?room=`, sao chép link mời 1 chạm, đổi biệt danh, banner kết nối lại, bố cục desktop 2 cột & mobile chuyển tab không unmount âm thanh/WebRTC | Trang chủ `/` và `/?room=<roomId>` | `src/client/App.tsx`, `src/client/index.css`, `README.md` | `npx vitest run tests/client/app/App.test.tsx` | T-4 |
| Vercel Serverless Fluid Compute & Đồng bộ Phòng/File WebRTC P2P | Triển khai 0 chi phí lên Vercel không cần RAM/ổ đĩa server: Serverless `api/*.ts` chống SSRF ghim DNS, build sẵn 3 file WAV tĩnh, điều phối phòng N người qua `PeerJS` `RTCDataChannel` (tự bầu lại host) & truyền file nhạc MP3/WAV cục bộ theo chunk 64KB | Tự kích hoạt khi `/api/health` trả `mode: "serverless"` hoặc thêm `?transport=p2p` / `?transport=p2p-local` | `vercel.json`, `api/`, `src/client/transport/`, `scripts/generate-static-demo-tracks.mjs` | `npx vitest run tests/server/vercelFunctions.test.ts tests/client/transport/p2pSocketAdapter.test.ts` | T-6, T-11 |
| Tương thích Đa nền tảng Mobile (iOS Safari, Android) & Desktop (macOS, Windows) | Mở khoá `AudioContext`/autoplay 1 chạm, `playsInline`/`webkit-playsinline`, điều khiển khoá màn hình `navigator.mediaSession`, `100dvh` + `safe-area-inset` và nhận diện thông minh `getDisplayMedia` trên máy tính vs điện thoại | Tự động nhận diện nền tảng khi vào trang chủ & phòng nghe | `src/client/lib/platformAudio.ts`, `src/client/features/player/`, `src/client/features/comms/`, `src/client/App.tsx` | `npx vitest run tests/client/platform/crossPlatformMobile.test.tsx` | T-7 |
| Ứng dụng PWA cài ra Màn hình chính (`manifest.webmanifest` + `sw.js`) | Cài ra màn hình chính Android/iOS/Windows/macOS mở độc lập như app thật (`standalone`), Service Worker cache app-shell an toàn & nút `📲 Cài App` (`beforeinstallprompt` + hướng dẫn 3 bước cho iOS Safari) | Nút `📲 Cài App` trên thanh đầu trang, `/manifest.webmanifest`, `/sw.js` | `index.html`, `src/client/main.tsx`, `public/manifest.webmanifest`, `public/sw.js`, `public/icons/`, `src/client/features/pwa/` | `npx vitest run tests/client/pwa/pwaInstallAndSw.test.tsx` | T-9, T-11 |
| Thư viện bền vững, Playlist (Shuffle/Loop) & Thống kê `"Đã nghe X lần"` | Lưu bài hát/playlist bền vững trên IndexedDB + `localStorage` (mở lại lần sau còn nguyên + đồng bộ P2P trong phòng), phát Tuần tự / Shuffle / Loop, tự đếm `"Đã nghe X lần"` + Bảng xếp hạng Top nghe nhiều & Xuất/Nhập JSON | Khung `Thư viện cá nhân & Playlist` trong phòng nghe | `src/client/features/library/`, `src/client/features/player/PlayerWorkspace.tsx` | `npx vitest run tests/client/library/musicLibraryAndPlaylists.test.tsx` | T-10, T-11 |
| CLI Kiểm chứng E2E Đa nền tảng, P2P Serverless & Phòng N người (`verify:ui`) | Chạy bản build thật kiểm chứng 3 kịch bản E2E (Desktop+iPhone+Android, Vercel Stateless P2P 64KB file share, và Phòng 3 người M5 đồng bộ 3 ngưỡng + phân quyền + PWA + Thư viện lưu sau reload) với 0 lỗi console & 6 ảnh PNG | `npm run verify:ui` | `scripts/verify-ui.mjs`, `e2e/listen-together.spec.ts`, `e2e/vercelStatelessServer.ts` | `npm run verify:ui` | T-5, T-8, T-11 |

## Cách chạy và kiểm tra

- Cài đặt: `npm install`
- Chạy app dev: `npm run dev`
- Build & chạy bản thật: `npm run build && npm start` (mặc định `http://localhost:3000`; `npm run build` tự tạo `dist/client/demo-tracks/*.wav` cho Vercel CDN)
- Chạy kiểm tra kiểu & unit test: `npm run typecheck && npm test` (15 test files, 84 tests)
- Chạy CLI kiểm chứng E2E toàn diện (3 kịch bản, đa thiết bị + P2P + 3 người nghe): `npm run verify:ui` (lưu 6 ảnh chụp tại `test-results/verify-ui/`, thoát khác 0 nếu có lỗi)

## Lưu ý / trạng thái cần biết

- Chạy lệnh `agrid` đặc quyền từ terminal bên ngoài các ô AgentGrid cần bật `"api": { "allowAnonymousOwner": true }` trong `settings.json` (mặc định `false`).
- Hợp đồng kiểu dữ liệu dùng chung tại `src/shared/types.ts`; context kết nối phòng thích ứng Socket.IO / WebRTC P2P tại `src/client/context/RoomContext.tsx`.
