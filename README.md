# UniVerse – Student Super App

UniVerse là nền tảng web dành cho sinh viên đại học, gồm **9 phân hệ** liên kết dữ liệu với nhau:

| Phân hệ | Chức năng chính |
|---|---|
| **UniSchedule** | Học kỳ, môn học, lịch học nhiều khoảng ngày, **import thời khóa biểu KMA (.xls/.xlsx)** và CSV, xem tuần/tháng, **chặn lưu môn trùng lịch cho tới khi người dùng xác nhận thay môn cũ**, cấu hình tiết học |
| **UniDrive** | Upload/download, thư mục, di chuyển, sao chép, thùng rác, nhãn, môn học, yêu thích, xem trước, trích xuất văn bản PDF/DOCX/TXT, tìm kiếm nội dung |
| **UniNote** | Ghi chú dạng khối (heading, danh sách, checklist, bảng, code, ảnh, liên kết), trang con, tự động lưu có kiểm soát phiên bản |
| **UniSheet** | Bảng tính nhiều trang, bộ xử lý công thức riêng (SUM, AVERAGE, MAX, MIN, COUNT, IF, SUMIF, COUNTIF), định dạng, sắp xếp, lọc, import/export CSV/XLSX |
| **UniTask** | Công việc, deadline, ưu tiên, nhắc nhở, List / Kanban / Calendar, liên kết môn học & buổi học, **task ôn tập** gắn bộ câu hỏi + chủ đề, phiên ôn đã xếp giờ |
| **UniAI** | Chat AI (OpenAI hoặc Gemini qua backend), lịch sử hội thoại, hỏi đáp dựa trên tài liệu (RAG) kèm nguồn trích dẫn |
| **UniQuiz** | Bộ câu hỏi 4 dạng, sinh câu hỏi từ tài liệu bằng AI, Quick Quiz / Practice / Mock Test / Flashcards, **chủ đề cần ôn → task ôn → xếp lịch → đo tiến bộ** (xem mục 9c) |
| **UniGroup** | Nhóm học tập, mời / mã tham gia, phân quyền trưởng nhóm, giao nhiệm vụ, chia sẻ tài liệu & ghi chú, thảo luận, lịch sử hoạt động |
| **UniShare** | Bài viết / tài liệu / đề cương / **bộ câu hỏi UniQuiz** cộng đồng (xem trước trước khi đăng; người xem làm bài nhưng không thấy đáp án trước khi nộp), bình luận, đánh giá, bookmark, báo cáo vi phạm, kiểm duyệt (Moderator/Admin) |

Chức năng dùng chung: Dashboard (dữ liệu thật, khu **Việc nên học tiếp**), Notification Center, UniSearch (Ctrl+K), Favorites, Recently Viewed, Trash, Activity History, Profile & Settings, Dark Mode.

---

## 1. Công nghệ

- **Backend:** Node.js (≥ 22.12, đã kiểm tra trên Node 26) · Express 5 · JavaScript (ES Modules) · kiến trúc MVC · Prisma ORM 6 · MySQL 8
- **Frontend:** HTML5 · CSS3 · Vanilla JavaScript (ES Modules) · Fetch API – không framework
- **Thư viện:** zod (validation), bcrypt, express-session + express-mysql-session, helmet, express-rate-limit, multer, nodemailer (gửi email), SheetJS CE 0.20.3 (đọc `.xls` & `.xlsx`), csv-parse, pdf-parse, mammoth, supertest
- **Kiểm thử:** `node:test` (có sẵn trong Node) + Supertest

> **Vì sao SheetJS từ cdn.sheetjs.com?** Bản `xlsx` trên npm (0.18.5) đã cũ và có lỗ hổng bảo mật đã công bố. SheetJS Community Edition 0.20.3 (giấy phép Apache-2.0) chỉ phát hành qua CDN chính thức – `package.json` trỏ thẳng tới tarball đó. ExcelJS **không** đọc được `.xls` nên không được dùng.

