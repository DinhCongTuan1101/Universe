/** Đăng ký, đăng nhập, phiên làm việc – tầng Route: chỉ ánh xạ đường dẫn -> middleware -> hàm Controller. */
import { Router } from 'express';
import {
  getCsrf,
  getStatus,
  register,
  login,
  logout,
  changePassword,
  forgotPassword,
  resetPasswordWithOtp,
  checkResetToken,
  resetPassword,
  getSessions,
  revokeSession,
} from '../controllers/authController.js';
import { requireAuth } from '../middlewares/auth.js';
import { authLimiter, sensitiveLimiter, forgotPasswordLimiter, otpVerifyLimiter } from '../middlewares/rateLimiters.js';
import {
  validateRegister,
  validateLogin,
  validateChangePassword,
  validateForgotPassword,
  validateOtpReset,
  validateResetToken,
  validateResetPassword,
} from '../middlewares/validators/authValidator.js';
import { validateId } from '../middlewares/validators/common.js';

const router = Router();

router.get('/csrf', getCsrf);
router.get('/status', getStatus);
router.post('/register', authLimiter, validateRegister, register);
router.post('/login', authLimiter, validateLogin, login);
router.post('/logout', logout);
router.post('/change-password', requireAuth, sensitiveLimiter, validateChangePassword, changePassword);
// Quên mật khẩu (không cần đăng nhập). Mã OTP/mã đặt lại gửi trong body, không đặt trên URL để không lọt vào log.
router.post('/forgot-password', forgotPasswordLimiter, validateForgotPassword, forgotPassword);
router.post('/forgot-password/reset', otpVerifyLimiter, validateOtpReset, resetPasswordWithOtp);
// Link đặt lại do Admin tạo (kênh hỗ trợ khi người dùng không nhận được email)
router.post('/reset-password/check', authLimiter, validateResetToken, checkResetToken);
router.post('/reset-password', authLimiter, validateResetPassword, resetPassword);
router.get('/sessions', requireAuth, getSessions);
router.delete('/sessions/:id', requireAuth, validateId, revokeSession);

export default router;
