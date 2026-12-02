/**
 * Error-handling middleware: nơi DUY NHẤT xử lý lỗi của toàn bộ ứng dụng (nhận đủ 4 tham số).
 *
 * Express 5 tự bắt lỗi từ controller async (kể cả lỗi sau await) rồi chuyển tới đây,
 * nên controller chỉ cần viết phần thành công, không phải lặp lại try...catch ở từng hàm.
 */
import { ZodError } from 'zod';
import multer from 'multer';
import { Prisma } from '@prisma/client';
import config from '../config/index.js';
import logger from '../utils/logger.js';
import { ApiError } from '../utils/errors.js';

/** Không có route API nào khớp => 404. */
export const notFoundApi = (req, res) => {
  res.status(404).json({ success: false, message: `Không tìm thấy API ${req.method} ${req.originalUrl}`, data: null });
};

// Mã lỗi của Prisma -> phản hồi cho người dùng
const PRISMA_ERRORS = {
  P2002: { status: 409, message: 'Dữ liệu đã tồn tại' },
  P2025: { status: 404, message: 'Không tìm thấy dữ liệu' },
  P2003: { status: 400, message: 'Dữ liệu liên kết không hợp lệ' },
};

const SYSTEM_ERROR = { status: 500, message: 'Đã xảy ra lỗi hệ thống. Vui lòng thử lại sau.' };

/** Đổi một lỗi bất kỳ thành { status, message, code, details }. */
const describeError = (err) => {
  // 1. Lỗi nghiệp vụ do chính chúng ta ném ra, ví dụ: throw notFound('Không tìm thấy ghi chú')
  if (err instanceof ApiError) {
    return { status: err.status, message: err.message, code: err.code, details: err.details };
  }
  // 2. Dữ liệu gửi lên không đúng quy định (xem middlewares/validate.js)
  if (err instanceof ZodError) {
    const details = err.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message }));
    return { status: 422, message: 'Dữ liệu không hợp lệ', code: 'VALIDATION', details };
  }
  // 3. Lỗi upload file
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      const maxMb = Math.round(config.storage.maxUploadBytes / 1048576);
      return { status: 413, message: `File vượt quá dung lượng cho phép (${maxMb} MB)`, code: err.code };
    }
    return { status: 400, message: 'Upload file không hợp lệ', code: err.code };
  }
  // 4. Lỗi database
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    return { ...SYSTEM_ERROR, ...PRISMA_ERRORS[err.code], code: err.code };
  }
  if (err instanceof Prisma.PrismaClientInitializationError) {
    return { status: 503, message: 'Không kết nối được cơ sở dữ liệu', code: 'DB_UNAVAILABLE' };
  }
  // 5. Lỗi từ express.json()
  if (err.type === 'entity.parse.failed') return { status: 400, message: 'JSON không hợp lệ' };
  if (err.type === 'entity.too.large') return { status: 413, message: 'Dữ liệu gửi lên quá lớn' };

  // 6. Lỗi không lường trước
  return SYSTEM_ERROR;
};

// Phải khai báo đủ 4 tham số (kể cả next không dùng) thì Express mới hiểu đây là middleware bắt lỗi
export const errorHandler = (err, req, res, next) => {
  const { status, message, code, details } = describeError(err);
  const route = `${req.method} ${req.baseUrl}${req.path}`;

  if (status >= 500 && err instanceof ApiError) {
    logger.warn(`${route} -> ${status} ${code || ''}: ${message}`, { userId: req.user?.id });
  } else if (status >= 500) {
    logger.error(`${route} -> ${status}`, { error: err, userId: req.user?.id });
  }

  const body = { success: false, message, data: null };
  if (code) body.code = code;
  if (details) body.details = details;
  // Chi tiết lỗi nội bộ chỉ hiện khi đang phát triển, không bao giờ ở production
  if (!config.isProd && status >= 500) body.debug = { name: err.name, message: err.message };
  res.status(status).json(body);
};