## 2. Yêu cầu môi trường

- Node.js 22.12+ và npm
- MySQL Server 8.x đang chạy (Windows: service `MySQL80`)
- (Tùy chọn) API key OpenAI hoặc Gemini để bật tính năng AI

## 3. Cài đặt

```bash
npm install
```

npm 11 yêu cầu duyệt install script. Nếu thấy cảnh báo `install-scripts`, chạy:

```bash
npm install-scripts approve bcrypt @prisma/client @prisma/engines prisma
npm rebuild bcrypt @prisma/engines prisma
```

## 4. Cấu hình MySQL

Tạo database và (khuyến nghị) một user riêng cho ứng dụng – chạy trong MySQL client với tài khoản quản trị:

```sql
CREATE DATABASE universe CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'universe_app'@'localhost' IDENTIFIED BY 'mat-khau-cua-ban';
GRANT ALL PRIVILEGES ON universe.* TO 'universe_app'@'localhost';
FLUSH PRIVILEGES;
```

Trên Windows, `mysql.exe` nằm ở `C:\Program Files\MySQL\MySQL Server 8.0\bin\` (có thể chưa có trong PATH).

## 5. Cấu hình `.env`

```bash
cp .env.example .env      # Windows PowerShell: Copy-Item .env.example .env
```

Các biến quan trọng:

| Biến | Ý nghĩa |
|---|---|
| `DATABASE_URL` | `mysql://USER:PASSWORD@localhost:3306/universe` (ký tự đặc biệt trong mật khẩu phải URL-encode, vd `@` → `%40`) |
| `SESSION_SECRET` | Chuỗi ngẫu nhiên ≥ 32 ký tự: `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"` |
| `PORT` | Mặc định `3000` |
| `UPLOAD_MAX_MB`, `USER_STORAGE_QUOTA_MB` | Giới hạn upload & dung lượng mỗi người dùng |
| `AI_*` | Xem mục 9 |
| `APP_URL`, `SMTP_*`, `MAIL_FROM` | Quên mật khẩu & gửi email – xem mục 9b |

`.env` đã nằm trong `.gitignore` – **không commit file này**.

## 6. Migration

```bash
npm run db:deploy     # áp dụng migration có sẵn (prisma/migrations) – không xóa dữ liệu
```

Khi phát triển và thay đổi `prisma/schema.prisma`: `npm run db:migrate` (user MySQL cần quyền tạo database tạm "shadow").

Sau khi kéo code mới có migration: dừng server đang chạy (trên Windows server giữ file DLL của Prisma) rồi chạy `npm run db:deploy` và `npm run db:generate`.

| Migration | Nội dung |
|---|---|
| `20261118000000_init` | Toàn bộ bảng ban đầu |
| `20261118100000_blue_theme_defaults` | Màu giao diện mặc định |
| `20261207000000_password_reset` | Bảng yêu cầu đặt lại mật khẩu |
| `20261214000000_study_review_tasks` | Bảng `Task` thêm 3 cột **cho phép NULL**: `quizSetId`, `reviewTopic`, `startAt` (+ 2 index, khóa ngoại `ON DELETE SET NULL`). Không đổi/xóa dữ liệu cũ; seed không cần sửa. |
| `20261216000000_share_quiz_sets` | Bảng `Post` thêm loại bài `QUIZ` và cột `quizSetId` **cho phép NULL** (+ index, khóa ngoại `ON DELETE SET NULL`). Bài viết cũ giữ nguyên; seed không cần sửa. |

## 7. Seed dữ liệu

```bash
npm run db:seed
```

- Tạo cấu hình tiết 1–10 (sáng 1–5, chiều 6–10) **chưa có giờ** – chỉ khi bảng đang trống.
- Chỉ khi `NODE_ENV=development`: tạo dữ liệu **DEMO** (gắn nhãn `[Demo]`, cờ `isDemo`, banner cảnh báo trên giao diện). Seed **không** xóa hoặc ghi đè dữ liệu đang có.

