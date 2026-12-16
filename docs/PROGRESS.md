# Tiến độ UniVerse

Cập nhật: 16/12/2026

Chú thích: **Done** · **In Progress** · **Not Started** · **Blocked**
Các mức hoàn thiện: UI Complete · Backend Complete · Database Complete · Integration Complete · Tested · Fully Complete

> **Cập nhật 18/11/2026:** MySQL đã được cấu hình. Migration `20261118000000_init` đã áp dụng (39 bảng), seed chạy thành công, server khởi động với MySQL session store, **47/48 test pass** (1 test skip: chưa có file KMA thật). Giao diện **chưa được kiểm tra trực quan trên trình duyệt** trong phiên này (không có công cụ trình duyệt) – cần người dùng mở thử và báo lỗi nếu có.

> **Cập nhật 02/12/2026 – viết lại cấu trúc backend:** chuyển từ CommonJS + `src/modules` sang ES Modules + MVC (`routes/`, `controllers/`, `models/`, `middlewares/`, `utils/`, `config/`). Frontend, `.env`, database, 177 đường dẫn API giữ nguyên. Đối chiếu phản hồi bản cũ và bản mới: 716 request thường và 28 request AI (giả lập nhà cung cấp) cho kết quả như nhau. **49/50 test pass**, 1 test bỏ qua vì chưa có file KMA thật.

> **Cập nhật 15/12/2026 – hành trình ôn tập** (chi tiết: README mục 9c, ARCHITECTURE mục 10b): kết quả UniQuiz → chủ đề cần ôn → task ôn trong UniTask (xem trước, chọn, sửa trước khi lưu; chống tạo trùng) → xếp vào giờ trống hoặc chỉ đặt hạn → nhắc nhở → luyện tập lại → so sánh tiến bộ theo chủ đề; Dashboard có khu "Việc nên học tiếp".
> - Migration `20261214000000_study_review_tasks` (3 cột NULL trên `Task`) **đã áp dụng** lên MySQL 8.4 local; `prisma migrate status` = up to date, `migrate diff` không còn khác biệt, `npm run db:generate` thành công.
> - `npm test`: **70 test – 69 pass, 0 fail, 1 skip** (skip: chưa có file KMA thật trong `tests/fixtures/kma/`). Mới: 9 unit test (`tests/unit/study.test.js`), 6 test API hành trình (`tests/api/study.test.js`, AI giả lập), 1 test "AI chưa cấu hình" trong `tests/api/flows.test.js`.
> - Kiểm tra giao diện bằng Edge headless với tài khoản tạm (đã xóa sau khi chạy): trang UniQuiz, hộp thoại tạo task ôn (cả 2 chế độ), Dashboard, UniTask, link luyện tập lại, trang kết quả có so sánh tiến bộ, màn hình hẹp 390px – không lỗi JS/HTTP, không chữ "null", không tràn ngang.
> - Sửa lỗi cũ trong luồng: `aiStudyPlan` gửi cho AI ngày theo giờ máy thay vì giờ Việt Nam và để AI tự đoán giờ học từ số tiết (nay gửi giờ thật hoặc ghi "chưa cấu hình giờ"); trang UniQuiz có thể in chữ "null" khi không có chủ đề yếu / chưa đủ dữ liệu xu hướng.

> **Kiểm tra lại trong phiên Codex:** `npm run test:unit` đạt **39/39**; `npm test` đạt **39 pass, 33 skip, 0 fail**. Các test bị bỏ qua là test tích hợp cần MySQL, vì `localhost:3306` hiện không kết nối được trong phiên này. `npx prisma migrate status` cũng không xác minh được trạng thái migration do cùng lỗi kết nối; vì vậy kết quả migration và test tích hợp nêu ở lần kiểm tra trước chưa được xác nhận độc lập trong phiên này.

