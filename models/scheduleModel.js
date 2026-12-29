/**
 * UniSchedule: học kỳ, môn học, khoảng lịch, buổi học, nhập thời khóa biểu.
 * Tầng Model: đọc/ghi MySQL và quy tắc nghiệp vụ, KHÔNG chứa req, res.
 */
import prisma from "../config/database.js";
import { notFound, badRequest, unprocessable } from "../utils/errors.js";
import { toDbDate, fromDbDate } from "../utils/dates.js";
import {
  expandDates,
  expandSubject,
  detectConflicts,
} from "../utils/scheduleLogic.js";
import { addDays, minutesToTime, toVnParts, vnDateTime } from "../utils/freeTime.js";
import { ActivityModel } from "./activityModel.js";
import { ScheduleConflictModel } from "./scheduleConflictModel.js";

const PALETTE = [
  "#2563EB",
  "#0891B2",
  "#10B981",
  "#F59E0B",
  "#EF4444",
  "#EC4899",
  "#14B8A6",
  "#F97316",
  "#84CC16",
  "#0EA5E9",
  "#64748B",
  "#CA8A04",
];

const SUBJECT_INCLUDE = {
  periods: {
    orderBy: [{ orderIndex: "asc" }, { startDate: "asc" }],
    include: {
      sessions: { orderBy: [{ dayOfWeek: "asc" }, { startPeriod: "asc" }] },
    },
  },
  semester: { select: { id: true, name: true } },
  _count: { select: { meetings: true, tasks: true, files: true, notes: true } },
};

// ---------------------------------------------------------------- Serialize
function serializeSubject(s) {
  return {
    ...s,
    periods: (s.periods || []).map((p) => ({
      ...p,
      startDate: fromDbDate(p.startDate),
      endDate: fromDbDate(p.endDate),
    })),
  };
}

function serializeSemester(s) {
  return {
    ...s,
    startDate: fromDbDate(s.startDate),
    endDate: fromDbDate(s.endDate),
  };
}

// ---------------------------------------------------------------- Semesters
async function listSemesters(userId) {
  const rows = await prisma.semester.findMany({
    where: { userId, deletedAt: null },
    orderBy: [{ isCurrent: "desc" }, { createdAt: "desc" }],
    include: {
      _count: { select: { subjects: { where: { deletedAt: null } } } },
    },
  });
  return rows.map(serializeSemester);
}

async function ownSemester(userId, id, tx = prisma) {
  const s = await tx.semester.findFirst({
    where: { id, userId, deletedAt: null },
  });
  if (!s) throw notFound("Không tìm thấy học kỳ");
  return s;
}

function semesterData(d) {
  const out = { ...d };
  if ("startDate" in d) out.startDate = toDbDate(d.startDate);
  if ("endDate" in d) out.endDate = toDbDate(d.endDate);
  return out;
}

async function createSemester(userId, data, tx = prisma) {
  if (data.isCurrent)
    await tx.semester.updateMany({
      where: { userId },
      data: { isCurrent: false },
    });
  const s = await tx.semester.create({
    data: { ...semesterData(data), userId },
  });
  return serializeSemester(s);
}

async function updateSemester(userId, id, data) {
  await ownSemester(userId, id);
  return prisma.$transaction(async (tx) => {
    if (data.isCurrent)
      await tx.semester.updateMany({
        where: { userId, NOT: { id } },
        data: { isCurrent: false },
      });
    return serializeSemester(
      await tx.semester.update({ where: { id }, data: semesterData(data) }),
    );
  });
}

async function deleteSemester(userId, id) {
  await ownSemester(userId, id);
  const now = new Date();
  await prisma.$transaction([
    prisma.semester.update({
      where: { id },
      data: { deletedAt: now, isCurrent: false },
    }),
    prisma.subject.updateMany({
      where: { semesterId: id, userId, deletedAt: null },
      data: { deletedAt: now },
    }),
  ]);
  await ActivityModel.log(
    userId,
    "schedule.semester_delete",
    "Xóa học kỳ (có thể khôi phục trong Thùng rác)",
    { entityType: "SEMESTER", entityId: id },
  );
}

// ---------------------------------------------------------------- Subjects
async function listSubjects(userId, { semesterId } = {}) {
  const where = { userId, deletedAt: null };
  if (semesterId) where.semesterId = semesterId;
  const rows = await prisma.subject.findMany({
    where,
    orderBy: [{ createdAt: "asc" }],
    include: SUBJECT_INCLUDE,
  });
  return rows.map(serializeSubject);
}

/** Danh sách rút gọn để chọn môn ở các module khác (Drive/Note/Task...). */
async function subjectOptions(userId) {
  return prisma.subject.findMany({
    where: { userId, deletedAt: null },
    select: { id: true, name: true, code: true, color: true, semesterId: true },
    orderBy: { name: "asc" },
  });
}