### Tài khoản demo (chỉ môi trường phát triển)

| Email | Vai trò |
|---|---|
| `demo.student@universe.local` | Student |
| `demo.moderator@universe.local` | Moderator |
| `demo.admin@universe.local` | Admin |

Mật khẩu: giá trị `SEED_DEMO_PASSWORD` nếu có, mặc định `Demo@2026`. **Không dùng tài khoản demo trên môi trường thật.**

## 8. Khởi chạy

```bash
npm run dev     # tự khởi động lại khi sửa code
npm start       # chạy thường
```

Mở `http://localhost:3000`. Một server Express duy nhất phục vụ cả frontend (thư mục `public/`) và API (`/api/v1`). Kiểm tra sức khỏe: `GET /api/v1/system/health`.

## 9. Cấu hình AI Provider

```env
AI_PROVIDER=gemini            # hoặc openai; để trống = AI "chưa cấu hình"
GEMINI_API_KEY=AIza...        # nếu dùng Gemini (https://aistudio.google.com/apikey)
OPENAI_API_KEY=sk-...         # nếu dùng OpenAI (https://platform.openai.com/api-keys, cần billing)
AI_API_KEY=                   # (tùy chọn) key chung cho provider đang chọn
AI_CHAT_MODEL=                # bỏ trống = mặc định: gemini-flash-latest / gpt-4o-mini
AI_EMBEDDING_MODEL=           # bỏ trống = gemini-embedding-001 / text-embedding-3-small
AI_FALLBACK_MODEL=            # (tùy chọn) model dùng cho 1 lần thử lại khi model chính báo quá tải (503); trống = thử lại model chính
AI_EMBEDDINGS_ENABLED=true
AI_MAX_OUTPUT_TOKENS=2048
AI_DAILY_REQUEST_LIMIT=100
```

Khi AI lỗi, UniVerse báo đúng nguyên nhân và **không lưu** nội dung nào: quá tải/tạm ngừng (503, "high demand") → `AI_OVERLOADED`; giới hạn tần suất/hết hạn mức (429) → `AI_PROVIDER_RATE_LIMIT`; API key sai/không có quyền → `AI_AUTH`/`AI_FORBIDDEN`; quá thời gian → `AI_TIMEOUT`; mất mạng → `AI_NETWORK`; AI trả dữ liệu hỏng → `AI_BAD_JSON`. Chỉ lỗi quá tải được tự thử lại **đúng 1 lần** (chờ 1,5 giây, tổng thời gian vẫn trong `AI_TIMEOUT_MS`).

Kiểm tra kết nối (không cần chạy server): `npm run ai:check` – in model khả dụng với key của bạn và gọi thử chat/embedding. Admin cũng có nút **Kiểm tra kết nối AI** trong trang Quản trị. Sau khi sửa `.env` phải **khởi động lại server** (`--watch` không theo dõi file `.env`).

- API key chỉ tồn tại phía server; frontend không bao giờ nhận key.
- Khi chưa có key: giao diện hiển thị "AI chưa được cấu hình", API trả `503 AI_NOT_CONFIGURED`. **Không có câu trả lời giả lập.** Các module khác vẫn hoạt động.
- Có timeout, rate limit theo người dùng, hạn mức lượt/ngày, giới hạn độ dài vào/ra, ghi nhận token (bảng `AiUsage`).
- Nội dung tài liệu chỉ được gửi tới AI khi người dùng **chủ động** bấm (tóm tắt, hỏi đáp, tạo quiz, bật embedding).
- Tên model mặc định nằm duy nhất ở `config/index.js` – hãy đổi theo model mà tài khoản của bạn được phép dùng.

## 9b. Quên mật khẩu & trang Quản trị

Người dùng bấm **Quên mật khẩu?** ở trang đăng nhập, nhập email rồi bấm **Gửi mã OTP**. Có 2 cách xử lý, tự chọn theo cấu hình:

