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
  checkResetToken,
  resetPassword,
  getSessions,
  revokeSession,
} from '../controllers/authController.js';
import { requireAuth } from '../middlewares/auth.js';
import { authLimiter, sensitiveLimiter, forgotPasswordLimiter } from '../middlewares/rateLimiters.js';
import {
  validateRegister,
  validateLogin,
  validateChangePassword,
  validateForgotPassword,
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
// Quên mật khẩu (không cần đăng nhập). Mã đặt lại gửi trong body, không đặt trên URL để không lọt vào log.
router.post('/forgot-password', forgotPasswordLimiter, validateForgotPassword, forgotPassword);
router.post('/reset-password/check', authLimiter, validateResetToken, checkResetToken);
router.post('/reset-password', authLimiter, validateResetPassword, resetPassword);
router.get('/sessions', requireAuth, getSessions);
router.delete('/sessions/:id', requireAuth, validateId, revokeSession);

export default router;
