/** UniGroup – tầng Controller: nhận req, gọi Model, trả JSON về cho frontend. */
import { GroupModel } from '../models/groupModel.js';

// GET /api/v1/groups
export const getGroups = async (req, res) => {
  const groups = await GroupModel.getAll(req.user.id);
  res.status(200).json({ success: true, message: 'Thành công', data: groups });
};

// POST /api/v1/groups
export const createGroup = async (req, res) => {
  const group = await GroupModel.create(req.user.id, req.body);
  res.status(201).json({ success: true, message: 'Đã tạo nhóm', data: group });
};

// POST /api/v1/groups/join – tham gia bằng mã
export const joinGroup = async (req, res) => {
  const group = await GroupModel.joinByCode(req.user.id, req.body.code);
  res.status(200).json({ success: true, message: 'Đã tham gia nhóm', data: group });
};

// POST /api/v1/groups/invites/:id/respond
export const respondInvite = async (req, res) => {
  const { accept } = req.body;
  const result = await GroupModel.respondInvite(req.user.id, req.params.id, accept);
  const message = accept ? 'Đã tham gia nhóm' : 'Đã từ chối lời mời';
  res.status(200).json({ success: true, message, data: result });
};

// GET /api/v1/groups/:id
export const getGroupById = async (req, res) => {
  const group = await GroupModel.getById(req.user.id, req.params.id);
  res.status(200).json({ success: true, message: 'Thành công', data: group });
};

// PATCH /api/v1/groups/:id
export const updateGroup = async (req, res) => {
  const group = await GroupModel.update(req.user.id, req.params.id, req.body);
  res.status(200).json({ success: true, message: 'Đã cập nhật nhóm', data: group });
};

// DELETE /api/v1/groups/:id
export const deleteGroup = async (req, res) => {
  await GroupModel.delete(req.user.id, req.params.id);
  res.status(200).json({ success: true, message: 'Đã giải tán nhóm', data: null });
};

// POST /api/v1/groups/:id/join-code
export const regenerateJoinCode = async (req, res) => {
  const result = await GroupModel.regenerateCode(req.user.id, req.params.id);
  res.status(200).json({ success: true, message: 'Đã tạo mã mới', data: result });
};

// POST /api/v1/groups/:id/leave
export const leaveGroup = async (req, res) => {
  await GroupModel.leave(req.user.id, req.params.id);
  res.status(200).json({ success: true, message: 'Đã rời nhóm', data: null });
};

// POST /api/v1/groups/:id/transfer
export const transferGroup = async (req, res) => {
  const group = await GroupModel.transferOwnership(req.user.id, req.params.id, req.body.userId);
  res.status(200).json({ success: true, message: 'Đã chuyển quyền sở hữu', data: group });
};

// ---------- Lời mời và thành viên ----------

// POST /api/v1/groups/:id/invites
export const inviteMember = async (req, res) => {
  const invite = await GroupModel.invite(req.user.id, req.params.id, req.body.email);
  res.status(201).json({ success: true, message: 'Đã gửi lời mời', data: invite });
};

// DELETE /api/v1/groups/:id/invites/:inviteId
export const cancelInvite = async (req, res) => {
  await GroupModel.cancelInvite(req.user.id, req.params.id, req.params.inviteId);
  res.status(200).json({ success: true, message: 'Đã hủy lời mời', data: null });
};

// PATCH /api/v1/groups/:id/members/:userId
export const updateMember = async (req, res) => {
  const group = await GroupModel.updateMember(req.user.id, req.params.id, req.params.userId, req.body);
  res.status(200).json({ success: true, message: 'Đã cập nhật vai trò', data: group });
};

// DELETE /api/v1/groups/:id/members/:userId
export const removeMember = async (req, res) => {
  await GroupModel.removeMember(req.user.id, req.params.id, req.params.userId);
  res.status(200).json({ success: true, message: 'Đã xóa thành viên', data: null });
};

// ---------- Nhiệm vụ ----------

