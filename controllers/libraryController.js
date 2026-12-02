/** Yêu thích, Xem gần đây, Thùng rác, Lịch sử hoạt động – tầng Controller: nhận req, gọi Model, trả JSON về cho frontend. */
import { LibraryModel } from '../models/libraryModel.js';
import { ActivityModel } from '../models/activityModel.js';

// ---------- Yêu thích và xem gần đây ----------

// GET /api/v1/library/favorites
export const getFavorites = async (req, res) => {
  const favorites = await LibraryModel.listFavorites(req.user.id, req.query.type);
  res.status(200).json({ success: true, message: 'Thành công', data: favorites });
};

// PUT /api/v1/library/favorites
export const setFavorite = async (req, res) => {
  const { entityType, entityId, favorite } = req.body;
  const result = await LibraryModel.setFavorite(req.user.id, entityType, entityId, favorite);
  const message = favorite ? 'Đã thêm vào yêu thích' : 'Đã bỏ yêu thích';
  res.status(200).json({ success: true, message, data: result });
};

// GET /api/v1/library/recent
export const getRecent = async (req, res) => {
  const { type, limit } = req.query;
  const items = await LibraryModel.listRecent(req.user.id, { entityType: type, limit });
  res.status(200).json({ success: true, message: 'Thành công', data: items });
};

// ---------- Thùng rác ----------

// GET /api/v1/library/trash
export const getTrash = async (req, res) => {
  const items = await LibraryModel.listTrash(req.user.id);
  res.status(200).json({ success: true, message: 'Thành công', data: items });
};

// POST /api/v1/library/trash/restore
export const restoreItem = async (req, res) => {
  const result = await LibraryModel.restore(req.user.id, req.body.entityType, req.body.entityId);
  res.status(200).json({ success: true, message: 'Đã khôi phục', data: result });
};

// POST /api/v1/library/trash/purge
export const purgeItem = async (req, res) => {
  const result = await LibraryModel.purge(req.user.id, req.body.entityType, req.body.entityId);
  res.status(200).json({ success: true, message: 'Đã xóa vĩnh viễn', data: result });
};

// POST /api/v1/library/trash/empty
export const emptyTrash = async (req, res) => {
  const result = await LibraryModel.emptyTrash(req.user.id);
  res.status(200).json({ success: true, message: 'Đã dọn sạch thùng rác', data: result });
};

// ---------- Lịch sử hoạt động ----------

// GET /api/v1/library/activity
export const getActivity = async (req, res) => {
  const activity = await ActivityModel.listForUser(req.user.id, req.query);
  res.status(200).json({ success: true, message: 'Thành công', data: activity });
};
