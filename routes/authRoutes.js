/** Đăng ký, đăng nhập, phiên làm việc – tầng Route: chỉ ánh xạ đường dẫn -> middleware -> hàm Controller. */
import { Router } from 'express';
import {
  getCsrf,
  getStatus,
  register,
  login,
  logout,
  changePassword,
  getSessions,
  revokeSession,
} from '../controllers/authController.js';
import { requireAuth } from '../middlewares/auth.js';
import { authLimiter, sensitiveLimiter } from '../middlewares/rateLimiters.js';
import {
  validateRegister,
  validateLogin,
  validateChangePassword,
} from '../middlewares/validators/authValidator.js';
import { validateId } from '../middlewares/validators/common.js';

const router = Router();

router.get('/csrf', getCsrf);
router.get('/status', getStatus);
router.post('/register', authLimiter, validateRegister, register);
router.post('/login', authLimiter, validateLogin, login);
router.post('/logout', logout);
router.post('/change-password', requireAuth, sensitiveLimiter, validateChangePassword, changePassword);
router.get('/sessions', requireAuth, getSessions);
router.delete('/sessions/:id', requireAuth, validateId, revokeSession);

export default router;
