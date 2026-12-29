/**
 * Xếp lịch làm cho MỌI công việc (không chỉ task ôn tập).
 * Thời lượng cần làm được chia thành các "phiên làm" = việc con có giờ bắt đầu (startAt) và kết thúc (dueAt).
 * Công việc gốc GIỮ NGUYÊN hạn chót – không bị ghi đè thành giờ của một phiên.
 *
 * Quy tắc (đều được trả về trong `rules` để giao diện giải thích):
 *  - Mọi phiên phải KẾT THÚC TRƯỚC hạn chót của công việc.
 *  - Xếp sớm nhất có thể: càng gần hạn càng ít chỗ để bù nếu có việc phát sinh.
 *  - Tránh buổi học (cộng thời gian nghỉ/di chuyển) và các phiên đã xếp giờ.
 *  - Hạn chót của việc KHÁC không chiếm thời gian nên không bị coi là giờ bận; việc nào có hạn sớm hơn
 *    mà chưa có phiên làm được liệt kê để người dùng cân nhắc làm trước.
 *  - Tiết học chưa có giờ => không đoán: bỏ qua NGÀY có buổi học đó (không kiểm tra được trùng lịch),
 *    các ngày khác vẫn xếp bình thường; mọi ngày đều thiếu dữ liệu => MISSING_PERIOD_TIMES.
 * Tầng Model: đọc/ghi MySQL và quy tắc nghiệp vụ, KHÔNG chứa req, res. KHÔNG dùng AI.
 */
import prisma from '../config/database.js';
import { ActivityModel } from './activityModel.js';
import { FreeTimeModel } from './freeTimeModel.js';
import { ScheduleConflictModel } from './scheduleConflictModel.js';
import { addDays, vnDateTime, toVnParts, timeToMinutes, minutesToTime, freeSlotsInDay, overlaps } from '../utils/freeTime.js';
import { badRequest, conflict, notFound, unprocessable } from '../utils/errors.js';

const MIN_SESSION = 15;
const MAX_SESSION = 240;
const BREAK_MIN = 15; // nghỉ giữa hai phiên trong cùng ngày
const STEP_MIN = 15;
const NO_DEADLINE_DAYS = 14; // việc không có hạn chót: tìm trong 14 ngày tới
const MAX_SEARCH_DAYS = 30;
const MS_PER_MINUTE = 60 * 1000;

/** "2 ngày 3 giờ", "45 phút" */
function spanText(minutes) {
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = Math.round(minutes % 60);
  if (days) return `${days} ngày${hours ? ` ${hours} giờ` : ''}`;
  if (hours) return `${hours} giờ${mins ? ` ${mins} phút` : ''}`;
  return `${mins} phút`;
}

/** Công việc cá nhân còn mở, không phải chính một phiên đã xếp giờ. */
async function schedulableTask(userId, id, db = prisma) {
  const task = await db.task.findFirst({ where: { id, userId, groupId: null, deletedAt: null } });
  if (!task) throw notFound('Không tìm thấy công việc');
  if (task.status === 'DONE') throw badRequest('Công việc đã hoàn thành – không cần xếp lịch làm');
  if (task.startAt) throw badRequest('Đây là một phiên đã xếp giờ – hãy xếp lịch cho công việc gốc');
  return task;
}

/** Hạn chót dùng để xếp: của công việc; nếu công việc chưa có thì dùng hạn người dùng nhập (lưu lại khi xác nhận). */
function pickDeadline(task, deadlineInput) {
  if (task.dueAt) return { deadline: task.dueAt, deadlineSource: 'task' };
  if (deadlineInput) return { deadline: deadlineInput, deadlineSource: 'input' };
  return { deadline: null, deadlineSource: 'none' };
}

function existingSessions(taskId) {
  return prisma.task.findMany({
    where: { parentId: taskId, deletedAt: null, startAt: { not: null } },
    select: { id: true, title: true, status: true, startAt: true, dueAt: true },
    orderBy: { startAt: 'asc' },
  });
}

