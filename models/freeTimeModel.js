/**
 * Thời gian trống để xếp phiên ôn tập.
 * Tầng Model: đọc MySQL và áp dụng quy tắc, KHÔNG chứa req, res.
 *
 * Nguyên tắc: KHÔNG đoán giờ học từ số tiết. Buổi học chỉ được tính là "bận" khi giờ của tiết
 * đã được cấu hình (bảng ClassPeriod). Ngày nào có buổi học dùng tiết chưa có giờ => KHÔNG đề xuất
 * và KHÔNG cho lưu phiên vào ngày đó (không kiểm tra được trùng lịch). Các ngày khác vẫn tìm bình thường;
 * chỉ khi MỌI ngày trong khoảng đều thiếu dữ liệu mới báo MISSING_PERIOD_TIMES.
 */
import prisma from "../config/database.js";
import { toDbDate, fromDbDate } from "../utils/dates.js";
import {
  addDays,
  vnDateTime,
  toVnParts,
  timeToMinutes,
  minutesToTime,
  freeSlotsInDay,
  overlaps,
} from "../utils/freeTime.js";

const CLASS_BUFFER_MIN = 15; // nghỉ/di chuyển trước và sau buổi học
const LEAD_MIN = 15; // phiên ôn hôm nay bắt đầu sớm nhất sau giờ hiện tại 15 phút
const STEP_MIN = 15;
const MAX_SLOTS = 20;

/** Giờ của từng tiết: { 1: { start: 420, end: 465 }, ... } – chỉ những tiết đã có đủ giờ */
function buildPeriodTimes(classPeriods) {
  const times = {};
  for (const period of classPeriods) {
    const start = timeToMinutes(period.startTime);
    const end = timeToMinutes(period.endTime);
    if (start !== null && end !== null)
      times[period.periodNumber] = { start, end };
  }
  return times;
}

/** Thêm một khoảng bận vào ngày tương ứng */
function addBusy(busyByDate, date, item) {
  if (!busyByDate.has(date)) busyByDate.set(date, []);
  busyByDate.get(date).push(item);
}

/**
 * Đánh dấu bận cho từng buổi học (cộng thêm thời gian nghỉ/di chuyển hai đầu).
 * Buổi học dùng tiết chưa có giờ thì KHÔNG đoán giờ: bỏ qua, ghi lại số tiết còn thiếu và NGÀY đó
 * (ngày không kiểm tra được trùng lịch).
 * @returns {{ missingPeriods: Set<number>, missingDates: Set<string> }}
 */
function addMeetingsBusy(busyByDate, meetings, periodTimes) {
  const missingPeriods = new Set();
  const missingDates = new Set();
  for (const meeting of meetings) {
    const start = periodTimes[meeting.startPeriod]?.start;
    const end = periodTimes[meeting.endPeriod]?.end;
    if (start === undefined) missingPeriods.add(meeting.startPeriod);
    if (end === undefined) missingPeriods.add(meeting.endPeriod);
    if (start === undefined || end === undefined) {
      missingDates.add(fromDbDate(meeting.date));
      continue;
    }

    addBusy(busyByDate, fromDbDate(meeting.date), {
      kind: "class",
      start: start - CLASS_BUFFER_MIN,
      end: end + CLASS_BUFFER_MIN,
      label: `buổi học ${meeting.subject.name} (${minutesToTime(start)}–${minutesToTime(end)})`,
    });
  }
  return { missingPeriods, missingDates };
}

/**
 * Phiên đã xếp giờ: bận từ startAt đến dueAt.
 * Phiên có thể kéo qua nửa đêm => chia thành từng ngày, chỉ giữ các ngày nằm trong [fromDate, toDate].
 */
function addScheduledTaskBusy(busyByDate, task, fromDate, toDate) {
  let day = toVnParts(task.startAt).date;
  const lastDay = toVnParts(task.dueAt).date;
  while (day <= lastDay && day <= toDate) {
    const dayStart = vnDateTime(day, 0);
    // Đổi sang số phút tính từ 00:00 của ngày đó, giới hạn trong [0, 24h]
    const from = Math.max(0, Math.round((task.startAt - dayStart) / 60000));
    const to = Math.min(24 * 60, Math.round((task.dueAt - dayStart) / 60000));
    if (day >= fromDate && to > from) {
      addBusy(busyByDate, day, { kind: "session", start: from, end: to, label: `"${task.title}" (đã xếp giờ)` });
    }
    day = addDays(day, 1);
  }
}

/**
 * Đọc mọi thứ chiếm thời gian của người dùng trong khoảng ngày [fromDate, toDate] (giờ Việt Nam).
 * @param {object} [db]  prisma hoặc transaction đang chạy
 * @param {Array} [classPeriods]  bảng tiết học (bỏ trống => đọc từ database)
 * @param {number[]} [excludeTaskIds]  công việc không tính là bận (vd. chính công việc đang được xếp lịch)
 */
