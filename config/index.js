/**
 * Đọc và kiểm tra biến môi trường (.env) MỘT lần duy nhất.
 * Các file khác chỉ import config, không đọc process.env trực tiếp.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url)); //- /Universe/config/index.js ->  /Universe/config
const rootDir = path.join(__dirname, ".."); // thư mục gốc của dự án -> rootDir = /Universe

// Nạp .env bằng tính năng có sẵn của Node – không cần thư viện dotenv.
const envFile = path.join(rootDir, ".env"); // thành /Universe/.env
if (
  fs.existsSync(envFile) &&
  !process.env.UNIVERSE_SKIP_ENV_FILE
) // kiểm tra xem file .env có tồn tại không và biến UNIVERSE_SKIP_ENV_FILE đã được bật chưa
{
  process.loadEnvFile(envFile); // nạp các biến môi trường trong file .env vào process.env
}

const env = process.env;
const errors = []; // gom mọi lỗi cấu hình để báo một lần

// ---------------- Các hàm đọc từng kiểu giá trị ----------------
const readText = (name, defaultValue = "") => {
  if (env[name]) {
    return env[name];
  } else {
    return defaultValue;
  }
}; //-> Hàm đọc dữ liệu dạng văn bản, nếu có dữ liệu thì lấy, không thì in ra giá trị mặc định

const readNumber = (name, defaultValue) => {
  if (!env[name]) return defaultValue; // Nếu không có chuỗi của name được chọn thì return giá trị mặc định;
  const value = Number.parseInt(env[name], 10); // Tạo biến value ( chuyển đổi từ dạng chuỗi của name thành dạng số nguyên.)
  if (!(value > 0)) // Nếu số nguyên value không lớn hơn 0
  {
    errors.push(`${name}: phải là số nguyên dương`); // in lỗi
  }
  return value;
}; //-> Hàm đọc dữ liệu dạng số.
const readBoolean = (name, defaultValue) => {
  if (!env[name]) {
    return defaultValue;
  }

  const value = env[name].toLowerCase();

  if (value === "1" || value === "true" || value === "yes" || value === "on") {
    return true;
  } else {
    return false;
  }
}; // Hàm đọc giá trị đúng sai

const readOption = (name, options, defaultValue) => {
  let value = env[name];

  if (!value) {
    value = defaultValue;
  }

  if (
    !options.includes(value)
  ) // Biến value có nằm trong danh sách option không, nếu có trả về false, không thì trả về true( do trong if đang là điều kiện phủ định.)
  {
    errors.push(
      name + ": chỉ nhận một trong các giá trị " + options.join(" | "),
    );
  }

  return value;
}; // Kiểm tra giá  trị có nằm trong danh sách cho phép không

// ---------------- Đọc biến môi trường ----------------
const nodeEnv = readOption(
  "NODE_ENV",
  ["development", "production", "test"],
  "development",
);
const logLevel = readOption(
  "LOG_LEVEL",
  ["error", "warn", "info", "debug"],
  "info",
);
const port = readNumber("PORT", 3000);
const sessionTtlHours = readNumber("SESSION_TTL_HOURS", 168);
const uploadMaxMb = readNumber("UPLOAD_MAX_MB", 25);
const storageQuotaMb = readNumber("USER_STORAGE_QUOTA_MB", 1024);

const databaseUrl = readText("DATABASE_URL");
if (!databaseUrl) {
  errors.push("DATABASE_URL: chưa được cấu hình");
}
const sessionSecret = readText("SESSION_SECRET");
if (sessionSecret.length < 32) {
  errors.push("SESSION_SECRET: phải dài ít nhất 32 ký tự");
}
// ---------------- AI ----------------
// Model mặc định của từng nhà cung cấp – nơi DUY NHẤT khai báo tên model.
// Nếu model bị ngừng: đặt AI_CHAT_MODEL trong .env, chạy "npm run ai:check" để xem danh sách model.
const AI_PROVIDERS = {
  openai: {
    keyName: "OPENAI_API_KEY",
    chatModel: "gpt-4o-mini",
    embeddingModel: "text-embedding-3-small",
  },
  // "gemini-flash-latest" luôn trỏ tới bản Flash mới nhất của Google
  gemini: {
    keyName: "GEMINI_API_KEY",
    chatModel: "gemini-flash-latest",
    embeddingModel: "gemini-embedding-001",
  },
};

// Xác định nhà cung cấp AI
const aiProvider = readText("AI_PROVIDER").trim().toLowerCase(); // lấy giá trị của AI_PROVIDER qua hàm readText, xóa khoảng trắng đầu cuối chuỗi bằng phương thức trim(), biến chuoxxi thành full chữ thường.
if (aiProvider && !AI_PROVIDERS[aiProvider])
  // Nếu có tên nhà cung cấp aiProvider và nhà cung cấp đó không có tên trong chuỗi AI_Provider thì trả về true
  errors.push("AI_PROVIDER: chỉ nhận openai | gemini hoặc để trống");

let aiDefaults; // Khai báo biến mặc định ( có thể gán lại giá trị)

if (AI_PROVIDERS[aiProvider]) // Nếu có nhà cung cấp AI
{
  aiDefaults = AI_PROVIDERS[aiProvider]; // Thì lấy AI mặc định là nhà cung cấp đó luôn
} else {
  aiDefaults = {
    keyName: "",
    chatModel: "",
    embeddingModel: "",
  }; // Nếu không thỉ để rỗng/
}

// Ưu tiên key riêng của nhà cung cấp, sau đó tới AI_API_KEY dùng chung. Bỏ khoảng trắng và dấu nháy thừa.
let aiKey = "";

if (aiProvider) {
  if (readText(aiDefaults.keyName)) {
    aiKey = readText(aiDefaults.keyName);
  } else {
    aiKey = readText("AI_API_KEY");
  }

  aiKey = aiKey.trim().replace(/^["']|["']$/g, "");
}

let aiProblem = null;
if (!aiProvider) {
  aiProblem = "Chưa đặt AI_PROVIDER (openai | gemini)";
} else if (!aiKey) {
  aiProblem = `Đã chọn AI_PROVIDER=${aiProvider} nhưng chưa có ${aiDefaults.keyName} (hoặc AI_API_KEY)`;
}

const ai = {
  provider: aiProvider,
  apiKey: aiKey,
  configured: aiProblem === null,
  problem: aiProblem,
  chatModel: readText("AI_CHAT_MODEL", aiDefaults.chatModel),
  embeddingModel: readText("AI_EMBEDDING_MODEL", aiDefaults.embeddingModel),
  // Model dự phòng (tùy chọn): chỉ dùng cho lần thử lại duy nhất khi model chính báo quá tải. Để trống = thử lại model chính.
  fallbackModel: readText("AI_FALLBACK_MODEL", ""),
  embeddingsEnabled: readBoolean("AI_EMBEDDINGS_ENABLED", true),
  timeoutMs: readNumber("AI_TIMEOUT_MS", 60000),
  maxInputChars: readNumber("AI_MAX_INPUT_CHARS", 24000),
  maxOutputTokens: readNumber("AI_MAX_OUTPUT_TOKENS", 2048),
  dailyRequestLimit: readNumber("AI_DAILY_REQUEST_LIMIT", 100),
};

// ---------------- Địa chỉ web & Quên mật khẩu ----------------
// APP_URL dùng để tạo link đặt lại mật khẩu. KHÔNG lấy từ header Host của request,
// vì kẻ xấu có thể giả header đó để link trong email trỏ sang trang của họ.
let appUrl = readText("APP_URL", `http://localhost:${port}`).trim();
appUrl = appUrl.replace(/\/+$/, ""); // bỏ dấu / ở cuối
if (!/^https?:\/\/[^/]+/i.test(appUrl)) {
  errors.push("APP_URL: phải có dạng http(s)://ten-mien, ví dụ http://localhost:3000");
}

const passwordReset = {
  ttlMinutes: readNumber("PASSWORD_RESET_TTL_MINUTES", 60), // thời hạn của link đặt lại
};

// ---------------- Email (SMTP, tùy chọn) ----------------
// Có SMTP_HOST và MAIL_FROM => hệ thống tự gửi link đặt lại mật khẩu qua email.
// Để trống => yêu cầu quên mật khẩu được chuyển cho Admin xử lý trong trang Quản trị.
const smtpHost = readText("SMTP_HOST").trim();
const mailFrom = readText("MAIL_FROM").trim();
if (smtpHost && !mailFrom) {
  errors.push("MAIL_FROM: cần khai báo khi đã đặt SMTP_HOST, ví dụ UniVerse <no-reply@ten-mien>");
}

const mail = {
  configured: Boolean(smtpHost && mailFrom),
  host: smtpHost,
  port: readNumber("SMTP_PORT", 587),
  secure: readBoolean("SMTP_SECURE", false), // true cho cổng 465, false cho 587 (STARTTLS)
  user: readText("SMTP_USER").trim(),
  pass: readText("SMTP_PASS"),
  from: mailFrom,
};

// Cấu hình sai thì dừng ngay. Chỉ in TÊN biến, không in giá trị để tránh lộ mật khẩu / API key.
if (errors.length > 0) {
  console.error("\n[config] Cấu hình môi trường không hợp lệ:");
  errors.forEach((message) => console.error(`  - ${message}`)); //Duyệt qua từng thông báo trong mảng errors, lấy từng thông báo gán vào biến message, sau đó in thông báo đó ra Console bằng console.error(), kèm theo dấu gạch đầu dòng.
  console.error("\nXem hướng dẫn trong .env.example\n");
  process.exit(1); // exit(0) là kết thúc trong thành công, exit(1) là kết thúc trong mã lỗi.
}

const config = {
  env: nodeEnv,
  isProd: nodeEnv === "production",
  isTest: nodeEnv === "test",
  port,
  appUrl,
  rootDir,
  publicDir: path.join(rootDir, "public"),
  databaseUrl,
  session: {
    secret: sessionSecret,
    ttlMs: sessionTtlHours * 3600 * 1000,
    cookieName: "universe.sid",
  },
  storage: {
    uploadDir: path.join(rootDir, "storage", "uploads"),
    avatarDir: path.join(rootDir, "storage", "avatars"),
    maxUploadBytes: uploadMaxMb * 1024 * 1024,
    defaultQuotaBytes: storageQuotaMb * 1024 * 1024,
  },
  ai,
  mail,
  passwordReset,
  logLevel,
};

export default config;
