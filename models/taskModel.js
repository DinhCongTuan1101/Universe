/**
 * UniTask: công việc, việc con, sắp xếp Kanban, thống kê.
 * Tầng Model: đọc/ghi MySQL và quy tắc nghiệp vụ, KHÔNG chứa req, res.
 */
import prisma from '../config/database.js';
import { ActivityModel } from './activityModel.js';
import { AiModel } from './aiModel.js';
import aiPrompts from '../utils/aiPrompts.js';
import { notFound, badRequest } from '../utils/errors.js';
import { fromDbDate } from '../utils/dates.js';

// Dữ liệu từ các bảng liên quan cần lấy kèm mỗi công việc
const TASK_INCLUDE = {
  subject: { select: { id: true, name: true, color: true } },
  classMeeting: { select: { id: true, date: true, startPeriod: true, endPeriod: true, room: true, subject: { select: { name: true } } } },
  group: { select: { id: true, name: true } },
  assignee: { select: { id: true, fullName: true } },
  _count: { select: { subtasks: { where: { deletedAt: null } } } },
};

/** Đổi ngày của buổi học liên kết về dạng 'YYYY-MM-DD' cho frontend. */
function shape(t) {
  return t.classMeeting ? { ...t, classMeeting: { ...t.classMeeting, date: fromDbDate(t.classMeeting.date) } } : t;
}

/** Tìm công việc cá nhân của chính người dùng. Của người khác => báo "không tìm thấy". */
async function ownTask(userId, id) {
  const t = await prisma.task.findFirst({ where: { id, userId, groupId: null, deletedAt: null } });
  if (!t) throw notFound('Không tìm thấy công việc');
  return t;
}

/** Môn học, buổi học, việc cha gửi lên phải thuộc về chính người dùng. */
async function checkLinks(userId, { subjectId, classMeetingId, parentId }) {
  if (subjectId) {
    const s = await prisma.subject.findFirst({ where: { id: subjectId, userId, deletedAt: null } });
    if (!s) throw badRequest('Môn học không hợp lệ');
  }
  if (classMeetingId) {
    const m = await prisma.classMeeting.findFirst({ where: { id: classMeetingId, userId } });
    if (!m) throw badRequest('Buổi học không hợp lệ');
  }
  if (parentId) await ownTask(userId, parentId);
}

// Giá trị ?sort=... trên URL -> cách sắp xếp trong MySQL
const SORT_OPTIONS = {
  due: [{ dueAt: { sort: 'asc', nulls: 'last' } }, { createdAt: 'desc' }], // hạn gần nhất trước, không có hạn xếp cuối
  priority: [{ priority: 'desc' }, { dueAt: 'asc' }],
  created: [{ createdAt: 'desc' }],
  manual: [{ sortOrder: 'asc' }, { createdAt: 'asc' }], // thứ tự tự kéo thả trên Kanban
};

/** Đổi các bộ lọc trên URL thành điều kiện "where" của Prisma. Bộ lọc nào không gửi lên thì bỏ qua. */
function buildFilter(userId, query) {
  const where = { deletedAt: null }; // bỏ qua công việc đã nằm trong thùng rác

  if (query.status) where.status = query.status;
  if (query.priority) where.priority = query.priority;
  if (query.subjectId) where.subjectId = query.subjectId;

  // Có gửi parentId: lấy việc con của việc đó. Không gửi: mặc định chỉ lấy việc chính.
  if (query.parentId !== undefined) where.parentId = query.parentId;
  else if (!query.includeSubtasks) where.parentId = null;

  if (query.from || query.to) {
    where.dueAt = {};
    if (query.from) where.dueAt.gte = new Date(query.from); // gte: lớn hơn hoặc bằng
    if (query.to) where.dueAt.lte = new Date(query.to); // lte: nhỏ hơn hoặc bằng
  }

  // Chỉ được xem việc của mình, và việc nhóm được giao cho mình (nếu có yêu cầu)
  const personalTask = { userId, groupId: null };
  const assignedGroupTask = { assigneeId: userId, groupId: { not: null }, group: { deletedAt: null } };
  const visibleTasks = query.includeGroup ? { OR: [personalTask, assignedGroupTask] } : personalTask;

  // Mọi điều kiện trong AND đều phải đúng
  where.AND = [visibleTasks];
  if (query.search) {
    where.AND.push({ OR: [{ title: { contains: query.search } }, { description: { contains: query.search } }] });
  }
  if (query.overdue) {
    where.AND.push({ dueAt: { lt: new Date() }, status: { not: 'DONE' } });
  }
  return where;
}

