/**
 * Đọc và kiểm tra biến môi trường (.env) MỘT lần duy nhất.
 * Các file khác chỉ import config, không đọc process.env trực tiếp.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.join(__dirname, '..'); // thư mục gốc của dự án

// Nạp .env bằng tính năng có sẵn của Node – không cần thư viện dotenv.
const envFile = path.join(rootDir, '.env');
if (fs.existsSync(envFile) && !process.env.UNIVERSE_SKIP_ENV_FILE) {
  process.loadEnvFile(envFile);
}

const env = process.env;
const errors = []; // gom mọi lỗi cấu hình để báo một lần

// ---------------- Các hàm đọc từng kiểu giá trị ----------------
const readText = (name, defaultValue = '') => env[name] || defaultValue;

const readNumber = (name, defaultValue) => {
  if (!env[name]) return defaultValue;
  const value = Number.parseInt(env[name], 10);
  if (!(value > 0)) errors.push(`${name}: phải là số nguyên dương`);
  return value;
};

const readBoolean = (name, defaultValue) => {
  if (!env[name]) return defaultValue;
  return ['1', 'true', 'yes', 'on'].includes(env[name].toLowerCase());
};

const readOption = (name, options, defaultValue) => {
  const value = env[name] || defaultValue;
  if (!options.includes(value)) errors.push(`${name}: chỉ nhận một trong các giá trị ${options.join(' | ')}`);
  return value;
};

// ---------------- Đọc biến môi trường ----------------
const nodeEnv = readOption('NODE_ENV', ['development', 'production', 'test'], 'development');
const logLevel = readOption('LOG_LEVEL', ['error', 'warn', 'info', 'debug'], 'info');
const port = readNumber('PORT', 3000);
const sessionTtlHours = readNumber('SESSION_TTL_HOURS', 168);
const uploadMaxMb = readNumber('UPLOAD_MAX_MB', 25);
const storageQuotaMb = readNumber('USER_STORAGE_QUOTA_MB', 1024);

const databaseUrl = readText('DATABASE_URL');
if (!databaseUrl) errors.push('DATABASE_URL: chưa được cấu hình');

const sessionSecret = readText('SESSION_SECRET');
if (sessionSecret.length < 32) errors.push('SESSION_SECRET: phải dài ít nhất 32 ký tự');

// ---------------- AI ----------------
// Model mặc định của từng nhà cung cấp – nơi DUY NHẤT khai báo tên model.
// Nếu model bị ngừng: đặt AI_CHAT_MODEL trong .env, chạy "npm run ai:check" để xem danh sách model.
const AI_PROVIDERS = {
  openai: { keyName: 'OPENAI_API_KEY', chatModel: 'gpt-4o-mini', embeddingModel: 'text-embedding-3-small' },
  // "gemini-flash-latest" luôn trỏ tới bản Flash mới nhất của Google
  gemini: { keyName: 'GEMINI_API_KEY', chatModel: 'gemini-flash-latest', embeddingModel: 'gemini-embedding-001' },
};

const aiProvider = readText('AI_PROVIDER').trim().toLowerCase();
if (aiProvider && !AI_PROVIDERS[aiProvider]) errors.push('AI_PROVIDER: chỉ nhận openai | gemini hoặc để trống');

const aiDefaults = AI_PROVIDERS[aiProvider] || { keyName: '', chatModel: '', embeddingModel: '' };

// Ưu tiên key riêng của nhà cung cấp, sau đó tới AI_API_KEY dùng chung. Bỏ khoảng trắng và dấu nháy thừa.
const aiKey = aiProvider
  ? (readText(aiDefaults.keyName) || readText('AI_API_KEY')).trim().replace(/^["']|["']$/g, '')
  : '';

let aiProblem = null;
if (!aiProvider) aiProblem = 'Chưa đặt AI_PROVIDER (openai | gemini)';
else if (!aiKey) aiProblem = `Đã chọn AI_PROVIDER=${aiProvider} nhưng chưa có ${aiDefaults.keyName} (hoặc AI_API_KEY)`;

const ai = {
  provider: aiProvider,
  apiKey: aiKey,
  configured: aiProblem === null,
  problem: aiProblem,
  chatModel: readText('AI_CHAT_MODEL', aiDefaults.chatModel),
  embeddingModel: readText('AI_EMBEDDING_MODEL', aiDefaults.embeddingModel),
  embeddingsEnabled: readBoolean('AI_EMBEDDINGS_ENABLED', true),
  timeoutMs: readNumber('AI_TIMEOUT_MS', 60000),
  maxInputChars: readNumber('AI_MAX_INPUT_CHARS', 24000),
  maxOutputTokens: readNumber('AI_MAX_OUTPUT_TOKENS', 2048),
  dailyRequestLimit: readNumber('AI_DAILY_REQUEST_LIMIT', 100),
};

// Cấu hình sai thì dừng ngay. Chỉ in TÊN biến, không in giá trị để tránh lộ mật khẩu / API key.
if (errors.length > 0) {
  console.error('\n[config] Cấu hình môi trường không hợp lệ:');
  errors.forEach((message) => console.error(`  - ${message}`));
  console.error('\nXem hướng dẫn trong .env.example\n');
  process.exit(1);
}

const config = {
  env: nodeEnv,
  isProd: nodeEnv === 'production',
  isTest: nodeEnv === 'test',
  port,
  rootDir,
  publicDir: path.join(rootDir, 'public'),
  databaseUrl,
  session: {
    secret: sessionSecret,
    ttlMs: sessionTtlHours * 3600 * 1000,
    cookieName: 'universe.sid',
  },
  storage: {
    uploadDir: path.join(rootDir, 'storage', 'uploads'),
    avatarDir: path.join(rootDir, 'storage', 'avatars'),
    maxUploadBytes: uploadMaxMb * 1024 * 1024,
    defaultQuotaBytes: storageQuotaMb * 1024 * 1024,
  },
  ai,
  logLevel,
};

export default config;
