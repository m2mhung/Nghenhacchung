# Bài học kinh nghiệm dự án (LESSONS)

Mọi worker và checker đọc file này trước khi bắt đầu làm hoặc kiểm ticket.

## 1. Tránh lỗi `EPERM` trên `dist/` và `test-results/` giữa các phiên Windows khác quyền (Elevated vs Non-Elevated)
- **Vấn đề gặp phải (lặp lại ở T-5, T-7, T-8, T-11, T-12):** Khi worker chạy trong phiên quyền cao (`BUILTIN\Administrators`) và chạy `npm run build` hoặc `npm run verify:ui`, thư mục `dist/` và `test-results/` (được gitignore) thuộc sở hữu `Administrators`. Khi checker chạy ở phiên user thường không nâng quyền, bước `emptyOutDir` của Vite (`fs.rmSync('dist/client/assets')`) bị lỗi `EPERM: Permission denied`.
- **Cách phòng tránh bắt buộc:**
  1. **Đối với Worker:** Sau khi đính kèm xong bằng chứng (`agrid ticket evidence ...`) và trước khi chạy `agrid ticket submit`, hãy xoá sạch thư mục tạm `dist/` (và `test-results/` sau khi đã đính kèm ảnh vào `.agentgrid/evidence/`) từ chính phiên của worker để worktree sạch hoàn toàn cho checker!
  2. **Đối với Checker:** Nếu gặp `EPERM` trên thư mục build bị khoá quyền trong worktree, không sửa ACL; có thể kiểm chứng `npm run build` & `npm run verify:ui` trên bản `git clone` cục bộ sạch đúng mã commit `HEAD` của nhánh đang kiểm.

## 2. Mở khoá âm thanh & Chống race khi chuyển bài trên iOS Safari / Standalone PWA
- **Vấn đề gặp phải (T-14):**
  1. WebKit trên iOS chặn tự phát tiếng trong cross-origin `<iframe>` (như YouTube) nếu lệnh `playVideo()` chạy *sau* `await` mạng hoặc nếu `<iframe>` bị xoá/tạo lại hay di chuyển vị trí trong cây DOM (`appendChild` làm reload iframe).
  2. Khi dùng kiến trúc 2 lớp (probe bất đồng bộ `/api/youtube-audio` trước khi fallback sang singleton `YT.Player`), nếu không `pauseVideo()` và ngắt trạng thái lớp `iframe` cũ **đồng bộ** trước khi `await fetch(...)`, bài cũ trong singleton có thể chạm `ENDED (0)` giữa lúc đang probe và bắn sự kiện kết thúc giả làm nhảy cóc bài mới.
- **Nguyên tắc:**
  - Mọi lệnh mở khoá `AudioContext.resume()`, `<audio playsInline>.play()` và `ytPlayer.playVideo()` phải gọi **đồng bộ ngay trong call-stack sự kiện chạm (`click`/`touchend`) trước bất kỳ `await` nào**, và giữ nguyên một instance player cố định không reparent DOM.
  - Khi nạp bài mới (`load()`), luôn đặt lại trạng thái lớp đang chạy và `pause()` đồng bộ nguồn phát cũ trước mọi bước `await` mạng; đồng thời luôn chạy E2E chuyển bài với `--repeat-each=12` để bắt lỗi race thời gian.

## 3. Đồng bộ kiểu toàn cục `Window` khi chạy nhiều nhánh song song
- **Vấn đề gặp phải (T-6 + T-7):** Hai nhánh song song cùng khai báo `declare global { interface Window { __nncResolveP2PAudioUrl?: ... } }` với kiểu trả về lệch nhau (`string` vs `string | null | undefined`) gây lỗi `TS2717` khi gộp.
- **Nguyên tắc:** Chỉ khai báo mở rộng `Window` tại một nơi chuẩn hoặc dùng đúng chữ ký đã có trong codebase, không khai báo trùng lặp khác kiểu.

## 4. Đồng bộ Vercel Production CLI & Nâng `CACHE_NAME` Service Worker khi được uỷ quyền đẩy Live
- **Vấn đề gặp phải (sau T-17):** Dự án Vercel Production (`novia12/nghe-nhac-chung` → `https://nghenhacchung.vercel.app`) **không** tự động build qua GitHub webhook từ `m2mhung/Nghenhacchung.git` mà triển khai qua Vercel CLI cục bộ (`npx --no-install vercel --prod --yes`, tài khoản đã đăng nhập sẵn). Nếu chỉ chạy `git push origin main` mà không deploy Vercel CLI thì trang live vẫn phục vụ bundle cũ.
- **Quy tắc vận hành bắt buộc cho PM (khi có yêu cầu mới của Owner được uỷ quyền đẩy live):**
  1. **Tự động nâng số `version` trong `package.json` theo Milestone / bản vá (`1.<milestone>.<patch>`, ví dụ M7 = `1.7.0`, bản vá = `1.7.1`, M8 = `1.8.0`)** đồng bộ với tăng phiên bản `CACHE_NAME` trong `public/sw.js` để góc dưới phải màn hình (`AppVersionBadge`: `v1.x.y · <commit> · <giờ build>`) luôn thể hiện rõ ngay bản đang chạy trên web và trình duyệt đã cài PWA xoá cache cũ ngay lập tức.
  2. Ngay sau bước `git push origin main` (đã qua kiểm định độc lập + quét sạch 0 secret), chạy `npx --yes vercel --prod --yes` để đồng bộ bản Production mới nhất lên `https://nghenhacchung.vercel.app` (luôn giữ `.vercelignore` loại trừ `.agentgrid` và `rust` để Vercel CLI trên Windows không tải nhầm toolchain Rust cục bộ `>100MB` trong `.agentgrid/runtime/rust`).
  3. Kiểm chứng thực tế trực tiếp trên `https://nghenhacchung.vercel.app` (ví dụ gọi `/api/health`, `POST /api/rooms`, kiểm tra bundle/HTML live) đạt chuẩn 100% **trước** khi gửi báo cáo hoàn tất về Portfolio MOA.