/** Việc khác còn mở có hạn chót SỚM HƠN mà chưa có phiên làm nào sắp tới => nên cân nhắc làm trước. */
async function earlierDeadlines(userId, task, until, now) {
  const tasks = await prisma.task.findMany({
    where: {
      id: { not: task.id },
      userId,
      groupId: null,
      parentId: null,
      deletedAt: null,
      status: { not: 'DONE' },
      startAt: null,
      dueAt: { gt: now, lt: until },
    },
    select: { id: true, title: true, dueAt: true, subtasks: { where: { deletedAt: null, startAt: { gt: now } }, select: { id: true }, take: 1 } },
    orderBy: { dueAt: 'asc' },
    take: 5,
  });
  const result = [];
  for (const item of tasks) result.push({ id: item.id, title: item.title, dueAt: item.dueAt, hasSessions: item.subtasks.length > 0 });
  return result;
}

function describeRules({ deadline, windowStart, windowEnd, perDay }) {
  const rules = [];
  if (deadline) rules.push('Mọi phiên đều kết thúc trước hạn chót của công việc; ngày hạn chót chỉ xếp tới giờ hạn.');
  else rules.push(`Công việc chưa có hạn chót – chỉ tìm trong ${NO_DEADLINE_DAYS} ngày tới.`);
  rules.push('Xếp sớm nhất có thể: càng gần hạn càng ít chỗ để bù nếu có việc phát sinh.');
  rules.push(`Chỉ xếp trong khung ${windowStart}–${windowEnd} mỗi ngày, tối đa ${perDay} phiên/ngày, nghỉ ${BREAK_MIN} phút giữa hai phiên.`);
  rules.push('Tránh buổi học (cộng 15 phút nghỉ/di chuyển mỗi đầu) và các phiên đã xếp giờ.');
  rules.push('Hạn chót của việc khác không chiếm thời gian nên không bị coi là giờ bận; việc có hạn sớm hơn chưa có phiên làm được liệt kê bên dưới để bạn cân nhắc làm trước.');
  return rules;
}

/** Lý do chọn một phiên: khung nào, đã tránh những gì, còn bao lâu tới hạn chót. */
function sessionReason(date, today, avoided, deadline, endAt) {
  const parts = [`Khung trống sớm nhất ${date === today ? 'hôm nay' : `ngày ${date}`}`];
  if (avoided.length) parts.push(`đã tránh ${avoided.join(', ')}`);
  if (deadline) parts.push(`kết thúc trước hạn chót ${spanText((deadline - endAt) / MS_PER_MINUTE)}`);
  return parts.join('; ');
}

/**
 * Đề xuất các phiên làm (CHƯA lưu gì). Người dùng xem, bỏ bớt rồi xác nhận bằng createSessions.
 * @param {object} input { totalMinutes, sessionMinutes, windowStart, windowEnd, perDay, deadline? }
 * @param {object} [options] { now, classPeriods } – chỉ dùng khi kiểm thử
 */
