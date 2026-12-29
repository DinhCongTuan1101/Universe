/**
 * Luồng UniQuiz → UniTask → UniSchedule trên database thật (KHÔNG dùng AI):
 * task ôn chưa xếp giờ hiện ở khu vực chờ trên UniSchedule, xếp giờ chuyển task từ danh sách chờ lên lịch,
 * phiên con của task ôn vẫn là phiên ôn, bỏ lịch đưa task quay lại, quyền / bộ lọc / múi giờ UTC+7,
 * và tìm giờ trống khi bảng tiết học chưa có giờ (chỉ chặn NGÀY có buổi học thiếu giờ).
 * Tự động BỎ QUA nếu chưa kết nối được MySQL.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { prisma, registeredUser, cleanup, dbAvailable } from '../helpers.js';
import { FreeTimeModel } from '../../models/freeTimeModel.js';
import { WorkSessionModel } from '../../models/workSessionModel.js';
import { todayVN } from '../../utils/dates.js';
import { addDays, vnDateTime, timeToMinutes } from '../../utils/freeTime.js';

let ok = false;
let A;
let B;
const ctx = {};

const at = (date, hhmm) => vnDateTime(date, timeToMinutes(hhmm));
const iso = (date, hhmm) => at(date, hhmm).toISOString();
const weekday = (date) => ((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7) + 1; // T2 = 1 … CN = 7
const TF = (topic, n) => ({ type: 'TRUE_FALSE', content: `${topic} – câu ${n}?`, correctAnswer: true, topic });
// Tiết 1–3 có giờ (chỉ dùng khi truyền thẳng vào Model) => bận 06:45–09:40
const TIMES = [
  { periodNumber: 1, startTime: '07:00', endTime: '07:45' },
  { periodNumber: 2, startTime: '07:50', endTime: '08:35' },
  { periodNumber: 3, startTime: '08:40', endTime: '09:25' },
];
const NO_TIMES = TIMES.map((period) => ({ ...period, startTime: null, endTime: null }));

test.before(async () => {
  ok = await dbAvailable();
  if (!ok) return;
  A = await registeredUser('revsch-a');
  B = await registeredUser('revsch-b');
  const today = todayVN();
  Object.assign(ctx, { today, d2: addDays(today, 2), d3: addDays(today, 3), d4: addDays(today, 4), dClass: addDays(today, 5), d6: addDays(today, 6), d8: addDays(today, 8) });

  const sem1 = await prisma.semester.create({ data: { userId: A.user.id, name: 'HK1' } });
  const sem2 = await prisma.semester.create({ data: { userId: A.user.id, name: 'HK2' } });
  const s1 = await prisma.subject.create({ data: { userId: A.user.id, semesterId: sem1.id, name: 'Mạng máy tính', color: '#10B981' } });
  const s2 = await prisma.subject.create({ data: { userId: A.user.id, semesterId: sem2.id, name: 'Cơ sở dữ liệu', color: '#F59E0B' } });
  Object.assign(ctx, { sem1: sem1.id, sem2: sem2.id, s1: s1.id, s2: s2.id });

  // Bộ câu hỏi gắn môn S1 (HK1), môn S2 (HK2) và không gắn môn
  const set = async (title, subjectId, topics) => {
    const r = await A.post('/api/v1/quiz/sets', { title, subjectId, questions: topics.flatMap((topic) => [TF(topic, 1), TF(topic, 2)]) });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body.data;
  };
  ctx.q1 = await set('Ôn mạng', s1.id, ['Định tuyến', 'Chuyển mạch', 'Địa chỉ IP', 'DNS', 'TCP', 'UDP', 'Nửa đêm', 'Trùng lịch']);
  ctx.q2 = await set('Ôn CSDL', s2.id, ['Chuẩn hóa']);
  ctx.q3 = await set('Ôn chung', null, ['Kỹ năng mềm']);

  // Lịch học CHỈ vào ngày dClass (tiết 1–3)
  const cls = await A.post('/api/v1/schedules/subjects', { name: 'Lịch học thử', periods: [{ startDate: ctx.dClass, endDate: ctx.dClass, sessions: [{ dayOfWeek: weekday(ctx.dClass), startPeriod: 1, endPeriod: 3 }] }] });
  assert.equal(cls.status, 201, JSON.stringify(cls.body));
  assert.equal(await prisma.classMeeting.count({ where: { userId: A.user.id } }), 1, 'đúng 1 buổi học');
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

async function createReview(client, items) {
  const r = await client.post('/api/v1/study/review-tasks', { items });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.data;
}
async function waiting(client = A, query = {}) {
  const r = await client.get(`/api/v1/schedules/unscheduled-reviews?${new URLSearchParams(query)}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.data;
}
const waitingIds = async (query) => (await waiting(A, query)).items.map((item) => item.id);
async function sessions(from, to, query = {}, client = A) {
  const r = await client.get(`/api/v1/schedules/task-sessions?${new URLSearchParams({ from, to, ...query })}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.data;
}
const rangeSessions = () => sessions(ctx.today, addDays(ctx.today, 13));

// ---------------------------------------------------------------- 1–4: task ôn hiện ở danh sách chờ / trên lịch
test('Lịch ôn 1: làm quiz → chủ đề cần ôn → tạo task "Chưa xếp giờ" → xuất hiện trong danh sách chờ, không nằm trên lịch', async (t) => {
  if (!need(t)) return;
  const start = (await A.post(`/api/v1/quiz/sets/${ctx.q1.id}/attempts`, { mode: 'MOCK', shuffle: false })).body.data;
  const answers = start.questions.map((q) => ({ questionId: q.id, answer: false })); // sai hết
  assert.equal((await A.post(`/api/v1/quiz/attempts/${start.attempt.id}/submit`, { answers })).status, 200);
  const suggestion = (await A.get(`/api/v1/study/review-suggestions?setId=${ctx.q1.id}`)).body.data.suggestions.find((s) => s.topic === 'Định tuyến');
  assert.ok(suggestion, 'chủ đề sai 2/2 là cần ôn');

  const result = await createReview(A, [{ quizSetId: ctx.q1.id, topic: 'Định tuyến', plan: 'NONE' }]);
  assert.deepEqual(result.summary, { scheduled: 0, unscheduled: 1, skipped: 0 });
  ctx.noDue = result.created[0];
  assert.equal(ctx.noDue.startAt, null);
  assert.equal(ctx.noDue.dueAt, null);

  const list = await waiting();
  const item = list.items.find((i) => i.id === ctx.noDue.id);
  assert.ok(item, 'task ôn chưa xếp giờ hiện ở danh sách chờ');
  assert.equal(item.reviewTopic, 'Định tuyến');
  assert.equal(item.subject.name, 'Mạng máy tính');
  assert.equal(item.quizSet.id, ctx.q1.id);
  assert.equal(item.dueAt, null);
  assert.equal(list.total, list.items.length);
  assert.ok(!(await rangeSessions()).some((s) => s.id === ctx.noDue.id), 'không tự gán giờ => không nằm trên lịch');
});

test('Lịch ôn 2: task ôn chỉ có hạn chót (chưa có startAt) cũng nằm trong danh sách chờ, không bị gán giờ giả', async (t) => {
  if (!need(t)) return;
  const dueAt = iso(ctx.d8, '23:00');
  const result = await createReview(A, [{ quizSetId: ctx.q1.id, topic: 'Chuyển mạch', plan: 'NONE', dueAt }]);
  ctx.withDue = result.created[0];
  const item = (await waiting()).items.find((i) => i.id === ctx.withDue.id);
  assert.equal(new Date(item.dueAt).toISOString(), dueAt);
  assert.equal(item.overdue, false);
  const saved = await prisma.task.findUnique({ where: { id: ctx.withDue.id } });
  assert.equal(saved.startAt, null);
  // Danh sách chờ sắp theo hạn chót: task có hạn đứng trước task không có hạn
  const ids = await waitingIds();
  assert.ok(ids.indexOf(ctx.withDue.id) < ids.indexOf(ctx.noDue.id));
});

test('Lịch ôn 3: tạo task ôn có đủ giờ (tự chọn) → đúng ngày, đúng giờ Việt Nam trên lịch, là phiên ôn', async (t) => {
  if (!need(t)) return;
  const result = await createReview(A, [{ quizSetId: ctx.q1.id, topic: 'Địa chỉ IP', plan: 'MANUAL', startAt: iso(ctx.d3, '19:00'), dueAt: iso(ctx.d3, '20:00') }]);
  assert.deepEqual(result.summary, { scheduled: 1, unscheduled: 0, skipped: 0 });
  ctx.manual = result.created[0];
  const item = (await rangeSessions()).find((s) => s.id === ctx.manual.id);
  assert.deepEqual([item.date, item.startTime, item.endTime, item.kind, item.reviewTopic], [ctx.d3, '19:00', '20:00', 'review', 'Địa chỉ IP']);
  assert.equal(item.subject.color, '#10B981', 'giữ màu môn học');
  assert.ok(!(await waitingIds()).includes(ctx.manual.id), 'đã xếp giờ => không ở danh sách chờ');
});

test('Lịch ôn 4: task ôn CŨ (tạo trước khi có tính năng, không qua plan) vẫn tự hiện trong danh sách chờ', async (t) => {
  if (!need(t)) return;
  const legacy = await prisma.task.create({
    data: { userId: A.user.id, title: 'Ôn: DNS – Ôn mạng (cũ)', quizSetId: ctx.q1.id, reviewTopic: 'DNS', subjectId: ctx.s1, status: 'IN_PROGRESS', createdAt: new Date('2026-01-05T03:00:00Z') },
  });
  ctx.legacy = legacy;
  assert.ok((await waitingIds()).includes(legacy.id));
  const after = await prisma.task.findUnique({ where: { id: legacy.id } });
  assert.equal(after.startAt, null, 'không tự tạo lịch cho task cũ');
});

// ---------------------------------------------------------------- 5–7: xếp giờ từ Schedule, phiên con, bỏ lịch
test('Lịch ôn 5: xếp giờ từ Schedule → task rời danh sách chờ, phiên con lên lịch là phiên ôn; hạn chót gốc giữ nguyên', async (t) => {
  if (!need(t)) return;
  const r = await A.post(`/api/v1/tasks/${ctx.withDue.id}/work-sessions`, { sessions: [{ startAt: iso(ctx.d4, '19:00'), endAt: iso(ctx.d4, '20:00') }] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  ctx.child1 = r.body.data.created[0];
  assert.ok(!(await waitingIds()).includes(ctx.withDue.id), 'đã có phiên hợp lệ => không còn chờ');

  const item = (await rangeSessions()).find((s) => s.id === ctx.child1.id);
  assert.deepEqual([item.date, item.startTime, item.endTime, item.kind, item.reviewTopic, item.parentId], [ctx.d4, '19:00', '20:00', 'review', 'Chuyển mạch', ctx.withDue.id]);
  const parent = await prisma.task.findUnique({ where: { id: ctx.withDue.id } });
  assert.equal(parent.dueAt.toISOString(), iso(ctx.d8, '23:00'), 'không ghi đè hạn chót gốc');
  assert.equal(parent.startAt, null);
});

test('Lịch ôn 6: nhiều phiên con cho một task ôn → lịch chỉ có các phiên, không hiện trùng task cha', async (t) => {
  if (!need(t)) return;
  const r = await A.post(`/api/v1/tasks/${ctx.noDue.id}/work-sessions`, {
    sessions: [
      { startAt: iso(ctx.d2, '19:00'), endAt: iso(ctx.d2, '20:00') },
      { startAt: iso(ctx.d6, '19:00'), endAt: iso(ctx.d6, '20:00') },
    ],
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  ctx.children = r.body.data.created;
  const list = await rangeSessions();
  const forTask = list.filter((s) => s.parentId === ctx.noDue.id || s.id === ctx.noDue.id);
  assert.deepEqual(forTask.map((s) => s.id).sort(), ctx.children.map((c) => c.id).sort(), 'chỉ phiên con, không có task cha');
  assert.ok(forTask.every((s) => s.kind === 'review'));
  assert.equal(new Set(list.map((s) => s.id)).size, list.length, 'không id nào lặp');
  assert.ok(!(await waitingIds()).includes(ctx.noDue.id));
});

test('Lịch ôn 7: bỏ lịch phiên → task ôn quay lại danh sách chờ khi không còn phiên nào khác', async (t) => {
  if (!need(t)) return;
  // Xóa 1/2 phiên => vẫn còn phiên khác => chưa quay lại
  assert.ok([200, 204].includes((await A.del(`/api/v1/tasks/${ctx.children[0].id}`)).status));
  assert.ok(!(await waitingIds()).includes(ctx.noDue.id));
  // Bỏ lịch phiên còn lại (xóa giờ bắt đầu) => không còn phiên hợp lệ => quay lại
  assert.equal((await A.patch(`/api/v1/tasks/${ctx.children[1].id}`, { startAt: null })).status, 200);
  assert.ok((await waitingIds()).includes(ctx.noDue.id), 'quay lại danh sách chờ');
  assert.ok(!(await rangeSessions()).some((s) => s.parentId === ctx.noDue.id));

  // Task ôn tự là một phiên: bỏ lịch => quay lại danh sách chờ, giữ giờ kết thúc làm hạn ôn
  assert.equal((await A.patch(`/api/v1/tasks/${ctx.manual.id}`, { startAt: null })).status, 200);
  const item = (await waiting()).items.find((i) => i.id === ctx.manual.id);
  assert.equal(new Date(item.dueAt).toISOString(), iso(ctx.d3, '20:00'));

  // Phiên con đã qua mà chưa làm => task cần xếp lại (quay lại danh sách chờ, ghi số phiên cũ)
  const past = await prisma.task.create({ data: { userId: A.user.id, title: 'Ôn: TCP', quizSetId: ctx.q1.id, reviewTopic: 'TCP' } });
  await prisma.task.create({ data: { userId: A.user.id, parentId: past.id, title: 'Ôn: TCP – phiên 1', startAt: new Date(Date.now() - 3 * 3600000), dueAt: new Date(Date.now() - 2 * 3600000) } });
  const pastItem = (await waiting()).items.find((i) => i.id === past.id);
  assert.equal(pastItem.pastSessions, 1);
  ctx.past = past;
});

// ---------------------------------------------------------------- 8–10: DONE / xóa, quyền, bộ lọc
test('Lịch ôn 8: task ôn đã hoàn thành hoặc đã xóa không có trong danh sách chờ; task thường không lẫn vào', async (t) => {
  if (!need(t)) return;
  assert.equal((await A.patch(`/api/v1/tasks/${ctx.legacy.id}`, { status: 'DONE' })).status, 200);
  assert.ok([200, 204].includes((await A.del(`/api/v1/tasks/${ctx.past.id}`)).status));
  const plain = await A.post('/api/v1/tasks', { title: 'Việc thường không có giờ' });
  const ids = await waitingIds();
  assert.ok(!ids.includes(ctx.legacy.id), 'DONE');
  assert.ok(!ids.includes(ctx.past.id), 'đã xóa');
  assert.ok(!ids.includes(plain.body.data.id), 'task thường không phải task ôn');
});

test('Lịch ôn 9: người dùng B không xem / sửa / xếp giờ được task ôn của A', async (t) => {
  if (!need(t)) return;
  assert.deepEqual(await waiting(B), { items: [], total: 0 });
  assert.equal((await sessions(ctx.today, addDays(ctx.today, 13), {}, B)).length, 0);
  const id = ctx.noDue.id;
  assert.equal((await B.get(`/api/v1/tasks/${id}`)).status, 404);
  assert.equal((await B.patch(`/api/v1/tasks/${id}`, { title: 'Sửa trộm' })).status, 404);
  assert.equal((await B.post(`/api/v1/tasks/${id}/work-sessions`, { sessions: [{ startAt: iso(ctx.d6, '21:00'), endAt: iso(ctx.d6, '21:30') }] })).status, 404);
  assert.equal((await B.del(`/api/v1/tasks/${id}`)).status, 404);
  assert.equal((await B.post('/api/v1/study/review-tasks', { items: [{ quizSetId: ctx.q1.id, topic: 'UDP', plan: 'NONE' }] })).status, 404, 'bộ câu hỏi của A');
  assert.equal((await A.get(`/api/v1/tasks/${id}`)).body.data.title.startsWith('Ôn: Định tuyến'), true, 'không bị sửa');
});

test('Lịch ôn 10: lọc theo môn học và học kỳ giống lịch (task không gắn môn luôn hiện khi lọc học kỳ)', async (t) => {
  if (!need(t)) return;
  const [csdl, chung] = (await createReview(A, [
    { quizSetId: ctx.q2.id, topic: 'Chuẩn hóa', plan: 'NONE' },
    { quizSetId: ctx.q3.id, topic: 'Kỹ năng mềm', plan: 'NONE' },
  ])).created;
  const all = await waitingIds();
  assert.ok([ctx.noDue.id, csdl.id, chung.id].every((id) => all.includes(id)));

  const bySubject = await waitingIds({ subjectId: ctx.s2 });
  assert.deepEqual(bySubject, [csdl.id], 'chỉ task đúng môn');
  const sem1 = await waitingIds({ semesterId: ctx.sem1 });
  assert.ok(sem1.includes(ctx.noDue.id) && sem1.includes(chung.id) && !sem1.includes(csdl.id), 'ẩn task gắn môn học kỳ khác, giữ task không gắn môn');
  const sem2 = await waitingIds({ semesterId: ctx.sem2 });
  assert.ok(sem2.includes(csdl.id) && sem2.includes(chung.id) && !sem2.includes(ctx.noDue.id));
  assert.equal((await A.get('/api/v1/schedules/unscheduled-reviews?subjectId=abc')).status, 422);
});

// ---------------------------------------------------------------- 11–12: giờ trống khi thiếu giờ tiết, trùng lịch
test('Lịch ôn 11: bảng tiết học chưa có giờ nhưng có ngày không học → vẫn tìm được giờ trống hợp lệ ở các ngày đó', async (t) => {
  if (!need(t)) return;
  const now = at(ctx.today, '05:00');
  const params = { days: 7, windowStart: '07:00', windowEnd: '12:00', duration: 60, perDay: 1 };
  const free = await FreeTimeModel.getFreeSlots(A.user.id, params, { classPeriods: NO_TIMES, now });
  assert.equal(free.status, 'OK', JSON.stringify(free.notes));
  assert.deepEqual(free.blockedDates, [ctx.dClass], 'chỉ chặn ngày có buổi học thiếu giờ');
  assert.ok(free.slots.length >= 5);
  assert.ok(!free.slots.some((slot) => slot.date === ctx.dClass), 'không đề xuất vào ngày có nguy cơ trùng lịch');
  assert.match(free.notes.join(' '), /không đoán giờ học/);

  // Mọi ngày trong khoảng tìm đều có buổi học thiếu giờ => MISSING_PERIOD_TIMES + hướng dẫn
  const onlyClassDay = await FreeTimeModel.getFreeSlots(A.user.id, { ...params, days: 1 }, { classPeriods: NO_TIMES, now: at(ctx.dClass, '05:00') });
  assert.equal(onlyClassDay.status, 'MISSING_PERIOD_TIMES');
  assert.equal(onlyClassDay.slots.length, 0);
  assert.match(onlyClassDay.notes[0], /Cấu hình tiết học/);

  // Xếp phiên làm cho task ôn: bỏ qua đúng ngày có buổi học thiếu giờ
  const suggest = await WorkSessionModel.suggest(A.user.id, ctx.noDue.id, { totalMinutes: 60, sessionMinutes: 60, windowStart: '07:00', windowEnd: '12:00', perDay: 1 }, { classPeriods: NO_TIMES, now: at(ctx.dClass, '05:00') });
  assert.equal(suggest.status, 'OK', JSON.stringify(suggest.notes));
  assert.ok(suggest.sessions.length && suggest.sessions.every((s) => s.date !== ctx.dClass));
  assert.deepEqual(suggest.blockedDates, [ctx.dClass]);

  // API với bảng tiết học thật: tự chọn giờ vào ngày KHÔNG có buổi học => lưu được (kiểm tra xung đột đầy đủ)
  const ok2 = await createReview(A, [{ quizSetId: ctx.q1.id, topic: 'UDP', plan: 'MANUAL', startAt: iso(ctx.d6, '07:30'), dueAt: iso(ctx.d6, '08:30') }]);
  assert.equal(ok2.summary.scheduled, 1, JSON.stringify(ok2.skipped));
  ctx.udp = ok2.created[0];
});

test('Lịch ôn 12: không cho xếp trùng buổi học hoặc phiên đã có (server kiểm tra lại trước khi lưu)', async (t) => {
  if (!need(t)) return;
  // Trùng phiên ôn UDP vừa tạo
  const clash = await createReview(A, [{ quizSetId: ctx.q1.id, topic: 'Trùng lịch', plan: 'MANUAL', startAt: iso(ctx.d6, '08:00'), dueAt: iso(ctx.d6, '09:00') }]);
  assert.deepEqual(clash.summary, { scheduled: 0, unscheduled: 0, skipped: 1 });
  assert.match(clash.skipped[0].reason, /không còn trống/);

  // Trùng buổi học ngày dClass 08:00: bảng tiết thật thiếu giờ => từ chối vì không kiểm tra được; có giờ => trùng buổi học
  const onClass = await createReview(A, [{ quizSetId: ctx.q1.id, topic: 'Trùng lịch', plan: 'MANUAL', startAt: iso(ctx.dClass, '08:00'), dueAt: iso(ctx.dClass, '09:00') }]);
  assert.equal(onClass.created.length, 0);
  assert.match(onClass.skipped[0].reason, /không còn trống: (Trùng buổi học|Ngày .* chưa cấu hình giờ)/);

  // Bảng tiết có giờ (truyền vào Model): phiên làm trùng buổi học 06:45–09:40 => 409, không lưu gì
  const before = await prisma.task.count({ where: { parentId: ctx.noDue.id } });
  await assert.rejects(
    WorkSessionModel.createSessions(A.user.id, ctx.noDue.id, { sessions: [{ startAt: at(ctx.dClass, '09:00'), endAt: at(ctx.dClass, '10:00') }] }, { classPeriods: TIMES }),
    (err) => err.status === 409 && /Trùng buổi học/.test(err.message)
  );
  assert.equal(await prisma.task.count({ where: { parentId: ctx.noDue.id } }), before);
  // Ngay sau giờ đệm thì được
  const saved = await WorkSessionModel.createSessions(A.user.id, ctx.noDue.id, { sessions: [{ startAt: at(ctx.dClass, '09:45'), endAt: at(ctx.dClass, '10:45') }] }, { classPeriods: TIMES });
  assert.equal(saved.created.length, 1);

  // Đã chọn xếp lịch nhưng không gửi giờ => 422, KHÔNG âm thầm lưu task thiếu giờ
  const count = await prisma.task.count({ where: { userId: A.user.id } });
  const silent = await A.post('/api/v1/study/review-tasks', { items: [{ quizSetId: ctx.q1.id, topic: 'Trùng lịch', plan: 'SLOT' }] });
  assert.equal(silent.status, 422, JSON.stringify(silent.body));
  assert.equal(await prisma.task.count({ where: { userId: A.user.id } }), count);
});

// ---------------------------------------------------------------- 13–15: chống trùng, task thường, múi giờ
test('Lịch ôn 13: bấm lưu nhiều lần cùng lúc không tạo trùng task ôn', async (t) => {
  if (!need(t)) return;
  const body = { items: [{ quizSetId: ctx.q1.id, topic: 'nua dem', plan: 'NONE' }] };
  const results = await Promise.all([1, 2, 3].map(() => A.post('/api/v1/study/review-tasks', body)));
  const created = results.flatMap((r) => r.body.data.created);
  const skipped = results.flatMap((r) => r.body.data.skipped);
  assert.equal(created.length, 1);
  assert.equal(skipped.length, 2);
  assert.ok(skipped.every((item) => item.taskId === created[0].id));
  ctx.midnightTask = created[0];
});

test('Lịch ôn 14: task thường chỉ có hạn chót giữ nguyên hành vi (không lên lịch, không vào danh sách chờ ôn)', async (t) => {
  if (!need(t)) return;
  const dueAt = iso(ctx.d8, '17:00');
  const plain = (await A.post('/api/v1/tasks', { title: 'Nộp báo cáo', dueAt })).body.data;
  assert.equal(plain.startAt, null);
  assert.equal(new Date(plain.dueAt).toISOString(), dueAt);
  assert.ok(!(await rangeSessions()).some((s) => s.id === plain.id));
  assert.ok(!(await waitingIds()).includes(plain.id));
  // Xếp phiên làm: phiên là việc con loại "work", hạn chót giữ nguyên
  const r = await A.post(`/api/v1/tasks/${plain.id}/work-sessions`, { sessions: [{ startAt: iso(ctx.d8, '13:00'), endAt: iso(ctx.d8, '14:00') }] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const child = (await sessions(ctx.d8, ctx.d8)).find((s) => s.id === r.body.data.created[0].id);
  assert.equal(child.kind, 'work');
  assert.equal(child.reviewTopic, null);
  assert.equal((await prisma.task.findUnique({ where: { id: plain.id } })).dueAt.toISOString(), dueAt);
});

test('Lịch ôn 15: múi giờ UTC+7 – phiên 00:15 nằm đúng ngày VN; kết thúc 24:00 hợp lệ; qua nửa đêm bị từ chối', async (t) => {
  if (!need(t)) return;
  // 00:15–01:00 ngày d4 giờ VN = 17:15 ngày hôm trước theo UTC => phải hiện ở d4
  const early = await A.post(`/api/v1/tasks/${ctx.midnightTask.id}/work-sessions`, { sessions: [{ startAt: iso(ctx.d4, '00:15'), endAt: iso(ctx.d4, '01:00') }] });
  assert.equal(early.status, 201, JSON.stringify(early.body));
  const earlyItem = (await sessions(ctx.d4, ctx.d4)).find((s) => s.id === early.body.data.created[0].id);
  assert.deepEqual([earlyItem.date, earlyItem.startTime, earlyItem.endTime], [ctx.d4, '00:15', '01:00']);
  assert.ok(!(await sessions(addDays(ctx.d4, -1), addDays(ctx.d4, -1))).some((s) => s.id === earlyItem.id), 'không lệch sang ngày UTC');

  // 23:00–24:00 (kết thúc 00:00 hôm sau) là phiên trong ngày, không phải "qua nửa đêm"
  const late = await createReview(A, [{ quizSetId: ctx.q1.id, topic: 'TCP', plan: 'MANUAL', startAt: iso(ctx.d2, '23:00'), dueAt: iso(addDays(ctx.d2, 1), '00:00') }]);
  assert.equal(late.summary.scheduled, 1, JSON.stringify(late.skipped));
  const lateItem = (await sessions(ctx.d2, addDays(ctx.d2, 1))).find((s) => s.id === late.created[0].id);
  assert.deepEqual([lateItem.date, lateItem.startTime, lateItem.endTime, lateItem.crossesMidnight], [ctx.d2, '23:00', '24:00', false]);
  // Sửa task trong UniTask vẫn chấp nhận kết thúc 24:00
  assert.equal((await A.patch(`/api/v1/tasks/${late.created[0].id}`, { startAt: iso(ctx.d2, '23:15'), dueAt: iso(addDays(ctx.d2, 1), '00:00') })).status, 200);

  // 23:30–00:30 thực sự qua nửa đêm => bỏ qua kèm lý do, không lưu
  const cross = await createReview(A, [{ quizSetId: ctx.q1.id, topic: 'Trùng lịch', plan: 'MANUAL', startAt: iso(ctx.d3, '23:30'), dueAt: iso(addDays(ctx.d3, 1), '00:30') }]);
  assert.equal(cross.created.length, 0);
  assert.match(cross.skipped[0].reason, /trong một ngày/);
  const crossWork = await A.post(`/api/v1/tasks/${ctx.midnightTask.id}/work-sessions`, { sessions: [{ startAt: iso(ctx.d3, '23:30'), endAt: iso(addDays(ctx.d3, 1), '00:30') }] });
  assert.equal(crossWork.status, 422, JSON.stringify(crossWork.body));
});
