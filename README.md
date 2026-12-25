# 🎧 Nghe Nhạc Chung — Studio Vinyl Lounge

**M17 (v1.17.0)** đổi mã phòng mới sang 8 ký tự ngẫu nhiên để người lạ không đoán được; link mời cũ vẫn dùng được. Thêm trang quyền riêng tư tiếng Việt (`/quyen-rieng-tu.html`) và tiếng Anh (`/privacy.html`), nâng Firebase lên bản 13.

Bản này cũng có thêm kiểu phòng **Phòng khách**, chọn ở màn hình đầu hoặc trong **Tiện ích → Giao diện**; kiểu cũ vẫn là mặc định và mỗi người tự chọn trên máy mình. Bạn bè ngồi trên ghế sofa, lời nhắn hiện trên đầu, bài hát hoặc video nằm trên TV. Đông hơn 5 người (4 trên điện thoại) thì những người còn lại đứng sau ghế, ai vừa nói hoặc nhắn sẽ được đổi lên ghế, và có danh sách tìm theo tên. Chạm vào ai để chỉnh tiếng riêng người đó, chạm vào mình để chọn hình: 12 con vật, ảnh Google hoặc ảnh từ máy.

**M16 (v1.16.0)** thêm nút **lặp lại một bài** cho cả phòng: bật lên thì bài đang phát lặp liên tục, tắt đi thì hàng chờ chạy tiếp. Khi máy chủ phòng mất mạng đột ngột, những người còn lại tự nối lại và giữ nguyên bài đang nghe. Link MP3 từ trang ngoài phát được trở lại qua proxy, và proxy chỉ cho âm thanh hoặc video đi qua.

**M15 (v1.15.0)** gom thanh tiêu đề thư viện vào một hàng và chia các nút Studio trong CommsPanel và VoiceChatBar thành ba nhóm gọn hơn. Trong phòng và trên bảng trắng, chọn **1x / 2x / 3x / 4x** để phóng to màn hình chia sẻ hoặc camera đã ghim, rồi kéo để xem từng góc. Nhấp đúp để phóng to hoặc đặt lại. Giữ Ctrl hoặc ⌘ khi cuộn để đổi mức zoom. Trong chế độ **Full**, chỉ cần cuộn. Nhấn Esc hoặc **Thu nhỏ** để trở về.

**M14 (v1.14.0)** hỗ trợ tối đa 6 camera cùng lúc. Chất lượng video tự điều chỉnh theo số camera đang bật. Bạn có thể xem mà không cần bật mic hoặc camera, kể cả khi vào phòng muộn. Khi chia sẻ màn hình, chọn **Rõ chữ (15fps)** cho tài liệu hoặc **Mượt (30fps)** cho video. Khi người khác bắt đầu trình bày, màn hình trước tự ngừng chia sẻ. Trong chế độ chia đôi của bảng trắng, dải video vẫn hiển thị để bạn theo dõi nhóm trong lúc nghe nhạc và trò chuyện.

**M13 (v1.13.0)** giữ thanh công cụ phòng trên một hàng từ 1024 đến 1920 px và gom hẹn giờ ngủ, giữ màn hình sáng vào menu ⚙️ Tiện ích. Khi đang thoại, bạn vẫn có thể đọc và gửi tin nhắn. Trình phát tự kết nối lại nếu luồng nhạc bị ngắt giữa bài. Ngưỡng phát hiện giọng nói (VAD) được hiệu chỉnh sau bước tự động điều chỉnh độ lợi (AGC) để giảm âm lượng nhạc đúng lúc có người nói.

