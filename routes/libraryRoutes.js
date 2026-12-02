/** Yêu thích, Xem gần đây, Thùng rác, Lịch sử hoạt động – tầng Route: chỉ ánh xạ đường dẫn -> middleware -> hàm Controller. */
import { Router } from 'express';
import {
  getFavorites,
  setFavorite,
  getRecent,
  getTrash,
  restoreItem,
  purgeItem,
  emptyTrash,
  getActivity,
} from '../controllers/libraryController.js';
import { requireAuth } from '../middlewares/auth.js';
import {
  validateFavoriteList,
  validateSetFavorite,
  validateRecentList,
  validateTrashItem,
  validateActivityList,
} from '../middlewares/validators/libraryValidator.js';

const router = Router();

router.use(requireAuth); // mọi route bên dưới đều yêu cầu đăng nhập

// Yêu thích và xem gần đây
router.get('/favorites', validateFavoriteList, getFavorites);
router.put('/favorites', validateSetFavorite, setFavorite);
router.get('/recent', validateRecentList, getRecent);

// Thùng rác
router.get('/trash', getTrash);
router.post('/trash/restore', validateTrashItem, restoreItem);
router.post('/trash/purge', validateTrashItem, purgeItem);
router.post('/trash/empty', emptyTrash);

// Lịch sử hoạt động
router.get('/activity', validateActivityList, getActivity);

export default router;