async function ownSubject(userId, id, tx = prisma) {
  const s = await tx.subject.findFirst({
    where: { id, userId, deletedAt: null },
  });
  if (!s) throw notFound("Không tìm thấy môn học");
  return s;
}

async function getSubject(userId, id) {
  await ownSubject(userId, id);
  return serializeSubject(
    await prisma.subject.findUnique({
      where: { id },
      include: SUBJECT_INCLUDE,
    }),
  );
}

/** Tạo periods + sessions + meetings (buổi học cụ thể) cho 1 môn trong transaction. */
async function writeSchedule(tx, userId, subjectId, periods) {
  let meetingCount = 0;
  for (const [periodIndex, p] of periods.entries()) {
    const period = await tx.schedulePeriod.create({
      data: {
        subjectId,
        startDate: toDbDate(p.startDate),
        endDate: toDbDate(p.endDate),
        rawText: p.rawText ?? null,
        orderIndex: periodIndex,
      },
    });
    // Dùng chung cho mọi buổi trong cùng khoảng ngày để bỏ buổi bị lặp
    const seenMeetings = new Set();
    for (const s of p.sessions) {
      const session = await createSession(tx, period.id, s);
      const dates = sessionDates(p, s, seenMeetings);
      if (dates.length === 0) continue;

      const meetingRows = [];
      for (const date of dates) {
        meetingRows.push({
          userId,
          subjectId,
          sessionId: session.id,
          date: toDbDate(date),
          startPeriod: s.startPeriod,
          endPeriod: s.endPeriod,
          room: s.room ?? null,
        });
      }
      await tx.classMeeting.createMany({ data: meetingRows, skipDuplicates: true });
      meetingCount += dates.length;
    }
  }
  return meetingCount;
}

function createSession(tx, periodId, s) {
  return tx.classSession.create({
    data: {
      periodId,
      dayOfWeek: s.dayOfWeek,
      startPeriod: s.startPeriod,
      endPeriod: s.endPeriod,
      periods: s.periods || rangeText(s.startPeriod, s.endPeriod),
      room: s.room ?? null,
      location: s.location ?? null,
      lecturer: s.lecturer ?? null,
    },
  });
}

/**
 * Các ngày có buổi học của một buổi trong tuần, trong khoảng ngày của period.
 * Bỏ buổi trùng hoàn toàn (cùng ngày + tiết + phòng) đã gặp trước đó trong cùng khoảng ngày.
 */
function sessionDates(period, s, seenMeetings) {
  let allDates;
  try {
    allDates = expandDates(period.startDate, period.endDate, s.dayOfWeek);
  } catch (e) {
    throw unprocessable(e.message);
  }
  const dates = [];
  for (const date of allDates) {
    const key = `${date}|${s.startPeriod}|${s.endPeriod}|${s.room || ""}`;
    if (seenMeetings.has(key)) continue;
    seenMeetings.add(key);
    dates.push(date);
  }
  return dates;
}

/** "Tiết 1 đến 3" => "1,2,3" */
function rangeText(a, b) {
  const numbers = [];
  for (let i = a; i <= b; i++) numbers.push(i);
  return numbers.join(",");
}

/**
 * Bước kiểm tra trùng lịch trước khi thêm/sửa môn – CHỈ ĐỌC, không ghi gì vào database.
 * subjectId (khi sửa môn): bỏ chính môn đó ra khỏi phép so sánh.
 */
async function checkSubjectConflicts(userId, { subjectId, name, periods }) {
  const excludeSubjectIds = [];
  if (subjectId) {
    await ownSubject(userId, subjectId);
    excludeSubjectIds.push(subjectId);
  }
  const conflicts = await ScheduleConflictModel.findConflicts(prisma, userId, [{ name: name || "Môn mới", periods }], { excludeSubjectIds });
  return { hasConflict: conflicts.length > 0, conflicts };
}

function logReplacedSubjects(userId, removedSubjects, newName) {
  if (!removedSubjects.length) return null;
  const names = removedSubjects.map((s) => `"${s.name}"`).join(", ");
  return ActivityModel.log(userId, "schedule.subject_replace", `Xóa môn ${names} do trùng lịch với "${newName}"`, {
    entityType: "SUBJECT",
    metadata: { removedSubjectIds: removedSubjects.map((s) => s.id) },
  });
}

/**
 * Thêm môn học. Nếu lịch trùng với môn đã có thì CHỈ lưu khi replaceSubjectIds khớp đúng
 * danh sách môn trùng do server tự tính (xem ScheduleConflictModel).
 */