**Nghe Nhạc Chung** là ứng dụng web phòng nghe nhạc đồng bộ thời gian thực kết hợp trò chuyện văn bản và đàm thoại giọng nói trực tiếp (**WebRTC P2P Voice Chat**). Hai hoặc nhiều người trên **Máy tính (Windows, macOS)** hay **Điện thoại (iPhone/iPad Safari, Android Chrome)** có thể vào chung một phòng chỉ bằng một đường dẫn mời siêu gọn `/r-7k2` (tương thích ngược cả `?room=...`), cùng thưởng thức bài nhạc khớp từng nhịp, chia sẻ tệp nhạc trực tiếp ngang hàng (P2P), thả cảm xúc và trò chuyện như đang ngồi chung trong một phòng thu ấm cúng.

Ứng dụng hoạt động độc lập **100% miễn phí**, không cần đăng ký tài khoản, hỗ trợ cả **máy chủ Node.js/Socket.IO truyền thống** lẫn **triển khai Serverless 0 chi phí trên Vercel (WebRTC DataChannel P2P)** mà không yêu cầu bất kỳ API key hay cơ sở dữ liệu trả phí nào.

---

## ☁️ Triển khai lên Vercel (1-Click & Tích hợp GitHub — 0 chi phí)

Ứng dụng đã được cấu hình sẵn chuẩn **Vercel Fluid Compute (`vercel.json` + `api/*.ts`)** kết hợp bộ điều phối phòng nghe **WebRTC P2P (`PeerJS` `RTCDataChannel`)** để hoạt động hoàn toàn không cần RAM lưu trạng thái hay ổ đĩa trên máy chủ.

### Cách 1: Triển khai 1-Click lên Vercel
Nhấn nút bên dưới để sao chép và triển khai trực tiếp kho mã nguồn lên tài khoản Vercel miễn phí (Hobby):

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fm2mhung%2FNghenhacchung&project-name=nghe-nhac-chung&repository-name=nghe-nhac-chung)

