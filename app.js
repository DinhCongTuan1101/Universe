/**
 * UniVerse – điểm khởi động của ứng dụng (npm start hoặc node app.js).
 * File này chỉ làm 3 việc: cấu hình middleware, gắn các Router, mở cổng lắng nghe.
 *
 * Đường đi của một request:
 *   Trình duyệt -> middleware chung -> routes/ -> controllers/ -> models/ -> MySQL
 */
import path from "node:path";
import express from "express";

import config from "./config/index.js";
import prisma, { checkDatabase } from "./config/database.js";
import logger from "./utils/logger.js";
import { startJobs, stopJobs } from "./utils/jobs.js";

import { securityHeaders } from "./middlewares/security.js";
import { sessionMiddleware, sessionStore } from "./middlewares/session.js";
import { requestLogger } from "./middlewares/requestLogger.js";
import { apiLimiter } from "./middlewares/rateLimiters.js";
import { loadUser } from "./middlewares/auth.js";
import { verifyCsrf } from "./middlewares/csrf.js";
import { errorHandler, notFoundApi } from "./middlewares/errorHandler.js";

import systemRoutes from "./routes/systemRoutes.js";
import authRoutes from "./routes/authRoutes.js";
import userRoutes from "./routes/userRoutes.js";
import adminRoutes from "./routes/adminRoutes.js";
import dashboardRoutes from "./routes/dashboardRoutes.js";
import scheduleRoutes from "./routes/scheduleRoutes.js";
import driveRoutes from "./routes/driveRoutes.js";
import noteRoutes from "./routes/noteRoutes.js";
import sheetRoutes from "./routes/sheetRoutes.js";
import taskRoutes from "./routes/taskRoutes.js";
import aiRoutes from "./routes/aiRoutes.js";
import quizRoutes from "./routes/quizRoutes.js";
import groupRoutes from "./routes/groupRoutes.js";
import postRoutes from "./routes/postRoutes.js";
import notificationRoutes from "./routes/notificationRoutes.js";
import searchRoutes from "./routes/searchRoutes.js";
import libraryRoutes from "./routes/libraryRoutes.js";
import studyRoutes from "./routes/studyRoutes.js";

const app = express(); // Gọi hàm express() để tạo đối tượng ứng dụng Express và gán vào biến app.
app.disable("x-powered-by"); // không cho biết server dùng Express

// Cột dung lượng file trong MySQL có kiểu BIGINT.
// Khi chuyển dữ liệu sang JSON bằng JSON.stringify(), BigInt không được hỗ trợ mặc định,
// nên cần chuyển đổi BigInt sang kiểu dữ liệu khác trước khi tạo JSON.
app.set("json replacer", function (key, value) {
  // app.set: thiết lập cấu hình cho đối tượng ứng dụng express (hay còn gọi là app(do bên trên đang gán biến tên app cho đối tượng ứng dụng Express)), bắt buộc có dạng app.set('Tên cấu hình', 'hàm callBack')
  // json replacer: tên cấu hình, chỉ định hàm xử lí dữ liệu khi chuyển sang dạng JSON
  // funtion(key, value): truyền vào cấu hình JSON REPLACER 1 hàm có 2 tham số là key và value để xử lí kiểu dữ liệu
  if (
    typeof value === "bigint"
  ) // điều kiện chạy trong hàm funtion: nếu value có kiểu dữ liệu là bigInt( là kiểu số vượt qua giới hạn số nguyên thông thường mà trong JS biểu diễn chính xác (là $2^{53} - 1$))
  {
    return Number(value);
  } else {
    return value;
  }
});

// ---------------- 1. Middleware chung (chạy lần lượt từ trên xuống) ----------------
//app.use sử dụng để đăng kí middleware để xử lí req,res
app.use(securityHeaders); //middleware bảo mật vào hệ thống giúp thiết lập HTTP Header liên quan đến bảo mật
app.use(express.json({ limit: "5mb" })); /* đọc JSON vào req.body, ví dụ:
                                          Frontend gửi: 
                                           {
                                              "username": "Tuan",
                                              "password": "123456"
                                            }
                                              khi đó backend sẽ xử lí thành dạng:
                                              req.body.username
                                              req.body.password

*/
app.use(
  express.urlencoded({
    extended: false,
    limit: "100kb",
  }),
); /* đọc dữ liệu form vào req.body
extended: false: Sử dụng cách phân tích dữ liệu đơn giản.
limit: "100kb": Giới hạn kích thước dữ liệu 100 KB.
    ví dụ: đường dẫn URL khi nhận dữ liệu có dạng: username=Tuan&age=20
    sau khi xử lí backend có thể lấy dữ liệu dạng req.body.username
                                                  req.body.age
*/
app.use(
  sessionMiddleware,
); /* tạo req.session: quản lí phiên đăng nhập giúp server nhận biết trạng thái đăng nhập.Ví dụ:
Khi người dùng đăng nhập thành công, Server có thể lưu thông tin phiên đăng nhập.
Ở những Request tiếp theo, Server có thể sử dụng Session để nhận biết người dùng.*/
app.use(requestLogger); //ghi nhật kí các yêu gửi đến Server, ví dụ: GET /api/v1/users,....
app.use("/api/v1", apiLimiter, loadUser, verifyCsrf); //Đăng ký ba Middleware apiLimiter, loadUser, verifyCsrf để xử lý các Request có đường dẫn bắt đầu bằng /api/v1, theo đúng thứ tự đã khai báo.