async function createSubject(userId, data) {
  const { periods, semesterId, replaceSubjectIds, ...fields } = data;
  if (semesterId) await ownSemester(userId, semesterId);
  const count = await prisma.subject.count({ where: { userId } });

  // Mọi bước nằm trong MỘT transaction: lỗi ở bất kỳ bước nào => rollback toàn bộ,
  // không thể xảy ra cảnh đã xóa môn cũ mà môn mới chưa được thêm.
  const { subject, removedSubjects } = await prisma.$transaction(
    async (tx) => {
      // 1. Khóa theo người dùng để hai lần lưu cùng lúc không cùng "lọt" qua bước kiểm tra
      await ScheduleConflictModel.lockUserSchedule(tx, userId);

      // 2. Tính lại xung đột NGAY TRONG transaction – không dùng kết quả xem trước cũ
      const conflicts = await ScheduleConflictModel.findConflicts(tx, userId, [{ name: fields.name, periods }]);

      // 3. Có trùng mà chưa xác nhận đúng => ném 409, chưa có gì được ghi
      ScheduleConflictModel.assertReplacementConfirmed(conflicts, replaceSubjectIds);

      // 4. Đã xác nhận => xóa các môn cũ được liệt kê, rồi mới tạo môn mới
      const removed = await ScheduleConflictModel.removeConflictingSubjects(tx, userId, conflicts);
      const created = await tx.subject.create({
        data: {
          ...fields,
          color: fields.color || PALETTE[count % PALETTE.length],
          semesterId: semesterId ?? null,
          userId,
        },
      });
      await writeSchedule(tx, userId, created.id, periods);
      return { subject: created, removedSubjects: removed };
    },
    { timeout: 30000 },
  );

  await logReplacedSubjects(userId, removedSubjects, subject.name);
  await ActivityModel.log(
    userId,
    "schedule.subject_create",
    `Thêm môn học "${subject.name}"`,
    { entityType: "SUBJECT", entityId: subject.id },
  );
  const saved = await getSubject(userId, subject.id);
  return { ...saved, replacedSubjects: removedSubjects };
}

async function updateSubject(userId, id, data) {
  await ownSubject(userId, id);
  const { periods, semesterId, replaceSubjectIds, ...fields } = data;
  if (semesterId) await ownSemester(userId, semesterId);

  const removedSubjects = await prisma.$transaction(
    async (tx) => {
      await ScheduleConflictModel.lockUserSchedule(tx, userId);

      // Chỉ khi đổi lịch (có gửi periods) mới cần kiểm tra trùng; so với mọi môn KHÁC môn đang sửa
      let conflicts = [];
      if (periods !== undefined) {
        const name = fields.name || (await ownSubject(userId, id, tx)).name;
        conflicts = await ScheduleConflictModel.findConflicts(tx, userId, [{ name, periods }], { excludeSubjectIds: [id] });
      }
      ScheduleConflictModel.assertReplacementConfirmed(conflicts, replaceSubjectIds);
      const removed = await ScheduleConflictModel.removeConflictingSubjects(tx, userId, conflicts);

      const subjectData = { ...fields };
      if (semesterId !== undefined) subjectData.semesterId = semesterId;
      await tx.subject.update({ where: { id }, data: subjectData });
      if (periods !== undefined) {
        // Có gửi periods => thay toàn bộ lịch học của môn
        await tx.schedulePeriod.deleteMany({ where: { subjectId: id } }); // cascade: sessions + meetings
        await writeSchedule(tx, userId, id, periods);
      }
      return removed;
    },
    { timeout: 30000 },
  );

  const saved = await getSubject(userId, id);
  await logReplacedSubjects(userId, removedSubjects, saved.name);
  return { ...saved, replacedSubjects: removedSubjects };
}

async function deleteSubject(userId, id) {
  const s = await ownSubject(userId, id);
  await prisma.subject.update({
    where: { id },
    data: { deletedAt: new Date() },
  });
  await ActivityModel.log(
    userId,
    "schedule.subject_delete",
    `Xóa môn học "${s.name}"`,
    { entityType: "SUBJECT", entityId: id },
  );
}

// ---------------------------------------------------------------- Meetings
async function listMeetings(userId, { from, to, semesterId, subjectId }) {
  const subjectWhere = { deletedAt: null };
  if (semesterId) subjectWhere.semesterId = semesterId;
  if (subjectId) subjectWhere.id = subjectId;
  const rows = await prisma.classMeeting.findMany({
    where: {
      userId,
      date: { gte: toDbDate(from), lte: toDbDate(to) },
      subject: subjectWhere,
    },
    orderBy: [{ date: "asc" }, { startPeriod: "asc" }],
    include: {
      subject: {
        select: {
          id: true,
          name: true,
          code: true,
          color: true,
          classCode: true,
          lecturer: true,
        },
      },
      session: { select: { periods: true, location: true, lecturer: true } },
      _count: { select: { tasks: { where: { deletedAt: null } } } },
    },
  });
  return rows.map((m) => ({ ...m, date: fromDbDate(m.date) }));
}

