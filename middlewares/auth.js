/** Middleware xác thực (đã đăng nhập chưa?) và phân quyền (có vai trò phù hợp không?). */
import { UserModel } from '../models/userModel.js';
import { AuthModel } from '../models/authModel.js';
import logger from '../utils/logger.js';
import { unauthorized, forbidden } from '../utils/errors.js';

const FIVE_MINUTES = 5 * 60 * 1000;

/** Đọc người dùng từ session rồi gắn vào req.user để các middleware và controller phía sau dùng. */
export const loadUser = async (req, res, next) => {
  const userId = req.session?.userId;
  if (!userId) return next(); // khách chưa đăng nhập

  const user = await UserModel.getActiveById(userId);
  if (!user) {
    req.session.userId = undefined; // tài khoản đã bị khóa hoặc bị xóa
    return next();
  }
  req.user = user;

  // Cập nhật "hoạt động gần nhất", tối đa 5 phút một lần để giảm số lần ghi database.
  const now = Date.now();
  if (!req.session.seenAt || now - req.session.seenAt > FIVE_MINUTES) {
    req.session.seenAt = now;
    // Không await: đây là việc phụ, không bắt người dùng phải chờ
    AuthModel.touchSession(req.sessionID).catch((error) => {
      logger.warn('Không cập nhật được phiên đăng nhập', { error: error.message });
    });
  }
  next();
};

/** Chặn người chưa đăng nhập: trả lỗi 401. */
export const requireAuth = (req, res, next) => {
  if (!req.user) return next(unauthorized());
  next();
};

/**
 * Chỉ cho một vai trò đi tiếp, ví dụ requireRole('MODERATOR'). ADMIN luôn có toàn quyền.
 * Đây là hàm TRẢ VỀ một middleware, nhờ vậy truyền được tham số.
 */
export const requireRole = (role) => (req, res, next) => {
  if (!req.user) return next(unauthorized());
  if (req.user.role !== 'ADMIN' && req.user.role !== role) return next(forbidden());
  next();
};