| Cấu hình | Điều gì xảy ra |
|---|---|
| **Có** `SMTP_HOST` + `MAIL_FROM` | Hệ thống gửi **mã OTP 6 chữ số** vào email. Người dùng nhập mã + mật khẩu mới ngay trên trang. Gửi lỗi => chuyển sang cách bên dưới. |
| **Không** có SMTP | Không gửi được mã. Yêu cầu chờ trong **Quản trị → Quên mật khẩu**, các Admin nhận thông báo. Admin xác minh chủ tài khoản, bấm **Tạo link** rồi gửi link cho người dùng (Zalo, Messenger...). |

```env
APP_URL=http://localhost:3000     # địa chỉ người dùng mở web – dùng cho link do Admin tạo
PASSWORD_RESET_TTL_MINUTES=60     # thời hạn link do Admin tạo (mã OTP luôn hết hạn sau 5 phút)
# Gmail: bật xác minh 2 bước rồi tạo "App Password" tại https://myaccount.google.com/apppasswords
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=dia-chi@gmail.com
SMTP_PASS=app-password-16-ky-tu
MAIL_FROM="UniVerse <dia-chi@gmail.com>"
```

- **Mã OTP**: tạo bằng `crypto.randomInt`, hết hạn sau **5 phút**, dùng **1 lần**. Database chỉ lưu HMAC-SHA256 (khóa `SESSION_SECRET` + muối riêng), không lưu mã gốc; mã không bao giờ xuất hiện trong API, log hay URL.
- Nhập sai **5 lần** => mã bị hủy, phải gửi mã mới. Gửi lại phải chờ **60 giây**; mỗi email tối đa **5 mã / giờ**, mỗi IP tối đa 20 yêu cầu / giờ; gửi mã mới thì mã cũ bị hủy.
- Bước nhập mã chỉ chạy trên đúng trình duyệt (phiên) đã gửi yêu cầu – không đổi được mật khẩu chỉ bằng cách biết email hay gọi thẳng API.
- Link do Admin tạo chỉ dùng **1 lần**, có hạn; tạo link mới thì link cũ bị hủy. Database chỉ lưu SHA-256 của mã link.
- Đặt lại thành công (bằng mã hoặc link) => tài khoản bị **đăng xuất khỏi mọi thiết bị**.
- API quên mật khẩu luôn trả cùng một câu, không cho biết email có tồn tại hay không (email không tồn tại thì không gửi thư). Giới hạn 5 lần gửi / 15 phút / IP.
- Admin cũng có thể tạo link cho bất kỳ ai (nút chìa khóa ở tab **Người dùng**), kể cả khi họ chưa gửi yêu cầu.

Trang **Quản trị** (`/admin`, chỉ Admin) gồm: **Tổng quan** (số người dùng, đăng ký mới, đăng nhập 24 giờ, tài khoản bị khóa, số file/ghi chú/công việc/bài viết, việc cần xử lý), **Người dùng** (tìm, lọc theo vai trò/trạng thái, phân trang, đổi vai trò, khóa/mở khóa, tạo link đặt lại mật khẩu), **Quên mật khẩu**, **Hệ thống** (kết nối AI, cấu hình tiết học).

## 9c. Hành trình ôn tập (UniQuiz → UniTask → lịch → đo tiến bộ)

```
Tài liệu UniDrive ──(AI, tùy chọn)──> Bộ câu hỏi có chủ đề ──> Làm bài
      ▲                                                          │
      │ link tài liệu nguồn + trang                              ▼
 Task ôn (UniTask) <── xem trước, chọn, sửa ── Chủ đề cần ôn (từ kết quả thật)
      │  ├─ chỉ đặt hạn ôn                                        ▲
      │  └─ xếp vào giờ trống (tránh buổi học, phiên đã xếp, deadline)
      ▼                                                          │
 Nhắc nhở (tác vụ nền mỗi phút) ──> Luyện tập lại chủ đề ──> So sánh với lần trước
```

