/**
 * Xếp lịch làm cho mọi công việc (phiên làm) trên database thật – KHÔNG dùng AI.
 * Kiểm tra: tránh buổi học + phiên đã xếp, không xếp sau hạn chót, hạn chót việc khác không bị coi là giờ bận,
 * không đoán giờ khi tiết học thiếu giờ, chỉ lưu khi xác nhận và lưu theo kiểu "tất cả hoặc không gì cả".
 * Tự động BỎ QUA nếu chưa kết nối được MySQL.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { prisma, registeredUser, cleanup, dbAvailable } from '../helpers.js';
import { WorkSessionModel } from '../../models/workSessionModel.js';
import { todayVN } from '../../utils/dates.js';
import { addDays, vnDateTime, timeToMinutes } from '../../utils/freeTime.js';

let ok = false;
let A;
let B;
const ctx = {};

// Tiết 1–3 là 07:00–09:25 => bận 06:45–09:40 (đệm 15 phút mỗi đầu)
const TIMES = [
  { periodNumber: 1, startTime: '07:00', endTime: '07:45' },
  { periodNumber: 2, startTime: '07:50', endTime: '08:35' },
  { periodNumber: 3, startTime: '08:40', endTime: '09:25' },
];
const at = (date, hhmm) => vnDateTime(date, timeToMinutes(hhmm));
const INPUT = { totalMinutes: 180, sessionMinutes: 60, windowStart: '07:00', windowEnd: '12:00', perDay: 2 };

test.before(async () => {
  ok = await dbAvailable();
  if (!ok) return;
  A = await registeredUser('work-a');
  B = await registeredUser('work-b');
  ctx.today = todayVN();
  ctx.tomorrow = addDays(ctx.today, 1);
  ctx.now = at(ctx.today, '05:00'); // "bây giờ" giả định để kết quả không phụ thuộc giờ chạy test
  ctx.options = { now: ctx.now, classPeriods: TIMES };

  // Lịch học tiết 1–3 mọi ngày trong tuần tới
  const subject = await A.post('/api/v1/schedules/subjects', { name: 'Mạng máy tính' });
  assert.equal(subject.status, 201, JSON.stringify(subject.body));
  const sessions = [1, 2, 3, 4, 5, 6, 7].map((dayOfWeek) => ({ dayOfWeek, startPeriod: 1, endPeriod: 3 }));
  const withPeriods = await A.patch(`/api/v1/schedules/subjects/${subject.body.data.id}`, { periods: [{ startDate: ctx.today, endDate: addDays(ctx.today, 6), sessions }] });
  assert.equal(withPeriods.status, 200, JSON.stringify(withPeriods.body));

  const task = await A.post('/api/v1/tasks', { title: 'Làm bài tập lớn', priority: 'HIGH', dueAt: at(ctx.tomorrow, '12:00').toISOString() });
  ctx.task = task.body.data;
  // Việc khác chỉ có hạn chót 10:00 hôm nay: KHÔNG chiếm thời gian, nhưng có hạn sớm hơn
  const report = await A.post('/api/v1/tasks', { title: 'Nộp báo cáo', dueAt: at(ctx.today, '10:00').toISOString() });
  ctx.report = report.body.data;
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
const childCount = (parentId) => prisma.task.count({ where: { parentId, deletedAt: null } });

test('Phiên làm 1: đề xuất tránh buổi học, nghỉ giữa phiên, kết thúc trước hạn, có lý do', async (t) => {
  if (!need(t)) return;
  const r = await WorkSessionModel.suggest(A.user.id, ctx.task.id, INPUT, ctx.options);
  assert.equal(r.status, 'OK', JSON.stringify(r.notes));
  assert.deepEqual(
    r.sessions.map((s) => `${s.date} ${s.start}-${s.end}`),
    [`${ctx.today} 09:45-10:45`, `${ctx.today} 11:00-12:00`, `${ctx.tomorrow} 09:45-10:45`],
    'sau buổi học 06:45–09:40, nghỉ 15 phút giữa 2 phiên, tối đa 2 phiên/ngày'
  );
  assert.equal(r.plannedMinutes, 180);
  assert.equal(r.missingMinutes, 0);
  for (const session of r.sessions) assert.ok(new Date(session.endAt) <= new Date(ctx.task.dueAt), 'không phiên nào sau hạn chót');
  assert.match(r.sessions[0].reason, /đã tránh buổi học Mạng máy tính/);
  assert.match(r.sessions[0].reason, /kết thúc trước hạn chót/);
  assert.ok(r.excluded.some((item) => item.date === ctx.today && item.label.startsWith('buổi học')), 'liệt kê giờ bận đã tránh');

  // Hạn chót 10:00 của việc khác không chặn phiên 09:45–10:45, nhưng được nêu là việc có hạn sớm hơn
  assert.deepEqual(r.earlierDeadlines.map((item) => item.title), ['Nộp báo cáo']);
  assert.equal(r.earlierDeadlines[0].hasSessions, false);
  assert.ok(r.rules.some((rule) => rule.includes('Hạn chót của việc khác không chiếm thời gian')));
  assert.equal(await childCount(ctx.task.id), 0, 'xem đề xuất không lưu gì');
});

test('Phiên làm 2: không đủ giờ trước hạn => báo thiếu bao nhiêu, không xếp sau hạn', async (t) => {
  if (!need(t)) return;
  const r = await WorkSessionModel.suggest(A.user.id, ctx.task.id, { ...INPUT, totalMinutes: 600 }, ctx.options);
  assert.equal(r.status, 'NOT_ENOUGH_TIME');
  assert.equal(r.plannedMinutes + r.missingMinutes, 600);
  assert.ok(r.missingMinutes > 0);
  assert.match(r.notes.at(-1), /còn thiếu/);
  for (const session of r.sessions) assert.ok(new Date(session.endAt) <= new Date(ctx.task.dueAt));
});

test('Phiên làm 3: ngày hạn chót chỉ xếp tới giờ hạn; hạn đã qua => không đề xuất', async (t) => {
  if (!need(t)) return;
  const early = await A.post('/api/v1/tasks', { title: 'Hạn 10:30 ngày mai', dueAt: at(ctx.tomorrow, '10:30').toISOString() });
  const r = await WorkSessionModel.suggest(A.user.id, early.body.data.id, { ...INPUT, perDay: 1 }, ctx.options);
  assert.ok(!r.sessions.some((s) => s.date === ctx.tomorrow), '09:45–10:45 ngày mai vượt hạn 10:30 => không xếp');
  assert.equal(r.status, 'NOT_ENOUGH_TIME');

  const past = await A.post('/api/v1/tasks', { title: 'Đã quá hạn', dueAt: at(ctx.today, '04:00').toISOString() });
  const passed = await WorkSessionModel.suggest(A.user.id, past.body.data.id, INPUT, ctx.options);
  assert.equal(passed.status, 'DEADLINE_PASSED');
  assert.equal(passed.sessions.length, 0);
});

test('Phiên làm 4: tiết học chưa có giờ => không đoán, không đề xuất', async (t) => {
  if (!need(t)) return;
  const noTimes = TIMES.map((period) => ({ ...period, startTime: null, endTime: null }));
  const r = await WorkSessionModel.suggest(A.user.id, ctx.task.id, INPUT, { now: ctx.now, classPeriods: noTimes });
  assert.equal(r.status, 'MISSING_PERIOD_TIMES');
  assert.equal(r.sessions.length, 0);
  assert.match(r.notes[0], /không đoán giờ học/);
});

test('Phiên làm 5: lưu tất cả hoặc không gì cả; công việc gốc giữ nguyên hạn chót', async (t) => {
  if (!need(t)) return;
  const r = await WorkSessionModel.suggest(A.user.id, ctx.task.id, INPUT, ctx.options);
  const chosen = r.sessions.map((s) => ({ startAt: new Date(s.startAt), endAt: new Date(s.endAt) }));

  // Trong lúc người dùng xem đề xuất, một phiên khác được xếp trùng giờ phiên thứ 2
  const blocker = await prisma.task.create({ data: { userId: A.user.id, title: 'Họp nhóm', startAt: chosen[1].startAt, dueAt: chosen[1].endAt } });
  await assert.rejects(WorkSessionModel.createSessions(A.user.id, ctx.task.id, { sessions: chosen }, ctx.options), (err) => {
    assert.equal(err.status, 409);
    assert.match(err.message, /Phiên 2 .*không còn trống: Trùng "Họp nhóm"/);
    assert.match(err.message, /Chưa lưu phiên nào/);
    return true;
  });
  assert.equal(await childCount(ctx.task.id), 0, 'không lưu dở dang phiên 1');
  await prisma.task.delete({ where: { id: blocker.id } });

  const saved = await WorkSessionModel.createSessions(A.user.id, ctx.task.id, { sessions: chosen }, ctx.options);
  assert.equal(saved.created.length, 3);
  assert.deepEqual(saved.created.map((s) => s.title), ['Làm bài tập lớn – phiên 1', 'Làm bài tập lớn – phiên 2', 'Làm bài tập lớn – phiên 3']);
  const parent = await prisma.task.findUnique({ where: { id: ctx.task.id } });
  assert.equal(parent.dueAt.toISOString(), ctx.task.dueAt, 'hạn chót công việc gốc không bị ghi đè');
  assert.equal(parent.startAt, null);

  // Đề xuất lần sau thấy phiên vừa lưu là giờ bận
  const again = await WorkSessionModel.suggest(A.user.id, ctx.task.id, { ...INPUT, totalMinutes: 60 }, ctx.options);
  assert.equal(again.existingSessions.length, 3);
  assert.ok(!again.sessions.some((s) => s.date === ctx.today && s.start === '09:45'));
  assert.ok(again.excluded.some((item) => item.label.includes('phiên 1')));

  // Chi tiết công việc trả về giờ của từng phiên (để giao diện hiển thị)
  const detail = (await A.get(`/api/v1/tasks/${ctx.task.id}`)).body.data;
  assert.equal(detail.subtasks.filter((s) => s.startAt).length, 3);

  // Dashboard "Việc nên học tiếp": phiên làm ngày mai (09:45) được nhắc như một phiên đã xếp giờ
  const steps = (await A.get('/api/v1/study/next-steps')).body.data;
  const sessionItem = steps.items.find((item) => item.kind === 'session' && item.title === 'Làm bài tập lớn – phiên 3');
  assert.ok(sessionItem, JSON.stringify(steps.items));
  assert.match(sessionItem.reason, /^Phiên làm/);
  assert.equal(sessionItem.action, 'Xem phiên làm');
});

test('Phiên làm 6: việc chưa có hạn chót – dùng hạn người dùng nhập và lưu vào công việc khi xác nhận', async (t) => {
  if (!need(t)) return;
  const noDue = (await A.post('/api/v1/tasks', { title: 'Đọc tài liệu' })).body.data;
  const open = await WorkSessionModel.suggest(A.user.id, noDue.id, { ...INPUT, totalMinutes: 60 }, ctx.options);
  assert.equal(open.deadlineSource, 'none');
  assert.ok(open.rules[0].includes('chưa có hạn chót'));

  const deadline = at(addDays(ctx.today, 3), '12:00');
  const withInput = await WorkSessionModel.suggest(A.user.id, noDue.id, { ...INPUT, totalMinutes: 60, deadline }, ctx.options);
  assert.equal(withInput.deadlineSource, 'input');
  const [first] = withInput.sessions;
  await WorkSessionModel.createSessions(A.user.id, noDue.id, { sessions: [{ startAt: new Date(first.startAt), endAt: new Date(first.endAt) }], deadline }, ctx.options);
  const updated = await prisma.task.findUnique({ where: { id: noDue.id } });
  assert.equal(updated.dueAt.toISOString(), deadline.toISOString());
});

test('Phiên làm 7: API kiểm tra dữ liệu, quyền và trạng thái', async (t) => {
  if (!need(t)) return;
  // B không có lịch học => không phụ thuộc cấu hình tiết học trong database
  const dueAt = new Date(Date.now() + 5 * 86400000);
  const task = (await B.post('/api/v1/tasks', { title: 'Ôn thi', dueAt: dueAt.toISOString() })).body.data;

  const ok200 = await B.get(`/api/v1/tasks/${task.id}/schedule-suggestions?totalMinutes=60&sessionMinutes=60&windowStart=07:00&windowEnd=22:00`);
  assert.equal(ok200.status, 200, JSON.stringify(ok200.body));
  assert.ok(ok200.body.data.sessions.length >= 1);
  assert.equal((await B.get(`/api/v1/tasks/${task.id}/schedule-suggestions?sessionMinutes=120&windowStart=19:00&windowEnd=20:00&totalMinutes=120`)).status, 422, 'khung giờ ngắn hơn một phiên');
  assert.equal((await A.get(`/api/v1/tasks/${task.id}/schedule-suggestions`)).status, 404, 'không xếp lịch cho việc của người khác');

  // Giờ cố định theo ngày (giờ Việt Nam) để kết quả không phụ thuộc lúc chạy test
  const session = (date, hhmm, minutes = 60) => {
    const startAt = at(date, hhmm);
    return { startAt: startAt.toISOString(), endAt: new Date(startAt.getTime() + minutes * 60000).toISOString() };
  };
  const inTwoDays = addDays(ctx.today, 2);
  const post = (sessions) => B.post(`/api/v1/tasks/${task.id}/work-sessions`, { sessions });
  assert.equal((await post([session(addDays(ctx.today, -1), '10:00')])).status, 422, 'giờ bắt đầu đã qua');
  assert.equal((await post([session(addDays(ctx.today, 8), '10:00')])).status, 422, 'kết thúc sau hạn chót');
  assert.equal((await post([session(inTwoDays, '10:00'), session(inTwoDays, '10:30')])).status, 422, 'hai phiên chồng giờ');
  assert.equal((await post([session(inTwoDays, '10:00', 300)])).status, 422, 'phiên dài quá 240 phút');
  assert.equal((await post([session(inTwoDays, '23:30')])).status, 422, 'phiên kéo qua nửa đêm');
  assert.equal(await childCount(task.id), 0);

  const created = await post([session(inTwoDays, '10:00')]);
  assert.equal(created.status, 201, JSON.stringify(created.body));

  await B.patch(`/api/v1/tasks/${task.id}`, { status: 'DONE' });
  assert.equal((await B.get(`/api/v1/tasks/${task.id}/schedule-suggestions`)).status, 400, 'việc đã xong');
  const workSession = await prisma.task.findFirst({ where: { parentId: task.id } });
  assert.equal((await B.get(`/api/v1/tasks/${workSession.id}/schedule-suggestions`)).status, 400, 'không xếp lịch cho chính một phiên');
});
