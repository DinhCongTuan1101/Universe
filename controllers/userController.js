/** Hồ sơ cá nhân và quản trị người dùng – tầng Controller: nhận req, gọi Model, trả JSON về cho frontend. */
import { UserModel } from '../models/userModel.js';
import { badRequest } from '../utils/errors.js';

// GET /api/v1/users/me
export const getMe = (req, res) => {
  res.status(200).json({ success: true, message: 'Thành công', data: req.user });
};

// PATCH /api/v1/users/me
export const updateMe = async (req, res) => {
  const user = await UserModel.updateProfile(req.user.id, req.body);
  res.status(200).json({ success: true, message: 'Đã cập nhật hồ sơ', data: user });
};

// PATCH /api/v1/users/me/settings
export const updateSettings = async (req, res) => {
  const user = await UserModel.updateSettings(req.user.id, req.body);
  res.status(200).json({ success: true, message: 'Đã lưu cài đặt', data: user });
};

// GET /api/v1/users/me/storage – dung lượng đã dùng
export const getStorageUsage = async (req, res) => {
  const usage = await UserModel.storageUsage(req.user.id);
  res.status(200).json({ success: true, message: 'Thành công', data: usage });
};

// POST /api/v1/users/me/avatar
export const setAvatar = async (req, res) => {
  if (!req.file) throw badRequest('Vui lòng chọn ảnh');
  const user = await UserModel.setAvatar(req.user.id, req.file);
  res.status(200).json({ success: true, message: 'Đã cập nhật ảnh đại diện', data: user });
};

// DELETE /api/v1/users/me/avatar
export const removeAvatar = async (req, res) => {
  const user = await UserModel.removeAvatar(req.user.id);
  res.status(200).json({ success: true, message: 'Đã xóa ảnh đại diện', data: user });
};

// GET /api/v1/users/:id/avatar
export const getAvatar = async (req, res) => {
  const image = await UserModel.avatarFile(req.params.id);
  res.set('Cache-Control', 'private, max-age=300');
  res.set('X-Content-Type-Options', 'nosniff');
  res.type(image.mime).sendFile(image.path);
};

// GET /api/v1/users/lookup – tìm người dùng theo email để mời vào nhóm
export const lookupUser = async (req, res) => {
  const user = await UserModel.lookupByEmail(req.query.email);
  res.status(200).json({ success: true, message: 'Thành công', data: user });
};

// ---------- Quản trị (Admin) ----------

// GET /api/v1/users
export const getUsers = async (req, res) => {
  const result = await UserModel.adminList(req.query);
  res.status(200).json({ success: true, message: 'Thành công', data: result });
};

// PATCH /api/v1/users/:id – đổi vai trò, khóa tài khoản
export const updateUser = async (req, res) => {
  const user = await UserModel.adminUpdate(req.user.id, req.params.id, req.body);
  res.status(200).json({ success: true, message: 'Đã cập nhật người dùng', data: user });
};
