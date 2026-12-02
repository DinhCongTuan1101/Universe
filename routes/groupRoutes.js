/** UniGroup – tầng Route: chỉ ánh xạ đường dẫn -> middleware -> hàm Controller. */
import { Router } from 'express';
import {
  getGroups,
  createGroup,
  joinGroup,
  respondInvite,
  getGroupById,
  updateGroup,
  deleteGroup,
  regenerateJoinCode,
  leaveGroup,
  transferGroup,
  inviteMember,
  cancelInvite,
  updateMember,
  removeMember,
  getGroupTasks,
  createGroupTask,
  createGroupTasks,
  updateGroupTask,
  deleteGroupTask,
  getResources,
  shareResource,
  unshareResource,
  getGroupComments,
  addGroupComment,
  deleteGroupComment,
  getGroupActivity,
  suggestGroupPlan,
  analyzeGroupProgress,
} from '../controllers/groupController.js';
import { requireAuth } from '../middlewares/auth.js';
import { sensitiveLimiter, aiLimiter } from '../middlewares/rateLimiters.js';
import { validateId } from '../middlewares/validators/common.js';
import {
  validateCreateGroup,
  validateJoinGroup,
  validateRespondInvite,
  validateUpdateGroup,
  validateTransfer,
  validateInvite,
  validateInviteParams,
  validateUpdateMember,
  validateMemberParams,
  validateGroupTaskList,
  validateCreateGroupTask,
  validateCreateGroupTasks,
  validateUpdateGroupTask,
  validateGroupTaskParams,
  validateShareResource,
  validateResourceParams,
  validateGroupCommentList,
  validateAddGroupComment,
  validateGroupCommentParams,
  validateGroupActivity,
  validateGroupPlan,
} from '../middlewares/validators/groupValidator.js';

const router = Router();

router.use(requireAuth); // mọi route bên dưới đều yêu cầu đăng nhập

router.get('/', getGroups);
router.post('/', validateCreateGroup, createGroup);
router.post('/join', sensitiveLimiter, validateJoinGroup, joinGroup);
router.post('/invites/:id/respond', validateRespondInvite, respondInvite);
router.get('/:id', validateId, getGroupById);
router.patch('/:id', validateUpdateGroup, updateGroup);
router.delete('/:id', validateId, deleteGroup);
router.post('/:id/join-code', validateId, regenerateJoinCode);
router.post('/:id/leave', validateId, leaveGroup);
router.post('/:id/transfer', validateTransfer, transferGroup);

// Lời mời và thành viên
router.post('/:id/invites', validateInvite, inviteMember);
router.delete('/:id/invites/:inviteId', validateInviteParams, cancelInvite);
router.patch('/:id/members/:userId', validateUpdateMember, updateMember);
router.delete('/:id/members/:userId', validateMemberParams, removeMember);

// Nhiệm vụ
router.get('/:id/tasks', validateGroupTaskList, getGroupTasks);
router.post('/:id/tasks', validateCreateGroupTask, createGroupTask);
router.post('/:id/tasks/bulk', validateCreateGroupTasks, createGroupTasks);
router.patch('/:id/tasks/:taskId', validateUpdateGroupTask, updateGroupTask);
router.delete('/:id/tasks/:taskId', validateGroupTaskParams, deleteGroupTask);

// Tài nguyên chia sẻ
router.get('/:id/resources', validateId, getResources);
router.post('/:id/resources', validateShareResource, shareResource);
router.delete('/:id/resources/:resourceId', validateResourceParams, unshareResource);

// Bình luận và lịch sử hoạt động
router.get('/:id/comments', validateGroupCommentList, getGroupComments);
router.post('/:id/comments', validateAddGroupComment, addGroupComment);
router.delete('/:id/comments/:commentId', validateGroupCommentParams, deleteGroupComment);
router.get('/:id/activity', validateGroupActivity, getGroupActivity);

// AI
router.post('/:id/ai/plan', aiLimiter, validateGroupPlan, suggestGroupPlan);
router.post('/:id/ai/progress', aiLimiter, validateId, analyzeGroupProgress);

export default router;