### Cách 2: Kết nối GitHub tự động CI/CD với Vercel
1. Đẩy mã nguồn lên GitHub repository của bạn (ví dụ: `https://github.com/m2mhung/Nghenhacchung`).
2. Đăng nhập [vercel.com/new](https://vercel.com/new) → chọn **Import Git Repository** → chọn repo `Nghenhacchung`.
3. Giữ nguyên thông số tự động nhận diện từ `vercel.json`:
   - **Framework Preset**: `Other` / `Vite`
   - **Build Command**: `npm run build` *(tự kiểm tra kiểu TypeScript, đóng gói SPA vào `dist/client` và tổng hợp sẵn 3 bản nhạc `.wav` mẫu tĩnh vào `dist/client/demo-tracks/`)*
   - **Output Directory**: `dist/client`
4. *(Tuỳ chọn)* Biến môi trường nâng cao:
   - `VITE_ICE_SERVERS_JSON`: mảng JSON cấu hình máy chủ STUN/TURN tuỳ chỉnh nếu người dùng ở sau tường lửa doanh nghiệp nghiêm ngặt (mặc định đã tích hợp sẵn Google STUN miễn phí).
5. Nhấn **Deploy**! Mỗi lần bạn `git push origin main`, Vercel tự động build và phát hành phiên bản mới có sẵn chứng chỉ **HTTPS** (cần thiết cho Micro WebRTC Voice Chat & PWA trên điện thoại).

### Kiến trúc Serverless P2P hoạt động như thế nào trên Vercel?
- Khi trình duyệt mở trang trên Vercel, `GET /api/health` trả về `{ ok: true, mode: "serverless", transport: "p2p" }` → ứng dụng tự động chuyển sang **`P2PSocketAdapter`** (hoặc có thể ép chế độ qua `?transport=p2p` / `?transport=p2p-local`).
- Người đầu tiên vào `?room=<mã-phòng>` đóng vai trò **Host Coordinator** ngay trên trình duyệt; bạn bè mở cùng link mời sẽ ghép nối trực tiếp qua **`RTCDataChannel`**. Nếu Host rời phòng, thành viên vào sớm nhất còn lại tự động kế nhiệm Host mà không làm gián đoạn bài nhạc đang phát.
- **Chia sẻ tệp nhạc cục bộ P2P (64KB Chunked Streaming)**: khi tải tệp `.mp3`/`.wav`/`.m4a` từ máy cá nhân lên phòng P2P (tối đa `25MB`), tệp được cắt thành từng mảnh `64KB` truyền thẳng qua `RTCDataChannel` sang trình duyệt của bạn cùng phòng để tái tạo `Blob URL` phát đồng bộ mà không chạm ổ đĩa máy chủ.
- Các hàm Serverless `api/resolve-link.ts` và `api/proxy-audio.ts` (có ghim DNS chống SSRF + hỗ trợ `HTTP Range 206`) chạy trên Node.js Fluid Compute giúp giải mã metadata YouTube/SoundCloud và phát luồng âm thanh mượt mà.

---

## ✨ Tính năng nổi bật

### 1. Đa nguồn phát nhạc & Đồng bộ thời gian thực
- **Đồng bộ theo đồng hồ chuẩn (NTP-style Clock Sync)**: tự động đo độ trễ khứ hồi (`RTT`) và độ lệch đồng hồ, đồng bộ mọi thao tác `Phát`, `Tạm dừng`, `Tua (Seek)`, `Chuyển bài` và tự động bù độ trôi (`> 0.65s`).
- **YouTube & YouTube Music**: hỗ trợ dán link `youtube.com/watch?v=...`, `youtu.be/...`, `music.youtube.com/watch?v=...`, `youtube.com/shorts/...`.
- **SoundCloud**: hỗ trợ dán link bài nhạc trên `soundcloud.com/...` qua SoundCloud Widget API và oEmbed metadata (có chế độ dự phòng khi ngoại tuyến).
- **Link tệp âm thanh trực tiếp (Direct Audio URL)**: phát mượt các định dạng `.mp3`, `.wav`, `.m4a`, `.ogg`, `.aac`, `.flac` thông qua bộ **Audio Stream Proxy chống SSRF** hỗ trợ HTTP `Range` (`206 Partial Content`).
- **Tải tệp nhạc từ thiết bị (Local File Upload)**: tải tệp âm thanh lên phòng nghe (`30MB` ở chế độ máy chủ Express hoặc truyền trực tiếp từng mảnh `64KB` qua P2P tối đa `25MB` trên Vercel).
- **Nhạc mẫu tích hợp sẵn (Demo Tracks)**: tạo sẵn 3 bản nhạc WAV giai điệu stereo để kiểm thử tức thì mà không cần Internet.
- **Phát âm thanh trực tiếp từ Tab trình duyệt (Desktop Tab Audio Stream)**: chia sẻ luồng âm thanh trực tiếp qua WebRTC từ bất kỳ tab trình duyệt máy tính nào tới mọi thành viên trong phòng (kể cả người nghe trên điện thoại).

### 2. Đàm thoại Voice Chat, Auto-Ducking & Trò chuyện
- **WebRTC P2P Voice Chat**: đàm thoại giọng nói trực tiếp ngang hàng giữa các thành viên với khử tiếng vọng (`echoCancellation`), khử nhiễu (`noiseSuppression`), nút tắt/bật micro (`Mute`), tắt/bật loa (`Deafen`) và đèn báo hiệu khi có người đang nói.
- **Tự động làm dịu nhạc nền (Auto-Ducking)**: tự động hạ nhẹ âm lượng nhạc nền khi có người trong phòng cất tiếng nói và mượt mà khôi phục âm lượng ban đầu khi ngừng nói, đi kèm thanh trượt âm lượng Nhạc và Giọng nói độc lập.
- **Trò chuyện văn bản & Thả cảm xúc (Text Chat & Floating Reactions)**: nhắn tin tức thời trong phòng, thông báo hệ thống khi có thành viên vào/rời phòng và hiệu ứng biểu tượng cảm xúc bay lên màn hình.

### 3. Tương thích Đa nền tảng (Desktop + Mobile iOS/Android) & PWA
- **Tối ưu hoá iPhone/iPad Safari & Android Chrome**:
  - Tự động mở khoá `AudioContext` / `webkitAudioContext` và phát inline (`playsInline` / `webkit-playsinline`) ngay cú chạm đầu tiên khi vào phòng.
  - Đồng bộ màn hình khoá, tai nghe AirPods và phím cứng âm thanh qua **`navigator.mediaSession`** (`play`, `pause`, `nexttrack`, `seekto`).
  - Hỗ trợ khung nhìn `100dvh`, vùng an toàn tai thỏ / thanh điều hướng (`safe-area-inset-*`), vùng chạm chuẩn `>= 44px` và nhận diện thông minh tính năng chia sẻ Tab giữa Máy tính và Điện thoại.
- **Bố cục Zero-Unmount (Không ngắt nhạc/mic khi chuyển tab trên điện thoại)**:
  - **Máy tính (`>= 1024px`)**: hiển thị song song 2 cột (`~62%` Trình phát & Hàng chờ bên trái, `~38%` Voice Chat & Trò chuyện bên phải).
  - **Điện thoại (`< 1024px`)**: chuyển đổi tức thì giữa tab `🎵 Nghe nhạc` và `💬 Trò chuyện & Voice` bằng lớp hiển thị CSS, **tuyệt đối không gỡ (unmount)** thẻ `<audio>`, iframe nhạc hay kết nối WebRTC Voice.
- **Cài đặt như App độc lập (PWA)**: đi kèm `manifest.webmanifest`, bộ biểu tượng đầy đủ, `sw.js` và hướng dẫn thêm vào Màn hình chính trên iOS/Android/Desktop.

---

## Phát nhạc chạy nền & Màn hình khoá (Background Playback & Giới hạn trình duyệt)

| Nguồn phát | Android Chrome / PWA | iOS Safari / PWA | Máy tính |
|---|---|---|---|
| MP3, WAV, tệp tải lên hoặc chia sẻ P2P | Tiếp tục khi đổi ứng dụng hoặc tắt màn hình | Tiếp tục qua trình phát audio đã mở khoá bằng thao tác chạm | Tiếp tục khi đổi tab hoặc thu nhỏ cửa sổ |
| YouTube | Chạy nền khi lấy được luồng audio trực tiếp (lớp 2) | Chạy nền khi lấy được luồng audio trực tiếp (lớp 2) | Phát nền trong tab. Bấm **🎧 Chạy nền** để ưu tiên audio trực tiếp |
| SoundCloud công khai | Chạy nền qua luồng MP3 trực tiếp (lớp 2) nếu khả dụng | Chạy nền qua luồng MP3 trực tiếp (lớp 2) nếu khả dụng | Phát nền trong tab. Có thể bật ưu tiên audio trực tiếp |
| Âm thanh tab trực tiếp / Voice Chat | Có thể nghe khi kết nối WebRTC còn hoạt động | Có thể gián đoạn khi khoá màn hình lâu | Có thể chia sẻ và nghe nếu trình duyệt hỗ trợ và máy còn thức |

Khi hệ điều hành hỗ trợ MediaSession, có thể phát, tạm dừng, tua và đổi bài bằng nút trên màn hình khoá hoặc tai nghe. Sau cuộc gọi, nút Phát có thể khôi phục âm thanh cục bộ về vị trí đang phát của phòng. Máy chủ Socket.IO hoặc máy chủ phòng P2P tự chuyển sang bài kế tiếp khi biết thời lượng và vẫn hoạt động. Mở menu phòng để bật **🔆 Giữ sáng màn hình** trên trình duyệt có Screen Wake Lock.

### Giới hạn của trình duyệt và hệ điều hành

- **🎬 Khung nhúng** nghĩa là trình phát đã dùng iframe. Trên điện thoại, iframe có thể dừng khi khoá màn hình hoặc chuyển ứng dụng. YouTube có thể chặn trích xuất audio từ IP trung tâm dữ liệu. SoundCloud Go+ hoặc nguồn chỉ có HLS được DRM bảo vệ có thể thiếu luồng MP3 trực tiếp.
- Trình duyệt di động thường thiếu `getDisplayMedia` để phát âm thanh từ tab cho phòng. iOS WebKit có thể treo kết nối WebRTC của âm thanh tab hoặc Voice Chat sau vài phút khoá sâu. Điều này cũng có thể làm chậm việc chuyển bài nếu máy chủ phòng P2P bị hệ điều hành treo.
- Hệ điều hành có thể thu hồi Wake Lock khi ẩn trang hoặc tiết kiệm pin. Ứng dụng sẽ thử lấy lại khi trang hiện trở lại.

## Bảng trắng tương tác & Họp nhóm (Collaborative Whiteboard — Milestone M12)

Vạch màu trên nút **Bút** cho biết màu mực đang dùng. Chọn một ô màu nhanh trên thanh công cụ hoặc mở **🎨 Màu** để chọn trong toàn dải màu. Để dùng đúng một màu, nhập mã HEX `#RRGGBB` (ví dụ `#ff00aa`) rồi nhấn **Enter** hoặc **Chọn màu**. Trình duyệt lưu tối đa 8 màu tùy chỉnh gần nhất trong **Màu gần đây** để bạn dùng lại. Nhấn **Esc** để đóng bảng màu và tiếp tục vẽ.

- Trên máy tính, **Split-View** đặt bảng vẽ bên trái và cột chat bên phải. Bạn có thể gửi tin nhắn, thả cảm xúc và ghim tệp từ chat lên bảng. Kéo vạch phân cách để đổi độ rộng hoặc nhấp đúp để khôi phục kích thước ban đầu.
- Khi thu gọn chat, nút chat hiện số tin chưa đọc. Chọn thông báo xem trước để mở lại cuộc trò chuyện. Trên màn hình dưới 1024 px, ngăn chat mặc định đóng và trượt lên trên bảng khi bạn chạm nút chat.
- Thanh công cụ gọn trong **hai hàng**. Vào Voice và bật hoặc tắt mic ngay trên bảng mà không cần quay về phòng nghe.

Mở **🎨 Bảng trắng** trong phòng nghe rồi chọn **📢 Chia sẻ cho cả phòng** để bảng tự mở trên máy của mọi người. Người tham gia có thể thu nhỏ bảng và mở lại từ thông báo trong phòng. Nhạc và Voice Chat vẫn tiếp tục chạy.

- Vẽ bằng chuột, ngón tay hoặc bút cảm ứng có nhận lực nhấn. Bật **Chỉ bút cảm ứng** để tì tay lên màn hình mà không tạo nét thừa. Dùng hình khối, mũi tên và bút laser để trình bày sơ đồ trên nhiều trang, rồi lưu từng trang dưới dạng PNG.
- Thêm thẻ **💡 Ý tưởng**, **❓ Thắc mắc** hoặc **💬 Ý kiến**. Cả nhóm có thể bình chọn ngay cả khi người chia sẻ khoá bảng. Nhập câu trả lời, lưu để đánh dấu **Đã giải đáp**, rồi chọn **Đẩy sang Biên bản** để lưu nội dung vào bản chép lời.
- Gửi tài liệu hoặc ảnh tối đa **25 MB mỗi tệp** bằng nút 📎 trong chat hoặc trên bảng. Xem trước ảnh trong chat, mở **📁 Kho file** để lọc, tải về hoặc ghim tài liệu lên bảng.

Cả bảng và tệp đều dùng được với Socket.IO và Vercel Serverless P2P. Ở chế độ P2P, trình duyệt truyền tệp qua WebRTC theo từng phần 64 KB. Người vào sau nhận lại các trang bảng và tệp từ máy chủ phòng đang kết nối.

## Khử ồn mic và cân bằng tiếng nói theo thời gian thực (Rust → WebAssembly AudioWorklet — Milestone M11)

Khi vào Voice, mic mặc định được xử lý ngay trên thiết bị trước khi gửi qua WebRTC. Bạn có thể bật hoặc tắt **Khử ồn** trong thanh Voice hoặc bảng trắng mà không cần rời cuộc gọi. Hai nút dùng chung trạng thái và trình duyệt ghi nhớ lựa chọn. Nhãn **Rust WASM** cho biết bộ xử lý đang hoạt động. Nếu trình duyệt không tải được AudioWorklet, cuộc gọi dùng mic gốc.

Nhân Rust `#![no_std]` lọc tiếng trầm dưới 85 Hz, giảm nhiễu bằng bộ lọc Wiener thích ứng và tự cân bằng âm lượng (AGC) khi phát hiện giọng nói. Bộ giới hạn đầu ra (soft-knee limiter) giữ đỉnh ở −1 dBFS. WASM chạy đơn luồng trong AudioWorklet, không phát sinh chi phí xử lý trên máy chủ và không cần bật COOP/COEP nên không ảnh hưởng đến iframe YouTube hay SoundCloud.

Chạy `npm run build:wasm` để biên dịch lại nhân Rust. Khi cài đặt, service worker lưu sẵn `/assets/voice-dsp.wasm` và `/assets/voice-dsp-worklet.js`.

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
Kiểm tra kiểu TypeScript, đóng gói giao diện React SPA, sinh các tệp WAV mẫu tĩnh và khởi chạy máy chủ hợp nhất:
```bash
npm run build && npm start
```
- Mặc định máy chủ lắng nghe tại `http://0.0.0.0:3000` (`http://localhost:3000`).
- Có thể tuỳ chỉnh cổng bằng biến môi trường `PORT` (ví dụ trên PowerShell: `$env:PORT=4000; npm start`, hoặc trên macOS/Linux: `PORT=4000 npm start`).

---

## 🌐 Hướng dẫn 2 người nghe nhạc chung

### Cách 1: Qua Vercel HTTPS (Nhanh nhất cho cả Máy tính & Điện thoại — Khuyên dùng)
Sau khi triển khai lên Vercel (xem mục **Triển khai lên Vercel** ở đầu tài liệu):
1. Mở địa chỉ `https://<ten-du-an>.vercel.app`, nhập biệt danh và bấm **"Tạo phòng nghe nhạc mới"**.
2. Bấm **"Sao chép link mời"** hoặc mở **"Mã QR"** (`https://<ten-du-an>.vercel.app/r-7k2m9qxd`) và gửi qua Zalo/Messenger/iMessage hoặc quét camera điện thoại.
3. Bạn bè mở link, nhập biệt danh và chạm **"Vào phòng & Bật âm thanh"** là cả hai nghe nhạc đồng bộ và đàm thoại Voice Chat ngay!

### Cách 2: Tự chạy máy chủ cục bộ qua Internet Tunnel (Cloudflare Tunnel / ngrok)
1. Khởi chạy ứng dụng: `npm run build && npm start`
2. Mở đường hầm HTTPS miễn phí trỏ vào cổng `3000`:
   ```bash
   cloudflared tunnel --url http://localhost:3000
   # hoặc: ngrok http 3000
   ```
3. Truy cập URL `https://...` được cấp, tạo phòng và gửi link `?room=...` cho bạn bè.

### Cách 3: Hai thiết bị trong cùng mạng Wi-Fi / LAN
1. Trên máy chủ chạy `npm run build && npm start`.
2. Xem địa chỉ IP nội bộ của máy chủ (`ipconfig` trên Windows hoặc `ip a` / `ifconfig` trên Linux/macOS — ví dụ `192.168.1.25`).
3. Mở `http://192.168.1.25:3000` trên máy tính và gửi link `http://192.168.1.25:3000/?room=<mã-phòng>` cho điện thoại/máy tính thứ hai trong cùng Wi-Fi (nếu cần bật Micro Voice Chat trên thiết bị khác `localhost`, hãy ưu tiên HTTPS ở Cách 1 hoặc Cách 2).

---

## 🧪 Kiểm thử & Kiểm chứng tự động

| Lệnh | Mô tả |
|---|---|
| `npm run typecheck` | Kiểm tra tĩnh toàn bộ kiểu dữ liệu TypeScript (`tsc --noEmit`). |
| `npm run build` | Kiểm tra kiểu, đóng gói SPA vào `dist/client` và sinh các bản nhạc WAV tĩnh vào `dist/client/demo-tracks/`. |
| `npm test` | Chạy toàn bộ bộ kiểm thử đơn vị & tích hợp máy chủ, hàm Vercel `api/*.ts`, P2P adapter, PWA và đa nền tảng bằng Vitest (`vitest run`). |
| `npm run verify:ui` | Cổng kiểm chứng E2E thực tế bằng Playwright Chromium: kiểm tra tĩnh `vercel.json` + `api/*.ts` + `dist/client/demo-tracks/*.wav`, chạy kịch bản **Desktop (`1280x800`) + Mobile iPhone (`390x844`) + Android (`412x915`)** (đồng bộ nhạc, tua, chat, thả cảm xúc, Voice WebRTC, chuyển tab không ngắt luồng) và kịch bản **Serverless P2P (`?transport=p2p-local` qua `RTCDataChannel` + chia sẻ file `.wav` từng mảnh 64KB)**, xác nhận `0` lỗi console/pageerror và lưu ảnh chụp tại `test-results/verify-ui/`. |

---

## 📁 Cấu trúc thư mục chính

```text
api/                             # Các hàm Vercel Serverless Fluid Compute (health, demo-tracks, rooms, resolve-link, proxy-audio)
vercel.json                      # Cấu hình build, thư mục xuất dist/client & định tuyến SPA trên Vercel
public/                          # PWA manifest.webmanifest, Service Worker sw.js & bộ biểu tượng ứng dụng
src/
  shared/types.ts                # Hợp đồng kiểu dữ liệu REST & Socket/P2P dùng chung
  server/                        # Máy chủ Express + Socket.IO, Link Resolver, Audio Proxy chống SSRF & nhạc WAV mẫu
  client/
    App.tsx                      # Màn hình vào phòng (?room=) & bố cục Studio Vinyl Lounge đáp ứng (Zero-Unmount)
    context/RoomContext.tsx      # Kết nối thích ứng (Socket.IO / WebRTC P2P), đồng bộ NTP & trạng thái phòng
    transport/                   # P2P Virtual Socket (PeerJS & Local RTCDataChannel), bầu lại Host & truyền file 64KB chunks
    lib/platformAudio.ts         # Mở khoá âm thanh iOS/Android, MediaSession màn hình khoá & nhận diện nền tảng
    features/player/             # Trình phát đa nguồn, thanh tua đồng bộ & hàng chờ bài hát
    features/comms/              # Trò chuyện văn bản, thả cảm xúc, WebRTC Voice Chat & chia sẻ âm thanh Tab
    features/pwa/                # Cài đặt ứng dụng PWA & đăng ký Service Worker
e2e/                             # Kịch bản kiểm chứng E2E đa trình duyệt Desktop + Mobile & máy chủ giả lập Vercel Stateless
scripts/                         # CLI verify-ui.mjs & trình tạo tệp nhạc WAV tĩnh cho Vercel CDN
tests/                           # Bộ kiểm thử tự động máy chủ, hàm Vercel, trình phát, giao tiếp, P2P, Mobile & PWA
```
