/** Quản trị hệ thống – tầng Route: chỉ ánh xạ đường dẫn -> middleware -> hàm Controller. */
import { Router } from 'express';
import { getStats, getPasswordResets, issuePasswordReset, cancelPasswordReset } from '../controllers/adminController.js';
import { requireRole } from '../middlewares/auth.js';
import { sensitiveLimiter } from '../middlewares/rateLimiters.js';
import { validateId } from '../middlewares/validators/common.js';
import { validatePasswordResetList, validateIssuePasswordReset } from '../middlewares/validators/adminValidator.js';

const router = Router();

router.use(requireRole('ADMIN')); // mọi route bên dưới chỉ dành cho Admin

router.get('/stats', getStats);
router.get('/password-resets', validatePasswordResetList, getPasswordResets);
router.delete('/password-resets/:id', validateId, cancelPasswordReset);
router.post('/users/:id/password-reset', sensitiveLimiter, validateIssuePasswordReset, issuePasswordReset);

export default router;