async function loadCalendar(
  userId,
  fromDate,
  toDate,
  { db = prisma, classPeriods, excludeTaskIds = [] } = {},
) {
  const periods = classPeriods ?? (await db.classPeriod.findMany());
  const periodTimes = buildPeriodTimes(periods);
  const rangeStart = vnDateTime(fromDate, 0);
  const rangeEnd = vnDateTime(addDays(toDate, 1), 0);

  const [meetings, tasks] = await Promise.all([
    db.classMeeting.findMany({
      where: {
        userId,
        status: "SCHEDULED",
        date: { gte: toDbDate(fromDate), lte: toDbDate(toDate) },
        subject: { deletedAt: null },
      },
      select: {
        id: true,
        date: true,
        startPeriod: true,
        endPeriod: true,
        subject: { select: { name: true } },
      },
    }),
    // Công việc còn mở của chính người dùng (kể cả việc nhóm được giao) có hạn chót hoặc phiên chạm vào khoảng ngày
    db.task.findMany({
      where: {
        deletedAt: null,
        status: { not: "DONE" },
        dueAt: { gte: rangeStart },
        id: { notIn: excludeTaskIds.length ? excludeTaskIds : [0] },
        AND: [
          { OR: [{ userId, groupId: null }, { assigneeId: userId }] },
          { OR: [{ dueAt: { lt: rangeEnd } }, { startAt: { lt: rangeEnd } }] },
        ],
      },
      select: { id: true, title: true, startAt: true, dueAt: true },
    }),
  ]);

  const busyByDate = new Map();
  const { missingPeriods, missingDates } = addMeetingsBusy(busyByDate, meetings, periodTimes);

  let scheduledCount = 0;
  let deadlineCount = 0;
  for (const task of tasks) {
    if (task.startAt && task.startAt < task.dueAt) {
      scheduledCount++;
      addScheduledTaskBusy(busyByDate, task, fromDate, toDate);
    } else if (task.dueAt < rangeEnd) {
      // Chỉ có hạn chót: không chiếm cả khoảng thời gian, nhưng không xếp phiên ôn trùng đúng thời điểm hạn chót
      deadlineCount++;
      const { date, minutes } = toVnParts(task.dueAt);
      addBusy(busyByDate, date, {
        kind: "deadline",
        start: minutes,
        end: minutes + 1,
        label: `hạn chót "${task.title}"`,
      });
    }
  }

  return {
    busyByDate,
    meetingCount: meetings.length,
    missingPeriods: [...missingPeriods].sort((a, b) => a - b),
    missingDates: [...missingDates].sort(), // ngày có buổi học chưa xác định giờ => không xếp phiên vào ngày này
    scheduledCount,
    deadlineCount,
    periodInfo: {
      total: periods.length,
      configured: Object.keys(periodTimes).length,
    },
  };
}

/**
 * Đề xuất khung giờ trống trong `days` ngày tới (tính từ hôm nay).
 * @param {object} params  { days, windowStart: 'HH:MM', windowEnd: 'HH:MM', duration (phút), perDay }
 * @param {object} [options] { classPeriods, now } – chỉ dùng khi kiểm thử
 */
