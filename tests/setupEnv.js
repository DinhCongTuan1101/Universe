/**
 * Đặt biến môi trường cho bộ test. Phải được import ĐẦU TIÊN, trước app.js và config,
 * vì config chỉ đọc biến môi trường một lần lúc được nạp.
 */
process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'error';
// Mặc định test chạy với AI "chưa cấu hình" – không gọi dịch vụ trả phí.
// File test cần AI thì import tests/aiMock.js trước: AI được giả lập hoàn toàn, không ra Internet.
if (process.env.UNIVERSE_TEST_AI_MOCK !== '1') process.env.AI_PROVIDER = '';
process.env.SMTP_HOST = ''; // không bao giờ gửi email thật khi test (test email dùng useTransport giả)
