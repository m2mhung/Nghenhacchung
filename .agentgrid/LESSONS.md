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
  1. Nếu thay đổi tài nguyên app-shell / UI tĩnh liên quan tới PWA cache, nhớ yêu cầu worker tăng phiên bản `CACHE_NAME` trong `public/sw.js` để trình duyệt đã cài PWA xoá cache cũ ngay lập tức.
  2. Ngay sau bước `git push origin main` (đã qua kiểm định độc lập + quét sạch 0 secret), chạy `npx --no-install vercel --prod --yes` để đồng bộ bản Production mới nhất lên `https://nghenhacchung.vercel.app`.
  3. Kiểm chứng thực tế trực tiếp trên `https://nghenhacchung.vercel.app` (ví dụ gọi `/api/health`, `POST /api/rooms`, kiểm tra bundle/HTML live) đạt chuẩn 100% **trước** khi gửi báo cáo hoàn tất về Portfolio MOA.
