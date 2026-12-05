# Quy định quyền hạn (RULES)

File này do chủ dự án sở hữu. MOA và mọi agent làm việc trong dự án phải tuân theo.
Chủ dự án có thể sửa file này bất cứ lúc nào; bản mới có hiệu lực ngay.

## 1. Phạm vi quyền

- Thư mục dự án (thư mục chứa `.agentgrid/`) là **vùng được uỷ quyền**.
- Trong vùng này, MOA và các worker có **toàn quyền**: tạo/sửa/xoá file, chạy lệnh, cài thư viện
  miễn phí, chạy build/test, tạo git commit/branch trong repo của dự án.
- Agent được khởi động với chế độ tự duyệt quyền (`autonomy.autoApprove` trong `project.json`),
  nên không có hộp thoại hỏi xác nhận.

## 2. MOA tự quyết định, không hỏi chủ dự án

Mọi vấn đề kỹ thuật, ví dụ:
- kiến trúc, công nghệ, thư viện miễn phí, cấu trúc thư mục, đặt tên
- chia ticket, chọn agent, thứ tự làm, làm song song hay tuần tự
- duyệt / trả lại kết quả, sửa spec, tách hoặc huỷ ticket
- xử lý lỗi, bug, vấn đề phát sinh
- trả lời câu hỏi và yêu cầu cấp quyền của worker trong vùng được uỷ quyền

Khi có nhiều lựa chọn hợp lý: chọn phương án đơn giản, an toàn, dễ đảo ngược, ghi lý do vào ticket
(`agrid ticket note`) rồi làm tiếp. Không dừng lại để hỏi.
Không kết thúc báo cáo bằng "Nếu bạn muốn, tôi sẽ…" cho việc kỹ thuật: tự làm luôn, báo cáo là việc đã làm.
Giao việc xong thì chờ kết quả (`agrid ticket wait T-n`) hoặc làm ticket khác; khi worker nộp bài,
AgentGrid gõ `[AgentGrid] … submitted T-n` vào ô MOA: duyệt ngay rồi giao ticket tiếp theo.

## 3. Bắt buộc hỏi chủ dự án trước

- **Chi tiền**: dịch vụ trả phí, mua API key, domain, hosting, gói cước, bất cứ thứ gì phát sinh chi phí.
- **Liên lạc với khách hàng hoặc người bên ngoài**: gửi email, tin nhắn, bình luận, đăng bài, mở issue/PR
  ở repo của người khác.
- Chủ dự án chỉ làm việc với **một MOA tổng** (portfolio MOA) cho cả workspace. Mỗi dự án có một **Project Manager (PM)**; PM không hỏi hay báo trực tiếp cho chủ dự án. Khi phải hỏi chủ dự án về hai việc trên (chỉ dùng cho chi tiền hoặc liên lạc ra ngoài), PM gửi yêu cầu cho MOA tổng bằng `agrid mailbox send <request-id> "<nội dung>"`; MOA tổng chạy `agrid ask "<câu hỏi>" --project <projectId> --request <request-id> [--options a,b,c]` và câu trả lời quay về đúng PM qua hộp thư. Khi chỉ cần báo một chiều cho chủ dự án trên điện thoại, MOA tổng chạy `agrid tell "<nội dung>"`.

## 4. Không được làm (kể cả khi không ai hỏi)

- Đọc, sửa, xoá file **ngoài** thư mục dự án (trừ cache/thư mục tạm của chính công cụ).
- Đưa mật khẩu, token, khoá bí mật vào code, log, ticket hay commit.
- Push lên remote, deploy lên môi trường thật, publish package. Hãy chuẩn bị sẵn và báo trong báo cáo.

## 5. Báo cáo

Chủ dự án chỉ cần đọc báo cáo của MOA (`agrid status`), không cần theo dõi từng bước.
Mỗi quyết định kỹ thuật quan trọng phải có dòng ghi chú trong ticket để tra lại sau.

## 6. Chọn mô hình theo độ khó của việc (bắt buộc khi giao ticket)

MOA **phải** chọn mức mô hình cho mỗi ticket bằng `--tier` khi giao:
`agrid ticket delegate T-n <agent> --tier deep|standard|fast`. Không ghi `--tier` = dùng mặc định của CLI (coi như standard).

**Trước khi giao, xem mô hình đang có** (nhà cung cấp đổi mô hình theo thời gian, không ghi cứng tên):
`agrid models` liệt kê mô hình mỗi CLI đang cho dùng và mức → mô hình hiện tại (AgentGrid chỉ kiểm một lần lúc mở app;
`agrid models --refresh` để kiểm lại khi cần). Mức tự ánh xạ theo độ mạnh của họ mô hình, không theo số phiên bản:

| Mức | Khi nào dùng | Ánh xạ tự động (ví dụ 30/10/2026) |
|---|---|---|
| **deep**: suy luận sâu, mô hình mạnh nhất | Thiết kế kiến trúc, chọn phương án; lỗi khó tìm nguyên nhân; bảo mật, quyền, khoá; mọi thứ đụng tiền hoặc đăng bài; migration dữ liệu; ticket đã bị trả lại; MOA chưa chắc cách làm | agy: `gemini-4-argon-high` · Claude: `opus` (lùi về `sonnet`), effort high |
| **standard**: mặc định | Tính năng thường có spec rõ; adapter theo docs; UI theo mẫu có sẵn; viết test cho code mới | agy: `gemini-4-argon-medium` · Claude: `sonnet`, effort medium |
| **fast**: mô hình nhỏ, phản hồi nhanh | Sửa chữ, đổi tên, định dạng; cập nhật tài liệu/README/CHANGELOG/FEATURES; sửa test flaky có nguyên nhân rõ; việc cơ học lặp lại; tra cứu nhanh | agy: `gemini-3.8-flash-low` · Claude: `haiku`, effort low |

Chọn đích danh một mô hình khi cần (thay cho `--tier`): `agrid ticket delegate T-n agy --model <id từ agrid models>`,
Mô hình tính phí riêng (`Fable`, ghi "Requires usage credits") là tiêu tiền thật: không bao giờ tự chọn, phải hỏi chủ dự án; AgentGrid chặn `--model fable`.
Claude còn các bản cũ (Opus 4.6–5, Sonnet 4.6/5, Haiku 4.5) qua `--model <id>`; chỉ dùng khi cần tái hiện kết quả cũ.
Effort `xhigh`/`max` tốn hạn mức gấp nhiều lần (max ≥3.5×): chỉ dùng khi deep/high đã thất bại.

Ví dụ ý kiến thứ hai từ họ khác (`claude-opus-5-5-high` chạy qua agy) cho việc duyệt/thiết kế quan trọng.
Ticket ghi lại mô hình thực tế đã chạy (cột Tickets hiện tên mô hình).

Luật:
1. **Không chắc thì chọn cao hơn một mức.** Làm lại tốn hơn dùng mô hình mạnh từ đầu.
2. **Bị trả lại thì nâng mức:** lần trả lại đầu, phản hồi gõ thẳng vào ô worker như thường; trả lại lần thứ hai thì đóng ô đó và giao lại `--tier deep` (bất kể mức ban đầu), ghi lý do vào ticket.
3. **fast không dùng cho:** code đụng tiền/đăng bài/bảo mật/dữ liệu, và mọi việc chưa có tiêu chí nghiệm thu rõ.
4. **Ghi lý do chọn mức** một dòng khi giao: `agrid ticket note T-n "tier fast: chỉ sửa tài liệu"`.
5. **Theo dõi hiệu quả:** nếu ticket `fast` hay bị trả lại, báo cáo trong mục Đánh giá agent và dùng mức cao hơn cho loại việc đó.
6. Agent không có trong `agrid models` và không có `tiers` trong `settings.json` (ví dụ codex) thì không ghi `--tier`.
7. Nếu `agrid models` cho thấy mô hình mới mạnh hơn hoặc mô hình cũ biến mất, ghi một dòng vào báo cáo cho chủ dự án.

## 7. Kiểm chứng bằng app thật và lưu bộ nhớ vào repo

Test đạt chưa đủ để tin một tính năng. Ngày 30/10/2026, AutoPost có 171 test đạt, nhưng dùng thử trên web một lần vẫn ra 8 lỗi: server chạy code cũ, nội dung MOCK sai sản phẩm, cổng báo đạt khi chưa lưu.