**Cách dùng:** UniQuiz → khung **Chủ đề cần ôn** → **Tạo task ôn** → xem trước, chọn chủ đề, sửa tiêu đề/ưu tiên/mô tả → chọn *Chỉ đặt hạn ôn* hoặc *Xếp vào giờ trống* → **Lưu**. Task ôn có đường dẫn **Luyện tập lại** (mở sẵn chế độ Luyện tập đúng chủ đề). Trang kết quả bài làm có khung **Tiến bộ so với lần trước**. Dashboard có khu **Việc nên học tiếp**.

**Quy tắc (cố định, hiển thị ngay trên giao diện):**

| Quy tắc | Giá trị |
|---|---|
| Chủ đề **cần ôn** | đúng **dưới 60%** ở lần làm gần nhất có chủ đề đó, cần **≥ 3 câu trả lời** (gộp các lần trước nếu lần gần nhất chưa đủ 3 câu) |
| Kết luận **Tiến bộ / Giảm** | mỗi lần làm có **≥ 5 câu** của chủ đề **và** chênh lệch **≥ 20 điểm %**; ít hơn => "Chưa đủ câu để kết luận" |
| So điểm toàn bài | chỉ với lần trước có **cùng số câu** (luyện riêng 1 chủ đề không so với thi thử cả bộ) |
| Chống tạo trùng | không tạo task ôn khi đã có task ôn **còn mở** cùng bộ câu hỏi + chủ đề (không phân biệt hoa thường/dấu); bấm Lưu nhiều lần cùng lúc vẫn chỉ tạo 1 task (khóa theo người dùng trong transaction) |
| Giờ trống | khung giờ người dùng chọn, trừ buổi học (± 15 phút), phiên ôn đã xếp, thời điểm hạn chót và giờ đã qua (sớm nhất = bây giờ + 15 phút); bước 15 phút; mỗi ngày tối đa 1 phiên trong hộp thoại |

**API** (đều cần đăng nhập, request ghi cần CSRF; chỉ đọc/ghi dữ liệu của người dùng hiện tại):

| Method & đường dẫn | Mô tả |
|---|---|
| `GET /api/v1/study/review-suggestions?setId=` | Chủ đề cần ôn kèm bộ câu hỏi, môn học, tài liệu nguồn (+ trang liên quan, tìm theo từ khóa), câu làm sai, task ôn đang mở; danh sách chủ đề **chưa đủ dữ liệu** và số câu **chưa gắn chủ đề** |
| `POST /api/v1/study/review-tasks` | `{ items: [{ quizSetId, topic, title?, description?, priority?, startAt?, dueAt?, remindAt? }] }` (1–10 mục). Trả `{ created, skipped }` – mục bị bỏ qua có lý do (trùng, khung giờ không còn trống) |
| `GET /api/v1/study/free-slots?days=7&windowStart=19:00&windowEnd=22:00&duration=60&perDay=2` | Khung giờ trống. `status`: `OK`, `NO_FREE_SLOT`, `MISSING_PERIOD_TIMES` |
| `GET /api/v1/study/attempts/:id/progress` | So sánh bài làm đã nộp với lần trước theo từng chủ đề |
| `GET /api/v1/study/next-steps` | Tối đa 6 việc nên làm (quá hạn, phiên ôn sắp tới, deadline 3 ngày, task ôn chưa xong, chủ đề yếu chưa có task, nhắc làm lại quiz) kèm lý do + đường dẫn, và ghi chú dữ liệu còn thiếu |

**Giới hạn cần biết:**

