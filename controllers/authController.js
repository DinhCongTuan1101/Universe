/** Đăng ký, đăng nhập, phiên làm việc – tầng Controller: nhận req, gọi Model, trả JSON về cho frontend. */
import config from '../config/index.js';
import { AuthModel } from '../models/authModel.js';
import { PasswordResetModel, OTP_RULES } from '../models/passwordResetModel.js';
import { getCsrfToken } from '../middlewares/csrf.js';
import { badRequest, tooMany } from '../utils/errors.js';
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

// ---------------------------------------------------------------- Quên mật khẩu bằng mã OTP
// Trạng thái lưu trong PHIÊN của trình duyệt đã yêu cầu mã: { email, expiresAt, resendAt, attempts }.
// KHÔNG lưu mã OTP trong phiên. Bước đặt mật khẩu lấy email từ phiên (không nhận email từ body)
// => muốn đổi mật khẩu phải đi đúng 2 bước trên cùng một trình duyệt, không gọi thẳng API được.
// Mọi thông báo chỉ dựa vào phiên này nên GIỐNG HỆT nhau dù email có tài khoản hay không.
const secondsLeft = (time) => Math.max(0, Math.ceil((time - Date.now()) / 1000));

// POST /api/v1/auth/forgot-password – bước 1: gửi mã OTP
// Luôn trả CÙNG một câu, dù email có tồn tại hay không => không ai dò được email nào đã đăng ký.
// Không chờ gửi email xong (có thể mất vài giây) để thời gian phản hồi cũng không để lộ gì.
export const forgotPassword = (req, res) => {
  const { email } = req.body;
  const previous = req.session.passwordOtp;
  // Gửi lại cho cùng email phải chờ đủ thời gian (đổi email khác thì không phải chờ – vd gõ nhầm email)
  if (previous && previous.email === email && previous.resendAt > Date.now()) {
    const wait = secondsLeft(previous.resendAt);
    return res.status(429).json({
      success: false,
      message: `Vui lòng chờ ${wait} giây trước khi gửi lại mã.`,
      data: { resendAfterSec: wait, expiresInSec: secondsLeft(previous.expiresAt) },
      code: 'OTP_RESEND_WAIT',
    });
  }

  const now = Date.now();
  req.session.passwordOtp = {
    email,
    expiresAt: now + OTP_RULES.ttlMinutes * 60 * 1000,
    resendAt: now + OTP_RULES.resendSeconds * 1000,
    attempts: 0,
  };
  PasswordResetModel.request(email, req.ip).catch((error) => {
    logger.error('Lỗi xử lý yêu cầu quên mật khẩu', { error: error.message });
  });
  res.status(200).json({
    success: true,
    message: `Nếu email đã được đăng ký, mã OTP ${OTP_RULES.digits} chữ số đã được gửi tới email đó. Mã có hiệu lực ${OTP_RULES.ttlMinutes} phút.`,
    data: { expiresInSec: OTP_RULES.ttlMinutes * 60, resendAfterSec: OTP_RULES.resendSeconds, digits: OTP_RULES.digits },
  });
};

// POST /api/v1/auth/forgot-password/reset – bước 2: nhập mã OTP + mật khẩu mới
export const resetPasswordWithOtp = async (req, res) => {
  const state = req.session.passwordOtp;
  if (!state?.email) {
    throw badRequest('Phiên đặt lại mật khẩu không còn. Hãy nhập email và gửi mã OTP lại.', { code: 'OTP_SESSION_MISSING' });
  }
  if (state.expiresAt <= Date.now()) {
    throw badRequest('Mã OTP đã hết hạn. Hãy bấm "Gửi lại mã" để nhận mã mới.', { code: 'OTP_EXPIRED' });
  }
  if (state.attempts >= OTP_RULES.maxAttempts) {
    throw tooMany('Bạn đã nhập sai quá nhiều lần nên mã này đã bị khóa. Hãy gửi lại mã mới.', { code: 'OTP_LOCKED' });
  }

  // Luôn băm mật khẩu trước (cả khi email không tồn tại) để thời gian phản hồi như nhau
  const passwordHash = await AuthModel.hashPassword(req.body.newPassword);
  const result = await PasswordResetModel.resetWithOtp(state.email, req.body.otp, passwordHash);
  if (!result.ok) {
    state.attempts += 1;
    const left = OTP_RULES.maxAttempts - state.attempts;
    if (left <= 0) {
      throw tooMany('Bạn đã nhập sai quá nhiều lần nên mã này đã bị khóa. Hãy gửi lại mã mới.', { code: 'OTP_LOCKED' });
    }
    throw badRequest(`Mã OTP không đúng hoặc không còn hiệu lực. Còn ${left} lần thử.`, { code: 'OTP_INVALID' });
  }

  // Thành công: mọi phiên đăng nhập của tài khoản đã bị thu hồi => hủy luôn phiên này và cookie
  await destroySession(req);
  res.clearCookie(config.session.cookieName, { httpOnly: true, sameSite: 'lax', secure: config.isProd });
  res.status(200).json({ success: true, message: 'Đã đặt mật khẩu mới. Tài khoản đã được đăng xuất khỏi mọi thiết bị, hãy đăng nhập lại.', data: null });
};

// ---------------------------------------------------------------- Link đặt lại do Admin tạo (kênh hỗ trợ)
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
