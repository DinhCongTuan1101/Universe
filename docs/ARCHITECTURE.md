# Kiến trúc UniVerse

## 1. Tổng quan

UniVerse là một ứng dụng Node.js/Express duy nhất, phục vụ cả frontend tĩnh và REST API `/api/v1`. Backend viết bằng ES Modules, tổ chức theo **MVC**.

```
Trình duyệt (public/ – JavaScript thuần)
   │            1. fetch('/api/v1/tasks') + cookie phiên + header X-CSRF-Token
   ▼
app.js          2. middleware chung: helmet → express.json → session → ghi log → giới hạn tần suất → loadUser → CSRF
   ▼
routes/         3. taskRoutes.js:      router.get('/', validateTaskList, getTasks)
   ▼
controllers/    4. taskController.js:  getTasks(req, res) gọi TaskModel.getAll(...)
   ▼
models/         5. taskModel.js:       truy vấn MySQL qua Prisma, trả dữ liệu về controller
   ▼
controllers/    6. res.status(200).json({ success, message, data })
   ▼
Trình duyệt     7. nhận JSON và vẽ giao diện

Có lỗi ở bất kỳ bước nào → middlewares/errorHandler.js trả về JSON lỗi.
```

## 2. Các tầng

| Tầng       | Vị trí                       | Trách nhiệm                                                                          |
| ---------- | ---------------------------- | ------------------------------------------------------------------------------------ |
| Route      | `routes/*Routes.js`          | Chỉ ánh xạ đường dẫn → middleware → hàm controller                                   |
| Controller | `controllers/*Controller.js` | Đọc `req.params/query/body`, gọi Model, trả JSON                                     |
| Model      | `models/*Model.js`           | Đọc/ghi MySQL, nghiệp vụ, **kiểm tra quyền sở hữu dữ liệu**. Không chứa `req`, `res` |
| View       | `public/`                    | Frontend JavaScript thuần tự vẽ giao diện từ JSON (CSR), nên không dùng EJS          |
| Middleware | `middlewares/`               | Đăng nhập, phân quyền, CSRF, upload, giới hạn tần suất, ghi log, bắt lỗi             |
| Validator  | `middlewares/validators/`    | Quy định dữ liệu hợp lệ (zod), xuất sẵn các middleware `validateXxx`                 |
| Tiện ích   | `utils/`                     | Hàm không gắn với một request cụ thể; phần tính toán thuần được kiểm thử riêng       |

### Đối chiếu với bài học

| Buổi | Kiến thức | Xem trong dự án |
| 01 | Arrow function, destructuring, spread, `map/filter/find`, async/await, Promise| mọi controller; `startSession` trong `controllers/authController.js` (bọc callback thành Promise) |
| 02 | ES Modules, `node:path`, `__dirname`, `fs/promises`, Buffer | `config/index.js`, `utils/fileStorage.js`, `utils/fileType.js` |
| 03 | Mã trạng thái, header, Content-Type | `sendDriveFile` trong `controllers/driveController.js`, `middlewares/errorHandler.js` |
| 04 | Pipeline middleware, `next()`, gắn dữ liệu vào `req`, `express.Router()`, middleware bắt lỗi 4 tham số | `app.js`, `middlewares/requestLogger.js`, `middlewares/auth js` |
| 05 | `req.params`, `req.query`, `req.body`; route tĩnh đặt trước `/:id`; SSR và CSR| `routes/sheetRoutes.js`, `controllers/sheetController js` |
| 06 | MVC, CRUD, Model không chứa `req/res` | `routes/noteRoutes.js` → `controllers/noteController.js` → `models/noteModel.js`|

Người mới học nên đọc [LEARNING_GUIDE.md](LEARNING_GUIDE.md) trước: tài liệu đó đi từng bước qua một chức năng CRUD có thật (UniTask).

Phần nằm ngoài các buổi đã học nhưng bắt buộc phải có để giữ nguyên cấu hình và frontend: Prisma (thay cho tệp `.json`), session + bcrypt (đăng nhập), CSRF, multer (upload), zod (kiểm tra dữ liệu).

## 3. Response & lỗi

```json
{ "success": true, "message": "Thành công", "data": {} }
{ "success": false, "message": "Dữ liệu không hợp lệ", "data": null, "code": "VALIDATION", "details": [{ "field": "email", "message": "..." }] }
```

`errorHandler` ánh xạ: ApiError → status riêng; ZodError → 422; Multer → 400/413; Prisma P2002 → 409, P2025 → 404; JSON hỏng → 400; còn lại → 500. Production không bao giờ trả stack trace; development chỉ trả `debug.message` cho lỗi 500.

