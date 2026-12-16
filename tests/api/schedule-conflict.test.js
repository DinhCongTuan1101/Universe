/**
 * UniSchedule – thêm/sửa/nhập môn bị trùng lịch, trên database MySQL thật.
 * Quy tắc: không trùng => lưu; trùng => chỉ lưu khi người dùng xác nhận ĐÚNG danh sách môn cũ do server tính,
 * mọi bước nằm trong một transaction. Tự động BỎ QUA nếu chưa kết nối được MySQL.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { prisma, registeredUser, cleanup, dbAvailable } from '../helpers.js';
import { ScheduleModel } from '../../models/scheduleModel.js';

const FIXTURES = path.join(import.meta.dirname, '..', 'fixtures');

let ok = false;
let S; // người dùng chính
let O; // người dùng khác
const ids = {}; // id môn học dùng chung giữa các bước

test.before(async () => {
  ok = await dbAvailable();
  if (!ok) return;
  S = await registeredUser('sched-s');
  O = await registeredUser('sched-o');
});
test.after(async () => {
  if (ok) await cleanup();
  await prisma.$disconnect();
});
const need = (t) => {
  if (!ok) {
    t.skip('Chưa kết nối được MySQL – cấu hình DATABASE_URL và chạy "npm run db:deploy"');
    return false;
  }
  return true;
};

/** Một khoảng ngày học với một buổi trong tuần (dayOfWeek: 1 = Thứ 2 ... 7 = Chủ nhật). */
const period = (startDate, endDate, dayOfWeek, startPeriod, endPeriod, room) => ({ startDate, endDate, sessions: [{ dayOfWeek, startPeriod, endPeriod, room }] });

async function addSubject(client, name, periods, replaceSubjectIds) {
  const body = { name, periods };
  if (replaceSubjectIds) body.replaceSubjectIds = replaceSubjectIds;
  return client.post('/api/v1/schedules/subjects', body);
}

async function createSubject(client, name, periods) {
  const r = await addSubject(client, name, periods);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.data.id;
}

/** Số môn chưa xóa và số buổi học của người dùng – để chứng minh "không ghi gì". */
async function snapshot(userId) {
  const subjects = await prisma.subject.findMany({ where: { userId, deletedAt: null }, select: { id: true, name: true }, orderBy: { id: 'asc' } });
  const meetings = await prisma.classMeeting.count({ where: { userId } });
  return { subjects, meetings };
}

const subjectExists = async (id) => Boolean(await prisma.subject.findFirst({ where: { id, deletedAt: null } }));

// 2026-09-07 là Thứ 2. Môn A: Thứ 2 tiết 1-3, ba tuần (07, 14, 21/09).
const MON = period('2026-09-07', '2026-09-27', 1, 1, 3, 'P1');
const TUE = period('2026-09-07', '2026-09-27', 2, 1, 3, 'P1');

// ---------------------------------------------------------------- 1
test('Trùng lịch 1: thêm môn KHÔNG trùng => lưu thành công, không xóa gì', async (t) => {
  if (!need(t)) return;
  ids.A = await createSubject(S, 'Cơ sở dữ liệu', [MON]);
  const r = await addSubject(S, 'Mạng máy tính', [TUE]);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual(r.body.data.replacedSubjects, []);
  assert.equal(r.body.data._count.meetings, 3);
  ids.C = r.body.data.id;
});

// ---------------------------------------------------------------- 2
test('Trùng lịch 2: kiểm tra không ghi gì; lưu khi chưa xác nhận => 409, dữ liệu cũ còn nguyên ("Không thêm")', async (t) => {
  if (!need(t)) return;
  const before = await snapshot(S.user.id);
  // Môn X: Thứ 2 14/09 tiết 3-5, KHÁC phòng => vẫn trùng tiết 3 với môn A
  const X = { name: 'Môn X', periods: [period('2026-09-14', '2026-09-20', 1, 3, 5, 'P9')] };

  const check = await S.post('/api/v1/schedules/subjects/check-conflicts', X);
  assert.equal(check.status, 200, JSON.stringify(check.body));
  assert.equal(check.body.data.hasConflict, true);
  assert.equal(check.body.data.conflicts.length, 1);
  const item = check.body.data.conflicts[0];
  assert.equal(item.subjectId, ids.A);
  assert.equal(item.subjectName, 'Cơ sở dữ liệu');
  assert.deepEqual(
    item.clashes.map((c) => [c.date, c.newStartPeriod, c.newEndPeriod, c.newRoom, c.oldStartPeriod, c.oldEndPeriod, c.oldRoom]),
    [['2026-09-14', 3, 5, 'P9', 1, 3, 'P1']]
  );
  assert.equal(item.impact.meetings, 3, 'hộp thoại cho biết cả 3 buổi của môn cũ sẽ bị xóa');
  assert.deepEqual(await snapshot(S.user.id), before, 'bước kiểm tra không ghi gì');

  // Người dùng chọn "Không thêm" => frontend không gọi lưu. Nếu vẫn gọi lưu mà không xác nhận => 409, không ghi gì.
  const save = await addSubject(S, X.name, X.periods);
  assert.equal(save.status, 409);
  assert.equal(save.body.code, 'SCHEDULE_CONFLICT');
  assert.equal(save.body.details.conflicts[0].subjectId, ids.A);
  assert.deepEqual(await snapshot(S.user.id), before, 'không có môn/lịch mới, môn cũ còn nguyên');
});

