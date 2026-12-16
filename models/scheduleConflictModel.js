/**
 * UniSchedule – kiểm tra trùng lịch khi thêm / sửa / nhập môn học, và thay môn cũ khi người dùng xác nhận.
 * Tầng Model: đọc/ghi MySQL và quy tắc nghiệp vụ, KHÔNG chứa req, res.
 *
 * Luồng an toàn (dùng chung cho thêm môn, sửa lịch môn và nhập thời khóa biểu):
 *   1. Bước kiểm tra (check-conflicts): chỉ ĐỌC dữ liệu, trả danh sách môn cũ bị trùng + ảnh hưởng nếu xóa.
 *   2. Người dùng chọn "Không thêm" => frontend đóng hộp thoại, server không ghi gì.
 *   3. Người dùng chọn "Xóa môn cũ và thêm môn mới" => frontend gửi lại kèm replaceSubjectIds.
 *      Server KHÔNG tin danh sách đó: trong transaction, server tự tính lại xung đột và chỉ tiếp tục khi
 *      danh sách người dùng xác nhận TRÙNG KHỚP danh sách server vừa tính.
 */
import { conflict, unprocessable } from '../utils/errors.js';
import { toDbDate, fromDbDate } from '../utils/dates.js';
import { expandSubject, findSubjectConflicts } from '../utils/scheduleLogic.js';

/**
 * Khóa dòng User của người dùng tới hết transaction.
 * Hai yêu cầu lưu lịch cùng lúc của một người (bấm 2 lần, 2 tab) sẽ phải chờ nhau,
 * nên yêu cầu sau luôn kiểm tra trùng trên dữ liệu mà yêu cầu trước đã ghi xong.
 */
async function lockUserSchedule(tx, userId) {
  await tx.$queryRaw`SELECT id FROM \`User\` WHERE id = ${userId} FOR UPDATE`;
}

/** Sinh danh sách buổi học cụ thể (theo ngày) của các môn sắp lưu – chưa ghi gì vào DB. */
function expandNewSubjects(subjects) {
  const meetings = [];
  for (const subject of subjects) {
    let expanded;
    try {
      expanded = expandSubject({ name: subject.name, periods: subject.periods || [] });
    } catch (error) {
      // expandDates báo lỗi khi khoảng ngày dài bất thường => coi là dữ liệu không hợp lệ
      throw unprocessable(error.message);
    }
    for (const meeting of expanded.meetings) meetings.push(meeting);
  }
  return meetings;
}

/** Ngày nhỏ nhất và lớn nhất trong danh sách buổi học (chuỗi YYYY-MM-DD so sánh được trực tiếp). */
function dateRangeOf(meetings) {
  let from = null;
  let to = null;
  for (const meeting of meetings) {
    if (from === null || meeting.date < from) from = meeting.date;
    if (to === null || meeting.date > to) to = meeting.date;
  }
  return { from, to };
}

/** Các buổi học đang có của người dùng trong khoảng ngày (bỏ môn đã vào Thùng rác và môn được loại trừ). */
async function loadExistingMeetings(tx, userId, { from, to }, excludeSubjectIds) {
  const where = {
    userId,
    date: { gte: toDbDate(from), lte: toDbDate(to) },
    subject: { deletedAt: null },
  };
  if (excludeSubjectIds.length) where.subjectId = { notIn: excludeSubjectIds };

  const rows = await tx.classMeeting.findMany({
    where,
    select: {
      id: true,
      subjectId: true,
      date: true,
      startPeriod: true,
      endPeriod: true,
      room: true,
      status: true,
      subject: { select: { name: true, code: true } },
    },
  });

  const meetings = [];
  for (const row of rows) {
    meetings.push({
      id: row.id,
      subjectId: row.subjectId,
      subjectName: row.subject.name,
      subjectCode: row.subject.code,
      date: fromDbDate(row.date),
      startPeriod: row.startPeriod,
      endPeriod: row.endPeriod,
      room: row.room,
      status: row.status,
    });
  }
  return meetings;
}

/**
 * Ảnh hưởng nếu XÓA HẲN một môn: để hộp thoại nói rõ cái gì mất, cái gì được giữ lại.
 *  - Bị xóa cùng môn: toàn bộ khoảng lịch + buổi học, ghi chú của môn, ghi chú từng buổi học.
 *  - Được GIỮ LẠI nhưng bỏ liên kết môn (khóa ngoại SetNull): task, ghi chú UniNote, file, bộ câu hỏi, bảng tính.
 */
async function loadImpact(tx, userId, subjectId) {
  const subject = await tx.subject.findFirst({ where: { id: subjectId, userId }, select: { note: true } });
  const meetings = await tx.classMeeting.count({ where: { subjectId } });
  const meetingNotes = await tx.classMeeting.count({ where: { subjectId, note: { not: null } } });
  const tasks = await tx.task.count({
    where: { deletedAt: null, OR: [{ subjectId }, { classMeeting: { subjectId } }] },
  });
  const notes = await tx.note.count({ where: { subjectId, deletedAt: null } });
  const files = await tx.driveFile.count({ where: { subjectId, deletedAt: null } });
  const quizSets = await tx.quizSet.count({ where: { subjectId, deletedAt: null } });
  const workbooks = await tx.workbook.count({ where: { subjectId, deletedAt: null } });

  return {
    meetings,
    meetingNotes,
    subjectNote: Boolean(subject?.note && subject.note.trim()),
    tasks,
    notes,
    files,
    quizSets,
    workbooks,
  };
}