/**
 * Phiên task đã xếp giờ (có cả startAt và dueAt) trong khoảng ngày – vẽ lên UniSchedule cạnh buổi học.
 * Cùng phạm vi với UniTask: việc cá nhân + việc nhóm được giao cho mình; bỏ việc đã xóa (hoặc việc cha đã xóa).
 * Task chỉ có hạn chót (không có startAt) KHÔNG phải phiên => không hiện. Task DONE vẫn hiện (gạch ngang) như UniTask.
 * Lọc: học kỳ chỉ ẩn task gắn môn của học kỳ KHÁC (task không gắn môn luôn hiện);
 *      môn học => chỉ task gắn đúng môn đó (trực tiếp hoặc qua buổi học đã liên kết).
 * Ngày/giờ trả về theo giờ Việt Nam (Asia/Ho_Chi_Minh, UTC+7) – trình duyệt không tự đổi múi giờ.
 */
async function listTaskSessions(userId, { from, to, semesterId, subjectId }) {
  const rangeStart = vnDateTime(from, 0);
  const rangeEnd = vnDateTime(addDays(to, 1), 0);
  const subjectSelect = { select: { id: true, name: true, color: true, semesterId: true, deletedAt: true } };
  const rows = await prisma.task.findMany({
    where: {
      deletedAt: null,
      startAt: { not: null, lt: rangeEnd },
      dueAt: { gt: rangeStart },
      AND: [
        { OR: [{ userId, groupId: null }, { assigneeId: userId, groupId: { not: null }, group: { deletedAt: null } }] },
        { OR: [{ parentId: null }, { parent: { deletedAt: null } }] },
      ],
    },
    orderBy: { startAt: "asc" },
    take: 500,
    select: {
      id: true,
      title: true,
      status: true,
      priority: true,
      startAt: true,
      dueAt: true,
      parentId: true,
      groupId: true,
      reviewTopic: true,
      parent: { select: { reviewTopic: true } }, // phiên con của task ôn vẫn là phiên ôn
      subject: subjectSelect,
      classMeeting: { select: { subject: subjectSelect } },
    },
  });

  const sessions = [];
  for (const task of rows) {
    if (task.dueAt <= task.startAt) continue;
    let subject = task.subject || task.classMeeting?.subject || null;
    if (subject?.deletedAt) subject = null;
    if (subjectId && subject?.id !== subjectId) continue;
    if (semesterId && subject && subject.semesterId !== semesterId) continue;
    const start = toVnParts(task.startAt);
    const end = toVnParts(task.dueAt);
    // Kết thúc đúng 00:00 hôm sau = 24:00 cùng ngày (không phải phiên qua nửa đêm)
    const endsAtMidnight = end.minutes === 0 && end.date === addDays(start.date, 1);
    const endMinutes = endsAtMidnight ? 24 * 60 : end.minutes;
    const reviewTopic = task.reviewTopic || task.parent?.reviewTopic || null;
    let kind = "task";
    if (reviewTopic) kind = "review";
    else if (task.parentId) kind = "work";
    sessions.push({
      id: task.id,
      title: task.title,
      status: task.status,
      priority: task.priority,
      kind,
      reviewTopic,
      parentId: task.parentId,
      isGroup: task.groupId !== null,
      startAt: task.startAt,
      dueAt: task.dueAt,
      date: start.date,
      startTime: minutesToTime(start.minutes),
      endTime: minutesToTime(endMinutes),
      startMinutes: start.minutes,
      endMinutes,
      // Phiên cũ qua nửa đêm (tạo trước khi có kiểm tra) => giao diện báo rõ thay vì vẽ sai
      crossesMidnight: start.date !== end.date && !endsAtMidnight,
      subject: subject ? { id: subject.id, name: subject.name, color: subject.color } : null,
    });
  }
  return sessions;
}

/**
 * Task ôn CÁ NHÂN chưa xếp giờ – khu vực "Task ôn chưa xếp giờ" trên UniSchedule (cả chế độ Tuần và Tháng).
 * Gồm task ôn chưa có startAt (không có hạn chót hoặc chỉ có hạn chót), còn mở, chưa xóa, của chính người dùng.
 * Task ôn đã có phiên con hợp lệ (chưa xóa, có giờ, đã hoàn thành hoặc chưa kết thúc) => đã nằm trên lịch, không hiện trùng.
 * Mọi phiên con đều bị bỏ lịch / đã qua mà chưa làm => task quay lại danh sách chờ.
 * Không phụ thuộc thời khóa biểu: người dùng chưa nhập TKB vẫn thấy danh sách.
 * Lọc giống listTaskSessions: học kỳ chỉ ẩn task gắn môn của học kỳ KHÁC; môn học => chỉ task đúng môn.
 */