async function suggest(userId, taskId, input, { now = new Date(), classPeriods } = {}) {
  const { totalMinutes, sessionMinutes, windowStart, windowEnd, perDay } = input;
  const task = await schedulableTask(userId, taskId);
  const { deadline, deadlineSource } = pickDeadline(task, input.deadline);

  const today = toVnParts(now).date;
  let lastDay = deadline ? toVnParts(deadline).date : addDays(today, NO_DEADLINE_DAYS - 1);
  const result = {
    status: 'OK',
    task: { id: task.id, title: task.title, dueAt: task.dueAt },
    deadline,
    deadlineSource,
    input: { totalMinutes, sessionMinutes, windowStart, windowEnd, perDay },
    sessions: [],
    plannedMinutes: 0,
    missingMinutes: totalMinutes,
    excluded: [],
    earlierDeadlines: [],
    existingSessions: await existingSessions(task.id),
    blockedDates: [],
    rules: describeRules({ deadline, windowStart, windowEnd, perDay }),
    notes: [],
  };

  const earliestStart = new Date(now.getTime() + (FreeTimeModel.LEAD_MIN + MIN_SESSION) * MS_PER_MINUTE);
  if (deadline && deadline <= earliestStart) {
    result.status = 'DEADLINE_PASSED';
    result.notes.push('Hạn chót đã qua hoặc quá gần – không còn thời gian để xếp phiên làm trước hạn. Hãy đổi hạn chót của công việc nếu cần.');
    return result;
  }
  if (lastDay > addDays(today, MAX_SEARCH_DAYS - 1)) {
    lastDay = addDays(today, MAX_SEARCH_DAYS - 1);
    result.notes.push(`Hạn chót còn xa – chỉ tìm trong ${MAX_SEARCH_DAYS} ngày tới.`);
  }

  const calendar = await FreeTimeModel.loadCalendar(userId, today, lastDay, { classPeriods, excludeTaskIds: [task.id] });
  const blocked = new Set(calendar.missingDates);
  result.blockedDates = calendar.missingDates;
  if (blocked.size) {
    let searchDays = 0;
    for (let date = today; date <= lastDay; date = addDays(date, 1)) searchDays++;
    // Mọi ngày tìm được đều có buổi học chưa xác định giờ => không đề xuất gì, chỉ giải thích
    if (blocked.size >= searchDays) {
      result.status = 'MISSING_PERIOD_TIMES';
      result.notes.push(FreeTimeModel.missingTimesNote(calendar.missingPeriods, 'chưa thể tìm giờ trống'));
      return result;
    }
    result.notes.push(FreeTimeModel.blockedDatesNote(calendar.missingDates, calendar.missingPeriods));
  }
  if (!calendar.meetingCount) result.notes.push('Không có buổi học nào trong khoảng này trên UniSchedule – chỉ tránh các phiên đã xếp giờ.');
  result.earlierDeadlines = await earlierDeadlines(userId, task, deadline || vnDateTime(addDays(lastDay, 1), 0), now);

  const nowParts = toVnParts(now);
  const deadlineParts = deadline ? toVnParts(deadline) : null;
  const windowStartMin = timeToMinutes(windowStart);
  const windowEndMin = timeToMinutes(windowEnd);
  let remaining = totalMinutes;

  for (let date = today; date <= lastDay && remaining > 0; date = addDays(date, 1)) {
    if (blocked.has(date)) continue; // không biết giờ học ngày này => không đề xuất phiên có nguy cơ trùng
    const earliest = date === nowParts.date ? nowParts.minutes + FreeTimeModel.LEAD_MIN : 0;
    let endLimit = windowEndMin;
    if (deadlineParts && date === deadlineParts.date) endLimit = Math.min(endLimit, deadlineParts.minutes);

    // Giờ bận trong khung (bỏ mốc hạn chót của việc khác – không chiếm thời gian)
    const busy = [];
    for (const item of calendar.busyByDate.get(date) || []) {
      if (item.kind === 'deadline') continue;
      busy.push(item);
      if (overlaps(item.start, item.end, windowStartMin, endLimit)) {
        result.excluded.push({ date, start: minutesToTime(Math.max(item.start, 0)), end: minutesToTime(Math.min(item.end, 24 * 60 - 1)), label: item.label });
      }
    }

    let searchFrom = Math.max(windowStartMin, earliest);
    for (let count = 0; count < perDay && remaining > 0; count++) {
      const length = Math.max(MIN_SESSION, Math.min(sessionMinutes, remaining));
      const [slot] = freeSlotsInDay({ busy, windowStart: searchFrom, windowEnd: endLimit, duration: length, earliest, step: STEP_MIN, max: 1 });
      if (!slot) break;
      // Những khoảng bận nằm giữa giờ bắt đầu tìm và giờ chọn được = lý do không xếp sớm hơn
      const avoided = [];
      for (const item of busy) {
        if (item.kind !== 'break' && item.start < slot.start && item.end > searchFrom) avoided.push(item.label);
      }
      const startAt = vnDateTime(date, slot.start);
      const endAt = vnDateTime(date, slot.end);
      result.sessions.push({
        date,
        start: minutesToTime(slot.start),
        end: minutesToTime(slot.end),
        startAt: startAt.toISOString(),
        endAt: endAt.toISOString(),
        minutes: length,
        reason: sessionReason(date, today, avoided, deadline, endAt),
      });
      busy.push({ kind: 'break', start: slot.start, end: slot.end + BREAK_MIN, label: 'nghỉ giữa hai phiên' });
      searchFrom = slot.end + BREAK_MIN;
      remaining -= length;
    }
  }

  result.plannedMinutes = totalMinutes - Math.max(0, remaining);
  result.missingMinutes = Math.max(0, remaining);
  if (result.missingMinutes > 0) {
    result.status = 'NOT_ENOUGH_TIME';
    const where = deadline ? 'trước hạn chót' : `trong ${NO_DEADLINE_DAYS} ngày tới`;
    result.notes.push(`Không đủ giờ trống ${where}: còn thiếu ${spanText(result.missingMinutes)}. Thử mở rộng khung giờ, tăng số phiên mỗi ngày hoặc giảm thời lượng.`);
  }
  return result;
}

