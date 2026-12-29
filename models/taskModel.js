/**
 * UniTask: công việc, việc con, sắp xếp Kanban, thống kê.
 * Tầng Model: đọc/ghi MySQL và quy tắc nghiệp vụ, KHÔNG chứa req, res.
 */
import prisma from '../config/database.js';
import { ActivityModel } from './activityModel.js';
import { AiModel } from './aiModel.js';
import aiPrompts from '../utils/aiPrompts.js';
import { notFound, badRequest, unprocessable } from '../utils/errors.js';
import { fromDbDate, toDbDate, todayVN } from '../utils/dates.js';
import { addDays, toVnParts } from '../utils/freeTime.js';

// Dữ liệu từ các bảng liên quan cần lấy kèm mỗi công việc
const TASK_INCLUDE = {
  subject: { select: { id: true, name: true, color: true } },
  classMeeting: { select: { id: true, date: true, startPeriod: true, endPeriod: true, room: true, subject: { select: { name: true } } } },
  group: { select: { id: true, name: true } },
  assignee: { select: { id: true, fullName: true } },
  quizSet: { select: { id: true, title: true, deletedAt: true } }, // task ôn tập tạo từ UniQuiz (deletedAt: bộ câu hỏi đã vào thùng rác)
  _count: { select: { subtasks: { where: { deletedAt: null } } } },
};

const ONE_DAY = 86400000;
const PRIORITIES = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'];

/** Task của tôi: task cá nhân hoặc task nhóm được giao cho tôi. */
function myTasksFilter(userId) {
  return { OR: [{ userId, groupId: null }, { assigneeId: userId }] };
}

/** Đổi ngày của buổi học liên kết về dạng 'YYYY-MM-DD' cho frontend. */
function shape(t) {
  if (!t.classMeeting) return t;
  return { ...t, classMeeting: { ...t.classMeeting, date: fromDbDate(t.classMeeting.date) } };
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
  const subtasks = {
    where: { deletedAt: null },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    select: { id: true, title: true, status: true, startAt: true, dueAt: true }, // startAt: phiên làm đã xếp giờ
  };
  const t = await prisma.task.findFirst({
    where: { id, deletedAt: null, ...myTasksFilter(userId) },
    include: { ...TASK_INCLUDE, subtasks },
  });
  if (!t) throw notFound('Không tìm thấy công việc');
  return shape(t);
}

const MAX_SESSION_MS = 4 * 60 * 60 * 1000;

/**
 * Phiên đã xếp giờ (startAt → dueAt) phải hiển thị đúng trên UniTask và UniSchedule:
 * kết thúc sau khi bắt đầu, trong CÙNG MỘT NGÀY theo giờ Việt Nam (chưa hỗ trợ phiên qua nửa đêm), tối đa 4 giờ.
 */
function checkSessionRange(startAt, dueAt) {
  if (!startAt) return;
  if (!dueAt || dueAt <= startAt) throw unprocessable('Phiên đã xếp giờ cần giờ kết thúc sau giờ bắt đầu');
  const startDate = toVnParts(startAt).date;
  const end = toVnParts(dueAt);
  // Kết thúc đúng 00:00 hôm sau (= 24:00) vẫn là cùng ngày – giống quy tắc khi tìm giờ trống
  const endsAtMidnight = end.minutes === 0 && end.date === addDays(startDate, 1);
  if (startDate !== end.date && !endsAtMidnight) {
    throw unprocessable('Phiên phải kết thúc trong cùng ngày (UniVerse chưa hỗ trợ phiên qua nửa đêm). Hãy chia thành 2 phiên hoặc bỏ lịch để chỉ giữ hạn chót.');
  }
  if (dueAt - startAt > MAX_SESSION_MS) throw unprocessable('Một phiên dài tối đa 4 giờ – hãy chia thành nhiều phiên');
}

/** Chuyển sang DONE thì ghi thời điểm hoàn thành, chuyển đi thì xóa thời điểm đó. */
function statusData(status, current) {
  if (!status || status === current) return {};
  return { status, completedAt: status === 'DONE' ? new Date() : null };
}

async function create(userId, data) {
  await checkLinks(userId, data);
  checkSessionRange(data.startAt, data.dueAt);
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
  // Việc cha trùng chính nó: bỏ qua khi kiểm tra liên kết, rồi báo lỗi riêng ngay sau đó
  const isOwnParent = data.parentId === id;
  await checkLinks(userId, { ...data, parentId: isOwnParent ? null : data.parentId });
  if (isOwnParent) throw badRequest('Công việc không thể là con của chính nó');
  const { status, ...rest } = data;
  // Đổi thời điểm nhắc => cho phép nhắc lại
  if ('remindAt' in rest) rest.reminderSentAt = null;
  // Phiên đã xếp giờ: dueAt là giờ kết thúc. Bỏ hạn chót hoặc dời nó tới trước giờ bắt đầu
  // => không còn là một khoảng thời gian hợp lệ => trở về task thường (chỉ có hạn chót).
  // Gửi startAt: null => bỏ lịch phiên (giữ hạn chót); gửi startAt mới => đổi giờ phiên (kiểm tra bên dưới).
  const dueChanged = 'dueAt' in rest;
  if (!('startAt' in rest) && t.startAt && dueChanged && (!rest.dueAt || rest.dueAt <= t.startAt)) rest.startAt = null;
  if ('startAt' in rest || dueChanged) {
    const startAt = 'startAt' in rest ? rest.startAt : t.startAt;
    checkSessionRange(startAt, dueChanged ? rest.dueAt : t.dueAt);
  }
  await prisma.task.update({ where: { id }, data: { ...rest, ...statusData(status, t.status) } });
  if (status === 'DONE' && t.status !== 'DONE') {
    await ActivityModel.log(userId, 'task.done', `Hoàn thành "${t.title}"`, { entityType: 'TASK', entityId: id });
  }
  return getById(userId, id);
}