async function listUnscheduledReviews(userId, { semesterId, subjectId } = {}, { now = new Date() } = {}) {
  const rows = await prisma.task.findMany({
    where: {
      userId,
      groupId: null,
      parentId: null,
      deletedAt: null,
      status: { not: "DONE" },
      reviewTopic: { not: null },
      startAt: null,
      subtasks: { none: { deletedAt: null, startAt: { not: null }, OR: [{ status: "DONE" }, { dueAt: { gt: now } }] } },
    },
    orderBy: [{ dueAt: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }],
    take: 200,
    select: {
      id: true,
      title: true,
      status: true,
      priority: true,
      dueAt: true,
      reviewTopic: true,
      createdAt: true,
      subject: { select: { id: true, name: true, color: true, semesterId: true, deletedAt: true } },
      quizSet: { select: { id: true, title: true, deletedAt: true } },
      _count: { select: { subtasks: { where: { deletedAt: null, startAt: { not: null } } } } },
    },
  });

  const items = [];
  for (const task of rows) {
    const subject = task.subject && !task.subject.deletedAt ? task.subject : null;
    if (subjectId && subject?.id !== subjectId) continue;
    if (semesterId && subject && subject.semesterId !== semesterId) continue;
    items.push({
      id: task.id,
      title: task.title,
      status: task.status,
      priority: task.priority,
      reviewTopic: task.reviewTopic,
      dueAt: task.dueAt,
      overdue: Boolean(task.dueAt && task.dueAt <= now),
      // Đã từng có phiên nhưng tất cả đã qua mà chưa hoàn thành => cần xếp lại
      pastSessions: task._count.subtasks,
      subject: subject ? { id: subject.id, name: subject.name, color: subject.color } : null,
      quizSet: task.quizSet && !task.quizSet.deletedAt ? { id: task.quizSet.id, title: task.quizSet.title } : null,
    });
  }
  return { items, total: items.length };
}

async function getMeeting(userId, id) {
  const m = await prisma.classMeeting.findFirst({
    where: { id, userId, subject: { deletedAt: null } },
    include: {
      subject: {
        select: {
          id: true,
          name: true,
          code: true,
          color: true,
          classCode: true,
          lecturer: true,
          credits: true,
        },
      },
      session: {
        include: {
          period: { select: { startDate: true, endDate: true, rawText: true } },
        },
      },
      tasks: {
        where: { deletedAt: null },
        select: {
          id: true,
          title: true,
          status: true,
          dueAt: true,
          priority: true,
        },
      },
    },
  });
  if (!m) throw notFound("Không tìm thấy buổi học");

  const period = m.session.period;
  const serializedPeriod = {
    ...period,
    startDate: fromDbDate(period.startDate),
    endDate: fromDbDate(period.endDate),
  };
  return {
    ...m,
    date: fromDbDate(m.date),
    session: { ...m.session, period: serializedPeriod },
  };
}

async function updateMeeting(userId, id, data) {
  await getMeeting(userId, id);
  await prisma.classMeeting.update({ where: { id }, data });
  return getMeeting(userId, id);
}

/**
 * Xóa HẲN một buổi học cụ thể (một ngày). Khác với:
 *  - "Đánh dấu nghỉ": chỉ đổi status, buổi vẫn còn trên lịch.
 *  - Sửa lịch lặp của môn: xóa và sinh lại toàn bộ buổi học từ ClassSession.
 * Ở đây chỉ xóa đúng một dòng ClassMeeting; lịch lặp (ClassSession), môn học và các buổi khác giữ nguyên.
 * Dữ liệu liên quan (theo khóa ngoại sẵn có):
 *  - Công việc gắn với buổi được GIỮ LẠI, chỉ bỏ liên kết với buổi (Task.classMeetingId: SetNull).
 *  - Ghi chú của buổi là một cột của chính buổi đó nên mất cùng buổi.
 */
