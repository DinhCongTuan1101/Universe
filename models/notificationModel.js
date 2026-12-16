/**
 * Thông báo: tạo, xem, đánh dấu đã đọc, xóa.
 * Tầng Model: đọc/ghi MySQL và quy tắc nghiệp vụ, KHÔNG chứa req, res.
 */
import prisma from '../config/database.js';
import logger from '../utils/logger.js';
import { notFound } from '../utils/errors.js';

/** Loại thông báo -> khóa cài đặt của người dùng (user.notificationSettings). */
const TYPE_SETTING = {
  'task.reminder': 'taskReminders',
  'task.assigned': 'groupActivity',
  'group.invite': 'groupActivity',
  'group.activity': 'groupActivity',
  'group.comment': 'groupActivity',
  'share.comment': 'communityActivity',
  'share.moderation': 'communityActivity',
  'document.processed': 'documentProcessing',
};

const DEFAULT_SETTINGS = { taskReminders: true, groupActivity: true, communityActivity: true, documentProcessing: true };

/** Cài đặt người dùng đã lưu ghi đè lên mặc định; dữ liệu lưu không phải object thì dùng mặc định. */
function effectiveSettings(raw) {
  if (raw && typeof raw === 'object') return { ...DEFAULT_SETTINGS, ...raw };
  return { ...DEFAULT_SETTINGS };
}

/** Nhận 1 id hoặc mảng id; bỏ giá trị rỗng và id trùng. */
function uniqueUserIds(userIds) {
  const list = Array.isArray(userIds) ? userIds : [userIds];
  const ids = new Set();
  for (const id of list) {
    if (id) ids.add(id);
  }
  return [...ids];
}

/** Lọc ra những người đang BẬT loại thông báo ứng với khóa cài đặt `key`. */
async function usersWithSettingOn(ids, key) {
  const users = await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, notificationSettings: true } });
  const result = [];
  for (const u of users) {
    if (effectiveSettings(u.notificationSettings)[key]) result.push(u.id);
  }
  return result;
}

/**
 * Tạo thông báo cho 1 hoặc nhiều người dùng, tôn trọng cài đặt tắt/bật của từng người.
 * Lỗi không làm hỏng nghiệp vụ chính.
 */
async function notify(userIds, { type, title, body, link }) {
  const ids = uniqueUserIds(userIds);
  if (!ids.length) return;
  try {
    // Loại thông báo có khóa cài đặt => chỉ gửi cho người đang bật; không có khóa => gửi cho tất cả
    const key = TYPE_SETTING[type];
    let targets = ids;
    if (key) targets = await usersWithSettingOn(ids, key);
    if (!targets.length) return;

    // Cắt nội dung theo độ dài cột trong bảng Notification
    const rows = [];
    for (const userId of targets) {
      rows.push({
        userId,
        type,
        title: String(title).slice(0, 191),
        body: body ? String(body).slice(0, 500) : null,
        link: link ? String(link).slice(0, 255) : null,
      });
    }
    await prisma.notification.createMany({ data: rows });
  } catch (err) {
    logger.warn('Không tạo được thông báo', { type, error: err.message });
  }
}

async function countUnread(userId) {
  return prisma.notification.count({ where: { userId, readAt: null } });
}

async function getAll(userId, { unread, limit, before }) {
  const where = { userId };
  if (unread) where.readAt = null;
  if (before) where.id = { lt: before };
  const items = await prisma.notification.findMany({ where, orderBy: { id: 'desc' }, take: limit });
  const unreadCount = await countUnread(userId);
  return { items, unreadCount, hasMore: items.length === limit };
}

async function markAllRead(userId) {
  const result = await prisma.notification.updateMany({ where: { userId, readAt: null }, data: { readAt: new Date() } });
  return { updated: result.count };
}

async function setRead(userId, id, read) {
  const notification = await prisma.notification.findFirst({ where: { id, userId } });
  if (!notification) throw notFound('Không tìm thấy thông báo');
  return prisma.notification.update({ where: { id }, data: { readAt: read ? new Date() : null } });
}

async function remove(userId, id) {
  const result = await prisma.notification.deleteMany({ where: { id, userId } });
  if (!result.count) throw notFound('Không tìm thấy thông báo');
}

async function deleteRead(userId) {
  const result = await prisma.notification.deleteMany({ where: { userId, readAt: { not: null } } });
  return { deleted: result.count };
}

export const NotificationModel = { getAll, countUnread, markAllRead, setRead, delete: remove, deleteRead, notify, effectiveSettings, DEFAULT_SETTINGS };
