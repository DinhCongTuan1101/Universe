/** UniSearch – tầng Controller: nhận req, gọi Model, trả JSON về cho frontend. */
import { SearchModel } from '../models/searchModel.js';

// GET /api/v1/search
export const searchAll = async (req, res) => {
  const result = await SearchModel.search(req.user.id, req.query);
  res.status(200).json({ success: true, message: 'Thành công', data: result });
};