/** Kéo thả Kanban: cập nhật trạng thái + thứ tự của cả cột trong 1 transaction. */
async function reorder(userId, { status, orderedIds }) {
  // Mọi id gửi lên phải là việc cá nhân của người dùng, nếu không thì từ chối cả yêu cầu
  const tasks = await prisma.task.findMany({
    where: { id: { in: orderedIds }, userId, groupId: null, deletedAt: null },
    select: { id: true, status: true },
  });
  if (tasks.length !== orderedIds.length) throw badRequest('Danh sách công việc không hợp lệ');
  const byId = new Map(tasks.map((t) => [t.id, t]));

  // Vị trí trong mảng = thứ tự mới trong cột
  const updates = [];
  for (const [index, id] of orderedIds.entries()) {
    const data = { sortOrder: index, ...statusData(status, byId.get(id).status) };
    updates.push(prisma.task.update({ where: { id }, data }));
  }
  await prisma.$transaction(updates);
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
  // Việc con thừa hưởng mức ưu tiên và môn học của việc cha
  const creates = [];
  for (const [index, item] of items.entries()) {
    const data = {
      userId,
      parentId,
      title: item.title,
      description: item.description ?? null,
      dueAt: item.dueAt ?? null,
      priority: parent.priority,
      subjectId: parent.subjectId,
      sortOrder: index,
    };
    creates.push(prisma.task.create({ data }));
  }
  await prisma.$transaction(creates);
  return getById(userId, parentId);
}

async function stats(userId) {
  const now = new Date();
  const nextWeek = new Date(now.getTime() + 7 * ONE_DAY);
  const lastWeek = new Date(now.getTime() - 7 * ONE_DAY);
  const base = { deletedAt: null, parentId: null, ...myTasksFilter(userId) };

  const [byStatus, overdue, dueSoon, doneThisWeek] = await Promise.all([
    prisma.task.groupBy({ by: ['status'], where: base, _count: true }),
    prisma.task.count({ where: { ...base, status: { not: 'DONE' }, dueAt: { lt: now } } }),
    prisma.task.count({ where: { ...base, status: { not: 'DONE' }, dueAt: { gte: now, lte: nextWeek } } }),
    prisma.task.count({ where: { ...base, status: 'DONE', completedAt: { gte: lastWeek } } }),
  ]);

  const counts = { TODO: 0, IN_PROGRESS: 0, DONE: 0 };
  for (const row of byStatus) counts[row.status] = row._count;
  const total = counts.TODO + counts.IN_PROGRESS + counts.DONE;
  let completionRate = 0;
  if (total > 0) completionRate = Math.round((counts.DONE / total) * 100);
  return { counts, total, overdue, dueSoon, doneThisWeek, completionRate };
}

/** Các công việc đã tới giờ nhắc nhưng chưa gửi thông báo (dùng cho tác vụ nền). */
async function getDueReminders(now) {
  return prisma.task.findMany({
    where: { remindAt: { lte: now }, reminderSentAt: null, deletedAt: null, status: { not: 'DONE' } },
    select: { id: true, title: true, userId: true, assigneeId: true, groupId: true, startAt: true, dueAt: true },
    take: 200,
  });
}

async function markReminderSent(id, sentAt) {
  await prisma.task.update({ where: { id }, data: { reminderSentAt: sentAt } });
}

// ------------------------------------------------------------------ AI (chỉ đề xuất)
/** Một dòng mô tả công việc gửi cho AI (có id để AI trả lời đúng công việc). */
function describeTask(t) {
  let text = `#${t.id} "${t.title}" – trạng thái ${t.status}, ưu tiên ${t.priority}`;
  text += t.dueAt ? `, hạn ${t.dueAt.toISOString()}` : ', không có hạn';
  if (t.subject) text += `, môn ${t.subject.name}`;
  if (t.description) text += `\n   Mô tả: ${t.description.slice(0, 300)}`;
  return text;
}

function describeTasks(tasks) {
  return tasks.map(describeTask).join('\n');
}