async function deleteMeeting(userId, id) {
  // 1. Kiểm tra quyền: buổi phải của người dùng này và môn học chưa nằm trong Thùng rác
  const meeting = await prisma.classMeeting.findFirst({
    where: { id, userId, subject: { deletedAt: null } },
    select: {
      id: true,
      date: true,
      startPeriod: true,
      endPeriod: true,
      subject: { select: { id: true, name: true } },
    },
  });
  if (!meeting) throw notFound("Không tìm thấy buổi học");

  // 2. Đếm công việc sẽ được giữ lại nhưng bỏ liên kết, để báo cho người dùng
  const keptTaskCount = await prisma.task.count({
    where: { classMeetingId: id, deletedAt: null },
  });

  // 3. Xóa đúng một bản ghi. Điều kiện userId: dù thế nào cũng không xóa được buổi của người khác.
  const deleted = await prisma.classMeeting.deleteMany({ where: { id, userId } });
  if (deleted.count === 0) {
    // Buổi vừa bị xóa ở nơi khác (vd. lịch môn vừa được lưu lại và sinh buổi mới)
    throw notFound("Buổi học không còn tồn tại – có thể lịch của môn vừa được cập nhật. Hãy tải lại lịch.");
  }

  const date = fromDbDate(meeting.date);
  await ActivityModel.log(
    userId,
    "schedule.meeting_delete",
    `Xóa buổi học "${meeting.subject.name}" ngày ${date}`,
    {
      entityType: "SUBJECT",
      entityId: meeting.subject.id,
      metadata: { meetingId: id, date, startPeriod: meeting.startPeriod, endPeriod: meeting.endPeriod },
    },
  );
  return { id, subjectId: meeting.subject.id, date, keptTaskCount };
}

/** Đổi một buổi học đã lưu sang dạng mà detectConflicts so sánh được. */
function existingMeetingItem(m, subjectKey) {
  return {
    id: m.id,
    subjectKey,
    subjectName: m.subject.name,
    date: m.date,
    startPeriod: m.startPeriod,
    endPeriod: m.endPeriod,
    room: m.room,
    status: m.status,
    source: "existing",
  };
}

async function conflicts(userId, { from, to, semesterId }) {
  const meetings = await listMeetings(userId, { from, to, semesterId });
  const items = meetings.map((m) => existingMeetingItem(m, m.subjectId));
  return detectConflicts(items);
}

// ---------------------------------------------------------------- Import
/** Tạo dữ liệu xem trước: số buổi học từng môn + xung đột (trong file và với lịch đã có). */
async function buildPreview(userId, parsed) {
  // 1. Trải từng môn trong file thành các buổi học cụ thể
  const newMeetings = [];
  const subjects = [];
  for (const s of parsed.subjects) {
    const { meetings, duplicates } = expandSubject(s);
    for (const m of meetings) newMeetings.push({ ...m, source: "new" });

    const warnings = [...s.warnings];
    if (duplicates.length) {
      warnings.push(`Bỏ ${duplicates.length} buổi học trùng lặp trong dữ liệu file`);
    }
    subjects.push({
      ...s,
      warnings,
      meetingCount: meetings.length,
      firstDate: meetings[0]?.date ?? null,
      lastDate: meetings.at(-1)?.date ?? null,
    });
  }

  // 2. Lấy các buổi đã có trong UniSchedule nằm trong cùng khoảng ngày
  const dates = newMeetings.map((m) => m.date).sort();
  const existing = [];
  if (dates.length) {
    const saved = await listMeetings(userId, { from: dates[0], to: dates.at(-1) });
    // Thêm tiền tố "db-" để khóa môn đã lưu không trùng với khóa môn trong file
    for (const m of saved) existing.push(existingMeetingItem(m, `db-${m.subjectId}`));
  }

  // 3. Chỉ giữ xung đột có liên quan tới ít nhất một buổi trong file
  const conflictList = [];
  let existingConflicts = 0;
  for (const c of detectConflicts([...newMeetings, ...existing])) {
    const involvesNew = c.a.source === "new" || c.b.source === "new";
    if (!involvesNew) continue;
    conflictList.push(c);
    if (c.a.source === "existing" || c.b.source === "existing") existingConflicts++;
  }

  let totalCredits = 0;
  for (const s of subjects) totalCredits += s.credits || 0;

  return {
    subjects,
    conflicts: conflictList,
    stats: {
      subjectCount: subjects.length,
      totalCredits,
      meetingCount: newMeetings.length,
      firstDate: dates[0] ?? null,
      lastDate: dates.at(-1) ?? null,
      existingConflicts,
    },
  };
}

async function previewImport(userId, parsed, fileName) {
  if (parsed.errors.length) {
    throw unprocessable(parsed.errors.join(" "), {
      code: "IMPORT_PARSE",
      details: parsed.errors.map((e) => ({ field: "file", message: e })),
    });
  }
  const preview = await buildPreview(userId, parsed);
  const data = { ...parsed, ...preview };
  const rec = await prisma.scheduleImport.create({
    data: {
      userId,
      adapter: parsed.adapter,
      fileName: fileName.slice(0, 255),
      previewData: data,
    },
  });
  return { importId: rec.id, ...data };
}

