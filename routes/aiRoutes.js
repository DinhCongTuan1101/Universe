/** UniAI – tầng Route: chỉ ánh xạ đường dẫn -> middleware -> hàm Controller. */
import { Router } from 'express';
import {
  getStatus,
  getUsage,
  getConversations,
  createConversation,
  getConversationById,
  updateConversation,
  deleteConversation,
  sendMessage,
} from '../controllers/aiController.js';
import { requireAuth } from '../middlewares/auth.js';
import { aiLimiter } from '../middlewares/rateLimiters.js';
import {
  validateConversationList,
  validateCreateConversation,
  validateUpdateConversation,
  validateSendMessage,
} from '../middlewares/validators/aiValidator.js';
import { validateId } from '../middlewares/validators/common.js';

const router = Router();

router.use(requireAuth); // mọi route bên dưới đều yêu cầu đăng nhập

router.get('/status', getStatus);
router.get('/usage', getUsage);

// Hội thoại
router.get('/conversations', validateConversationList, getConversations);
router.post('/conversations', validateCreateConversation, createConversation);
router.get('/conversations/:id', validateId, getConversationById);
router.patch('/conversations/:id', validateUpdateConversation, updateConversation);
router.delete('/conversations/:id', validateId, deleteConversation);
router.post('/conversations/:id/messages', aiLimiter, validateSendMessage, sendMessage);

export default router;
