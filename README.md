# 🎧 Nghe Nhạc Chung — Studio Vinyl Lounge

**Nghe Nhạc Chung** là ứng dụng web phòng nghe nhạc đồng bộ thời gian thực kết hợp trò chuyện văn bản và đàm thoại giọng nói trực tiếp (**WebRTC P2P Voice Chat**). Hai hoặc nhiều người ở các thiết bị hay đường truyền khác nhau có thể vào chung một phòng chỉ bằng một đường dẫn mời `?room=...`, cùng thưởng thức bài nhạc khớp từng nhịp, thả cảm xúc và trò chuyện như đang ngồi chung trong một phòng thu ấm cúng.

Ứng dụng hoạt động độc lập **100% miễn phí**, không cần đăng ký tài khoản và không yêu cầu bất kỳ API key trả phí nào.

---

## ✨ Tính năng nổi bật

### 1. Đa nguồn phát nhạc & Đồng bộ thời gian thực
- **Đồng bộ theo đồng hồ máy chủ (NTP-style Clock Sync)**: tự động đo độ trễ khứ hồi (`RTT`) và độ lệch đồng hồ giữa từng trình duyệt với máy chủ qua Socket.IO, đồng bộ mọi thao tác `Phát`, `Tạm dừng`, `Tua (Seek)`, `Chuyển bài` và tự động bù độ trôi (`drift correction`).
- **YouTube & YouTube Music**: hỗ trợ dán link `youtube.com/watch?v=...`, `youtu.be/...`, `music.youtube.com/watch?v=...`, `youtube.com/shorts/...`.
- **SoundCloud**: hỗ trợ dán link bài nhạc trên `soundcloud.com/...` qua SoundCloud Widget API và oEmbed metadata (có chế độ dự phòng khi ngoại tuyến).
- **Link tệp âm thanh trực tiếp (Direct Audio URL)**: phát mượt các định dạng `.mp3`, `.wav`, `.m4a`, `.ogg`, `.aac`, `.flac` thông qua bộ **Audio Stream Proxy chống SSRF** có hỗ trợ HTTP `Range` (`206 Partial Content`) để tua nhanh và tránh lỗi chặn CORS.
- **Tải tệp nhạc từ máy tính (Local File Upload)**: tải trực tiếp tệp âm thanh từ thiết bị cá nhân lên phòng nghe (tối đa `30MB` mỗi tệp) để mọi người trong phòng cùng thưởng thức.
- **Nhạc mẫu tích hợp sẵn (Demo Tracks)**: tạo sẵn các bản nhạc WAV giai điệu stereo ngay trên máy chủ để kiểm thử tức thì mà không cần Internet.
- **Phát âm thanh trực tiếp từ Tab trình duyệt (Live Browser Tab Audio Stream)**: chia sẻ luồng âm thanh trực tiếp qua WebRTC từ bất kỳ tab trình duyệt nào (Spotify Web, Apple Music, Zing MP3, SoundCloud Go, v.v.) tới toàn bộ thành viên trong phòng.

### 2. Đàm thoại Voice Chat, Auto-Ducking & Trò chuyện
- **WebRTC P2P Voice Chat**: đàm thoại giọng nói trực tiếp ngang hàng giữa các thành viên với khử tiếng vọng (`echoCancellation`), khử nhiễu (`noiseSuppression`), nút tắt/bật micro (`Mute`), tắt/bật loa (`Deafen`) và đèn báo hiệu khi có người đang nói.
- **Tự động làm dịu nhạc nền (Auto-Ducking)**: tuỳ chọn tự động hạ nhẹ âm lượng nhạc nền khi có người trong phòng cất tiếng nói và mượt mà khôi phục âm lượng ban đầu khi ngừng nói, đi kèm thanh trượt âm lượng Nhạc và Giọng nói độc lập.
- **Trò chuyện văn bản & Thả cảm xúc (Text Chat & Floating Reactions)**: nhắn tin tức thời trong phòng, thông báo hệ thống khi có thành viên vào/rời phòng và hiệu ứng biểu tượng cảm xúc bay lên màn hình.

