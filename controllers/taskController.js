/** UniTask – tầng Controller: nhận req, gọi Model, trả JSON về cho frontend. */
import { TaskModel } from '../models/taskModel.js';
import { WorkSessionModel } from '../models/workSessionModel.js';

// GET /api/v1/tasks
export const getTasks = async (req, res) => {
  const tasks = await TaskModel.getAll(req.user.id, req.query);
  res.status(200).json({ success: true, message: 'Thành công', data: tasks });
};

// GET /api/v1/tasks/stats
export const getTaskStats = async (req, res) => {
  const stats = await TaskModel.stats(req.user.id);
  res.status(200).json({ success: true, message: 'Thành công', data: stats });
};

// POST /api/v1/tasks
export const createTask = async (req, res) => {
  const task = await TaskModel.create(req.user.id, req.body);
  res.status(201).json({ success: true, message: 'Đã tạo công việc', data: task });
};

// POST /api/v1/tasks/reorder – kéo thả trên bảng Kanban
export const reorderTasks = async (req, res) => {
  const result = await TaskModel.reorder(req.user.id, req.body);
  res.status(200).json({ success: true, message: 'Thành công', data: result });
};

// ---------- AI chỉ đề xuất, không tự thay đổi dữ liệu ----------

// POST /api/v1/tasks/ai/priorities
export const suggestPriorities = async (req, res) => {
  const result = await TaskModel.aiPriorities(req.user.id);
  res.status(200).json({ success: true, message: 'Thành công', data: result });
};

// POST /api/v1/tasks/ai/study-plan
export const suggestStudyPlan = async (req, res) => {
  const plan = await TaskModel.aiStudyPlan(req.user.id);
  res.status(200).json({ success: true, message: 'Thành công', data: plan });
};

// POST /api/v1/tasks/ai/progress
export const analyzeProgress = async (req, res) => {
  const analysis = await TaskModel.aiProgress(req.user.id);
  res.status(200).json({ success: true, message: 'Thành công', data: analysis });
};

// ---------- Một công việc ----------

// GET /api/v1/tasks/:id
export const getTaskById = async (req, res) => {
  const task = await TaskModel.getById(req.user.id, req.params.id);
  res.status(200).json({ success: true, message: 'Thành công', data: task });
};

// PATCH /api/v1/tasks/:id
export const updateTask = async (req, res) => {
  const task = await TaskModel.update(req.user.id, req.params.id, req.body);
  res.status(200).json({ success: true, message: 'Đã cập nhật công việc', data: task });
};

// DELETE /api/v1/tasks/:id
export const deleteTask = async (req, res) => {
  await TaskModel.delete(req.user.id, req.params.id);
  res.status(200).json({ success: true, message: 'Đã xóa công việc', data: null });
};

// POST /api/v1/tasks/:id/ai/breakdown – AI chia nhỏ công việc
export const suggestSubtasks = async (req, res) => {
  const result = await TaskModel.aiBreakdown(req.user.id, req.params.id);
  res.status(200).json({ success: true, message: 'Thành công', data: result });
};

// POST /api/v1/tasks/:id/subtasks
export const createSubtasks = async (req, res) => {
  const task = await TaskModel.createSubtasks(req.user.id, req.params.id, req.body.items);
  res.status(201).json({ success: true, message: 'Đã thêm các bước nhỏ', data: task });
};

// GET /api/v1/tasks/:id/schedule-suggestions – đề xuất phiên làm (chưa lưu)
export const getScheduleSuggestions = async (req, res) => {
  const result = await WorkSessionModel.suggest(req.user.id, req.params.id, req.query);
  res.status(200).json({ success: true, message: 'Thành công', data: result });
};

// POST /api/v1/tasks/:id/work-sessions – lưu các phiên người dùng đã xác nhận
export const createWorkSessions = async (req, res) => {
  const result = await WorkSessionModel.createSessions(req.user.id, req.params.id, req.body);
  res.status(201).json({ success: true, message: `Đã xếp ${result.created.length} phiên làm`, data: result });
};