async function aiBreakdown(userId, id) {
  const t = await getById(userId, id);
  const { data } = await AiModel.completeJson(userId, 'task.breakdown', {
    system: aiPrompts.TASK_BREAKDOWN,
    messages: [{ role: 'user', content: `Công việc: ${describeTask(t)}\nThời điểm hiện tại: ${new Date().toISOString()}` }],
    maxTokens: 900,
  });
  // Không tin dữ liệu AI: tối đa 10 bước có tiêu đề, cắt độ dài trước khi trả về
  const rawSteps = Array.isArray(data?.subtasks) ? data.subtasks : [];
  const subtasks = [];
  for (const step of rawSteps) {
    if (subtasks.length >= 10) break;
    if (!step?.title) continue;
    subtasks.push({
      title: String(step.title).slice(0, 255),
      description: step.description ? String(step.description).slice(0, 2000) : null,
      estimateHours: Number(step.estimateHours) || null,
    });
  }
  return { subtasks, advice: data?.advice ? String(data.advice) : null, note: 'Đây là đề xuất – chọn các bước muốn thêm rồi bấm Lưu.' };
}

async function openTasks(userId) {
  return prisma.task.findMany({
    where: { deletedAt: null, parentId: null, status: { not: 'DONE' }, ...myTasksFilter(userId) },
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
    messages: [{ role: 'user', content: `Thời điểm hiện tại: ${new Date().toISOString()}\nDanh sách:\n${describeTasks(tasks)}` }],
    maxTokens: 1200,
  });

  // Chỉ giữ đề xuất cho công việc thật của người dùng và mức ưu tiên hợp lệ
  const taskById = new Map(tasks.map((t) => [t.id, t]));
  const rawSuggestions = Array.isArray(data?.suggestions) ? data.suggestions : [];
  const suggestions = [];
  for (const item of rawSuggestions) {
    const task = taskById.get(Number(item.id));
    if (!task || !PRIORITIES.includes(item.priority)) continue;
    suggestions.push({ id: task.id, title: task.title, current: task.priority, priority: item.priority, reason: String(item.reason || '') });
  }
  return { suggestions, note: 'Đây là đề xuất – bấm Áp dụng cho từng công việc nếu đồng ý.' };
}

async function aiStudyPlan(userId) {
  const tasks = await openTasks(userId);
  const today = todayVN();
  const fromDate = toDbDate(today);
  const toDate = new Date(fromDate.getTime() + 7 * ONE_DAY);
  const meetings = await prisma.classMeeting.findMany({
    where: { userId, status: 'SCHEDULED', date: { gte: fromDate, lte: toDate }, subject: { deletedAt: null } },
    include: { subject: { select: { name: true } } },
    orderBy: [{ date: 'asc' }, { startPeriod: 'asc' }],
    take: 80,
  });
  const classPeriods = await prisma.classPeriod.findMany();

  const scheduleLines = [];
  for (const m of meetings) {
    let line = `${fromDbDate(m.date)} tiết ${m.startPeriod}-${m.endPeriod}${periodTimeText(classPeriods, m.startPeriod, m.endPeriod)}: ${m.subject.name}`;
    if (m.room) line += ` (${m.room})`;
    scheduleLines.push(line);
  }

  const content = [
    `Hôm nay: ${today}`,
    'CÔNG VIỆC:',
    describeTasks(tasks) || '(không có)',
    '',
    'LỊCH HỌC 7 NGÀY TỚI:',
    scheduleLines.join('\n') || '(không có)',
  ].join('\n');
  const result = await AiModel.complete(userId, 'task.study_plan', {
    system: aiPrompts.STUDY_PLAN,
    messages: [{ role: 'user', content }],
  });
  return { content: result.text };
}

/** Chỉ gửi GIỜ THẬT của tiết khi đã được cấu hình; chưa có giờ thì nói rõ để AI không tự đoán. */
function periodTimeText(classPeriods, startPeriod, endPeriod) {
  const from = classPeriods.find((p) => p.periodNumber === startPeriod)?.startTime;
  const to = classPeriods.find((p) => p.periodNumber === endPeriod)?.endTime;
  if (from && to) return ` (${from}–${to})`;
  return ' (chưa cấu hình giờ)';
}

async function aiProgress(userId) {
  const [s, tasks] = await Promise.all([
    stats(userId),
    prisma.task.findMany({
      where: { deletedAt: null, parentId: null, ...myTasksFilter(userId) },
      include: { subject: { select: { name: true } } },
      orderBy: { updatedAt: 'desc' },
      take: 40,
    }),
  ]);
  const result = await AiModel.complete(userId, 'task.progress', {
    system: aiPrompts.PROGRESS,
    messages: [{ role: 'user', content: `Thống kê: ${JSON.stringify(s)}\nHôm nay: ${new Date().toISOString()}\nCông việc:\n${describeTasks(tasks)}` }],
  });
  return { content: result.text, stats: s };
}

export const TaskModel = {
  getAll,
  getById,
  create,
  update,
  reorder,
  delete: remove,
  createSubtasks,
  stats,
  getDueReminders,
  markReminderSent,
  aiBreakdown,
  aiPriorities,
  aiStudyPlan,
  aiProgress,
};