async function getAll(userId, query) {
  const tasks = await prisma.task.findMany({
    where: buildFilter(userId, query),
    orderBy: SORT_OPTIONS[query.sort] || SORT_OPTIONS.due,
    include: TASK_INCLUDE,
    take: 1000,
  });
  return tasks.map(shape);
}

async function getById(userId, id) {
  const t = await prisma.task.findFirst({
    where: { id, deletedAt: null, OR: [{ userId, groupId: null }, { assigneeId: userId }] },
    include: { ...TASK_INCLUDE, subtasks: { where: { deletedAt: null }, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }], select: { id: true, title: true, status: true, dueAt: true } } },
  });
  if (!t) throw notFound('Không tìm thấy công việc');
  return shape(t);
}

/** Chuyển sang DONE thì ghi thời điểm hoàn thành, chuyển đi thì xóa thời điểm đó. */
function statusData(status, current) {
  if (!status || status === current) return {};
  return { status, completedAt: status === 'DONE' ? new Date() : null };
}

async function create(userId, data) {
  await checkLinks(userId, data);
  const maxOrder = await prisma.task.aggregate({ where: { userId, groupId: null, status: data.status || 'TODO' }, _max: { sortOrder: true } });
  const t = await prisma.task.create({
    data: {
      ...data,
      userId,
      sortOrder: (maxOrder._max.sortOrder ?? 0) + 1,
      completedAt: data.status === 'DONE' ? new Date() : null,
    },
  });
  await ActivityModel.log(userId, 'task.create', `Tạo công việc "${t.title}"`, { entityType: 'TASK', entityId: t.id });
  return getById(userId, t.id);
}

async function update(userId, id, data) {
  const t = await ownTask(userId, id);
  await checkLinks(userId, { ...data, parentId: data.parentId === id ? null : data.parentId });
  if (data.parentId === id) throw badRequest('Công việc không thể là con của chính nó');
  const { status, ...rest } = data;
  // Đổi thời điểm nhắc => cho phép nhắc lại
  if ('remindAt' in rest) rest.reminderSentAt = null;
  await prisma.task.update({ where: { id }, data: { ...rest, ...statusData(status, t.status) } });
  if (status === 'DONE' && t.status !== 'DONE') {
    await ActivityModel.log(userId, 'task.done', `Hoàn thành "${t.title}"`, { entityType: 'TASK', entityId: id });
  }
  return getById(userId, id);
}

/** Kéo thả Kanban: cập nhật trạng thái + thứ tự của cả cột trong 1 transaction. */
async function reorder(userId, { status, orderedIds }) {
  const tasks = await prisma.task.findMany({ where: { id: { in: orderedIds }, userId, groupId: null, deletedAt: null }, select: { id: true, status: true } });
  if (tasks.length !== orderedIds.length) throw badRequest('Danh sách công việc không hợp lệ');
  const byId = new Map(tasks.map((t) => [t.id, t]));
  await prisma.$transaction(
    orderedIds.map((id, i) => prisma.task.update({ where: { id }, data: { sortOrder: i, ...statusData(status, byId.get(id).status) } }))
  );
  return { ok: true };
}

