/** Ôn tập – tầng Route: chỉ ánh xạ đường dẫn -> middleware -> hàm Controller. */
import { Router } from 'express';
import { getNextSteps, getReviewSuggestions, createReviewTasks, getFreeSlots, getAttemptProgress, getProgress } from '../controllers/studyController.js';
import { requireAuth } from '../middlewares/auth.js';
import {
  validateReviewSuggestions,
  validateCreateReviewTasks,
  validateFreeSlots,
  validateAttemptProgress,
  validateProgress,
} from '../middlewares/validators/studyValidator.js';

const router = Router();

router.use(requireAuth); // mọi route bên dưới đều yêu cầu đăng nhập

router.get('/next-steps', getNextSteps);
router.get('/review-suggestions', validateReviewSuggestions, getReviewSuggestions);
router.post('/review-tasks', validateCreateReviewTasks, createReviewTasks);
router.get('/free-slots', validateFreeSlots, getFreeSlots);
router.get('/attempts/:id/progress', validateAttemptProgress, getAttemptProgress);
router.get('/progress', validateProgress, getProgress);

export default router;
