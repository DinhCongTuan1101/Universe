/** Thông báo – tầng Route: chỉ ánh xạ đường dẫn -> middleware -> hàm Controller. */
import { Router } from "express";
import {
  getNotifications,
  getUnreadCount,
  markAllRead,
  updateNotification,
  deleteNotification,
  deleteReadNotifications,
} from "../controllers/notificationController.js";
import { requireAuth } from "../middlewares/auth.js";
import { validateId } from "../middlewares/validators/common.js";
import {
  validateNotificationList,
  validateNotificationUpdate,
} from "../middlewares/validators/notificationValidator.js";

const router = Router();

router.use(requireAuth); // mọi route bên dưới đều yêu cầu đăng nhập

router.get("/", validateNotificationList, getNotifications);
router.get("/unread-count", getUnreadCount);
router.post("/read-all", markAllRead);
router.patch("/:id", validateNotificationUpdate, updateNotification);
router.delete("/:id", validateId, deleteNotification);
router.delete("/", deleteReadNotifications);

export default router;
