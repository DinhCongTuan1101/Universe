/** UniNote – tầng Route: chỉ ánh xạ đường dẫn -> middleware -> hàm Controller. */
import { Router } from 'express';
import {
  getNotes,
  createNote,
  getNoteById,
  updateNote,
  deleteNote,
  addNoteImage,
  getNoteImage,
  runNoteAi,
} from '../controllers/noteController.js';
import { requireAuth } from '../middlewares/auth.js';
import { uploadLimiter, aiLimiter } from '../middlewares/rateLimiters.js';
import { uploadNoteImage } from '../middlewares/upload.js';
import { validateId } from '../middlewares/validators/common.js';
import {
  validateNoteList,
  validateCreateNote,
  validateUpdateNote,
  validateNoteImageParams,
  validateNoteAi,
} from '../middlewares/validators/noteValidator.js';

const router = Router();

router.use(requireAuth); // mọi route bên dưới đều yêu cầu đăng nhập

router.get('/', validateNoteList, getNotes);
router.post('/', validateCreateNote, createNote);
router.get('/:id', validateId, getNoteById);
router.patch('/:id', validateUpdateNote, updateNote);
router.delete('/:id', validateId, deleteNote);

// Ảnh trong ghi chú
router.post('/:id/images', uploadLimiter, validateId, uploadNoteImage, addNoteImage);
router.get('/:id/images/:fileId', validateNoteImageParams, getNoteImage);

// AI
router.post('/:id/ai', aiLimiter, validateNoteAi, runNoteAi);

export default router;
