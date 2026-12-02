/** Dashboard – tầng Controller: nhận req, gọi Model, trả JSON về cho frontend. */
import { DashboardModel } from '../models/dashboardModel.js';
import { todayVN } from '../utils/dates.js';

// GET /api/v1/dashboard
export const getDashboard = async (req, res) => {
  const { today = todayVN() } = req.query;
  const summary = await DashboardModel.getSummary(req.user, today);
  res.status(200).json({ success: true, message: 'Thành công', data: summary });
};