// ---------------------------------------------------------------- 3
test('Trùng lịch 3: xác nhận thay => chỉ môn cũ được liệt kê bị xóa; task được giữ lại và bỏ liên kết', async (t) => {
  if (!need(t)) return;
  const task = await S.post('/api/v1/tasks', { title: 'Bài tập CSDL', subjectId: ids.A });
  assert.equal(task.status, 201, JSON.stringify(task.body));
  const meeting = await prisma.classMeeting.findFirst({ where: { subjectId: ids.A }, orderBy: { date: 'asc' } });
  assert.equal((await S.patch(`/api/v1/schedules/meetings/${meeting.id}`, { note: 'Mang laptop' })).status, 200);

  const X = { name: 'Môn X', periods: [period('2026-09-14', '2026-09-20', 1, 3, 5, 'P9')] };
  const check = (await S.post('/api/v1/schedules/subjects/check-conflicts', X)).body.data;
  assert.equal(check.conflicts[0].impact.tasks, 1, 'hộp thoại báo 1 task sẽ bỏ liên kết');
  assert.equal(check.conflicts[0].impact.meetingNotes, 1, 'hộp thoại báo 1 ghi chú buổi học sẽ mất');

  const save = await addSubject(S, X.name, X.periods, [ids.A]);
  assert.equal(save.status, 201, JSON.stringify(save.body));
  assert.deepEqual(save.body.data.replacedSubjects, [{ id: ids.A, name: 'Cơ sở dữ liệu' }]);
  assert.match(save.body.message, /Đã xóa 1 môn cũ/);

  assert.equal(await prisma.subject.findUnique({ where: { id: ids.A } }), null, 'môn cũ đã xóa khỏi database');
  assert.equal(await prisma.classMeeting.count({ where: { subjectId: ids.A } }), 0);
  const keptTask = await prisma.task.findUnique({ where: { id: task.body.data.id } });
  assert.ok(keptTask && keptTask.deletedAt === null, 'task vẫn còn');
  assert.equal(keptTask.subjectId, null, 'task bỏ liên kết với môn đã xóa');
  assert.equal(await prisma.classMeeting.count({ where: { subjectId: ids.C } }), 3, 'môn không trùng giữ nguyên');
  assert.equal(await prisma.classMeeting.count({ where: { subjectId: save.body.data.id } }), 1, 'môn mới đã lưu');
});

// ---------------------------------------------------------------- 4
test('Trùng lịch 4: lỗi giữa lúc thay môn => rollback, môn cũ còn nguyên, môn mới không tồn tại', async (t) => {
  if (!need(t)) return;
  ids.A2 = await createSubject(S, 'Giải tích', [period('2026-09-07', '2026-09-27', 3, 1, 3, 'P2')]); // Thứ 4: 09, 16, 23/09
  const before = await snapshot(S.user.id);
  // Gọi thẳng Model (bỏ qua Zod) với tên 300 ký tự: MySQL (strict mode) từ chối khi tạo môn mới,
  // tức là lỗi xảy ra SAU KHI môn cũ đã bị xóa trong transaction.
  await assert.rejects(
    () => ScheduleModel.createSubject(S.user.id, { name: 'Z'.repeat(300), periods: [period('2026-09-16', '2026-09-16', 3, 2, 2, 'P5')], replaceSubjectIds: [ids.A2] }),
    (err) => err.status !== 409 // không phải lỗi xung đột của ta mà là lỗi database thật
  );
  assert.deepEqual(await snapshot(S.user.id), before, 'không mất môn cũ, không có môn mới');
  assert.equal(await prisma.classMeeting.count({ where: { subjectId: ids.A2 } }), 3);
});

