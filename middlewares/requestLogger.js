/**
 * Custom middleware ghi nhật ký (giống Lab 04): METHOD, đường dẫn, mã trạng thái, thời gian xử lý.
 * Không ghi body, cookie hay query string để tránh lộ dữ liệu riêng tư.
 */
import logger from '../utils/logger.js';

export const requestLogger = (req, res, next) => {
  if (!req.path.startsWith('/api/')) return next(); // bỏ qua file tĩnh

  const start = Date.now();
  // Sự kiện 'finish' xảy ra khi phản hồi đã gửi xong
  res.on('finish', () => {
    const duration = Date.now() - start;
    const line = `${req.method} ${req.baseUrl}${req.path} ${res.statusCode} ${duration}ms`;
    const info = req.user ? { userId: req.user.id } : undefined;

    if (res.statusCode === 500) logger.error(line, info);
    else if (res.statusCode > 500) logger.warn(line, info);
    else if (res.statusCode >= 400) logger.info(line, info);
    else logger.debug(line, info);
  });
  next();
};
