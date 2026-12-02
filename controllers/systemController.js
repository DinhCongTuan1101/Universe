/** Hệ thống (kiểm tra sức khỏe, trạng thái AI, bảng tiết học) – tầng Controller: nhận req, gọi Model, trả JSON về cho frontend. */
import config from '../config/index.js';
import { checkDatabase } from '../config/database.js';
import { AiModel } from '../models/aiModel.js';
import { ClassPeriodModel } from '../models/classPeriodModel.js';

// GET /api/v1/system/health
export const getHealth = async (req, res) => {
  const time = new Date().toISOString();
  try {
    await checkDatabase();
    res.status(200).json({
      success: true,
      message: 'UniVerse hoạt động bình thường',
      data: { status: 'ok', database: 'ok', time },
    });
  } catch {
    res.status(503).json({
      success: false,
      message: 'Cơ sở dữ liệu không khả dụng',
      data: { status: 'degraded', database: 'unavailable', time },
    });
  }
};

// POST /api/v1/system/ai-test – gọi thử nhà cung cấp AI thật (chỉ Admin)
export const testAi = async (req, res) => {
  const result = await AiModel.testConnection(req.user.id);
  res.status(200).json({ success: true, message: 'Đã kiểm tra kết nối AI', data: result });
};

// GET /api/v1/system/ai-status
export const getAiStatus = (req, res) => {
  const { configured, problem, provider, chatModel, embeddingsEnabled, dailyRequestLimit } = config.ai;
  const data = {
    configured,
    provider: configured ? provider : null,
    chatModel: configured ? chatModel : null,
    embeddings: configured && embeddingsEnabled,
    dailyLimit: dailyRequestLimit,
  };
  // Chỉ Admin mới thấy lý do AI chưa chạy
  if (!configured && req.user.role === 'ADMIN') data.problem = problem;
  res.status(200).json({ success: true, message: 'Thành công', data });
};

// GET /api/v1/system/class-periods
export const getClassPeriods = async (req, res) => {
  const periods = await ClassPeriodModel.getAll();
  res.status(200).json({ success: true, message: 'Thành công', data: periods });
};

// PUT /api/v1/system/class-periods
export const updateClassPeriods = async (req, res) => {
  const periods = await ClassPeriodModel.replaceAll(req.body.periods);
  res.status(200).json({ success: true, message: 'Đã lưu cấu hình tiết học', data: periods });
};