/** Xóa mềm: chỉ ghi thời điểm xóa vào deletedAt nên khôi phục được từ thùng rác. */
async function remove(userId, id) {
  const t = await ownTask(userId, id);
  const now = new Date();
  await prisma.$transaction([
    prisma.task.update({ where: { id }, data: { deletedAt: now } }),
    prisma.task.updateMany({ where: { parentId: id, deletedAt: null }, data: { deletedAt: now } }),
  ]);
  await ActivityModel.log(userId, 'task.delete', `Xóa công việc "${t.title}"`, { entityType: 'TASK', entityId: id });
}

async function createSubtasks(userId, parentId, items) {
  const parent = await ownTask(userId, parentId);
  await prisma.$transaction(
    items.map((it, i) =>
      prisma.task.create({
        data: { userId, parentId, title: it.title, description: it.description ?? null, dueAt: it.dueAt ?? null, priority: parent.priority, subjectId: parent.subjectId, sortOrder: i },
      })
    )
  );
  return getById(userId, parentId);
}

async function stats(userId) {
  const now = new Date();
  const week = new Date(now.getTime() + 7 * 86400000);
  const base = { deletedAt: null, parentId: null, OR: [{ userId, groupId: null }, { assigneeId: userId }] };
  const [byStatus, overdue, dueSoon, doneThisWeek] = await Promise.all([
    prisma.task.groupBy({ by: ['status'], where: base, _count: true }),
    prisma.task.count({ where: { ...base, status: { not: 'DONE' }, dueAt: { lt: now } } }),
    prisma.task.count({ where: { ...base, status: { not: 'DONE' }, dueAt: { gte: now, lte: week } } }),
    prisma.task.count({ where: { ...base, status: 'DONE', completedAt: { gte: new Date(now.getTime() - 7 * 86400000) } } }),
  ]);
  const counts = { TODO: 0, IN_PROGRESS: 0, DONE: 0 };
  for (const s of byStatus) counts[s.status] = s._count;
  const total = counts.TODO + counts.IN_PROGRESS + counts.DONE;
  return { counts, total, overdue, dueSoon, doneThisWeek, completionRate: total ? Math.round((counts.DONE / total) * 100) : 0 };
}

/** Các công việc đã tới giờ nhắc nhưng chưa gửi thông báo (dùng cho tác vụ nền). */
async function getDueReminders(now) {
  return prisma.task.findMany({
    where: { remindAt: { lte: now }, reminderSentAt: null, deletedAt: null, status: { not: 'DONE' } },
    select: { id: true, title: true, userId: true, assigneeId: true, groupId: true, dueAt: true },
    take: 200,
  });
}

async function markReminderSent(id, sentAt) {
  await prisma.task.update({ where: { id }, data: { reminderSentAt: sentAt } });
}

// ------------------------------------------------------------------ AI (chỉ đề xuất)
function describeTask(t) {
  return `#${t.id} "${t.title}" – trạng thái ${t.status}, ưu tiên ${t.priority}${t.dueAt ? `, hạn ${t.dueAt.toISOString()}` : ', không có hạn'}${t.subject ? `, môn ${t.subject.name}` : ''}${t.description ? `\n   Mô tả: ${t.description.slice(0, 300)}` : ''}`;
}

async function aiBreakdown(userId, id) {
  const t = await getById(userId, id);
  const { data } = await AiModel.completeJson(userId, 'task.breakdown', {
    system: aiPrompts.TASK_BREAKDOWN,
    messages: [{ role: 'user', content: `Công việc: ${describeTask(t)}\nThời điểm hiện tại: ${new Date().toISOString()}` }],
    maxTokens: 900,
  });
  const subtasks = (Array.isArray(data?.subtasks) ? data.subtasks : [])
    .filter((s) => s?.title)
    .slice(0, 10)
    .map((s) => ({ title: String(s.title).slice(0, 255), description: s.description ? String(s.description).slice(0, 2000) : null, estimateHours: Number(s.estimateHours) || null }));
  return { subtasks, advice: data?.advice ? String(data.advice) : null, note: 'Đây là đề xuất – chọn các bước muốn thêm rồi bấm Lưu.' };
}

