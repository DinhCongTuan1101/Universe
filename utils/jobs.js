/**
 * Tác vụ nền chạy trong cùng tiến trình (không cần Redis/queue ngoài):
 *  - Gửi thông báo nhắc nhở công việc (Task.remindAt) mỗi phút.
 *  - Xử lý tài liệu UniDrive đang chờ (trích xuất văn bản / embedding) – xem models/documentModel.js.
 */
import logger from './logger.js';
import { TaskModel } from '../models/taskModel.js';
import { NotificationModel } from '../models/notificationModel.js';
import { DocumentModel } from '../models/documentModel.js';

let timer = null;
let running = false;

const VN = { timeZone: 'Asia/Ho_Chi_Minh' };
const vnTime = (d) => d.toLocaleTimeString('vi-VN', { ...VN, hour: '2-digit', minute: '2-digit' });

/** Nội dung nhắc: phiên ôn đã xếp giờ thì ghi giờ bắt đầu–kết thúc (dueAt là giờ KẾT THÚC phiên, không phải hạn chót) */
function reminderBody(t) {
  if (t.startAt && t.dueAt) return `Phiên ôn: ${vnTime(t.startAt)}–${vnTime(t.dueAt)} ngày ${t.startAt.toLocaleDateString('vi-VN', VN)}`;
  return t.dueAt ? `Hạn chót: ${t.dueAt.toLocaleString('vi-VN', VN)}` : null;
}

export async function sendTaskReminders() {
  const now = new Date();
  const due = await TaskModel.getDueReminders(now);
  for (const t of due) {
    const target = t.groupId ? t.assigneeId || t.userId : t.userId;
    await NotificationModel.notify(target, {
      type: 'task.reminder',
      title: `Nhắc nhở: ${t.title}`,
      body: reminderBody(t),
      link: t.groupId ? `/groups/${t.groupId}?tab=tasks` : `/tasks?open=${t.id}`,
    });
    await TaskModel.markReminderSent(t.id, now);
  }
  return due.length;
}

export async function tick() {
  if (running) return;
  running = true;
  try {
    await sendTaskReminders();
    await DocumentModel.processPending();
  } catch (err) {
    logger.error('Lỗi tác vụ nền', { error: err });
  } finally {
    running = false;
  }
}

export function startJobs() {
  if (timer) return;
  timer = setInterval(tick, 60 * 1000);
  timer.unref();
  setTimeout(tick, 5000).unref();
}

export function stopJobs() {
  clearInterval(timer);
  timer = null;
}