- **Giờ tiết học:** seed tạo tiết 1–10 **chưa có giờ**. Khi buổi học trong khoảng tìm kiếm dùng tiết chưa có giờ, UniVerse **không đoán giờ từ số tiết** và không đề xuất khung nào (`MISSING_PERIOD_TIMES`) – vẫn tạo task ôn có hạn chót bình thường. Admin nhập giờ tại **Quản trị → Hệ thống → Cấu hình tiết học** (bảng tiết học dùng chung cho mọi người dùng).
- Giờ trống chỉ biết lịch học UniSchedule và công việc trong UniTask (không biết lịch ngoài, thời gian di chuyển...). Múi giờ cố định UTC+7.
- Đề xuất ôn **không dùng AI** (chỉ thống kê + tìm đoạn tài liệu bằng từ khóa) nên chạy được khi AI chưa cấu hình; chỉ bước sinh câu hỏi từ tài liệu cần AI. AI không tự tạo/sửa task hay lịch.
- Câu hỏi **không có chủ đề** không được tính theo chủ đề (giao diện báo số câu thiếu và nút "Gắn chủ đề").
- Nhắc nhở dùng tác vụ nền hiện có (quét mỗi phút, gửi thông báo trong app).
- Task ôn chỉ dành cho cá nhân (không áp dụng cho nhiệm vụ nhóm).

## 9d. Trùng lịch khi thêm / sửa / nhập môn (UniSchedule)

**Quy tắc trùng:** hai buổi học trùng khi **cùng một ngày cụ thể** và **khoảng tiết chồng nhau** (tiết 1-3 và 3-5 trùng ở tiết 3). Khác phòng vẫn tính là trùng. Không so theo tên môn, thứ trong tuần hay chuỗi hiển thị. Buổi đã đánh dấu "Nghỉ" và môn trong Thùng rác không tính.

**Cách dùng:** khi bấm *Thêm môn* / *Lưu thay đổi* / *Xác nhận nhập*, UniVerse kiểm tra trước (không lưu gì). Nếu trùng, hộp thoại liệt kê môn cũ, từng ngày/tiết/phòng bị trùng và dữ liệu bị ảnh hưởng:

- **Không thêm** (hoặc *Không lưu* / *Không nhập*): đóng hộp thoại, không có gì được lưu, lịch cũ giữ nguyên.
- **Xóa môn cũ và thêm môn mới**: xóa hẳn các môn cũ được liệt kê khỏi database (không vào Thùng rác) rồi mới lưu môn mới, trong **một transaction**. Bước nào lỗi thì hoàn tác toàn bộ.

**Khi xóa môn cũ:** toàn bộ buổi học của môn, ghi chú của môn và ghi chú từng buổi học bị xóa. Công việc, ghi chú UniNote, tài liệu, bộ câu hỏi và bảng tính gắn với môn **được giữ lại** nhưng bỏ liên kết môn. Hộp thoại ghi rõ từng con số.

**An toàn phía server:** server khóa theo người dùng, tự tính lại danh sách môn trùng trong transaction và chỉ xóa khi `replaceSubjectIds` **khớp đúng** danh sách đó. Nếu lịch đã thay đổi sau bước kiểm tra, hoặc gửi id môn của người khác hay id môn không trùng, server trả **409** và không ghi gì.

| API | Mô tả |
|---|---|
| `POST /api/v1/schedules/subjects/check-conflicts` | `{ subjectId?, name?, periods }` – chỉ kiểm tra. Trả `{ hasConflict, conflicts: [{ subjectId, subjectName, subjectCode, clashes: [{ date, newStartPeriod, newEndPeriod, newRoom, oldStartPeriod, oldEndPeriod, oldRoom }], impact }] }` |
| `POST /api/v1/schedules/subjects`, `PATCH /api/v1/schedules/subjects/:id` | Thêm `replaceSubjectIds` sau khi người dùng xác nhận. Trùng mà chưa xác nhận: **409** `SCHEDULE_CONFLICT`; danh sách không khớp: **409** `SCHEDULE_CHANGED` (kèm `details.conflicts` mới nhất). Sửa môn chỉ kiểm tra khi có gửi `periods` |
| `POST /api/v1/schedules/import/:id/check-conflicts` | Cùng dữ liệu với bước xác nhận nhập – chỉ kiểm tra trùng với môn **đã có** |
| `POST /api/v1/schedules/import/:id/confirm` | Thêm `replaceSubjectIds`; trùng mà chưa xác nhận thì 409 và hoàn tác cả học kỳ mới vừa tạo |

