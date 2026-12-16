/** UniTask – tầng Route: chỉ ánh xạ đường dẫn -> middleware -> hàm Controller. */
import { Router } from 'express';
import {
  getTasks,
  getTaskStats,
  createTask,
  reorderTasks,
  suggestPriorities,
  suggestStudyPlan,
  analyzeProgress,
  getTaskById,
  updateTask,
  deleteTask,
  suggestSubtasks,
  createSubtasks,
  getScheduleSuggestions,
  createWorkSessions,
} from '../controllers/taskController.js';
import { requireAuth } from '../middlewares/auth.js';
import { aiLimiter } from '../middlewares/rateLimiters.js';
import { validateId } from '../middlewares/validators/common.js';
import {
  validateTaskList,
  validateCreateTask,
  validateReorderTasks,
  validateUpdateTask,
  validateCreateSubtasks,
  validateScheduleSuggestions,
  validateCreateWorkSessions,
} from '../middlewares/validators/taskValidator.js';

const router = Router();

router.use(requireAuth); // mọi route bên dưới đều yêu cầu đăng nhập

router.get('/', validateTaskList, getTasks);
router.get('/stats', getTaskStats);
router.post('/', validateCreateTask, createTask);
router.post('/reorder', validateReorderTasks, reorderTasks);

// AI chỉ đề xuất, không tự thay đổi dữ liệu
router.post('/ai/priorities', aiLimiter, suggestPriorities);
router.post('/ai/study-plan', aiLimiter, suggestStudyPlan);
router.post('/ai/progress', aiLimiter, analyzeProgress);

// Một công việc
router.get('/:id', validateId, getTaskById);
router.patch('/:id', validateUpdateTask, updateTask);
router.delete('/:id', validateId, deleteTask);
router.post('/:id/ai/breakdown', aiLimiter, validateId, suggestSubtasks);
router.post('/:id/subtasks', validateCreateSubtasks, createSubtasks);
// Xếp lịch làm: xem đề xuất (không lưu) → xác nhận các phiên đã chọn
router.get('/:id/schedule-suggestions', validateScheduleSuggestions, getScheduleSuggestions);
router.post('/:id/work-sessions', validateCreateWorkSessions, createWorkSessions);

export default router;