async function getFreeSlots(
  userId,
  { days, windowStart, windowEnd, duration, perDay },
  { classPeriods, now = new Date() } = {},
) {
  const today = toVnParts(now).date;
  const lastDay = addDays(today, days - 1);
  const calendar = await loadCalendar(userId, today, lastDay, { classPeriods });

  const result = {
    status: "OK",
    slots: [],
    window: { start: windowStart, end: windowEnd },
    duration,
    from: today,
    to: lastDay,
    meetingCount: calendar.meetingCount,
    scheduledCount: calendar.scheduledCount,
    deadlineCount: calendar.deadlineCount,
    periodInfo: calendar.periodInfo,
    missingPeriods: calendar.missingPeriods,
    blockedDates: calendar.missingDates,
    notes: [],
  };

  const blocked = new Set(calendar.missingDates);
  if (blocked.size) {
    // Mọi ngày trong khoảng đều có buổi học chưa xác định giờ => không còn ngày nào kiểm tra được
    if (blocked.size >= days) {
      result.status = "MISSING_PERIOD_TIMES";
      result.notes.push(missingTimesNote(calendar.missingPeriods, "chưa thể tìm giờ trống"));
      return result;
    }
    result.notes.push(blockedDatesNote(calendar.missingDates, calendar.missingPeriods));
  }
  if (!calendar.meetingCount) {
    result.notes.push(
      "Không có buổi học nào trong khoảng này trên UniSchedule – khoảng trống chỉ tránh các công việc đã xếp giờ và hạn chót.",
    );
  }

  const nowParts = toVnParts(now);
  const startLimit = timeToMinutes(windowStart);
  const endLimit = timeToMinutes(windowEnd);
  for (let i = 0; i < days && result.slots.length < MAX_SLOTS; i++) {
    const date = addDays(today, i);
    if (blocked.has(date)) continue; // không biết giờ học ngày này => không đề xuất phiên có nguy cơ trùng
    // Hôm nay: chỉ đề xuất từ (giờ hiện tại + LEAD_MIN) trở đi
    let earliest = 0;
    if (date === nowParts.date) earliest = nowParts.minutes + LEAD_MIN;
    const daySlots = freeSlotsInDay({
      busy: calendar.busyByDate.get(date) || [],
      windowStart: startLimit,
      windowEnd: endLimit,
      duration,
      earliest,
      step: STEP_MIN,
      max: perDay,
    });
    for (const slot of daySlots) {
      if (result.slots.length >= MAX_SLOTS) break;
      result.slots.push({
        date,
        start: minutesToTime(slot.start),
        end: minutesToTime(slot.end),
        startAt: vnDateTime(date, slot.start).toISOString(),
        endAt: vnDateTime(date, slot.end).toISOString(),
      });
    }
  }
  if (!result.slots.length) {
    result.status = "NO_FREE_SLOT";
    result.notes.push(
      "Không còn khung trống phù hợp – thử khung giờ khác, thời lượng ngắn hơn hoặc nhiều ngày hơn.",
    );
  }
  return result;
}

/** Thông báo khi thiếu giờ tiết học (dùng chung cho tìm giờ trống và xếp phiên làm). */
function missingTimesNote(missingPeriods, consequence) {
  return (
    `Có buổi học dùng tiết ${missingPeriods.join(", ")} nhưng tiết này chưa có giờ bắt đầu/kết thúc. ` +
    `UniVerse không đoán giờ học từ số tiết nên ${consequence}. Quản trị viên nhập giờ tại Quản trị → Cấu hình tiết học; ` +
    "trong lúc chờ, bạn vẫn có thể tạo task chưa xếp giờ (hoặc chỉ đặt hạn ôn)."
  );
}

/** Ghi chú các ngày bị bỏ qua vì có buổi học chưa xác định giờ. */
function blockedDatesNote(dates, missingPeriods) {
  const shown = dates.slice(0, 7).join(", ") + (dates.length > 7 ? ` và ${dates.length - 7} ngày khác` : "");
  return (
    `Bỏ qua ${dates.length} ngày có buổi học dùng tiết ${missingPeriods.join(", ")} chưa có giờ (${shown}): ` +
    "UniVerse không đoán giờ học nên không xếp phiên vào những ngày này. Các ngày khác vẫn được kiểm tra trùng lịch đầy đủ."
  );
}

/**
 * Kiểm tra một khung giờ còn trống không (dùng ngay trước khi lưu phiên ôn).
 * @returns {Promise<{ free: boolean, reason?: string }>}
 */
async function checkSlot(
  userId,
  startAt,
  endAt,
  { db = prisma, classPeriods, ignoreDeadlines = false } = {},
) {
  const start = toVnParts(startAt);
  const end = toVnParts(endAt);
  // Kết thúc đúng 00:00 hôm sau được coi là 24:00 của cùng ngày
  let endMinutes = end.minutes;
  if (end.minutes === 0 && end.date === addDays(start.date, 1)) endMinutes = 24 * 60;
  if (end.date !== start.date && endMinutes !== 24 * 60) {
    return { free: false, reason: "Phiên ôn phải nằm trong một ngày" };
  }

  const calendar = await loadCalendar(userId, start.date, start.date, {
    db,
    classPeriods,
  });
  if (calendar.missingPeriods.length) {
    return {
      free: false,
      reason: `Ngày ${start.date} có buổi học dùng tiết chưa cấu hình giờ – không kiểm tra được trùng lịch, hãy chọn ngày khác`,
    };
  }
  const busyItems = calendar.busyByDate.get(start.date) || [];
  for (const item of busyItems) {
    // Phiên làm việc: hạn chót của việc khác không chiếm thời gian => không coi là bận
    if (ignoreDeadlines && item.kind === "deadline") continue;
    if (overlaps(start.minutes, endMinutes, item.start, item.end)) {
      return { free: false, reason: `Trùng ${item.label}` };
    }
  }
  return { free: true };
}

export const FreeTimeModel = { getFreeSlots, checkSlot, loadCalendar, missingTimesNote, blockedDatesNote, LEAD_MIN };