// ---------------- 2. Gắn Router ----------------
app.use("/api/v1/system", systemRoutes);
app.use("/api/v1/auth", authRoutes);
app.use("/api/v1/users", userRoutes);
app.use("/api/v1/admin", adminRoutes); // Quản trị (chỉ Admin)
app.use("/api/v1/dashboard", dashboardRoutes);
app.use("/api/v1/schedules", scheduleRoutes); // UniSchedule
app.use("/api/v1/drive", driveRoutes); // UniDrive
app.use("/api/v1/notes", noteRoutes); // UniNote
app.use("/api/v1/sheets", sheetRoutes); // UniSheet
app.use("/api/v1/tasks", taskRoutes); // UniTask
app.use("/api/v1/ai", aiRoutes); // UniAI
app.use("/api/v1/quiz", quizRoutes); // UniQuiz
app.use("/api/v1/groups", groupRoutes); // UniGroup
app.use("/api/v1/community", postRoutes); // UniShare
app.use("/api/v1/notifications", notificationRoutes);
app.use("/api/v1/search", searchRoutes); // UniSearch
app.use("/api/v1/library", libraryRoutes); // Yêu thích,Gần đây,Thùng rác,Lịch sử
app.use("/api/v1/study", studyRoutes); // Ôn tập: quiz → task ôn → lịch → đo tiến bộ
app.use("/api", notFoundApi); // API không tồn tại => 404 dạng JSON

// ---------------- 3. Frontend (thư mục public) ----------------
app.use(
  express.static(config.publicDir, {
    index: false,
    maxAge: config.isProd ? "1h" : 0,
  }),
);

// Frontend tự chuyển trang bằng JavaScript, nên /notes, /tasks... đều trả về cùng một file index.html
app.use((req, res, next) => {
  const isPage = req.method === "GET" || req.method === "HEAD";
  if (!isPage || path.extname(req.path)) return next(); // có đuôi file (.png, .js...) => để 404 bên dưới xử lý
  res.sendFile(path.join(config.publicDir, "index.html"));
});

app.use((req, res) => {
  res.status(404).sendFile(path.join(config.publicDir, "pages", "404.html"));
});

// ---------------- 4. Bắt lỗi (luôn đặt cuối cùng) ----------------
app.use(errorHandler);

// ---------------- 5. Khởi động máy chủ ----------------
const startServer = async () => {
  try {
    await checkDatabase();
  } catch (error) {
    logger.error(
      'Không kết nối được MySQL. Kiểm tra DATABASE_URL trong .env và đã chạy "npm run db:deploy" chưa.',
      { error: error.message },
    );
    process.exit(1);
  }

  const server = app.listen(config.port, (error) => {
    0;
    if (error) {
      const reason =
        error.code === "EADDRINUSE"
          ? `Cổng ${config.port} đang được chương trình khác sử dụng`
          : error.message;
      logger.error(`Không mở được máy chủ: ${reason}`);
      process.exit(1);
    }
    logger.info(
      `UniVerse đang chạy tại http://localhost:${config.port} (môi trường: ${config.env})`,
    );
    if (config.ai.configured)
      logger.info(
        `AI provider: ${config.ai.provider} – model: ${config.ai.chatModel}`,
      );
    else
      logger.info(
        `AI chưa được cấu hình: ${config.ai.problem} – các tính năng AI sẽ bị tắt.`,
      );
  });

  startJobs(); // tác vụ nền: nhắc deadline, xử lý tài liệu

  // Nhấn Ctrl+C: ngừng nhận request mới, đóng kết nối MySQL rồi mới thoát
  const stopServer = () => {
    logger.info("Đang dừng server...");
    stopJobs();
    server.close(async () => {
      await sessionStore.close();
      await prisma.$disconnect();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10000).unref(); // quá 10 giây thì thoát luôn
  };
  process.on("SIGINT", stopServer);
  process.on("SIGTERM", stopServer);
};

process.on("unhandledRejection", (reason) =>
  logger.error("Có Promise bị lỗi mà chưa được xử lý", { error: reason }),
);

// Khi chạy test, Supertest tự gọi app nên không cần mở cổng
if (!config.isTest) await startServer();

export default app;
