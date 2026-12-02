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

const app = express();
app.disable("x-powered-by"); // không cho biết server dùng Express

// Cột dung lượng file trong MySQL có kiểu BigInt, JSON không hỗ trợ kiểu này nên đổi sang Number
app.set("json replacer", (key, value) =>
  typeof value === "bigint" ? Number(value) : value,
);

// ---------------- 1. Middleware chung (chạy lần lượt từ trên xuống) ----------------
app.use(securityHeaders);
app.use(express.json({ limit: "5mb" })); // đọc JSON vào req.body
app.use(express.urlencoded({ extended: false, limit: "100kb" })); // đọc dữ liệu form vào req.body
app.use(sessionMiddleware); // tạo req.session
app.use(requestLogger);
app.use("/api/v1", apiLimiter, loadUser, verifyCsrf); // chỉ áp dụng cho API

// ---------------- 2. Gắn Router ----------------
app.use("/api/v1/system", systemRoutes);
app.use("/api/v1/auth", authRoutes);
app.use("/api/v1/users", userRoutes);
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
app.use("/api/v1/library", libraryRoutes); // Yêu thích, Gần đây, Thùng rác, Lịch sử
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
