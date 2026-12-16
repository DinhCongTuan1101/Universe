/**
 * UniSchedule hiển thị phiên task đã xếp giờ (database thật): đúng ngày/giờ Việt Nam, đúng người dùng,
 * bỏ task đã xóa / chỉ có hạn chót, bộ lọc học kỳ – môn nhất quán, không hỗ trợ phiên qua nửa đêm.
 * Tự động BỎ QUA nếu chưa kết nối được MySQL.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { prisma, registeredUser, cleanup, dbAvailable } from '../helpers.js';

let ok = false;
let A;
let B;
const ctx = {};
// Tuần 08/03/2027 – 14/03/2027 (tương lai, không phụ thuộc giờ chạy test). Giờ ghi theo +07:00.
const WEEK = { from: '2027-03-08', to: '2027-03-14' };
const vn = (date, time) => `${date}T${time}:00+07:00`;

test.before(async () => {
  ok = await dbAvailable();
  if (!ok) return;
  A = await registeredUser('schtask-a');
  B = await registeredUser('schtask-b');
  const sem1 = await prisma.semester.create({ data: { userId: A.user.id, name: 'HK1' } });
  const sem2 = await prisma.semester.create({ data: { userId: A.user.id, name: 'HK2' } });
  const subject = await prisma.subject.create({ data: { userId: A.user.id, semesterId: sem1.id, name: 'Mạng máy tính', color: '#10B981' } });
  Object.assign(ctx, { sem1: sem1.id, sem2: sem2.id, subjectId: subject.id });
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
async function createTask(client, body) {
  const r = await client.post('/api/v1/tasks', body);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.data;
}
const sessions = async (client, query = {}) => {
  const r = await client.get(`/api/v1/schedules/task-sessions?${new URLSearchParams({ ...WEEK, ...query })}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.data;
};
const ids = (list) => list.map((s) => s.id).sort((a, b) => a - b);

test('Lịch task 1: phiên hiện đúng ngày/giờ Việt Nam (kể cả sau nửa đêm theo giờ UTC); task chỉ có hạn chót không hiện', async (t) => {
  if (!need(t)) return;
  ctx.evening = await createTask(A, { title: 'Ôn OSPF', startAt: vn('2027-03-10', '19:00'), dueAt: vn('2027-03-10', '20:00') });
  // 00:30 ngày 11/03 giờ VN = 17:30 ngày 10/03 giờ UTC => phải nằm ở ngày 11/03
  ctx.early = await createTask(A, { title: 'Ôn sớm', startAt: vn('2027-03-11', '00:30'), dueAt: vn('2027-03-11', '01:15') });
  ctx.deadlineOnly = await createTask(A, { title: 'Nộp báo cáo', dueAt: vn('2027-03-12', '23:00') });
  ctx.withSubject = await createTask(A, { title: 'Làm bài tập mạng', subjectId: ctx.subjectId, startAt: vn('2027-03-09', '08:00'), dueAt: vn('2027-03-09', '09:30') });

  const list = await sessions(A);
  assert.deepEqual(ids(list), ids([ctx.evening, ctx.early, ctx.withSubject]));
  const evening = list.find((s) => s.id === ctx.evening.id);
  assert.deepEqual([evening.date, evening.startTime, evening.endTime, evening.status, evening.kind], ['2027-03-10', '19:00', '20:00', 'TODO', 'task']);
  const early = list.find((s) => s.id === ctx.early.id);
  assert.deepEqual([early.date, early.startTime, early.endTime], ['2027-03-11', '00:30', '01:15']);
  assert.equal(list.find((s) => s.id === ctx.withSubject.id).subject.name, 'Mạng máy tính');

  // Ngoài khoảng ngày => không trả về
  assert.equal((await sessions(A, { from: '2027-03-15', to: '2027-03-21' })).length, 0);
});

test('Lịch task 2: bộ lọc học kỳ không làm mất task không gắn môn; bộ lọc môn chỉ giữ task đúng môn', async (t) => {
  if (!need(t)) return;
  assert.deepEqual(ids(await sessions(A, { semesterId: ctx.sem1 })), ids([ctx.evening, ctx.early, ctx.withSubject]));
  assert.deepEqual(ids(await sessions(A, { semesterId: ctx.sem2 })), ids([ctx.evening, ctx.early]), 'task gắn môn của học kỳ khác bị ẩn');
  assert.deepEqual(ids(await sessions(A, { subjectId: ctx.subjectId })), [ctx.withSubject.id]);
});

test('Lịch task 3: chỉ thấy task của mình; task DONE vẫn hiện (như UniTask), task đã xóa thì không', async (t) => {
  if (!need(t)) return;
  assert.equal((await sessions(B)).length, 0, 'người khác không thấy phiên của A');

  const done = await A.patch(`/api/v1/tasks/${ctx.early.id}`, { status: 'DONE' });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  const del = await A.del(`/api/v1/tasks/${ctx.withSubject.id}`);
  assert.ok([200, 204].includes(del.status), JSON.stringify(del.body));

  const list = await sessions(A);
  assert.deepEqual(ids(list), ids([ctx.evening, ctx.early]));
  assert.equal(list.find((s) => s.id === ctx.early.id).status, 'DONE');
});

test('Lịch task 4: không cho phiên qua nửa đêm hoặc quá 4 giờ – báo lỗi rõ ràng, không lưu', async (t) => {
  if (!need(t)) return;
  const cross = await A.post('/api/v1/tasks', { title: 'Thức khuya', startAt: vn('2027-03-10', '23:30'), dueAt: vn('2027-03-11', '00:30') });
  assert.equal(cross.status, 422, JSON.stringify(cross.body));
  assert.match(cross.body.message, /nửa đêm/);

  const moved = await A.patch(`/api/v1/tasks/${ctx.evening.id}`, { dueAt: vn('2027-03-11', '01:00') });
  assert.equal(moved.status, 422, JSON.stringify(moved.body));
  const tooLong = await A.patch(`/api/v1/tasks/${ctx.evening.id}`, { startAt: vn('2027-03-10', '08:00') });
  assert.equal(tooLong.status, 422, JSON.stringify(tooLong.body));
  assert.match(tooLong.body.message, /4 giờ/);
  const after = await prisma.task.findUnique({ where: { id: ctx.evening.id } });
  assert.equal(after.dueAt.toISOString(), new Date(vn('2027-03-10', '20:00')).toISOString(), 'không lưu thay đổi sai');
});

test('Lịch task 5: đổi giờ và bỏ lịch phiên => lần tải lại phản ánh đúng', async (t) => {
  if (!need(t)) return;
  const moved = await A.patch(`/api/v1/tasks/${ctx.evening.id}`, { startAt: vn('2027-03-13', '14:00'), dueAt: vn('2027-03-13', '15:30') });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  let item = (await sessions(A)).find((s) => s.id === ctx.evening.id);
  assert.deepEqual([item.date, item.startTime, item.endTime], ['2027-03-13', '14:00', '15:30']);

  const cleared = await A.patch(`/api/v1/tasks/${ctx.evening.id}`, { startAt: null });
  assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
  assert.equal(cleared.body.data.startAt, null);
  assert.equal(new Date(cleared.body.data.dueAt).toISOString(), new Date(vn('2027-03-13', '15:30')).toISOString(), 'giữ giờ kết thúc làm hạn chót');
  item = (await sessions(A)).find((s) => s.id === ctx.evening.id);
  assert.equal(item, undefined, 'bỏ lịch => không còn trên UniSchedule');
});

test('Lịch task 6: phiên làm tạo từ "Xếp lịch làm" là việc con – hiện trên lịch, mất khi việc cha bị xóa', async (t) => {
  if (!need(t)) return;
  const parent = await createTask(A, { title: 'Đồ án', dueAt: vn('2027-03-20', '23:00') });
  const child = await A.post(`/api/v1/tasks/${parent.id}/subtasks`, { items: [{ title: 'Đồ án – phiên 1' }] });
  assert.equal(child.status, 201, JSON.stringify(child.body));
  const childId = (await prisma.task.findFirst({ where: { parentId: parent.id } })).id;
  await prisma.task.update({ where: { id: childId }, data: { startAt: new Date(vn('2027-03-12', '19:00')), dueAt: new Date(vn('2027-03-12', '20:30')) } });
  let item = (await sessions(A)).find((s) => s.id === childId);
  assert.equal(item.kind, 'work');

  await A.del(`/api/v1/tasks/${parent.id}`);
  item = (await sessions(A)).find((s) => s.id === childId);
  assert.equal(item, undefined);
});