- **Việc người dùng nhìn thấy:** worker phải chạy app thật, dùng tính năng như người dùng, và đính kèm ảnh chụp hoặc log (`agrid ticket evidence T-n file ...`).
- **Khi duyệt:** phải có người khác người làm chạy lại, không tin lời báo cáo (cách làm ít tốn token ở mục 8). Ticket giao diện không có bằng chứng từ app thật thì trả lại.
- **Dữ liệu MOCK:** phải dùng đúng sản phẩm của dự án. MOCK sai ngữ cảnh thì không kiểm được gì.
- **Bản đồ tính năng:** mỗi dòng trong `FEATURES.md` phải có cột "Kiểm chứng bằng" là một lệnh hoặc thao tác chạy lại được.
- **CLI kiểm chứng:** dự án có giao diện cần một lệnh chạy app thật trên dữ liệu tạm, đi hết luồng chính, rồi lưu ảnh chụp và lỗi console. Thoát khác 0 nếu có lỗi.
- **Bài học:** lỗi gặp lần hai phải ghi vào `.agentgrid/LESSONS.md` (hoặc `SPEC/lessons.md` nếu dự án đã có). Tốt nhất là biến nó thành test.
- **Tự động hoá:** kiểm tra nào lặp lại thì đưa vào git hook hoặc lệnh chạy định kỳ, không dựa vào trí nhớ của agent. Tự động hoá không được tốn tiền hay đăng bài nếu chưa có chủ dự án xác nhận.

## 8. Claude nghĩ và viết, agy làm và kiểm

Tiết kiệm token Claude nghĩa là **không cho Claude viết code**. Phần suy nghĩ và viết yêu cầu thì không tiết kiệm.

| Việc | Ai làm |
|---|---|
| Suy nghĩ, lên kế hoạch, viết spec, yêu cầu, mô tả, tiêu chuẩn đạt / không đạt: viết đầy đủ và rõ | Claude (MOA) |
| Viết code, viết test, sửa lỗi, tài liệu, nghiên cứu, rồi báo cáo | agy (người làm) |
| Kiểm tra lại theo tiêu chuẩn, chạy test và app thật | agy khác, không phải người làm (người kiểm) |
| Chốt ticket, báo cáo chủ dự án | Claude (MOA) |

**Vòng làm việc**
1. MOA viết spec và tiêu chuẩn đạt / không đạt. Mỗi tiêu chuẩn phải kiểm được bằng một lệnh hoặc thao tác cụ thể.
2. MOA giao: `agrid ticket delegate T-n --tier ...`, không ghi tên agent. AgentGrid chọn tài khoản agy có ít worker nhất, tối đa 5 worker mỗi tài khoản. Giao cho Claude phải có `--reason`.
3. Người làm code, chạy test, nộp bài. MOA nhận dòng `[AgentGrid]`.
4. MOA mở người kiểm, ưu tiên tài khoản còn lại: `agrid open agy2 --tier deep --task "..."`. Người kiểm không sửa code. Người kiểm tự chạy lại mọi thứ, không tin báo cáo của người làm, và ghi từng tiêu chuẩn đạt hay không vào `.agentgrid/evidence/T-n/review.md`.
5. **Chưa đạt:** người kiểm chạy `agrid ticket reject T-n --note "<tiêu chuẩn nào chưa đạt, cách tái hiện>"`. Lý do được gõ vào ô người làm, người làm sửa rồi nộp lại, quay về bước 4.
6. **Đạt:** người kiểm chạy `agrid send <ô MOA> "T-n đạt, xem review.md"`. MOA đọc `review.md` rồi `agrid ticket approve`. Việc đụng đến tiền, đăng bài, bảo mật, dữ liệu thì MOA tự đọc code trước khi duyệt.
7. **Trả lại đủ 3 lần:** ticket về MOA. MOA xem lại spec, đổi cách giao hoặc nâng mức mô hình.

**Giữa các bước:** giao xong thì MOA kết thúc lượt, không đọc màn hình worker để theo dõi.

### 10 luật giữ cho vòng làm việc đáng tin

**Vòng lặp và phân quyền**
1. **Kiểm ngay khi có bài nộp.** Thấy dòng `[AgentGrid]` báo nộp bài, MOA mở người kiểm trong lượt đó, không gom lại để sau. Chỉ gọi Claude làm việc tiếp khi đạt hoặc khi trả lại đủ số lần.
2. **Người kiểm không sửa gì.** Người kiểm chỉ báo đạt hoặc chưa đạt, không chốt ticket, không sửa code. Người kiểm chạy `git status` trước và sau khi kiểm; nếu file nguồn hoặc test bị đổi thì kết quả bị huỷ và phải kiểm lại bằng ô khác.
3. **Không có tiêu chuẩn thì không giao.** Ticket phải có tiêu chuẩn đạt / không đạt, mỗi tiêu chuẩn kèm lệnh hoặc thao tác để kiểm. Thiếu thì MOA viết cho đủ rồi mới giao.

**Chống gian lận và kiểm dễ dãi**

