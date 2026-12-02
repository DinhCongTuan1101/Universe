/** UniShare – tầng Route: chỉ ánh xạ đường dẫn -> middleware -> hàm Controller. */
import { Router } from 'express';
import {
  getPosts,
  getFacets,
  createPost,
  getPostById,
  updatePost,
  deletePost,
  ratePost,
  getComments,
  addComment,
  deleteComment,
  createReport,
  getReports,
  resolveReport,
  moderatePost,
} from '../controllers/postController.js';
import { requireAuth, requireRole } from '../middlewares/auth.js';
import { sensitiveLimiter } from '../middlewares/rateLimiters.js';
import { validateId } from '../middlewares/validators/common.js';
import {
  validatePostList,
  validateCreatePost,
  validateUpdatePost,
  validateRatePost,
  validateAddComment,
  validateReport,
  validateReportList,
  validateResolveReport,
  validateModeratePost,
} from '../middlewares/validators/postValidator.js';

const router = Router();

router.use(requireAuth); // mọi route bên dưới đều yêu cầu đăng nhập

// Bài viết
router.get('/posts', validatePostList, getPosts);
router.get('/facets', getFacets);
router.post('/posts', validateCreatePost, createPost);
router.get('/posts/:id', validateId, getPostById);
router.patch('/posts/:id', validateUpdatePost, updatePost);
router.delete('/posts/:id', validateId, deletePost);
router.put('/posts/:id/rating', validateRatePost, ratePost);

// Bình luận
router.get('/posts/:id/comments', validateId, getComments);
router.post('/posts/:id/comments', validateAddComment, addComment);
router.delete('/comments/:id', validateId, deleteComment);
router.post('/reports', sensitiveLimiter, validateReport, createReport);

// Kiểm duyệt (Moderator và Admin)
router.get('/moderation/reports', requireRole('MODERATOR'), validateReportList, getReports);
router.post('/moderation/reports/:id/resolve', requireRole('MODERATOR'), validateResolveReport, resolveReport);
router.patch('/moderation/posts/:id', requireRole('MODERATOR'), validateModeratePost, moderatePost);

export default router;