/** Xem trước lại sau khi người dùng chỉnh sửa (không lưu dữ liệu chính thức). */
async function revalidateImport(userId, importId, subjects) {
  const rec = await prisma.scheduleImport.findFirst({
    where: { id: importId, userId, status: "PREVIEW" },
  });
  if (!rec) throw notFound("Phiên import không tồn tại hoặc đã kết thúc");

  // Bỏ các môn người dùng đã bỏ chọn; khóa tạm đánh số theo vị trí sau khi lọc
  const included = subjects.filter((s) => s.include !== false);
  const parsedSubjects = [];
  for (const [i, s] of included.entries()) {
    parsedSubjects.push({ key: s.key || `s${i + 1}`, warnings: [], ...s });
  }
  return buildPreview(userId, { subjects: parsedSubjects });
}

async function findImportSession(userId, importId) {
  const rec = await prisma.scheduleImport.findFirst({
    where: { id: importId, userId },
  });
  if (!rec) throw notFound("Phiên import không tồn tại");
  if (rec.status !== "PREVIEW")
    throw badRequest("Phiên import này đã được xử lý");
  return rec;
}

function chosenImportSubjects(body) {
  const subjects = body.subjects.filter((s) => s.include);
  if (!subjects.length)
    throw badRequest("Hãy chọn ít nhất một môn học để nhập");
  return subjects;
}

/** Môn cũ "cùng môn" với môn trong file: cùng mã (hoặc cùng tên nếu không có mã) và cùng lớp học phần. */
function findSameSubject(existingSubjects, subject) {
  for (const existing of existingSubjects) {
    const sameCode = subject.code ? existing.code === subject.code : existing.name === subject.name;
    const sameClass = (existing.classCode || "") === (subject.classCode || "");
    if (sameCode && sameClass) return existing;
  }
  return null;
}

/**
 * Lập kế hoạch nhập (chỉ đọc): môn nào được tạo, môn cũ cùng mã nào bị thay theo duplicateMode, bao nhiêu môn bỏ qua.
 * semesterId = null khi người dùng tạo học kỳ mới => chưa có môn cũ cùng học kỳ.
 */
async function planImport(tx, userId, semesterId, subjects, duplicateMode) {
  let existingSubjects = [];
  if (semesterId) {
    existingSubjects = await tx.subject.findMany({
      where: { userId, semesterId, deletedAt: null },
      select: { id: true, code: true, classCode: true, name: true },
    });
  }

  const toCreate = [];
  const duplicatesToReplace = [];
  let skipped = 0;
  for (const subject of subjects) {
    const duplicate = findSameSubject(existingSubjects, subject);
    if (duplicate && duplicateMode === "skip") {
      skipped++;
      continue;
    }
    if (duplicate && !duplicatesToReplace.some((d) => d.id === duplicate.id)) {
      duplicatesToReplace.push(duplicate);
    }
    toCreate.push(subject);
  }
  return { toCreate, duplicatesToReplace, skipped };
}

/** Xung đột của các môn sẽ tạo với lịch đã có (bỏ qua môn cũ cùng mã vì chúng sẽ được thay theo duplicateMode). */
function findImportConflicts(tx, userId, plan) {
  const excludeSubjectIds = plan.duplicatesToReplace.map((d) => d.id);
  return ScheduleConflictModel.findConflicts(tx, userId, plan.toCreate, { excludeSubjectIds });
}

/**
 * Bước kiểm tra trước khi xác nhận nhập – CHỈ ĐỌC, không ghi gì.
 * Trùng lịch giữa các môn TRONG CÙNG FILE vẫn chỉ là cảnh báo ở bước xem trước;
 * ở đây chỉ chặn trùng với môn ĐÃ CÓ trong UniSchedule.
 */
async function checkImportConflicts(userId, importId, body) {
  await findImportSession(userId, importId);
  const subjects = chosenImportSubjects(body);
  let semesterId = null;
  if (body.semesterId) {
    await ownSemester(userId, body.semesterId);
    semesterId = body.semesterId;
  }
  const plan = await planImport(prisma, userId, semesterId, subjects, body.duplicateMode);
  const conflicts = await findImportConflicts(prisma, userId, plan);
  return {
    hasConflict: conflicts.length > 0,
    conflicts,
    willCreate: plan.toCreate.length,
    willSkip: plan.skipped,
    willReplaceDuplicates: plan.duplicatesToReplace.length,
  };
}