> **Cập nhật 15/12/2026 (2):**
> - Đã nhập giờ 12 tiết theo 4 ca (ca 1 07:00–09:25, ca 2 09:35–12:00, ca 3 12:30–14:55, ca 4 15:05–17:30; mỗi tiết 45 phút, nghỉ 5 phút) vào bảng tiết học của database local. Tìm giờ trống trên lịch học thật cho kết quả đúng (vd. ngày có tiết 1–6 => khung ban ngày sớm nhất 12:15).
> - Nhắc nhở phiên ôn đã chạy thật: thông báo đến trong vòng 1 phút sau giờ hẹn, không nhắc lặp; nội dung ghi giờ phiên ôn ("Phiên ôn: 19:00–20:00 ngày …") thay vì "Hạn chót".
> - **Gemini thật:** sinh câu hỏi bị **timeout 60 giây** (2 lần thử). Model mặc định `gemini-flash-latest` hiện trỏ tới bản có "suy nghĩ" (thinking) chậm; kết nối tới Google bình thường. Đã sửa để giới hạn thinking cho Gemini 3 / bí danh `-latest` (có unit test), nhưng vẫn timeout => khuyến nghị đặt `AI_CHAT_MODEL=gemini-2.5-flash` (code tắt hẳn thinking cho model này) rồi kiểm tra lại. Chưa xác minh với AI thật.
> - Đã có file thời khóa biểu KMA thật: parser đọc khớp nội dung gốc, nhập thử bằng tài khoản tạm thành công. Sửa test: so với dòng "Tổng cộng" trong chính file thay vì ghi cứng 21 tín chỉ.
> - `npm test`: **72 test – 72 pass, 0 fail, 0 skip** (khi có file KMA thật trên máy).

> **Cập nhật 16/12/2026 – trùng lịch UniSchedule + chia sẻ bộ câu hỏi UniShare** (chi tiết: README mục 9d, 9e; ARCHITECTURE mục 5b, 10c):
> - Thêm / sửa / nhập môn: kiểm tra trùng (cùng ngày + chồng tiết) trước khi lưu. Hộp thoại "Không thêm" / "Xóa môn cũ và thêm môn mới". Server kiểm tra lại trong transaction có khóa, chỉ xóa đúng danh sách đã xác nhận, lỗi giữa chừng thì rollback.
> - UniShare: loại bài *Bộ câu hỏi*, xem trước trước khi đăng, người xem làm bài bằng cơ chế quiz có sẵn (không thấy đáp án trước khi nộp), tài liệu nguồn chỉ công khai khi chọn riêng, gỡ bài không xóa nội dung gốc.
> - Migration `20261216000000_share_quiz_sets` (thêm loại `QUIZ` + cột NULL `Post.quizSetId`) **đã áp dụng** lên MySQL 8.4 local; `migrate status` = up to date, `migrate diff` không còn khác biệt, `npm run db:generate` thành công.
> - `npm test`: **89 test – 89 pass, 0 fail, 0 skip**. Mới: 4 unit test trùng lịch, 8 test API trùng lịch, 5 test API chia sẻ (MySQL thật).
> - Kiểm tra giao diện bằng Edge headless (tài khoản tạm, đã xóa): hộp thoại trùng lịch từ form thêm môn (cả "Không thêm" và "Xóa môn cũ..."), form chia sẻ từ trang bộ câu hỏi, hộp thoại xem trước, người khác làm bài từ bài chia sẻ, trang kết quả, màn hình 390px. Luồng nhập file và sửa môn chỉ kiểm tra qua API, chưa kiểm tra bằng giao diện.
> - Sửa lỗi cũ phát hiện khi kiểm tra: trang làm bài chế độ Quick/Thi thử in chữ "null" dưới mỗi câu hỏi; sửa bài UniShare có file trong thư mục con làm mất file đính kèm.

## Đã kiểm chứng (không cần DB)

