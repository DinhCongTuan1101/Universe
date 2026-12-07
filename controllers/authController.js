/** Đăng ký, đăng nhập, phiên làm việc – tầng Controller: nhận req, gọi Model, trả JSON về cho frontend. */
import config from '../config/index.js';
import { AuthModel } from '../models/authModel.js';
import { PasswordResetModel } from '../models/passwordResetModel.js';
import { getCsrfToken } from '../middlewares/csrf.js';
import logger from '../utils/logger.js';

// express-session dùng callback. Bọc callback vào Promise để dùng được với await.
const regenerateSession = (req) =>
  new Promise((resolve, reject) => {
    req.session.regenerate((error) => (error ? reject(error) : resolve()));
  });

const saveSession = (req) =>
  new Promise((resolve, reject) => {
    req.session.save((error) => (error ? reject(error) : resolve()));
  });

const destroySession = (req) => new Promise((resolve) => req.session.destroy(() => resolve()));

/** Tạo phiên mới sau khi đăng nhập (đổi mã phiên để kẻ xấu không dùng lại được mã cũ). */
const startSession = async (req, user) => {
  await regenerateSession(req);
  req.session.userId = user.id;
  req.session.seenAt = Date.now();
  const csrfToken = getCsrfToken(req);
  await saveSession(req);
  await AuthModel.recordSession(user.id, req.sessionID, { userAgent: req.headers['user-agent'], ip: req.ip });
  return csrfToken;
};

// GET /api/v1/auth/csrf – lấy mã chống CSRF
export const getCsrf = (req, res) => {
  res.status(200).json({ success: true, message: 'Thành công', data: { csrfToken: getCsrfToken(req) } });
};

// GET /api/v1/auth/status
export const getStatus = (req, res) => {
  res.status(200).json({
    success: true,
    message: 'Thành công',
    data: {
      authenticated: Boolean(req.user),
      user: req.user || null,
      csrfToken: getCsrfToken(req),
      aiConfigured: config.ai.configured,
    },
  });
};

// POST /api/v1/auth/register
export const register = async (req, res) => {
  const user = await AuthModel.register(req.body);
  const csrfToken = await startSession(req, user);
  res.status(201).json({ success: true, message: 'Đăng ký thành công', data: { user, csrfToken } });
};

// POST /api/v1/auth/login
export const login = async (req, res) => {
  const user = await AuthModel.verifyCredentials(req.body);
  const csrfToken = await startSession(req, user);
  res.status(200).json({ success: true, message: 'Đăng nhập thành công', data: { user, csrfToken } });
};

// POST /api/v1/auth/logout
export const logout = async (req, res) => {
  await AuthModel.forgetSession(req.sessionID);
  await destroySession(req);
  res.clearCookie(config.session.cookieName, { httpOnly: true, sameSite: 'lax', secure: config.isProd });
  res.status(200).json({ success: true, message: 'Đã đăng xuất', data: null });
};

// POST /api/v1/auth/change-password
export const changePassword = async (req, res) => {
  const result = await AuthModel.changePassword(req.user.id, req.body, req.sessionID);
  res.status(200).json({ success: true, message: 'Đổi mật khẩu thành công', data: result });
};

// POST /api/v1/auth/forgot-password
// Luôn trả CÙNG một câu, dù email có tồn tại hay không => không ai dò được email nào đã đăng ký.
// Không chờ xử lý xong (gửi email có thể mất vài giây) để thời gian phản hồi cũng không để lộ gì.
export const forgotPassword = (req, res) => {
  PasswordResetModel.request(req.body.email, req.ip).catch((error) => {
    logger.error('Lỗi xử lý yêu cầu quên mật khẩu', { error: error.message });
  });
  res.status(200).json({
    success: true,
    message: 'Nếu email đã được đăng ký, bạn sẽ nhận được link đặt lại mật khẩu qua email hoặc được quản trị viên liên hệ hỗ trợ.',
    data: null,
  });
};

// POST /api/v1/auth/reset-password/check – link còn dùng được không?
export const checkResetToken = async (req, res) => {
  const info = await PasswordResetModel.check(req.body.token);
  res.status(200).json({ success: true, message: 'Link hợp lệ', data: info });
};

// POST /api/v1/auth/reset-password – đặt mật khẩu mới
export const resetPassword = async (req, res) => {
  const result = await PasswordResetModel.resetPassword(req.body.token, req.body.newPassword);
  // Mọi phiên đăng nhập (kể cả phiên của trình duyệt này) đã bị xóa => xóa luôn cookie
  res.clearCookie(config.session.cookieName, { httpOnly: true, sameSite: 'lax', secure: config.isProd });
  res.status(200).json({ success: true, message: 'Đã đặt mật khẩu mới. Hãy đăng nhập lại.', data: result });
};

// GET /api/v1/auth/sessions – các thiết bị đang đăng nhập
export const getSessions = async (req, res) => {
  const sessions = await AuthModel.listSessions(req.user.id, req.sessionID);
  res.status(200).json({ success: true, message: 'Thành công', data: sessions });
};

// DELETE /api/v1/auth/sessions/:id
export const revokeSession = async (req, res) => {
  await AuthModel.revokeSession(req.user.id, req.params.id, req.sessionID);
  res.status(200).json({ success: true, message: 'Đã đăng xuất thiết bị', data: null });
};
