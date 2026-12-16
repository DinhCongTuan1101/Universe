/** Third-party middleware express-rate-limit: giới hạn số request trong một khoảng thời gian. */
import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import config from '../config/index.js';

const ONE_MINUTE = 60 * 1000;
const FIFTEEN_MINUTES = 15 * ONE_MINUTE;

const byIp = (req) => `ip:${ipKeyGenerator(req.ip)}`;
// Đếm theo tài khoản nếu đã đăng nhập, ngược lại đếm theo địa chỉ IP
const byUserOrIp = (req) => (req.user ? `u:${req.user.id}` : `ip:${ipKeyGenerator(req.ip)}`);

const createLimiter = ({ windowMs, limit, message, keyGenerator = byUserOrIp }) =>
  rateLimit({
    windowMs,
    limit: config.isTest ? limit * 100 : limit, // nới giới hạn để bộ test không bị chặn
    keyGenerator,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (req, res) => {
      res.status(429).json({ success: false, message, data: null, code: 'RATE_LIMIT' });
    },
  });

export const apiLimiter = createLimiter({
  windowMs: ONE_MINUTE,
  limit: 600,
  message: 'Bạn gửi quá nhiều yêu cầu, vui lòng thử lại sau ít phút.',
});

export const authLimiter = createLimiter({
  windowMs: FIFTEEN_MINUTES,
  limit: 20,
  keyGenerator: byIp,
  message: 'Bạn đã thử đăng nhập/đăng ký quá nhiều lần. Vui lòng đợi 15 phút.',
});

// Quên mật khẩu: mỗi IP tối đa 5 lần / 15 phút (chống spam email và spam yêu cầu tới Admin)
export const forgotPasswordLimiter = createLimiter({
  windowMs: FIFTEEN_MINUTES,
  limit: 5,
  keyGenerator: byIp,
  message: 'Bạn đã gửi quá nhiều yêu cầu quên mật khẩu. Vui lòng đợi 15 phút.',
});

// Nhập mã OTP quên mật khẩu: mỗi IP tối đa 15 lần / 15 phút (thêm lớp chặn dò mã bên cạnh giới hạn theo mã)
export const otpVerifyLimiter = createLimiter({
  windowMs: FIFTEEN_MINUTES,
  limit: 15,
  keyGenerator: byIp,
  message: 'Bạn đã nhập mã OTP quá nhiều lần. Vui lòng đợi 15 phút.',
});

export const sensitiveLimiter = createLimiter({
  windowMs: FIFTEEN_MINUTES,
  limit: 10,
  message: 'Bạn đã thử quá nhiều lần. Vui lòng đợi 15 phút.',
});

export const aiLimiter = createLimiter({
  windowMs: ONE_MINUTE,
  limit: 15,
  message: 'Bạn gửi yêu cầu AI quá nhanh. Vui lòng đợi một phút.',
});

export const uploadLimiter = createLimiter({
  windowMs: ONE_MINUTE,
  limit: 30,
  message: 'Bạn tải lên quá nhiều file trong thời gian ngắn.',
});