| Hạng mục | Kết quả |
|---|---|
| Parser KMA (fixture ẩn danh .xls & .xlsx, file mẫu rỗng, thiếu cột, ô gộp, dòng trống, nhiều khoảng lịch, marker địa điểm) | 19 test pass |
| Logic lịch (sinh ngày cụ thể, không vượt khoảng, phát hiện xung đột/trùng lặp) | pass (trong bộ test trên) |
| Bộ xử lý công thức UniSheet (toán tử, tham chiếu, SUM/AVERAGE/MAX/MIN/COUNT/IF/SUMIF/COUNTIF, lỗi, chống thực thi mã) | 8 test pass |
| File KMA thật | pass trên 1 file thật (.xlsx, HK2 2026-2027: 7 học phần, 19 tín chỉ, 136 buổi; file không commit). Máy không có file thì test tự skip |
| Nạp toàn bộ module backend, CSRF/401/404, phục vụ frontend, header bảo mật, không lộ `.env`/mã nguồn | Đã chạy thử bằng Supertest |
| Cú pháp 36 module frontend + kiểm tra import/export/icon | Không lỗi |
| Migration SQL khởi tạo (39 bảng) | Đã áp dụng lên MySQL 8.0.46 |
| 21 test API tích hợp trên MySQL thật (auth, CSRF, phân quyền, import KMA end-to-end, Drive, Note, Sheet, Task, AI chưa cấu hình, Quiz, Group, Share, thông báo, dashboard) | pass |

## Theo module

| Module | UI | Backend | Database | Integration | Tested | Trạng thái |
|---|---|---|---|---|---|---|
| Authentication & Session & Phân quyền | ✔ | ✔ | schema ✔ | ✔ API | ✔ API | In Progress (chờ kiểm tra UI trên trình duyệt) |
| Dashboard | ✔ | ✔ | — | ✔ API | test API ✔ | In Progress (chờ kiểm tra UI trên trình duyệt) |
| UniSchedule (+ import KMA, chặn lưu lịch trùng) | ✔ | ✔ | schema ✔ | ✔ API | parser ✔, API ✔, hộp thoại trùng lịch UI headless ✔ | In Progress (chờ kiểm tra UI trên trình duyệt) |
| UniDrive (+ trích xuất văn bản) | ✔ | ✔ | schema ✔ | ✔ API | API ✔ | In Progress (chờ kiểm tra UI trên trình duyệt) |
| UniNote | ✔ | ✔ | schema ✔ | ✔ API | API ✔ | In Progress (chờ kiểm tra UI trên trình duyệt) |
| UniSheet | ✔ | ✔ | schema ✔ | ✔ API | công thức ✔, API ✔ | In Progress (chờ kiểm tra UI trên trình duyệt) |
| UniTask | ✔ | ✔ | schema ✔ | ✔ API | API ✔ | In Progress (chờ kiểm tra UI trên trình duyệt) |
| UniAI (chat, RAG) | ✔ | ✔ | schema ✔ | ✔ API (AI thật chờ API key) | trạng thái "chưa cấu hình" có test, gọi AI thật chưa kiểm thử | In Progress (chờ kiểm tra UI trên trình duyệt) |
| UniQuiz | ✔ | ✔ | schema ✔ | ✔ API | API ✔; sinh câu hỏi AI cần API key | In Progress (chờ kiểm tra UI trên trình duyệt) |
| Hành trình ôn tập (Quiz → task ôn → lịch → tiến bộ, Dashboard "Việc nên học tiếp") | ✔ | ✔ | migration ✔ đã áp dụng | ✔ API + UI | unit ✔, API ✔ (AI giả lập), UI headless ✔ | In Progress: giờ trống đã chạy trên lịch thật; sinh quiz với Gemini thật đang timeout (xem cập nhật 15/12 (2)) |
| UniGroup | ✔ | ✔ | schema ✔ | ✔ API | API ✔ | In Progress (chờ kiểm tra UI trên trình duyệt) |
| UniShare (+ kiểm duyệt, chia sẻ bộ câu hỏi) | ✔ | ✔ | migration ✔ đã áp dụng | ✔ API | API ✔, chia sẻ + làm bài UI headless ✔ | In Progress (chờ kiểm tra UI trên trình duyệt) |
| Notification Center | ✔ | ✔ | schema ✔ | ✔ API | API ✔ | In Progress (chờ kiểm tra UI trên trình duyệt) |
| UniSearch | ✔ | ✔ | — | ✔ API | API ✔ | In Progress (chờ kiểm tra UI trên trình duyệt) |
| Favorites / Recently Viewed / Trash / Activity | ✔ | ✔ | schema ✔ | ✔ API | API ✔ | In Progress (chờ kiểm tra UI trên trình duyệt) |
| Profile & Settings, Admin (người dùng, Class Periods) | ✔ | ✔ | schema ✔ | ✔ API | một phần | In Progress (chờ kiểm tra UI trên trình duyệt) |
| Responsive / Dark Mode | ✔ (CSS) | — | — | — | chưa kiểm tra trên trình duyệt | In Progress |
| Logging / Backup docs | ✔ | ✔ | — | — | — | Done (backup tự động: Not Started – ngoài phạm vi) |