async function openTasks(userId) {
  return prisma.task.findMany({
    where: { deletedAt: null, parentId: null, status: { not: 'DONE' }, OR: [{ userId, groupId: null }, { assigneeId: userId }] },
    include: { subject: { select: { name: true } } },
    orderBy: [{ dueAt: { sort: 'asc', nulls: 'last' } }],
    take: 40,
  });
}

async function aiPriorities(userId) {
  const tasks = await openTasks(userId);
  if (!tasks.length) return { suggestions: [], note: 'Không có công việc đang mở.' };
  const { data } = await AiModel.completeJson(userId, 'task.priority', {
    system: aiPrompts.TASK_PRIORITY,
    messages: [{ role: 'user', content: `Thời điểm hiện tại: ${new Date().toISOString()}\nDanh sách:\n${tasks.map(describeTask).join('\n')}` }],
    maxTokens: 1200,
  });
  const valid = new Map(tasks.map((t) => [t.id, t]));
  const suggestions = (Array.isArray(data?.suggestions) ? data.suggestions : [])
    .filter((s) => valid.has(Number(s.id)) && ['LOW', 'MEDIUM', 'HIGH', 'URGENT'].includes(s.priority))
    .map((s) => ({ id: Number(s.id), title: valid.get(Number(s.id)).title, current: valid.get(Number(s.id)).priority, priority: s.priority, reason: String(s.reason || '') }));
  return { suggestions, note: 'Đây là đề xuất – bấm Áp dụng cho từng công việc nếu đồng ý.' };
}

async function aiStudyPlan(userId) {
  const tasks = await openTasks(userId);
  const from = new Date();
  const to = new Date(from.getTime() + 7 * 86400000);
  const meetings = await prisma.classMeeting.findMany({
    where: { userId, status: 'SCHEDULED', date: { gte: new Date(from.toISOString().slice(0, 10)), lte: to }, subject: { deletedAt: null } },
    include: { subject: { select: { name: true } } },
    orderBy: [{ date: 'asc' }, { startPeriod: 'asc' }],
    take: 80,
  });
  const result = await AiModel.complete(userId, 'task.study_plan', {
    system: aiPrompts.STUDY_PLAN,
    messages: [
      {
        role: 'user',
        content: `Hôm nay: ${from.toISOString().slice(0, 10)}\nCÔNG VIỆC:\n${tasks.map(describeTask).join('\n') || '(không có)'}\n\nLỊCH HỌC 7 NGÀY TỚI (theo tiết):\n${
          meetings.map((m) => `${fromDbDate(m.date)} tiết ${m.startPeriod}-${m.endPeriod}: ${m.subject.name}${m.room ? ` (${m.room})` : ''}`).join('\n') || '(không có)'
        }`,
      },
    ],
  });
  return { content: result.text };
}

async function aiProgress(userId) {
  const [s, tasks] = await Promise.all([
    stats(userId),
    prisma.task.findMany({
      where: { deletedAt: null, parentId: null, OR: [{ userId, groupId: null }, { assigneeId: userId }] },
      include: { subject: { select: { name: true } } },
      orderBy: { updatedAt: 'desc' },
      take: 40,
    }),
  ]);
  const result = await AiModel.complete(userId, 'task.progress', {
    system: aiPrompts.PROGRESS,
    messages: [{ role: 'user', content: `Thống kê: ${JSON.stringify(s)}\nHôm nay: ${new Date().toISOString()}\nCông việc:\n${tasks.map(describeTask).join('\n')}` }],
  });
  return { content: result.text, stats: s };
}

export const TaskModel = { getAll, getById, create, update, reorder, delete: remove, createSubtasks, stats, getDueReminders, markReminderSent, aiBreakdown, aiPriorities, aiStudyPlan, aiProgress };