**Giới hạn:**

- Trùng giữa các môn **trong cùng một file** nhập vẫn chỉ là cảnh báo (file của trường đôi khi có chỗ chồng tiết hợp lệ). Bước xác nhận vẫn hỏi lại trước khi lưu.
- Khôi phục một môn từ Thùng rác **chưa** kiểm tra trùng lịch.
- Sửa lịch một môn sẽ tạo lại toàn bộ buổi học của môn đó (như trước đây). Ghi chú từng buổi và liên kết công việc ↔ buổi học của chính môn đó sẽ mất.
- Chế độ *Thay thế môn đã tồn tại* (cùng mã + lớp học phần) khi nhập vẫn chuyển môn cũ vào Thùng rác như trước.

## 9e. Chia sẻ tài liệu và bộ câu hỏi (UniShare)

**Cách dùng:** UniDrive → menu file → *Chia sẻ lên UniShare*, hoặc UniQuiz → trang bộ câu hỏi → *Chia sẻ lên UniShare* (hay *UniShare → Đăng bài*, chọn loại *Bộ câu hỏi*). Nhập tiêu đề, mô tả, môn học, chủ đề, tích xác nhận có quyền chia sẻ, rồi bấm *Xem trước và đăng*. Hộp thoại xem trước liệt kê chính xác những gì sẽ công khai; bài chỉ được đăng sau khi bấm *Xác nhận đăng*.

**Quyền và dữ liệu:**

- Chỉ chia sẻ được file / bộ câu hỏi **của chính mình** và chưa vào Thùng rác. Bộ câu hỏi phải có ít nhất 1 câu. Bắt buộc xác nhận bản quyền.
- Người xem thấy tiêu đề, số câu, danh sách chủ đề và làm bài bằng đúng cơ chế làm quiz có sẵn: câu hỏi gửi về **không kèm đáp án/giải thích**. Đáp án chỉ hiện sau khi nộp bài (chế độ *Luyện tập*: hiện đáp án của câu vừa trả lời). Người xem không mở được trang soạn câu hỏi, flashcard, không sửa được bộ câu hỏi; kết quả làm bài chỉ người làm xem được.
- **Tài liệu nguồn của bộ câu hỏi không tự công khai.** Muốn chia sẻ, người đăng tích riêng ô *Chia sẻ kèm tài liệu nguồn*. Bỏ tích thì người xem mất quyền tải.
- **Gỡ bài** (người đăng, Moderator/Admin) chỉ xóa bài viết, **không** xóa file hay bộ câu hỏi gốc. Kết quả người xem đã làm vẫn còn.
- Bài bị Moderator **ẩn/gỡ**, bài bị xóa, hoặc file/bộ câu hỏi gốc vào Thùng rác: người khác không tải / làm bài được nữa. Trang bài viết báo "không còn được chia sẻ". Khôi phục thì dùng lại được.
- Báo cáo vi phạm và kiểm duyệt dùng chung cơ chế UniShare hiện có (bài loại *Bộ câu hỏi* cũng là một bài viết).

**Giới hạn:**

- Danh sách chọn file trong form đăng bài chỉ có file ở thư mục gốc UniDrive. File trong thư mục con chia sẻ được qua menu file của UniDrive.
- Moderator chưa có màn hình xem nội dung câu hỏi của bài đang bị ẩn (làm bài chỉ được khi bài đang công khai).
- Người xem không sao chép được bộ câu hỏi về UniQuiz của mình. Bộ câu hỏi người khác không xuất hiện trong gợi ý ôn tập.

## 10. Chạy test