## 4. Bảo mật

- **Mật khẩu:** bcrypt (12 rounds), so sánh hash giả khi email không tồn tại để tránh dò tài khoản.
- **Session:** cookie `universe.sid` HttpOnly, SameSite=Lax, Secure khi production; lưu MySQL (`sessions`), `session.regenerate()` khi đăng nhập (chống session fixation). Bảng `UserSession` cho phép xem & thu hồi thiết bị; đổi mật khẩu / khóa tài khoản thu hồi các phiên khác.
- **CSRF:** synchronizer token lưu trong session, gửi qua header `X-CSRF-Token` cho mọi request thay đổi dữ liệu.
- **Phân quyền:** vai trò `STUDENT | MODERATOR | ADMIN` (`requireRole`); quyền dữ liệu kiểm tra trong Model (sở hữu, thành viên nhóm, bài công khai). Truy cập trái phép trả 404 để không tiết lộ dữ liệu tồn tại.
- **XSS:** frontend tạo DOM bằng `textContent`, không chèn HTML người dùng; Markdown được render thành DOM an toàn; URL lọc chặn `javascript:`; CSP `script-src 'self'`.
- **SQL Injection:** chỉ dùng Prisma (truy vấn tham số hóa) + validation Zod.
- **Upload:** Multer memory storage → nhận diện loại file bằng _magic bytes_ (không tin tên/MIME từ trình duyệt) → lưu với tên ngẫu nhiên 128-bit trong `storage/` (ngoài `public/`) → tải về qua API kiểm tra quyền, `Content-Disposition`, `nosniff`, CSP `sandbox` cho nội dung xem inline. Có hạn mức dung lượng mỗi người dùng.
- **Rate limit:** toàn API (600/phút), đăng nhập/đăng ký (20/15 phút/IP), thao tác nhạy cảm, AI (15/phút/người), upload.
- **Log:** logger tự che khóa chứa `password|token|cookie|secret|apiKey|session`; request log không ghi body/query.

## 5. UniSchedule & Import Adapter

Mô hình 3 cấp bắt buộc + buổi học cụ thể:

```
Semester ─┬─ Subject (mã HP, tên, tín chỉ, lớp HP)
          │     └─ SchedulePeriod (startDate, endDate, rawText gốc)
          │           └─ ClassSession (thứ, tiết bắt đầu/kết thúc, danh sách tiết gốc, phòng)
          │                 └─ ClassMeeting (ngày cụ thể; UNIQUE(sessionId, date) chống trùng)
ClassPeriod (cấu hình tiết → giờ; giờ có thể để trống)
ScheduleImport (bản xem trước lưu phía server; trạng thái PREVIEW → CONFIRMED/CANCELLED)
```

Luồng import: `upload → importers.parseScheduleFile()` (chọn adapter bằng `detect()`), `→ ParsedSchedule` chung, `→ buildPreview()` trong `models/scheduleModel.js` (sinh ngày cụ thể + xung đột trong file và với lịch đã có), `→ người dùng sửa`, `→ revalidate (tùy chọn)`, `→ confirm` (transaction tạo học kỳ, môn, khoảng lịch, buổi học).

- `importers/sheetGrid.js`: đọc worksheet thành lưới, điền giá trị ô gộp và đánh dấu "bản sao", chuẩn hóa tiếng Việt **giữ nguyên độ dài** để cắt chuỗi gốc theo vị trí tìm được.
- `importers/kmaAdapter.js`: tìm dòng tiêu đề theo tên cột (hỗ trợ tiêu đề 2 dòng), đọc nhãn đầu trang (học kỳ, năm học, đợt, họ tên, MSSV, lớp, khóa, ngành), ghép dòng tiếp nối do ô gộp, đọc dòng tổng tín chỉ và ghi chú buổi sáng/chiều.
- `importers/timeText.js`: tách cột "Thời gian địa điểm" → khoảng ngày → thứ → tiết → phòng; hỗ trợ marker `(n)` ánh xạ địa điểm; mọi phần không nhận diện được trở thành cảnh báo (không đoán).
- `importers/genericAdapter.js`: mẫu CSV/Excel chung. Thêm trường mới = viết `xxxAdapter.js` + đăng ký trong `importers/index.js`.
- `utils/scheduleLogic.js`: `expandDates` (chỉ ngày đúng thứ trong khoảng, chặn khoảng > 400 ngày), `detectConflicts` (chồng tiết cùng ngày; phân biệt trùng lặp / khác phòng).

