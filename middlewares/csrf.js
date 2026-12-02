/**
 * Chống CSRF (trang web lạ lợi dụng cookie của người dùng để gửi request giả):
 *  - Server tạo một mã ngẫu nhiên, lưu trong session.
 *  - Frontend lấy mã qua GET /api/v1/auth/csrf rồi gửi lại trong header X-CSRF-Token
 *    ở mọi request thay đổi dữ liệu. Trang web lạ không đọc được mã này.
 */
import crypto from 'node:crypto';
import { forbidden } from '../utils/errors.js';

const SAFE_METHODS = ['GET', 'HEAD', 'OPTIONS']; // chỉ đọc dữ liệu, không cần kiểm tra

/** Lấy mã CSRF của phiên hiện tại, chưa có thì tạo mới. */
export const getCsrfToken = (req) => {
  if (!req.session.csrfToken) {
    req.session.csrfToken = crypto.randomBytes(32).toString('base64url');
  }
  return req.session.csrfToken;
};

export const verifyCsrf = (req, res, next) => {
  if (SAFE_METHODS.includes(req.method)) return next();

  const expected = req.session?.csrfToken;
  const actual = req.headers['x-csrf-token'];
  if (!expected || !actual) {
    return next(forbidden('Thiếu CSRF token. Hãy tải lại trang.', { code: 'CSRF' }));
  }

  // timingSafeEqual so sánh với thời gian cố định, kẻ tấn công không dò được từng ký tự
  const a = Buffer.from(expected);
  const b = Buffer.from(actual);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return next(forbidden('CSRF token không hợp lệ. Hãy tải lại trang.', { code: 'CSRF' }));
  }
  next();
};