// GET /api/v1/groups/:id/tasks
export const getGroupTasks = async (req, res) => {
  const tasks = await GroupModel.listTasks(req.user.id, req.params.id, req.query);
  res.status(200).json({ success: true, message: 'Thành công', data: tasks });
};

// POST /api/v1/groups/:id/tasks
export const createGroupTask = async (req, res) => {
  const task = await GroupModel.createTask(req.user.id, req.params.id, req.body);
  res.status(201).json({ success: true, message: 'Đã tạo nhiệm vụ', data: task });
};

// POST /api/v1/groups/:id/tasks/bulk – tạo nhiều nhiệm vụ một lần
export const createGroupTasks = async (req, res) => {
  const tasks = await GroupModel.createTasksBulk(req.user.id, req.params.id, req.body.items);
  res.status(201).json({ success: true, message: 'Đã tạo các nhiệm vụ', data: tasks });
};

// PATCH /api/v1/groups/:id/tasks/:taskId
export const updateGroupTask = async (req, res) => {
  const task = await GroupModel.updateTask(req.user.id, req.params.id, req.params.taskId, req.body);
  res.status(200).json({ success: true, message: 'Đã cập nhật nhiệm vụ', data: task });
};

// DELETE /api/v1/groups/:id/tasks/:taskId
export const deleteGroupTask = async (req, res) => {
  await GroupModel.deleteTask(req.user.id, req.params.id, req.params.taskId);
  res.status(200).json({ success: true, message: 'Đã xóa nhiệm vụ', data: null });
};

// ---------- Tài nguyên chia sẻ ----------

// GET /api/v1/groups/:id/resources
export const getResources = async (req, res) => {
  const resources = await GroupModel.listResources(req.user.id, req.params.id);
  res.status(200).json({ success: true, message: 'Thành công', data: resources });
};

// POST /api/v1/groups/:id/resources
export const shareResource = async (req, res) => {
  const resource = await GroupModel.shareResource(req.user.id, req.params.id, req.body);
  res.status(201).json({ success: true, message: 'Đã chia sẻ với nhóm', data: resource });
};

// DELETE /api/v1/groups/:id/resources/:resourceId
export const unshareResource = async (req, res) => {
  await GroupModel.unshareResource(req.user.id, req.params.id, req.params.resourceId);
  res.status(200).json({ success: true, message: 'Đã gỡ chia sẻ', data: null });
};

// ---------- Bình luận và lịch sử hoạt động ----------

// GET /api/v1/groups/:id/comments
export const getGroupComments = async (req, res) => {
  const comments = await GroupModel.listComments(req.user.id, req.params.id, req.query);
  res.status(200).json({ success: true, message: 'Thành công', data: comments });
};

// POST /api/v1/groups/:id/comments
export const addGroupComment = async (req, res) => {
  const comment = await GroupModel.addComment(req.user.id, req.params.id, req.body);
  res.status(201).json({ success: true, message: 'Đã gửi bình luận', data: comment });
};

// DELETE /api/v1/groups/:id/comments/:commentId
export const deleteGroupComment = async (req, res) => {
  await GroupModel.deleteComment(req.user.id, req.params.id, req.params.commentId);
  res.status(200).json({ success: true, message: 'Đã xóa bình luận', data: null });
};

// GET /api/v1/groups/:id/activity
export const getGroupActivity = async (req, res) => {
  const activity = await GroupModel.activityLog(req.user.id, req.params.id, req.query);
  res.status(200).json({ success: true, message: 'Thành công', data: activity });
};

// ---------- AI ----------

// POST /api/v1/groups/:id/ai/plan
export const suggestGroupPlan = async (req, res) => {
  const plan = await GroupModel.aiPlan(req.user.id, req.params.id, req.body);
  res.status(200).json({ success: true, message: 'Thành công', data: plan });
};

// POST /api/v1/groups/:id/ai/progress
export const analyzeGroupProgress = async (req, res) => {
  const analysis = await GroupModel.aiProgress(req.user.id, req.params.id);
  res.status(200).json({ success: true, message: 'Thành công', data: analysis });
};