### 5b. Chặn lưu lịch trùng với môn đã có

| Tầng | File | Vai trò |
|---|---|---|
| Hàm thuần | `utils/scheduleLogic.js` → `periodsOverlap`, `findSubjectConflicts` | So buổi mới với buổi đã có: cùng ngày cụ thể + tiết chồng nhau (khác phòng vẫn trùng, bỏ buổi "Nghỉ"), gom theo môn cũ |
| Model | `models/scheduleConflictModel.js` | Khóa theo người dùng, đọc buổi học đã có, tính ảnh hưởng nếu xóa, `assertReplacementConfirmed`, xóa môn cũ |
| Model | `models/scheduleModel.js` | `checkSubjectConflicts` / `checkImportConflicts` (chỉ đọc); `createSubject`, `updateSubject`, `confirmImport` gọi các bước trên **trong transaction** |
| Frontend | `public/js/pages/schedule-conflict.js` | Hộp thoại "Không thêm" / "Xóa môn cũ và thêm môn mới"; `saveWithConflictCheck`: kiểm tra → hỏi → lưu, gặp 409 thì hiện lại danh sách mới |

Trình tự trong transaction lúc lưu: `SELECT id FROM User WHERE id = ? FOR UPDATE` → tính lại xung đột từ database → `assertReplacementConfirmed(conflicts, replaceSubjectIds)` (409 `SCHEDULE_CONFLICT` nếu chưa xác nhận, 409 `SCHEDULE_CHANGED` nếu danh sách không khớp **đúng**) → `subject.deleteMany({ id IN ..., userId })` (đếm lại số dòng, lệch thì ném lỗi để rollback) → tạo môn mới + lịch. Mọi lỗi (kể cả lỗi MySQL) đều làm rollback toàn bộ, nên không thể "đã xóa môn cũ mà chưa có môn mới".

Xóa môn là **xóa hẳn** (theo yêu cầu "xóa khỏi database"): khoảng lịch, buổi học bị xóa theo (`onDelete: Cascade`), còn task, ghi chú, file, bộ câu hỏi, bảng tính được giữ lại và bỏ liên kết (`SetNull`). Mục Yêu thích / Xem gần đây trỏ tới môn bị xóa cũng được dọn.

Nhập file: `planImport` xác định môn tạo mới / môn trùng mã bị thay / môn bỏ qua theo `duplicateMode`, sau đó mới tính xung đột với môn **đã có** (không tính môn cùng mã sắp được thay). Trùng giữa các môn trong cùng file chỉ là cảnh báo ở bước xem trước.

## 6. UniDrive, trích xuất văn bản & RAG

Tách biệt rõ các bước:

| Bước                  | Thành phần                                      | Ghi chú                                                                                                                             |
| --------------------- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| File storage          | `utils/fileStorage.js`                          | đĩa cục bộ `storage/uploads`                                                                                                        |
| File metadata         | bảng `DriveFile`, `Folder`, `Tag`               | soft delete                                                                                                                         |
| Text extraction       | `models/documentModel.js`                       | pdf-parse (theo trang), mammoth (DOCX), UTF-8 (TXT/MD/CSV); chạy nền, trạng thái `UPLOADED → PROCESSING → READY/FAILED`, có thử lại |
| Chunking              | `chunkText()`                                   | ~1200 ký tự, chồng lấn 200, lưu số trang                                                                                            |
| Keyword search        | `DocumentChunk.content contains` + chấm điểm TF | dùng cho UniSearch và RAG khi chưa có embedding                                                                                     |
| Embedding generation  | `generateEmbeddings()`                          | **chỉ khi người dùng bấm**; vector lưu JSON trong MySQL                                                                             |
| Semantic retrieval    | `models/retrievalModel.js`                      | cosine similarity tính trong Node (brute-force, tối đa 4000 đoạn) – **không phải vector database**                                  |
| AI question answering | `DriveModel.ask`, `ConversationModel.send`      | chỉ gửi các đoạn liên quan, trả về nguồn (file, trang, đoạn) và phương thức đã dùng                                                 |

PDF scan không có lớp chữ → `FAILED` với thông báo "OCR chưa được hỗ trợ". Lớp retrieval có giao diện `retrieve(userId, query, { fileIds, limit })` để có thể thay bằng vector DB sau này.

## 7. AI Provider Adapter

