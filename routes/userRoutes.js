/** Hồ sơ cá nhân và quản trị người dùng – tầng Route: chỉ ánh xạ đường dẫn -> middleware -> hàm Controller. */
import { Router } from 'express';
import {
  getMe,
  updateMe,
  updateSettings,
  getStorageUsage,
  setAvatar,
  removeAvatar,
  getAvatar,
  lookupUser,
  getUsers,
  updateUser,
} from '../controllers/userController.js';
import { requireAuth, requireRole } from '../middlewares/auth.js';
import { uploadLimiter } from '../middlewares/rateLimiters.js';
import { uploadAvatar } from '../middlewares/upload.js';
import { validateId } from '../middlewares/validators/common.js';
import {
  validateProfile,
  validateSettings,
  validateLookup,
  validateUserList,
  validateAdminUpdateUser,
} from '../middlewares/validators/userValidator.js';

const router = Router();

router.use(requireAuth); // mọi route bên dưới đều yêu cầu đăng nhập

router.get('/me', getMe);
router.patch('/me', validateProfile, updateMe);
router.patch('/me/settings', validateSettings, updateSettings);
router.get('/me/storage', getStorageUsage);
router.post('/me/avatar', uploadLimiter, uploadAvatar, setAvatar);
router.delete('/me/avatar', removeAvatar);
router.get('/:id/avatar', validateId, getAvatar);
router.get('/lookup', validateLookup, lookupUser);

// Quản trị (Admin)
router.get('/', requireRole('ADMIN'), validateUserList, getUsers);
router.patch('/:id', requireRole('ADMIN'), validateAdminUpdateUser, updateUser);

export default router;
