/** Thông báo – tầng Controller: nhận req, gọi Model, trả JSON về cho frontend. */
import { NotificationModel } from '../models/notificationModel.js';

// GET /api/v1/notifications
export const getNotifications = async (req, res) => {
  const result = await NotificationModel.getAll(req.user.id, req.query);
  res.status(200).json({ success: true, message: 'Thành công', data: result });
};

// GET /api/v1/notifications/unread-count
export const getUnreadCount = async (req, res) => {
  const unreadCount = await NotificationModel.countUnread(req.user.id);
  res.status(200).json({ success: true, message: 'Thành công', data: { unreadCount } });
};

// POST /api/v1/notifications/read-all
export const markAllRead = async (req, res) => {
  const result = await NotificationModel.markAllRead(req.user.id);
  res.status(200).json({ success: true, message: 'Đã đánh dấu tất cả là đã đọc', data: result });
};

// PATCH /api/v1/notifications/:id – đánh dấu đã đọc / chưa đọc
export const updateNotification = async (req, res) => {
  const notification = await NotificationModel.setRead(req.user.id, req.params.id, req.body.read);
  res.status(200).json({ success: true, message: 'Thành công', data: notification });
};

// DELETE /api/v1/notifications/:id
export const deleteNotification = async (req, res) => {
  await NotificationModel.delete(req.user.id, req.params.id);
  res.status(200).json({ success: true, message: 'Đã xóa thông báo', data: null });
};

// DELETE /api/v1/notifications
export const deleteReadNotifications = async (req, res) => {
  const result = await NotificationModel.deleteRead(req.user.id);
  res.status(200).json({ success: true, message: 'Đã xóa các thông báo đã đọc', data: result });
};