`utils/aiProviders.js` cài đặt cùng giao diện `chat()` / `embed()` cho **OpenAI** và **Gemini** bằng `fetch` (không SDK). `models/aiModel.js` bọc: kiểm tra cấu hình, hạn mức/ngày, timeout (`AbortSignal.timeout`), cắt độ dài đầu vào, giới hạn token đầu ra, ghi `AiUsage`, chuẩn hóa lỗi provider (không trả nguyên văn lỗi nội bộ). Prompt tập trung tại `utils/aiPrompts.js`. AI chỉ **đề xuất** với Task/Group/Sheet – thay đổi dữ liệu luôn cần người dùng xác nhận.

## 8. UniSheet – bộ xử lý công thức

`public/js/shared/formula.js` (ES module dùng chung frontend & backend): tokenizer → Pratt parser (AST) → evaluator; không dùng `eval/Function`. Lỗi kiểu Excel: `#DIV/0!`, `#VALUE!`, `#REF!`, `#NAME?` (hàm chưa hỗ trợ – thông báo rõ), `#CYCLE!`, `#ERROR!`. `SheetModel` có cache và `dependents()` để biết ô cần tính lại. Thêm/xóa hàng cột tự dịch tham chiếu trong công thức (tham chiếu tới hàng/cột bị xóa → `#REF!`). Export XLSX ghi cả công thức và giá trị đã tính.

## 9. Frontend

- `public/js/core`: `dom.js` (tạo DOM an toàn), `api.js` (fetch + CSRF + chuẩn hóa lỗi), `router.js` (History API, guard rời trang), `ui.js` (toast, modal, confirm, prompt, dropdown, drawer, skeleton, empty/error state – thay alert/confirm trình duyệt), `markdown.js`, `format.js`, `icons.js`, `store.js`.
- `public/js/layout/shell.js`: sidebar thu gọn được, topbar, UniSearch palette (Ctrl+K), Notification Center, menu tài khoản, chuyển theme.
- `public/js/pages/*`: mỗi trang export `mount(container, ctx)` trả về hàm dọn dẹp.
- CSS: design tokens trên `:root` (sáng/tối, theo hệ thống), `components.css`, `layout.css`, `modules.css`; responsive ở 1100/900/640px.

## 10. Tác vụ nền

`utils/jobs.js` chạy mỗi phút trong cùng tiến trình: gửi thông báo nhắc việc (`Task.remindAt`) và xử lý lại tài liệu đang chờ (sau khi khởi động lại). Không cần Redis/queue ngoài.

## 10b. Hành trình ôn tập

Luồng: kết quả UniQuiz → chủ đề cần ôn → task ôn (UniTask) → (tùy chọn) xếp vào giờ trống → nhắc nhở (tác vụ nền mục 10) → luyện tập lại → so sánh tiến bộ. Không dùng AI.

| Tầng | File | Vai trò |
|---|---|---|
| Route | `routes/studyRoutes.js` | `/api/v1/study/*`, `requireAuth` cho mọi route |
| Validator | `middlewares/validators/studyValidator.js` | Zod: tối đa 10 mục/lần lưu, giờ dạng `HH:MM`, khung giờ phải dài hơn thời lượng |
| Controller | `controllers/studyController.js` | Chỉ nhận request, gọi model, trả JSON |
| Model | `models/studyModel.js` | Đề xuất ôn, tạo task ôn (chống trùng), đo tiến bộ, "Việc nên học tiếp" |
| Model | `models/freeTimeModel.js` | Đọc buổi học + task để tính khung trống, kiểm tra lại khung trước khi lưu |
| Hàm thuần | `utils/studyStats.js`, `utils/freeTime.js` | Thống kê theo chủ đề, so sánh, thuật toán khung trống – test không cần DB |
| Frontend | `public/js/pages/study-review.js` | Hộp thoại xem trước/chọn/sửa/xếp lịch, dùng ở UniQuiz, trang kết quả, link từ Dashboard |

**Dữ liệu:** thêm 3 cột NULL vào `Task` thay vì bảng mới – task ôn vẫn là task bình thường (Kanban, lịch, nhắc nhở, thùng rác dùng lại được): `quizSetId` (bộ câu hỏi, `ON DELETE SET NULL`), `reviewTopic` (chủ đề theo cách viết trong bộ câu hỏi – không đọc từ mô tả vì người dùng sửa được), `startAt` (giờ bắt đầu phiên đã xếp; khi đó `dueAt` là giờ kết thúc). Sửa `dueAt` về trước `startAt` hoặc xóa `dueAt` => `startAt` tự về NULL.

**Chống tạo trùng:** trong `prisma.$transaction`, khóa dòng `User` của người dùng (`SELECT ... FOR UPDATE`) rồi mới đọc task ôn đang mở và tạo task; hai request đồng thời phải chờ nhau, request sau thấy task vừa tạo và báo "bỏ qua". Khung giờ cũng được kiểm tra lại trong cùng transaction.