## 5. Khôi phục `AVAudioSession` (`PlayAndRecord` → `Playback`) & Gain Phần Cứng sau khi Rời Voice Chat trên iOS Safari / PWA
- **Vấn đề gặp phải (T-26):**
  1. Trên iOS Safari / PWA WebKit (WebKit Bug `#230902` / `#236439`), gọi `getUserMedia({ audio })` khi vào Voice Chat chuyển phần cứng sang `AVAudioSessionCategoryPlayAndRecord` (định tuyến đàm thoại; WebRTC giữ loa ngoài khi còn kết nối). Khi bấm `"Rời Voice"`, việc đóng `RTCPeerConnection` và gọi `track.stop()` thả override loa ngoài nhưng WebKit vẫn kẹt trong `PlayAndRecord`, đẩy nhạc qua loa thoại nhỏ (`Receiver` / `-20dB`, âm lượng cảm nhận tụt ~90% dù thanh trượt UI và `audio.volume` vẫn báo `100%`).
  2. Khi rời Voice lúc không ai nói (`audioDuckingFactor === 1.0`), state không đổi nên adapter không gọi lại `setVolume`; hơn nữa C++ `HTMLMediaElement::setVolume` và `YT.Player.setVolume` bỏ qua lệnh trùng giá trị (`m_volume == vol`) nên không đẩy IPC cập nhật gain phần cứng sau khi đổi route âm thanh OS.
- **Nguyên tắc khắc phục 3 lớp bắt buộc:**
  1. **Chu kỳ W3C `navigator.audioSession.type` + `sharedAudioContext`:** Đặt `audioSession.type = 'play-and-record'` khi mở mic vào Voice; khi bấm `"Rời Voice"`, tắt `track.enabled = false` trước `track.stop()`, chờ `vadAudioCtx.close()`, ép chu kỳ `audioSession.type` `'auto'` → `'playback'` cả **đồng bộ ngay trong gesture chạm** (`'gesture-sync'`) lẫn ở các nhịp hậu đóng mic (`'post-settle'` + `90ms` / `260ms`), đồng thời `suspend()` → `resume()` + phát buffer tĩnh 1 mẫu trên `sharedAudioContext` để giải phóng khối `VPIO`. Luôn huỷ các timer hậu đóng (`cancelVoiceExitAudioRecovery()`) nếu người dùng bấm vào lại Voice ngay hoặc khi Sleep Timer tắt nguồn âm thanh.
  2. **Tái gắn luồng `<audio>` di động & Micro-nudge Gain phần cứng:** Khôi phục tức thì âm lượng không duck (`duckingFactor = 1.0`) ngay ở tick `0` không chờ React re-render; trên mobile/PWA đồng bộ nạp lại pipeline `<audio>` ở đúng `targetPositionSec` (có cờ chặn `onError` tạm thời để không rớt nhầm sang iframe) và luôn micro-nudge âm lượng (`vol - 0.01` → `vol` trên `<audio>`, `pct - 1` → `pct` kèm `unMute()` trên `YT.Player` / widget).


## 6. Bảo toàn mã hoá UTF-8 cho chuỗi tiếng Việt có dấu trên Windows PowerShell
- **Vấn đề gặp phải (T-34):** Khi ghi/sửa file TypeScript qua lệnh PowerShell không ép UTF-8 (`Set-Content` mặc định hoặc pipe không có `[Console]::InputEncoding = [Text.Encoding]::UTF8`), các dấu tiếng Việt như `'Hệ thống'`, `'Tự động chuyển bài tiếp theo'` bị biến thành dấu hỏi `U+003F` (`'H? th?ng'`), làm hỏng giao diện và lệch khoá dịch `i18n` `t()` dù `tsc` và unit test chỉ kiểm ID vẫn đạt.
- **Nguyên tắc bắt buộc:** Luôn dùng công cụ `edit_file` / `apply_patch` chuẩn UTF-8 hoặc `fs.writeFileSync(..., 'utf8')` trong Node.js, kiểm tra `git diff` không có ký tự `?` thay dấu tiếng Việt và luôn assert trực tiếp chuỗi tiếng Việt hiển thị cho người dùng trong bài test.