### 3. Vào phòng nhanh qua Link mời & Giao diện đáp ứng (Zero Unmount)
- **Chia sẻ phòng 1 chạm (`?room=<mã-phòng>`)**: nhấn **"Sao chép link mời"** để gửi đường dẫn `${origin}/?room=<mã-phòng>`, hoặc dán cả URL mời vào ô nhập mã phòng trên trang chủ để ứng dụng tự động tách mã phòng.
- **Tự động kết nối lại**: lưu biệt danh trên trình duyệt (`localStorage`), hiển thị thanh trạng thái màu hổ phách khi mạng chập chờn và tự động vào lại phòng + đồng bộ vị trí bài nhạc ngay khi có mạng trở lại.
- **Bố cục Studio Vinyl Lounge không ngắt luồng phát**:
  - **Máy tính (`>= 1024px`)**: hiển thị song song 2 cột (`~62%` Không gian phát nhạc & Hàng chờ ở bên trái, `~38%` Voice Chat & Trò chuyện ở bên phải).
  - **Điện thoại / Màn hình nhỏ (`< 1024px`)**: thanh chuyển đổi nhanh giữa `🎵 Nghe nhạc` và `💬 Trò chuyện & Voice` sử dụng lớp hiển thị CSS (`block` / `hidden lg:block`), **tuyệt đối không gỡ (unmount)** trình phát hay kết nối WebRTC khi chuyển tab.

---

## 🚀 Cài đặt & Khởi chạy trên máy cục bộ

### Yêu cầu hệ thống
- **Node.js** `>= 20` và **npm**

### 1. Cài đặt thư viện
```bash
npm install
```

### 2. Chạy chế độ phát triển (Development)
Khởi động đồng thời máy chủ Express + Socket.IO và Vite HMR trên cùng một cổng:
```bash
npm run dev
```
Mở trình duyệt tại: `http://localhost:3000`

### 3. Đóng gói & Chạy bản chính thức (Production)
Kiểm tra kiểu TypeScript, đóng gói giao diện React SPA và khởi chạy máy chủ hợp nhất trên một tiến trình duy nhất:
```bash
npm run build && npm start
```
- Mặc định máy chủ lắng nghe tại `http://0.0.0.0:3000` (`http://localhost:3000`).
- Có thể tuỳ chỉnh cổng bằng biến môi trường `PORT` (ví dụ trên PowerShell: `$env:PORT=4000; npm start`, hoặc trên macOS/Linux: `PORT=4000 npm start`).

---

## 🌐 Hướng dẫn 2 người nghe nhạc chung (Qua LAN hoặc Internet Tunnel)

### Cách 1: Hai máy ở xa qua Internet Tunnel (HTTPS — Khuyên dùng)
Để trình duyệt cấp quyền **Micro (WebRTC Voice Chat)** và **Chia sẻ âm thanh Tab** trên các thiết bị từ xa (yêu cầu ngữ cảnh bảo mật HTTPS), hãy mở một đường hầm HTTPS miễn phí trỏ vào cổng `3000`:

#### Dùng Cloudflare Tunnel (nhanh, miễn phí, không cần đăng ký)
1. Khởi chạy ứng dụng ở một cửa sổ dòng lệnh:
   ```bash
   npm run build && npm start
   ```
2. Ở cửa sổ dòng lệnh thứ hai, chạy `cloudflared`:
   ```bash
   cloudflared tunnel --url http://localhost:3000
   ```
3. Truy cập đường dẫn HTTPS được cấp (ví dụ `https://ten-ngau-nhien.trycloudflare.com`), nhập biệt danh và bấm **"Tạo phòng nghe nhạc mới"**.
4. Trên thanh tiêu đề phòng, bấm **"Sao chép link mời"** để nhận đường dẫn dạng:
   ```text
   https://ten-ngau-nhien.trycloudflare.com/?room=phong-ab12cd
   ```