// ---------------------------------------------------------------- 5
test('Trùng lịch 5: lịch đổi sau bước xem trước => xác nhận bị từ chối (SCHEDULE_CHANGED), không ghi gì', async (t) => {
  if (!need(t)) return;
  ids.A3 = await createSubject(S, 'Vật lý', [period('2026-09-07', '2026-09-27', 4, 1, 3, 'P3')]); // Thứ 5: 10, 17, 24/09
  const X3 = { name: 'Môn X3', periods: [period('2026-09-17', '2026-09-17', 4, 2, 4, 'P7'), period('2026-09-18', '2026-09-18', 5, 1, 2, 'P7')] };
  const check = (await S.post('/api/v1/schedules/subjects/check-conflicts', X3)).body.data;
  assert.deepEqual(check.conflicts.map((c) => c.subjectId), [ids.A3]);

  // Sau bước xem trước, một môn mới được thêm vào Thứ 6 18/09 (trùng với buổi thứ hai của X3)
  ids.B3 = await createSubject(S, 'Triết học', [period('2026-09-18', '2026-09-18', 5, 1, 2, 'P8')]);
  const before = await snapshot(S.user.id);
  const save = await addSubject(S, X3.name, X3.periods, [ids.A3]);
  assert.equal(save.status, 409);
  assert.equal(save.body.code, 'SCHEDULE_CHANGED');
  assert.deepEqual(save.body.details.conflicts.map((c) => c.subjectId), [ids.A3, ids.B3].sort((a, b) => a - b), 'trả danh sách mới nhất để xem lại');
  assert.deepEqual(await snapshot(S.user.id), before);

  // Môn đã xác nhận bị xóa ở nơi khác sau bước xem trước => cũng bị từ chối
  assert.equal((await S.del(`/api/v1/schedules/subjects/${ids.A3}`)).status, 200);
  assert.equal((await S.del(`/api/v1/schedules/subjects/${ids.B3}`)).status, 200);
  const after = await snapshot(S.user.id);
  const again = await addSubject(S, X3.name, X3.periods, [ids.A3]);
  assert.equal(again.status, 409);
  assert.equal(again.body.code, 'SCHEDULE_CHANGED');
  assert.deepEqual(again.body.details.conflicts, []);
  assert.deepEqual(await snapshot(S.user.id), after);
});

// ---------------------------------------------------------------- 6
test('Trùng lịch 6: gửi id môn của người khác hoặc môn không trùng => từ chối, không xóa gì', async (t) => {
  if (!need(t)) return;
  const otherId = await createSubject(O, 'Môn của người khác', [MON]);
  ids.other = otherId;
  const before = await snapshot(S.user.id);

  // X6 không trùng gì của S (Thứ 7), nhưng gửi kèm id môn của O
  const X6 = [period('2026-09-12', '2026-09-12', 6, 1, 3, 'P1')];
  const foreign = await addSubject(S, 'Môn X6', X6, [otherId]);
  assert.equal(foreign.status, 409);
  assert.equal(foreign.body.code, 'SCHEDULE_CHANGED');
  assert.ok(await subjectExists(otherId), 'môn của người khác còn nguyên');

  // Gửi id môn của chính mình nhưng KHÔNG trùng
  const notConflicting = await addSubject(S, 'Môn X6', X6, [ids.C]);
  assert.equal(notConflicting.status, 409);
  assert.ok(await subjectExists(ids.C));

  // X7 trùng môn C (Thứ 3 15/09) nhưng danh sách có thêm id của người khác => vẫn từ chối toàn bộ
  const mixed = await addSubject(S, 'Môn X7', [period('2026-09-15', '2026-09-15', 2, 2, 2, 'P1')], [ids.C, otherId]);
  assert.equal(mixed.status, 409);
  assert.ok(await subjectExists(ids.C));
  assert.ok(await subjectExists(otherId));
  assert.deepEqual(await snapshot(S.user.id), before);
  assert.equal((await O.get(`/api/v1/schedules/subjects/${otherId}`)).status, 200);
});

