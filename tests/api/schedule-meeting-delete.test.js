/**
 * UniSchedule – xóa thủ công MỘT buổi học cụ thể, trên database MySQL thật.
 * Quy tắc: chỉ xóa đúng dòng ClassMeeting đó; lịch lặp (ClassSession), môn học, buổi khác và công việc liên quan
 * phải còn nguyên (công việc chỉ bỏ liên kết với buổi). Không xóa được buổi của người khác.
 * Tự động BỎ QUA nếu chưa kết nối được MySQL.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { prisma, registeredUser, cleanup, dbAvailable } from '../helpers.js';

let ok = false;
let S; // chủ lịch học
let O; // người dùng khác
const ctx = {};

test.before(async () => {
  ok = await dbAvailable();
  if (!ok) return;
  S = await registeredUser('meeting-s');
  O = await registeredUser('meeting-o');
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

const FROM = '2027-01-11'; // Thứ 2
const TO = '2027-01-24';

async function listMeetings(client) {
  const res = await client.get(`/api/v1/schedules/meetings?from=${FROM}&to=${TO}`);
  assert.equal(res.status, 200);
  return res.body.data;
}

test('Xóa buổi học 1: chuẩn bị môn có lịch lặp Thứ 2 + Thứ 4 trong 2 tuần (4 buổi)', async (t) => {
  if (!need(t)) return;
  const created = await S.post('/api/v1/schedules/subjects', {
    name: 'Cơ sở dữ liệu',
    periods: [
      {
        startDate: FROM,
        endDate: TO,
        sessions: [
          { dayOfWeek: 1, startPeriod: 1, endPeriod: 3, room: 'A1-101' },
          { dayOfWeek: 3, startPeriod: 4, endPeriod: 6, room: 'A1-102' },
        ],
      },
    ],
  });
  assert.equal(created.status, 201);
  ctx.subjectId = created.body.data.id;

  const meetings = await listMeetings(S);
  assert.deepEqual(meetings.map((m) => m.date), ['2027-01-11', '2027-01-13', '2027-01-18', '2027-01-20']);
  ctx.target = meetings[0]; // Thứ 2, 11/01 – buổi sẽ bị xóa
  ctx.cancelled = meetings[1]; // Thứ 4, 13/01 – đánh dấu nghỉ, phải giữ nguyên trạng thái
  ctx.allIds = meetings.map((m) => m.id);
  ctx.sessionCount = await prisma.classSession.count({ where: { period: { subjectId: ctx.subjectId } } });
  assert.equal(ctx.sessionCount, 2);

  // Dữ liệu liên quan tới buổi sẽ xóa: một công việc và một ghi chú
  const task = await S.post('/api/v1/tasks', { title: 'Chuẩn bị bài chương 2', subjectId: ctx.subjectId, classMeetingId: ctx.target.id });
  assert.equal(task.status, 201);
  ctx.taskId = task.body.data.id;
  assert.equal((await S.patch(`/api/v1/schedules/meetings/${ctx.target.id}`, { note: 'Mang laptop' })).status, 200);

  // "Đánh dấu nghỉ" một buổi khác
  const cancel = await S.patch(`/api/v1/schedules/meetings/${ctx.cancelled.id}`, { status: 'CANCELLED' });
  assert.equal(cancel.body.data.status, 'CANCELLED');
});

test('Xóa buổi học 2: không có quyền xóa buổi của người khác; id sai định dạng bị từ chối', async (t) => {
  if (!need(t)) return;
  const res = await O.del(`/api/v1/schedules/meetings/${ctx.target.id}`);
  assert.equal(res.status, 404, 'người khác không thấy được buổi học này');
  assert.ok(await prisma.classMeeting.findUnique({ where: { id: ctx.target.id } }), 'buổi học vẫn còn');

  assert.equal((await S.del('/api/v1/schedules/meetings/abc')).status, 422);
  assert.equal((await S.del('/api/v1/schedules/meetings/0')).status, 422);
});

test('Xóa buổi học 3: xóa đúng một buổi – các buổi khác, lịch lặp, môn học và công việc còn nguyên', async (t) => {
  if (!need(t)) return;
  const res = await S.del(`/api/v1/schedules/meetings/${ctx.target.id}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.data.keptTaskCount, 1);
  assert.match(res.body.message, /1 công việc/);

  // Chỉ mất đúng buổi đã chọn
  const after = await listMeetings(S);
  const expectedIds = ctx.allIds.filter((id) => id !== ctx.target.id);
  assert.deepEqual(after.map((m) => m.id), expectedIds);
  assert.deepEqual(after.map((m) => m.date), ['2027-01-13', '2027-01-18', '2027-01-20'], 'Thứ 2 tuần sau (18/01) vẫn còn');
  assert.equal(after.find((m) => m.id === ctx.cancelled.id).status, 'CANCELLED', 'trạng thái nghỉ của buổi khác giữ nguyên');

  // Lịch lặp và môn học không bị đụng tới
  assert.equal(await prisma.classSession.count({ where: { period: { subjectId: ctx.subjectId } } }), ctx.sessionCount);
  const subject = await S.get(`/api/v1/schedules/subjects/${ctx.subjectId}`);
  assert.equal(subject.status, 200);
  assert.equal(subject.body.data.periods[0].sessions.length, 2);

  // Công việc được giữ lại, chỉ bỏ liên kết với buổi học
  const task = await prisma.task.findUnique({ where: { id: ctx.taskId } });
  assert.ok(task, 'công việc không bị xóa');
  assert.equal(task.deletedAt, null);
  assert.equal(task.classMeetingId, null);
  assert.equal(task.subjectId, ctx.subjectId, 'vẫn gắn với môn học');

  // Có ghi lịch sử hoạt động
  const log = await prisma.activityLog.findFirst({ where: { userId: S.user.id, action: 'schedule.meeting_delete' } });
  assert.ok(log);
});

test('Xóa buổi học 4: buổi đã xóa không mở/xóa lại được', async (t) => {
  if (!need(t)) return;
  assert.equal((await S.get(`/api/v1/schedules/meetings/${ctx.target.id}`)).status, 404);
  assert.equal((await S.del(`/api/v1/schedules/meetings/${ctx.target.id}`)).status, 404);
});

test('Xóa buổi học 5: buổi không có dữ liệu liên quan => thông báo ngắn, keptTaskCount = 0', async (t) => {
  if (!need(t)) return;
  const meetings = await listMeetings(S);
  const plain = meetings.find((m) => m.date === '2027-01-20');
  const res = await S.del(`/api/v1/schedules/meetings/${plain.id}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.data.keptTaskCount, 0);
  assert.equal(res.body.message, 'Đã xóa buổi học');
  assert.equal((await listMeetings(S)).length, 2);
});

test('Xóa buổi học 6: môn đã vào Thùng rác => không xóa buổi, báo lỗi rõ ràng', async (t) => {
  if (!need(t)) return;
  const meetings = await listMeetings(S);
  const remaining = meetings[0];
  assert.equal((await S.del(`/api/v1/schedules/subjects/${ctx.subjectId}`)).status, 200);

  const res = await S.del(`/api/v1/schedules/meetings/${remaining.id}`);
  assert.equal(res.status, 404);
  assert.equal(res.body.success, false);
  assert.ok(res.body.message, 'có thông báo lỗi để hiển thị');
  assert.ok(await prisma.classMeeting.findUnique({ where: { id: remaining.id } }), 'buổi học vẫn còn để khôi phục cùng môn');
});