/**
 * Tìm các môn ĐÃ CÓ bị trùng lịch với các môn sắp lưu.
 * @param tx prisma hoặc transaction client
 * @param {Array<{name, periods}>} newSubjects
 * @param {{excludeSubjectIds?: number[]}} options môn không đem ra so (vd chính môn đang sửa)
 * @returns {Promise<Array<{subjectId, subjectName, subjectCode, clashes, impact}>>}
 */
async function findConflicts(tx, userId, newSubjects, { excludeSubjectIds = [] } = {}) {
  const newMeetings = expandNewSubjects(newSubjects);
  if (!newMeetings.length) return []; // môn chưa có lịch => không thể trùng

  const range = dateRangeOf(newMeetings);
  const existingMeetings = await loadExistingMeetings(tx, userId, range, excludeSubjectIds);
  const conflicts = findSubjectConflicts(newMeetings, existingMeetings);

  for (const item of conflicts) {
    item.impact = await loadImpact(tx, userId, item.subjectId);
  }
  return conflicts;
}

/** Danh sách id không trùng lặp, sắp tăng dần – để so sánh hai danh sách dễ dàng. */
function uniqueSortedIds(ids) {
  const unique = [...new Set(ids || [])];
  unique.sort((a, b) => a - b);
  return unique;
}

function sameIdList(listA, listB) {
  if (listA.length !== listB.length) return false;
  for (let i = 0; i < listA.length; i++) {
    if (listA[i] !== listB[i]) return false;
  }
  return true;
}

/**
 * Chặn việc lưu khi có trùng lịch mà người dùng CHƯA xác nhận đúng danh sách môn cũ cần xóa.
 * Ném lỗi 409 (transaction tự rollback, không có gì được ghi):
 *  - SCHEDULE_CONFLICT: có trùng nhưng chưa gửi xác nhận nào.
 *  - SCHEDULE_CHANGED: danh sách xác nhận khác danh sách server vừa tính (lịch đã đổi sau bước xem trước,
 *    hoặc gửi id môn của người khác / id môn không hề trùng).
 * details.conflicts luôn là danh sách MỚI NHẤT để frontend hiển thị lại hộp thoại.
 */
function assertReplacementConfirmed(conflicts, replaceSubjectIds) {
  const conflictIds = uniqueSortedIds(conflicts.map((item) => item.subjectId));
  const confirmedIds = uniqueSortedIds(replaceSubjectIds);

  if (conflictIds.length === 0 && confirmedIds.length === 0) return; // không trùng, không xóa gì

  if (confirmedIds.length === 0) {
    throw conflict('Lịch học bị trùng với môn đã có. Hãy xem lại và xác nhận trước khi lưu.', {
      code: 'SCHEDULE_CONFLICT',
      details: { conflicts },
    });
  }

  if (!sameIdList(conflictIds, confirmedIds)) {
    throw conflict('Lịch học đã thay đổi kể từ lúc kiểm tra (hoặc danh sách môn cần xóa không hợp lệ). Chưa có dữ liệu nào bị thay đổi – hãy xem lại.', {
      code: 'SCHEDULE_CHANGED',
      details: { conflicts },
    });
  }
}

/**
 * Xóa HẲN các môn cũ đã được xác nhận (gọi bên trong transaction, sau assertReplacementConfirmed).
 * Khóa ngoại trong DB tự xử lý dữ liệu liên quan: lịch học bị xóa theo (Cascade),
 * task / ghi chú / file / bộ câu hỏi / bảng tính được giữ lại và bỏ liên kết môn (SetNull).
 */
async function removeConflictingSubjects(tx, userId, conflicts) {
  const ids = conflicts.map((item) => item.subjectId);
  if (!ids.length) return [];

  // Mục Yêu thích / Xem gần đây trỏ tới môn sẽ thành "mồ côi" => dọn luôn
  await tx.favorite.deleteMany({ where: { userId, entityType: 'SUBJECT', entityId: { in: ids } } });
  await tx.recentView.deleteMany({ where: { userId, entityType: 'SUBJECT', entityId: { in: ids } } });

  // Điều kiện userId: dù có lỗi ở đâu đó, câu lệnh này cũng không thể xóa môn của người khác
  const deleted = await tx.subject.deleteMany({ where: { id: { in: ids }, userId, deletedAt: null } });
  if (deleted.count !== ids.length) {
    // Có môn vừa bị xóa/sửa ở nơi khác => dừng lại, ném lỗi để rollback toàn bộ
    throw conflict('Lịch học đã thay đổi trong lúc lưu. Chưa có dữ liệu nào bị thay đổi – hãy thử lại.', {
      code: 'SCHEDULE_CHANGED',
    });
  }

  const removed = [];
  for (const item of conflicts) removed.push({ id: item.subjectId, name: item.subjectName });
  return removed;
}

export const ScheduleConflictModel = {
  lockUserSchedule,
  findConflicts,
  assertReplacementConfirmed,
  removeConflictingSubjects,
};
