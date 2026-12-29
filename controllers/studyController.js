/** Ôn tập – tầng Controller: nhận req, gọi Model, trả JSON về cho frontend. */
import { StudyModel } from '../models/studyModel.js';
import { FreeTimeModel } from '../models/freeTimeModel.js';

// GET /api/v1/study/next-steps – "Việc nên học tiếp" trên Dashboard
export const getNextSteps = async (req, res) => {
  const result = await StudyModel.getNextSteps(req.user);
  res.status(200).json({ success: true, message: 'Thành công', data: result });
};

// GET /api/v1/study/review-suggestions – chủ đề nên ôn, tính từ kết quả quiz
export const getReviewSuggestions = async (req, res) => {
  const result = await StudyModel.getReviewSuggestions(req.user.id, req.query);
  res.status(200).json({ success: true, message: 'Thành công', data: result });
};

// POST /api/v1/study/review-tasks – lưu các task ôn người dùng đã chọn (không tạo trùng)
export const createReviewTasks = async (req, res) => {
  const result = await StudyModel.createReviewTasks(req.user.id, req.body.items);
  const { scheduled, unscheduled, skipped } = result.summary;
  let message = `Đã tạo ${result.created.length} task ôn (${scheduled} đã xếp giờ, ${unscheduled} chưa xếp giờ)`;
  if (skipped) message += `, bỏ qua ${skipped} mục`;
  res.status(201).json({ success: true, message, data: result });
};

// GET /api/v1/study/free-slots – khung giờ trống để xếp phiên ôn
export const getFreeSlots = async (req, res) => {
  const result = await FreeTimeModel.getFreeSlots(req.user.id, req.query);
  res.status(200).json({ success: true, message: 'Thành công', data: result });
};

// GET /api/v1/study/attempts/:id/progress – so sánh kết quả theo chủ đề với lần làm trước
export const getAttemptProgress = async (req, res) => {
  const result = await StudyModel.getAttemptProgress(req.user.id, req.params.id);
  res.status(200).json({ success: true, message: 'Thành công', data: result });
};

// GET /api/v1/study/progress – tiến bộ theo chủ đề, câu hay sai, hạn chót, mức sẵn sàng
export const getProgress = async (req, res) => {
  const progress = await StudyModel.getProgress(req.user.id, req.query);
  res.status(200).json({ success: true, message: 'Thành công', data: progress });
};