## Giới hạn đã biết (ghi rõ, không tuyên bố quá)

- **Trùng lịch:** trùng giữa các môn trong cùng file nhập chỉ là cảnh báo; khôi phục môn từ Thùng rác chưa kiểm tra trùng; sửa lịch một môn tạo lại toàn bộ buổi học của môn đó (mất ghi chú từng buổi của chính môn).
- **Chia sẻ bộ câu hỏi:** moderator chưa xem được nội dung câu hỏi của bài đang bị ẩn; người xem không sao chép được bộ câu hỏi; ô chọn file trong form đăng bài chỉ liệt kê file ở thư mục gốc (file trong thư mục con chia sẻ qua menu UniDrive).

- **OCR:** chưa hỗ trợ – PDF scan sẽ báo `FAILED` với thông báo rõ ràng.
- **Semantic search:** brute-force cosine trong Node trên embedding lưu ở MySQL (không phải vector database); khi chưa bật embedding thì RAG dùng **tìm kiếm từ khóa** và giao diện ghi rõ phương thức.
- **Backup tự động:** chưa triển khai – xem `docs/BACKUP.md`.
- **Xem trước file Office** (DOCX hiển thị văn bản đã trích xuất; XLSX/PPTX cần tải về).
- **UniSheet:** chỉ 8 hàm đã chốt; hàm khác trả `#NAME?` kèm thông báo "chưa được hỗ trợ". Sắp xếp giữ nguyên công thức (không dịch tham chiếu tương đối).
- **Parser KMA** mới kiểm chứng trên 1 file thật (.xlsx); chưa thử file `.xls` thật và file mẫu trống thật.
- **Ôn tập – xếp giờ trống:** cần giờ bắt đầu/kết thúc của tiết học (Admin nhập). Seed chỉ tạo tiết 1–10 **chưa có giờ**; khi tiết chưa có giờ, chức năng tự xếp giờ trả `MISSING_PERIOD_TIMES` (tạo task ôn có hạn chót vẫn dùng được). Database local đã được nhập giờ 12 tiết ngày 15/12/2026. Bảng tiết học dùng chung toàn hệ thống. Giờ trống chỉ tính lịch UniSchedule + UniTask, múi giờ cố định UTC+7.
- **Ôn tập – thống kê:** câu hỏi không gắn chủ đề không được tính theo chủ đề; ngưỡng cố định (yếu < 60% với ≥ 3 câu; kết luận tiến bộ cần ≥ 5 câu mỗi lần và chênh ≥ 20 điểm %). Đoạn tài liệu liên quan tìm theo từ khóa (không dùng AI).