/** Kiểm tra dữ liệu các phiên gửi lên (chưa đọc database). Trả về danh sách đã sắp theo giờ bắt đầu. */
function checkSessionTimes(sessions, deadline, now) {
  const sorted = [];
  for (const session of sessions) sorted.push({ start: session.startAt, end: session.endAt });
  sorted.sort((a, b) => a.start - b.start);

  for (const [index, session] of sorted.entries()) {
    const label = `Phiên ${index + 1}`;
    const minutes = (session.end - session.start) / MS_PER_MINUTE;
    if (minutes < MIN_SESSION || minutes > MAX_SESSION) throw unprocessable(`${label}: mỗi phiên dài từ ${MIN_SESSION} đến ${MAX_SESSION} phút`);
    if (session.start <= now) throw unprocessable(`${label}: giờ bắt đầu đã qua`);
    const startDate = toVnParts(session.start).date;
    const endParts = toVnParts(session.end);
    // Kết thúc đúng 00:00 hôm sau (= 24:00) vẫn tính cùng ngày
    const sameDay = startDate === endParts.date || (endParts.minutes === 0 && endParts.date === addDays(startDate, 1));
    if (!sameDay) throw unprocessable(`${label}: phiên phải nằm trong một ngày`);
    if (deadline && session.end > deadline) throw unprocessable(`${label}: kết thúc sau hạn chót của công việc`);
    if (index > 0 && session.start < sorted[index - 1].end) throw unprocessable(`${label}: chồng giờ với phiên trước`);
  }
  return sorted;
}

/**
 * Lưu các phiên người dùng đã xác nhận. Kiểm tra lại TOÀN BỘ trên dữ liệu mới nhất (có khóa theo người dùng):
 * một phiên không còn trống => không lưu phiên nào (hoặc tất cả, hoặc không gì cả).
 * @param {object} body { sessions: [{ startAt, endAt }], deadline? }
 */
async function createSessions(userId, taskId, { sessions, deadline: deadlineInput }, { now = new Date(), classPeriods } = {}) {
  const created = [];
  let task;
  await prisma.$transaction(async (tx) => {
    // Hai yêu cầu lưu lịch cùng lúc của một người phải chờ nhau => yêu cầu sau thấy phiên yêu cầu trước vừa tạo
    await ScheduleConflictModel.lockUserSchedule(tx, userId);
    task = await schedulableTask(userId, taskId, tx);
    const { deadline, deadlineSource } = pickDeadline(task, deadlineInput);
    const sorted = checkSessionTimes(sessions, deadline, now);

    for (const [index, session] of sorted.entries()) {
      const slot = await FreeTimeModel.checkSlot(userId, session.start, session.end, { db: tx, classPeriods, ignoreDeadlines: true });
      if (!slot.free) {
        const { date, minutes } = toVnParts(session.start);
        throw conflict(`Phiên ${index + 1} (${date} ${minutesToTime(minutes)}) không còn trống: ${slot.reason}. Chưa lưu phiên nào – hãy xem lại đề xuất.`);
      }
    }

    const existingCount = await tx.task.count({ where: { parentId: task.id, deletedAt: null, startAt: { not: null } } });
    for (const [index, session] of sorted.entries()) {
      const row = await tx.task.create({
        data: {
          userId,
          parentId: task.id,
          title: `${task.title.slice(0, 220)} – phiên ${existingCount + index + 1}`,
          description: `Phiên làm cho công việc "${task.title}".`,
          priority: task.priority,
          subjectId: task.subjectId,
          startAt: session.start,
          dueAt: session.end,
          sortOrder: existingCount + index,
        },
        select: { id: true, title: true, startAt: true, dueAt: true, status: true },
      });
      created.push(row);
    }
    // Công việc chưa có hạn chót: lưu hạn người dùng đã nhập khi xếp lịch
    if (deadlineSource === 'input') await tx.task.update({ where: { id: task.id }, data: { dueAt: deadline } });
  });

  await ActivityModel.log(userId, 'task.schedule', `Xếp ${created.length} phiên làm cho "${task.title}"`, { entityType: 'TASK', entityId: task.id });
  return { created };
}

export const WorkSessionModel = { suggest, createSessions };