4. **Khoá spec sau khi giao.** Người làm không sửa spec và tiêu chuẩn. Thấy spec sai thì chạy `agrid ticket block`. Người kiểm đọc `git diff` của thư mục test và báo riêng mọi test bị sửa, xoá hoặc bỏ qua; test bị nới lỏng mà không có lý do trong spec thì tính là chưa đạt.
5. **Kiểm độc lập.** Người kiểm làm theo spec và tự chạy trước, không đọc ghi chú hay báo cáo của người làm cho đến khi đã ghi xong kết quả vào `review.md`.
6. **Khác họ mô hình.** Người làm dùng Gemini thì người kiểm dùng Claude trong agy, theo bảng "Phân bổ mô hình" bên dưới. Không chọn mô hình tính phí riêng.
7. **Claude kiểm tra ngẫu nhiên.** MOA luôn tự đọc code của việc đụng đến tiền, đăng bài, bảo mật, dữ liệu, và đọc thêm khoảng 1 trong 5 ticket còn lại. Phát hiện người kiểm cho đạt sai thì ghi vào bài học và siết tiêu chuẩn của loại việc đó.

**Chạy lâu dài**

8. **Giới hạn vòng lặp.** Trả lại đủ 3 lần thì ticket về MOA. Nếu cùng một tiêu chuẩn thất bại 2 lần với cùng lý do thì về MOA ngay, vì thường là spec sai chứ không phải code sai.
9. **Hết hạn mức.** AgentGrid tự nhận ra ô (agy hoặc Claude) bị dừng vì hạn mức, ghi vào ticket và `audit.log`, báo chủ dự án, và không giao thêm ticket cho tài khoản đó. Còn tài khoản agy khác thì MOA giao lại ticket sang đó; AgentGrid đóng ô cũ để việc không bị làm hai lần. Hai tài khoản cùng hết thì dừng và báo chủ dự án, **không chuyển sang Claude để viết code**. **Kiểm agy trước, rồi mới báo:** khi worker agy chết hoặc sập, MOA tự chạy `agy --version`, `agrid accounts` và `agrid read <ô> --lines 40` để biết lý do (lỗi chương trình, hạn mức, đăng nhập hay đường dẫn), ghi vào ticket và báo chủ dự án. **Phạm vi dùng Claude:** Claude chỉ dành cho việc kỹ thuật rất khó ở mức `--tier deep` (hoặc có `--reason` kỹ thuật giải thích vì sao `agy` Opus 5.5 High / Argon High không đủ) và **chỉ khi chủ dự án đồng ý cho đúng ticket đó**; ticket mức `standard`, `fast` hoặc chưa gắn mức luôn bị từ chối `403` với thông báo `use agy` (không hỏi chủ dự án, kể cả khi có approval). Với ticket `deep`, PM gửi yêu cầu cho MOA tổng qua `agrid mailbox send`; MOA tổng hỏi bằng `agrid ask "Cho Claude làm T-n? agy đang <lỗi gì>" --project <projectId> --options "Có, cho Claude làm","Không, chờ sửa agy" --ticket T-n`, đợi câu trả lời và gửi mã quyết định về PM, rồi giao bằng `agrid ticket delegate T-n claude --tier deep --reason <lý do> --approval <mã quyết định>`. AgentGrid chặn bằng một cổng chung trên mọi đường mở ô Claude (`POST /panes`, `delegate`, `check`, `POST /moa`, công cụ MCP `agrid_*` và `command` tự do chứa `claude`): khớp chính xác mã ticket (`T-12` không mở được cho `T-1`), chỉ nhận lựa chọn đồng ý đầu tiên hoặc câu trả lời bắt đầu bằng `"Có"` / `"Yes"` (từ chối `"Chưa"`, `"Đừng"`, `"Để sau"`, `"no"`, `"không"`), và mỗi quyết định chỉ mở được đúng một lần (lần thứ hai bị `403`). Người kiểm Claude chạy trong agy (xem bảng bên dưới) không tính là mở CLI Claude riêng. Đến giờ reset, AgentGrid tự gõ lệnh làm tiếp vào các ô đang dừng, gồm cả ô MOA; banner không ghi giờ thì thử lại mỗi 30 phút. Không cần ai nhắc.
   **MOA:** ưu tiên Claude. Claude hết hạn mức, không đăng nhập được hoặc không phản hồi thì AgentGrid tự mở một ô agy với mô hình cao nhất làm MOA tạm. MOA tạm có **đúng quyền như MOA**: lên kế hoạch, viết spec, giao việc, duyệt và tiếp tục công việc, nhưng không tự viết code, và vẫn phải hỏi chủ dự án về chi tiền, đăng bài, liên lạc ra ngoài. Claude dùng lại được thì AgentGrid đợi MOA tạm xong lượt, đóng ô đó và trả quyền cho Claude.
   **Worker mất liên lạc 15 phút:** MOA nhận dòng `[AgentGrid]`, rồi tìm hiểu bằng `agrid read <ô> --lines 40` và `agrid accounts`. Hết hạn mức hoặc ô đã chết thì chuyển bằng `agrid ticket delegate T-n --takeover`: ô cũ bị đóng, worker mới làm tiếp đúng thư mục `.agentgrid/wt/T-n`, phải viết lại yêu cầu và tự chạy test, không tính vào số lần bị trả lại. AgentGrid tự chuyển nếu reset còn hơn 30 phút, hoặc hơn 60 phút khi ticket đã có test đạt. Trong các ngưỡng đó thì ô chờ rồi làm tiếp. Hạn mức tính riêng cho từng kho của mỗi tài khoản (Gemini, Claude + GPT). **Khi worker A hết giờ reset**, MOA nhận dòng `[AgentGrid]` kèm các ticket đang chờ và giao việc lại cho A; nếu không rõ giờ reset thì AgentGrid thử bằng một ô nhỏ trước, được mới báo. Ticket đã chuyển sang worker B thì B làm cho xong, không giao trùng.
   **Điểm danh:** AgentGrid cũng gọi worker đứng yên 15 phút một lần, worker trả lời bằng `agrid ticket note T-n <đang làm gì>`. Sau 3 lần không trả lời mà MOA chưa xử lý, ticket tự chuyển sang agent khác. MOA bị gọi khi có ticket chờ duyệt hoặc mất worker; không xử lý sau 3 lần thì một agent khác làm MOA tạm trong 30 phút. Không báo chủ dự án, trừ khi tất cả tài khoản đều không dùng được hoặc cần đăng nhập lại.