5. Gửi đường dẫn này cho bạn bè. Người nhận chỉ cần mở link, điền biệt danh rồi nhấn **"Vào phòng `phong-ab12cd` & Bật âm thanh"** (hoặc dán thẳng đường dẫn mời vào ô mã phòng) là cả hai thiết bị lập tức đồng bộ nhạc và bật Voice Chat được ngay!

#### Dùng ngrok (lựa chọn thay thế)
```bash
ngrok http 3000
```
Mở URL `https://xxxx.ngrok-free.app` được cấp và chia sẻ link `?room=...` tương tự như trên.

### Cách 2: Hai máy trong cùng mạng Wi-Fi / LAN
1. Trên máy chủ chạy `npm run build && npm start`.
2. Xem địa chỉ IP nội bộ của máy chủ (`ipconfig` trên Windows hoặc `ip a` / `ifconfig` trên Linux/macOS — ví dụ `192.168.1.25`).
3. Người tạo phòng mở `http://192.168.1.25:3000` (hoặc `http://localhost:3000`), tạo phòng và gửi link `http://192.168.1.25:3000/?room=<mã-phòng>` cho máy thứ hai trong cùng mạng Wi-Fi.
   > **Lưu ý**: Nghe nhạc đồng bộ và chat văn bản hoạt động trực tiếp qua `http://<IP-LAN>:3000`. Nếu muốn dùng thêm Micro Voice Chat trên trình duyệt từ máy khác `localhost`, hãy ưu tiên dùng HTTPS qua Cloudflare Tunnel / ngrok ở Cách 1.

---

## 🧪 Kiểm thử & Kiểm chứng tự động

| Lệnh | Mô tả |
|---|---|
| `npm run typecheck` | Kiểm tra tĩnh toàn bộ kiểu dữ liệu TypeScript (`tsc --noEmit`). |
| `npm run build` | Kiểm tra kiểu và đóng gói ứng dụng giao diện sang `dist/client`. |
| `npm test` | Chạy toàn bộ bộ kiểm thử đơn vị & tích hợp máy chủ + giao diện bằng Vitest (`vitest run`). |
| `npm run verify:ui` | Chạy kịch bản kiểm chứng thực tế đa trình duyệt (Playwright): khởi chạy app thật trên cổng tạm, mở song song 2 trình duyệt độc lập kiểm tra tạo phòng, vào phòng qua link `?room=`, đồng bộ phát/tua nhạc, trò chuyện và kết nối WebRTC Voice P2P, chụp ảnh màn hình lưu kết quả. |

---

## 📁 Cấu trúc thư mục chính

```text
src/
  shared/types.ts              # Hợp đồng kiểu dữ liệu REST & Socket.IO dùng chung
  server/
    index.ts                   # Máy chủ Express + HTTP + Socket.IO & phục vụ tệp tĩnh
    roomStore.ts               # Quản lý trạng thái phòng, hàng chờ, đồng bộ phát nhạc & signaling
    linkResolver.ts            # Giải mã link YouTube, SoundCloud, Audio trực tiếp & oEmbed
    audioProxy.ts              # Proxy truyền tải luồng âm thanh hỗ trợ HTTP Range & chống SSRF
    demoTracks.ts              # Khởi tạo các bản nhạc WAV mẫu giai điệu stereo
  client/
    App.tsx                    # Màn hình vào phòng (?room=) & bố cục Studio Vinyl Lounge đáp ứng
    index.css                  # Cấu hình Tailwind CSS & hiệu ứng giao diện phòng thu
    context/RoomContext.tsx    # Kết nối Socket.IO, đồng bộ đồng hồ NTP & trạng thái phòng
    features/player/           # Trình phát đa nguồn, thanh tiến trình đồng bộ & hàng chờ bài hát
    features/comms/            # Trò chuyện văn bản, thả cảm xúc, WebRTC Voice Chat & Tab Audio
tests/
  server/                      # Kiểm thử máy chủ, Link Resolver, Audio Proxy & đồng bộ Socket.IO
  client/                      # Kiểm thử giao diện phòng nghe, trình phát & giao tiếp
```