**Khung trống (`utils/freeTime.js`):** làm việc theo phút trong ngày (giờ Việt Nam UTC+7). Khoảng bận = buổi học `SCHEDULED` (giờ bắt đầu tiết đầu → giờ kết thúc tiết cuối, ± 15 phút), task đã xếp giờ `[startAt, dueAt)`, hạn chót là một điểm `[dueAt, dueAt + 1 phút)`. Duyệt từ đầu khung giờ (hoặc bây giờ + 15 phút, làm tròn bội 15), gặp khoảng bận thì nhảy tới cuối khoảng bận. Nếu bất kỳ buổi học nào trong khoảng tìm kiếm dùng tiết **chưa có giờ** => trả `MISSING_PERIOD_TIMES`, không đề xuất khung nào (không suy giờ từ số tiết).

**Phân quyền:** mọi truy vấn lọc theo `userId` hiện tại; bộ câu hỏi của người khác/đã xóa => 404; tài liệu nguồn chỉ hiện khi người dùng còn quyền đọc (của mình hoặc chia sẻ trong nhóm đang tham gia).

## 10c. Chia sẻ tài liệu và bộ câu hỏi qua UniShare

Mở rộng bảng `Post` có sẵn (không tạo hệ thống chia sẻ riêng): loại bài `QUIZ` + cột `quizSetId` (NULL, `ON DELETE SET NULL`). Tài liệu dùng cột `fileId` như trước.

**Ai được làm gì:**

| Hành động | Điều kiện (kiểm tra ở Model) |
|---|---|
| Đính kèm file / bộ câu hỏi | `checkAttachments`: thuộc người đăng, chưa vào Thùng rác; bộ câu hỏi có ≥ 1 câu; bài `QUIZ` ↔ có `quizSetId`; bắt buộc `copyrightConfirmed` |
| Tải file đính kèm | `DriveModel.readableFile`: chủ file, thành viên nhóm được chia sẻ, hoặc file gắn vào bài `PUBLISHED` chưa xóa |
| Làm bài bộ câu hỏi | `QuizModel.playableSet`: chủ bộ câu hỏi, hoặc bộ chưa xóa gắn vào bài `QUIZ` `PUBLISHED` chưa xóa. Chỉ mở `startAttempt`; bài làm thuộc người làm (`ownAttempt`) |
| Xem / sửa câu hỏi, flashcard, lật đáp án | Vẫn `ownSet` (chỉ chủ sở hữu) |

**Không lộ dữ liệu:** chi tiết bài trả `QuizModel.sharedSummary` (tiêu đề, mô tả, chương, số câu, danh sách chủ đề) – không có câu hỏi, đáp án, giải thích, `sourceFileId`. Câu hỏi khi làm bài đi qua `publicQuestion` (không đáp án). Đáp án chỉ trả sau khi nộp, hoặc cho từng câu đã trả lời ở chế độ Luyện tập. `attemptView` thêm `canManage` / `sharedPostId` và bỏ id chủ bộ câu hỏi khỏi phản hồi. Tài liệu nguồn của bộ câu hỏi chỉ công khai khi người đăng tự đặt `fileId` = file đó (ô tích riêng trên form).

**Gỡ / kiểm duyệt / Thùng rác:** gỡ bài chỉ đặt `Post.deletedAt`; moderator đổi `status`. Vì quyền tải file và quyền làm bài đều suy ra từ bài `PUBLISHED` chưa xóa, ẩn/gỡ bài là thu hồi quyền ngay, không cần dọn dữ liệu. Nội dung gốc vào Thùng rác => bài trả `quizUnavailable` / `fileUnavailable`.

**Frontend:** `share-editor.js` (chọn loại "Bộ câu hỏi", ô tích tài liệu nguồn, hộp thoại xem trước trước khi gửi), `share-post.js` (thẻ bộ câu hỏi + "Làm bài" gọi `POST /quiz/sets/:id/attempts`), `quiz-play.js` (người không phải chủ: quay về bài chia sẻ, ẩn flashcard / tạo task ôn).

## 11. Mở rộng về sau

- Thêm parser trường khác: `utils/importers/<truong>Adapter.js`.
- OCR: thêm bước trong `extractText()` cho PDF không có lớp chữ.
- Vector DB: thay phần semantic trong `models/retrievalModel.js`.
- Lưu trữ đám mây: thay `utils/fileStorage.js` (giữ nguyên giao diện `save/read/copy/remove/absolutePath`).