```bash
npm test            # toàn bộ
npm run test:unit   # parser KMA, logic lịch, bộ công thức (không cần DB)
npm run test:api    # luồng API trên MySQL thật (tự bỏ qua nếu chưa kết nối DB)
```

Test API tạo người dùng email ngẫu nhiên `*@test.universe` và xóa chúng khi kết thúc.

Test hành trình ôn tập: `tests/unit/study.test.js` (khung giờ trống, thống kê chủ đề – không cần DB) và `tests/api/study.test.js` (tài liệu → quiz → task ôn → lịch → làm lại, trên MySQL thật). File API này dùng `tests/aiMock.js` để **giả lập** nhà cung cấp AI ngay trong tiến trình test: không gọi Internet, không dùng API key thật, không tốn phí; mọi request ra ngoài khác bị chặn. Test xếp lịch "có giờ tiết học" truyền giờ tiết học giả định vào model, **không sửa** bảng tiết học trong database.

Test trùng lịch: `tests/unit/schedule-conflict.test.js` (quy tắc chồng tiết, khác ngày, khác phòng, nhiều khoảng ngày – không cần DB) và `tests/api/schedule-conflict.test.js` (không trùng, "Không thêm", xác nhận thay, rollback khi lỗi giữa chừng, lịch đổi sau bước xem trước, id môn của người khác, sửa môn, nhập file). Test chia sẻ: `tests/api/share-content.test.js` (quyền sở hữu, không lộ đáp án/tài liệu nguồn, gỡ bài, kiểm duyệt, Thùng rác).

**File thời khóa biểu KMA thật:** đặt 2 file `.xls` vào `tests/fixtures/kma/` (đã gitignore vì chứa thông tin cá nhân). Test sẽ tự kiểm tra cấu trúc file thật; khi chưa có, test dùng fixture ẩn danh `tests/fixtures/kma-anonymized.xls` (sinh bằng `node tests/fixtures/build-anonymized-fixture.js`).

## 11. Cấu trúc thư mục

```
UniVerse/
├── app.js            # điểm khởi động: cấu hình middleware, gắn router, mở cổng
├── config/           # index.js (đọc .env), database.js (kết nối MySQL qua Prisma)
├── routes/           # ánh xạ đường dẫn -> middleware -> hàm controller
├── controllers/      # nhận req, gọi Model, trả JSON
├── models/           # đọc/ghi MySQL và quy tắc nghiệp vụ, không chứa req/res
├── middlewares/      # đăng nhập, phân quyền, CSRF, upload, giới hạn tần suất, ghi log, bắt lỗi
│   └── validators/   # quy định dữ liệu hợp lệ cho từng chức năng
├── utils/            # hàm tiện ích: logger, lỗi chuẩn, lưu file, gọi AI, tác vụ nền
│   └── importers/    # đọc file thời khóa biểu (kmaAdapter.js, genericAdapter.js)
├── public/           # frontend tĩnh, đóng vai trò View (HTML, CSS, JavaScript)
├── prisma/           # schema.prisma, migrations/, seed.js
├── storage/          # file người dùng tải lên – không nằm trong public, truy cập qua API có kiểm tra quyền
├── scripts/          # ai-check.js
├── tests/            # unit/, api/, fixtures/
└── docs/             # LEARNING_GUIDE (đọc trước nếu mới học), ARCHITECTURE, PROJECT_PLAN, PROGRESS, BACKUP
```

## 12. Backup & Restore

Xem chi tiết tại [docs/BACKUP.md](docs/BACKUP.md). Tóm tắt:

```bash
# Backup database (Windows: dùng đường dẫn đầy đủ tới mysqldump.exe)
mysqldump -u USER -p --single-transaction --routines --default-character-set=utf8mb4 universe > backup_universe.sql
# Restore
mysql -u USER -p universe < backup_universe.sql
# Backup file upload: sao chép thư mục storage/ (uploads + avatars) cùng thời điểm với database
```

UniVerse **chưa** có backup tự động – cần lên lịch thủ công (Task Scheduler / cron).