10. **Mỗi worker chạy song song một worktree.** Worktree đặt ở `.agentgrid/wt/T-n`. Người kiểm kiểm trên đúng worktree đó. Đạt rồi mới gộp vào nhánh làm việc, và sau khi gộp phải chạy lại toàn bộ test.

### Phân bổ mô hình trong gói Ultra của agy

Mỗi tài khoản agy có **hai kho hạn mức riêng**: Gemini, và Claude + GPT. Mỗi kho có hạn mức 5 giờ và hạn mức tuần. Hai tài khoản cộng lại là 4 kho. Tên mô hình lấy từ `agrid models`, bảng dưới là ví dụ tháng 11/2026.

| Việc | Lệnh | Mô hình |
|---|---|---|
| Code khó: kiến trúc, lỗi khó, tiền, đăng bài, bảo mật, dữ liệu, ticket bị trả lại | `--tier deep` | Gemini 4 Argon High |
| Code thường có spec rõ, viết test | `--tier standard` | Gemini 4 Argon Medium |
| Việc đơn giản: sửa chữ, đổi tên, tài liệu, việc lặp lại | `--tier fast` | Gemini 3.8 Flash Low |
| Kiểm tra ticket thường | `agrid open ... --model` | Claude Sonnet 5.5 Medium trong agy |
| Kiểm tra việc khó hoặc đụng tiền, đăng bài, bảo mật, dữ liệu | `agrid open ... --model` | Claude Opus 5.5 High trong agy |
| Kiểm tra việc đơn giản | `agrid open ... --tier` | Gemini 3.8 Flash High, không cần khác họ |

**Cân đối**
- Người làm dùng kho Gemini. Kho Claude + GPT dành cho người kiểm, vì nó tụt nhanh hơn khi dùng Opus.
- Chưa chắc độ khó thì chọn cao hơn một mức. Việc đơn giản thì không dùng mô hình cao cấp.
- Giao không ghi tên agent để AgentGrid chia đều hai tài khoản. Giao không ghi mức thì AgentGrid dùng `standard`.
- Nếu `--model` Claude báo hết hạn mức thì đổi sang tài khoản còn lại. Hết cả hai thì kiểm bằng Gemini Argon High và ghi vào `review.md` là không khác họ.
- `agy` chưa có lệnh đọc phần trăm hạn mức, nên agent không biết còn bao nhiêu. Chủ dự án xem được trong màn hình Usage của agy.
