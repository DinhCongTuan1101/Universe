/**
 * Third-party middleware express-session: HTTP là giao thức không lưu trạng thái (stateless),
 * session giúp server nhận ra người dùng giữa các request bằng một cookie.
 * Dữ liệu session lưu trong bảng `sessions` của MySQL (bảng do Prisma migration tạo).
 */
import session from 'express-session';
import createMySQLStore from 'express-mysql-session';
import config from '../config/index.js';

const createStore = () => {
  const url = new URL(config.databaseUrl);
  const MySQLStore = createMySQLStore(session);
  return new MySQLStore({
    host: url.hostname,
    port: Number(url.port || 3306),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: url.pathname.replace('/', ''),
    createDatabaseTable: false,
    clearExpired: true,
    checkExpirationInterval: 15 * 60 * 1000,
    expiration: config.session.ttlMs,
    schema: {
      tableName: 'sessions',
      columnNames: { session_id: 'session_id', expires: 'expires', data: 'data' },
    },
  });
};

// Khi chạy test thì lưu session trong RAM (mặc định của express-session).
export const sessionStore = config.isTest ? undefined : createStore();

export const sessionMiddleware = session({
  name: config.session.cookieName,
  secret: config.session.secret,
  store: sessionStore,
  resave: false,
  saveUninitialized: false,
  rolling: true,
  cookie: {
    httpOnly: true, // JavaScript phía trình duyệt không đọc được cookie
    sameSite: 'lax',
    secure: config.isProd, // production bắt buộc HTTPS
    maxAge: config.session.ttlMs,
  },
});