// ---------------------------------------------------------------- 7
test('Trùng lịch 7: sửa lịch môn cũng phải xác nhận; sửa tên không cần; không tự so với chính mình', async (t) => {
  if (!need(t)) return;
  ids.D = await createSubject(S, 'Môn D', [period('2026-09-12', '2026-09-12', 6, 7, 9, 'P4')]);
  assert.equal((await S.patch(`/api/v1/schedules/subjects/${ids.C}`, { name: 'Mạng máy tính (đổi tên)' })).status, 200, 'chỉ đổi tên => không kiểm tra trùng');

  // Đổi lịch D sang Thứ 3 15/09 tiết 3-4 => trùng môn C (tiết 1-3)
  const newPeriods = [period('2026-09-15', '2026-09-15', 2, 3, 4, 'P4')];
  const blocked = await S.patch(`/api/v1/schedules/subjects/${ids.D}`, { periods: newPeriods });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.code, 'SCHEDULE_CONFLICT');
  const dMeetings = await prisma.classMeeting.findMany({ where: { subjectId: ids.D } });
  assert.equal(dMeetings.length, 1);
  assert.equal(dMeetings[0].date.toISOString().slice(0, 10), '2026-09-12', 'lịch cũ của D còn nguyên');

  const check = (await S.post('/api/v1/schedules/subjects/check-conflicts', { subjectId: ids.D, name: 'Môn D', periods: newPeriods })).body.data;
  assert.deepEqual(check.conflicts.map((c) => c.subjectId), [ids.C]);
  const saved = await S.patch(`/api/v1/schedules/subjects/${ids.D}`, { periods: newPeriods, replaceSubjectIds: [ids.C] });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(await prisma.subject.findUnique({ where: { id: ids.C } }), null);

  // Sửa lịch D chồng lên lịch CŨ của chính D => không tính là trùng
  const self = await S.patch(`/api/v1/schedules/subjects/${ids.D}`, { periods: [period('2026-09-15', '2026-09-15', 2, 3, 5, 'P4')] });
  assert.equal(self.status, 200, JSON.stringify(self.body));
  const foreignCheck = await S.post('/api/v1/schedules/subjects/check-conflicts', { subjectId: ids.other, periods: newPeriods });
  assert.equal(foreignCheck.status, 404, 'không kiểm tra hộ môn của người khác');
});

// ---------------------------------------------------------------- 8
test('Trùng lịch 8: nhập thời khóa biểu trùng môn đã có => 409 và rollback cả học kỳ mới; xác nhận thì nhập được', async (t) => {
  if (!need(t)) return;
  const I = await registeredUser('sched-import');
  // Ngày 11/08/2026 (Thứ 3) file mẫu có buổi học; môn cũ chiếm cả ngày
  const oldId = await createSubject(I, 'Môn cũ trùng', [period('2026-08-11', '2026-08-11', 2, 1, 12, 'X1')]);
  const file = fs.readFileSync(path.join(FIXTURES, 'kma-anonymized.xls'));
  const preview = (await I.upload('/api/v1/schedules/import/preview', 'file', file, 'tkb.xls')).body.data;
  const payload = { newSemester: { name: 'HK import test' }, subjects: preview.subjects.map((s) => ({ ...s, include: true })) };
  const semestersBefore = await prisma.semester.count({ where: { userId: I.user.id } });

  const blocked = await I.post(`/api/v1/schedules/import/${preview.importId}/confirm`, payload);
  assert.equal(blocked.status, 409, JSON.stringify(blocked.body));
  assert.equal(blocked.body.code, 'SCHEDULE_CONFLICT');
  assert.equal(await prisma.semester.count({ where: { userId: I.user.id } }), semestersBefore, 'học kỳ mới cũng được rollback');
  assert.equal(await prisma.subject.count({ where: { userId: I.user.id } }), 1);
  assert.equal((await prisma.scheduleImport.findUnique({ where: { id: preview.importId } })).status, 'PREVIEW', 'phiên nhập vẫn còn để xem lại');

  const check = await I.post(`/api/v1/schedules/import/${preview.importId}/check-conflicts`, payload);
  assert.equal(check.status, 200, JSON.stringify(check.body));
  assert.deepEqual(check.body.data.conflicts.map((c) => c.subjectId), [oldId]);
  assert.equal(check.body.data.willCreate, 7);

  const confirmed = await I.post(`/api/v1/schedules/import/${preview.importId}/confirm`, { ...payload, replaceSubjectIds: [oldId] });
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
  assert.equal(confirmed.body.data.created, 7);
  assert.equal(confirmed.body.data.removedForConflict, 1);
  assert.equal(await prisma.subject.findUnique({ where: { id: oldId } }), null);
});
