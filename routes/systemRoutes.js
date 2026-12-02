/** Hệ thống (kiểm tra sức khỏe, trạng thái AI, bảng tiết học) – tầng Route: chỉ ánh xạ đường dẫn -> middleware -> hàm Controller. */
import { Router } from 'express';
import {
  getHealth,
  testAi,
  getAiStatus,
  getClassPeriods,
  updateClassPeriods,
} from '../controllers/systemController.js';
import { requireRole, requireAuth } from '../middlewares/auth.js';
import { aiLimiter } from '../middlewares/rateLimiters.js';
import { validateClassPeriods } from '../middlewares/validators/systemValidator.js';

const router = Router();

router.get('/health', getHealth);
router.post('/ai-test', requireRole('ADMIN'), aiLimiter, testAi);
router.get('/ai-status', requireAuth, getAiStatus);
router.get('/class-periods', requireAuth, getClassPeriods);
router.put('/class-periods', requireRole('ADMIN'), validateClassPeriods, updateClassPeriods);

export default router;