async function confirmImport(userId, importId, body) {
  const rec = await findImportSession(userId, importId);
  const subjects = chosenImportSubjects(body);
  if (!body.semesterId && !body.newSemester)
    throw badRequest("Hãy chọn hoặc tạo học kỳ");

  const result = await prisma.$transaction(
    async (tx) => {
      // Khóa theo người dùng (giống thêm môn thủ công) rồi mới đọc/ghi lịch
      await ScheduleConflictModel.lockUserSchedule(tx, userId);

      let semesterId = body.semesterId;
      if (semesterId) await ownSemester(userId, semesterId, tx);
      else semesterId = (await createSemester(userId, body.newSemester, tx)).id;

      // Kiểm tra lại xung đột với lịch đã có NGAY TRONG transaction.
      // Nếu chưa xác nhận đúng => ném 409 và rollback (kể cả học kỳ mới vừa tạo ở trên).
      const plan = await planImport(tx, userId, semesterId, subjects, body.duplicateMode);
      const conflicts = await findImportConflicts(tx, userId, plan);
      ScheduleConflictModel.assertReplacementConfirmed(conflicts, body.replaceSubjectIds);
      const removedSubjects = await ScheduleConflictModel.removeConflictingSubjects(tx, userId, conflicts);

      // Môn cũ cùng mã + lớp HP (chế độ "Thay thế"): chuyển vào Thùng rác như trước đây
      for (const duplicate of plan.duplicatesToReplace) {
        await tx.subject.update({
          where: { id: duplicate.id },
          data: { deletedAt: new Date() },
        });
      }

      const baseCount = await tx.subject.count({ where: { userId } });
      let created = 0;
      let meetings = 0;
      for (const [i, s] of plan.toCreate.entries()) {
        const { periods, include, key, ...fields } = s;
        const subject = await tx.subject.create({
          data: {
            ...fields,
            color: fields.color || PALETTE[(baseCount + i) % PALETTE.length],
            userId,
            semesterId,
            importId,
          },
        });
        meetings += await writeSchedule(tx, userId, subject.id, periods);
        created++;
      }
      const skipped = plan.skipped;
      const replaced = plan.duplicatesToReplace.length;
      const removedForConflict = removedSubjects.length;

      await tx.scheduleImport.update({
        where: { id: importId },
        data: { status: "CONFIRMED", confirmedAt: new Date(), semesterId },
      });

      if (body.applyProfile) {
        const profile = profileFromImport(rec);
        if (Object.keys(profile).length) {
          await tx.user.update({ where: { id: userId }, data: profile });
        }
      }
      return { semesterId, created, skipped, replaced, meetings, removedForConflict, removedSubjects };
    },
    { timeout: 30000 },
  );
  await logReplacedSubjects(userId, result.removedSubjects, "thời khóa biểu nhập từ file");
  await ActivityModel.log(
    userId,
    "schedule.import",
    `Nhập thời khóa biểu: ${result.created} môn, ${result.meetings} buổi học`,
    {
      entityType: "SEMESTER",
      entityId: result.semesterId,
      metadata: { adapter: rec.adapter, ...result },
    },
  );
  return result;
}

/** Thông tin lớp / ngành / mã SV đọc được từ file, cắt theo độ dài cột trong bảng User. */
function profileFromImport(rec) {
  const student = rec.previewData?.meta?.student || {};
  const profile = {};
  if (student.className) profile.className = String(student.className).slice(0, 60);
  if (student.major) profile.major = String(student.major).slice(0, 191);
  if (student.studentCode) profile.studentCode = String(student.studentCode).slice(0, 40);
  return profile;
}

async function cancelImport(userId, importId) {
  const rec = await prisma.scheduleImport.findFirst({
    where: { id: importId, userId, status: "PREVIEW" },
  });
  if (!rec) throw notFound("Phiên import không tồn tại");
  await prisma.scheduleImport.update({
    where: { id: importId },
    data: { status: "CANCELLED", previewData: {} },
  });
}

async function listImports(userId) {
  return prisma.scheduleImport.findMany({
    where: { userId, status: "CONFIRMED" },
    select: {
      id: true,
      adapter: true,
      fileName: true,
      confirmedAt: true,
      semester: { select: { id: true, name: true } },
      _count: { select: { subjects: true } },
    },
    orderBy: { confirmedAt: "desc" },
    take: 20,
  });
}

export const ScheduleModel = {
  PALETTE,
  listSemesters,
  createSemester,
  updateSemester,
  deleteSemester,
  listSubjects,
  subjectOptions,
  getSubject,
  checkSubjectConflicts,
  createSubject,
  updateSubject,
  deleteSubject,
  listMeetings,
  listTaskSessions,
  listUnscheduledReviews,
  getMeeting,
  updateMeeting,
  deleteMeeting,
  conflicts,
  previewImport,
  revalidateImport,
  checkImportConflicts,
  confirmImport,
  cancelImport,
  listImports,
};
