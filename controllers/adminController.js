/** Quản trị hệ thống (chỉ Admin) – tầng Controller: nhận req, gọi Model, trả JSON về cho frontend. */
import { AdminModel } from '../models/adminModel.js';
import { PasswordResetModel } from '../models/passwordResetModel.js';

// GET /api/v1/admin/stats – số liệu tổng quan
export const getStats = async (req, res) => {
  const stats = await AdminModel.getStats();
  res.status(200).json({ success: true, message: 'Thành công', data: stats });
};

// GET /api/v1/admin/password-resets – danh sách yêu cầu quên mật khẩu
export const getPasswordResets = async (req, res) => {
  const result = await PasswordResetModel.listForAdmin(req.query);
  res.status(200).json({ success: true, message: 'Thành công', data: result });
};

// POST /api/v1/admin/users/:id/password-reset – tạo link đặt lại mật khẩu cho người dùng
export const issuePasswordReset = async (req, res) => {
  const result = await PasswordResetModel.issueByAdmin(req.user.id, req.params.id, req.body);
  // Link chứa mã bí mật => không cho trình duyệt/proxy lưu cache phản hồi này
  res.set('Cache-Control', 'no-store');
  res.status(201).json({ success: true, message: 'Đã tạo link đặt lại mật khẩu', data: result });
};

// DELETE /api/v1/admin/password-resets/:id – hủy yêu cầu hoặc link chưa dùng
export const cancelPasswordReset = async (req, res) => {
  await PasswordResetModel.cancel(req.user.id, req.params.id);
  res.status(200).json({ success: true, message: 'Đã hủy yêu cầu', data: null });
};
