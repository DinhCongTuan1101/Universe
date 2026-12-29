# Sửa hai lỗi UniQuiz và UniGroup trong UniVerse

Bạn đang làm việc trong repo UniVerse (Node.js, Express, Prisma/MySQL, frontend JavaScript thuần). Hãy đọc mã hiện tại, tái hiện, sửa trực tiếp hai lỗi dưới đây và chạy kiểm thử. Giữ nguyên giao diện tiếng Việt, phân quyền, dữ liệu và các thay đổi đang có của tôi. Không sửa `.env`, không in khóa API, không gọi AI trả phí khi kiểm thử. Chỉ sửa trong phạm vi hai lỗi.

## 1. UniQuiz báo sai định dạng khi sinh nhiều câu

Vào `/quiz` → “Sinh câu hỏi từ tài liệu”, chọn PDF UML đã xử lý, nhập chủ đề `dtyj`, chọn 15 câu, độ khó Trung bình, chỉ chọn “Nhiều đáp án” (`MULTIPLE`). Ứng dụng báo “AI đã trả lời nhưng dữ liệu không đúng định dạng nên chưa có gì được tạo hoặc lưu. Hãy thử lại.” Kiểm tra thêm với chủ đề phù hợp và khi bỏ trống chủ đề.

Các điểm đã xác định trong mã hiện tại

- `public/js/pages/quiz.js` và `middlewares/validators/quizValidator.js` cho phép 1–30 câu, mặc định 10. Giữ nguyên phạm vi này. API là `POST /api/v1/quiz/generate`.
- `models/quizModel.js`, hàm `generate()` gọi AI một lần với `Math.min(config.ai.maxOutputTokens, 400 + count * 220)`. Với 15 câu, công thức cho 3.700 token nhưng cấu hình hiện tại chỉ cho 2.048. `models/aiModel.js` cũng áp trần trong `complete()`.
- `utils/aiProviders.js` chỉ xử lý Gemini `MAX_TOKENS` và OpenAI `length` khi nội dung rỗng. Giả lập Gemini trả JSON bị cắt giữa chừng kèm `MAX_TOKENS` đã tái hiện `AI_BAD_JSON` trong `completeJson()`. JSON đầy đủ với 15 và 30 câu vẫn qua. Chưa có phản hồi gốc để khẳng định nguyên nhân của lần trong ảnh.

Yêu cầu sửa

1. Giữ một lần gọi API từ frontend. Ở backend, tải nguồn một lần, chia thành các lô theo ngân sách token, chừa dư cho câu nhiều đáp án và giải thích. Dùng `utils/aiPrompts.js` để yêu cầu đúng số câu từng lô, giữ nguồn, chủ đề, độ khó và loại câu. Tránh lặp giữa các lô. Không chỉ tăng trần token hoặc giới hạn người dùng ở 10 câu.
2. Với JSON bị cắt có tín hiệu hết token, phân biệt `AI_MAX_TOKENS` với `AI_BAD_JSON` kể cả khi đã nhận một phần văn bản. Có thể chia nhỏ lô bị cắt, đặt giới hạn số lần gọi và dừng khi không thể chia nữa. Không tự vá JSON dở. Giữ hành vi của chat văn bản, hạn mức, ghi nhận usage và chính sách thử lại hiện có cho các lỗi khác. JSON hỏng thật không được tự thử lại.
3. Dùng `sanitizeGenerated`, lọc đúng loại, loại câu trùng, gộp tối đa `count` và chạy `matchQuestionSources` cho nguồn file. Giữ đúng `questions`, `requested`, `received`, `discarded`, `note`. Khi nguồn và phản hồi đủ, phải có đúng số câu yêu cầu. Nếu thiếu, báo rõ số thực nhận trên số yêu cầu. Không làm mất các lô hợp lệ khi lô sau bị cắt. Nếu không có kết quả do lỗi, báo đúng nguyên nhân. Chỉ lưu khi người dùng bấm “Lưu các câu đã chọn”.

## 2. UniGroup hiện hai dòng null

Mở `/groups/:id?tab=members` với vai trò `MEMBER`. Một dòng xuất hiện dưới bốn thẻ thống kê, một dòng dưới danh sách thành viên.

Trong `public/js/pages/group-detail.js`, `render()` truyền trực tiếp `null` cho `container.replaceChildren()` khi ẩn mã tham gia (khoảng dòng 37–63). `renderMembers()` làm tương tự với `box.replaceChildren()` khi ẩn lời mời đang chờ (426–477). Kiểm tra cả `aiPlan()` khi thiếu `r.plan` (520–521).

Ưu tiên import `mount as mountChildren` từ `../core/dom.js` để tránh trùng với hàm `mount` của trang. Dùng helper này ở các vị trí trên hoặc chỉ thêm phần tử khi điều kiện đúng. Tham khảo `public/js/pages/groups.js`. Giữ số 0, 0%, nội dung do người dùng nhập và quyền xem mã nhóm, quản lý lời mời. Không ẩn bằng CSS, thay chuỗi toàn trang hay sửa dữ liệu DB.

## Kiểm thử và bàn giao

- Mở rộng `tests/aiMock.js` nếu cần để trả các lô khác nhau và mô phỏng lý do dừng. Test 1, 10, 11, 15, 30 câu với trần 2.048, đặc biệt 15 câu MULTIPLE. Kiểm tra JSON bị cắt, JSON hỏng thật, câu trùng, sai loại, thiếu câu, giới hạn số lần gọi, nguồn và bước lưu. Giữ các test cũ, nhất là `ai-errors`, `quiz-sources`, `study` và `ai-provider`.
- Kiểm tra DOM khi đổi tab, tải lại, với thành viên thường và trưởng nhóm có hoặc không có lời mời. Không còn chữ null thừa, số 0 vẫn hiện, các nút đúng quyền.
- Chạy `npm run test:unit` và `npm run test:api` trên DB kiểm thử nếu có. Báo riêng test bị bỏ qua. Trả lời bằng tiếng Việt, tóm tắt nguyên nhân, file đã sửa, kết quả kiểm thử, ảnh hưởng tới số lượt AI và cách kiểm tra lại trên giao diện.
