/**
 * Hành trình ôn tập trên database thật, AI được GIẢ LẬP (không ra Internet):
 * tài liệu → sinh quiz → làm bài → chủ đề yếu → task ôn (chống trùng) → xếp lịch → làm lại → đo tiến bộ.
 * Tự động BỎ QUA nếu chưa kết nối được MySQL.
 */
import { mockAi } from '../aiMock.js'; // phải đứng đầu: bật AI giả lập trước khi nạp config
import test from 'node:test';
import assert from 'node:assert/strict';
import { prisma, registeredUser, cleanup, dbAvailable, waitFor } from '../helpers.js';
import { FreeTimeModel } from '../../models/freeTimeModel.js';
import { todayVN } from '../../utils/dates.js';
import { addDays, vnDateTime, timeToMinutes } from '../../utils/freeTime.js';

let ok = false;
let A;
let B;
const ctx = {}; // dữ liệu dùng chung giữa các bước

test.before(async () => {
  ok = await dbAvailable();
  if (!ok) return;
  A = await registeredUser('study-a');
  B = await registeredUser('study-b');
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

const ROUTING = 'Định tuyến';
const IP = 'Địa chỉ IP';
const single = (n) => ({ type: 'SINGLE', content: `Câu định tuyến ${n}?`, options: ['a', 'b', 'c', 'd'].map((id) => ({ id, text: `Lựa chọn ${id}` })), correctAnswer: 'a', difficulty: 'MEDIUM', topic: ROUTING });

/** Làm một bài (Thi thử, không giới hạn giờ) với câu trả lời do hàm chọn rồi nộp */
async function takeQuiz(client, setId, chooseAnswer) {
  const start = (await client.post(`/api/v1/quiz/sets/${setId}/attempts`, { mode: 'MOCK', shuffle: false })).body.data;
  const answers = start.questions.map((question) => ({ questionId: question.id, answer: chooseAnswer(question) }));
  const result = await client.post(`/api/v1/quiz/attempts/${start.attempt.id}/submit`, { answers });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return result.body.data.attempt;
}

// ---------------------------------------------------------------- 1. Tài liệu → quiz
test('Ôn tập 1: sinh quiz từ tài liệu (AI giả lập) và lưu kèm môn học + tài liệu nguồn', async (t) => {
  if (!need(t)) return;
  const subject = await A.post('/api/v1/schedules/subjects', { name: 'Mạng máy tính' });
  assert.equal(subject.status, 201, JSON.stringify(subject.body));
  ctx.subjectId = subject.body.data.id;

  const text = 'Giao thức định tuyến OSPF dùng thuật toán Dijkstra. Bảng định tuyến lưu đường đi tới các mạng đích.\n'.repeat(6);
  const up = await A.upload('/api/v1/drive/upload', 'files', Buffer.from(text), 'dinh-tuyen.txt', { subjectId: ctx.subjectId });
  assert.equal(up.status, 201, JSON.stringify(up.body));
  ctx.fileId = up.body.data.files[0].id;
  await waitFor(async () => (await prisma.document.findUnique({ where: { fileId: ctx.fileId } }))?.status === 'READY');

  mockAi.reply = {
    questions: [
      single(1), single(2), single(3), single(4), single(5),
      { type: 'TRUE_FALSE', content: 'IPv4 dài 32 bit?', correctAnswer: true, topic: IP },
      { type: 'TRUE_FALSE', content: '192.168.1.1 là địa chỉ công cộng?', correctAnswer: false, topic: IP },
      { type: 'TRUE_FALSE', content: 'Câu chưa gắn chủ đề?', correctAnswer: false },
    ],
  };
  const generated = await A.post('/api/v1/quiz/generate', { fileId: ctx.fileId, count: 8, types: ['SINGLE', 'TRUE_FALSE'] });
  assert.equal(generated.status, 200, JSON.stringify(generated.body));
  assert.equal(generated.body.data.questions.length, 8);
  const sentToAi = JSON.stringify(mockAi.calls.at(-1).body);
  assert.ok(sentToAi.includes('OSPF'), 'AI nhận đúng nội dung tài liệu làm căn cứ');

  const saved = await A.post('/api/v1/quiz/sets', { title: 'Ôn tập định tuyến', subjectId: ctx.subjectId, sourceFileId: ctx.fileId, questions: generated.body.data.questions });
  assert.equal(saved.status, 201, JSON.stringify(saved.body));
  ctx.set = saved.body.data;
  assert.equal(ctx.set.sourceFile.id, ctx.fileId);
  assert.equal(ctx.set.subject.id, ctx.subjectId);
});

// ---------------------------------------------------------------- 2. Kết quả → đề xuất
test('Ôn tập 2: kết quả quiz → đề xuất ôn có căn cứ; nêu rõ dữ liệu chưa đủ và câu thiếu chủ đề', async (t) => {
  if (!need(t) || !ctx.set) return;
  // Định tuyến: đúng 1/5 – Địa chỉ IP: đúng 2/2 (chưa đủ 3 câu) – câu không chủ đề: đúng
  // Lần 1: câu định tuyến 1 chọn 'a', các câu SINGLE khác chọn 'b'; câu đúng/sai trả lời true chỉ với câu IPv4
  const firstAnswer = (q) => {
    if (q.content === 'Câu định tuyến 1?') return 'a';
    if (q.type === 'SINGLE') return 'b';
    return q.content.startsWith('IPv4');
  };
  const first = await takeQuiz(A, ctx.set.id, firstAnswer);
  ctx.firstAttempt = first;
  assert.equal(first.correctCount, 4);

  const res = await A.get(`/api/v1/study/review-suggestions?setId=${ctx.set.id}`);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const data = res.body.data;
  const weak = data.suggestions.find((s) => s.topic === ROUTING);
  assert.ok(weak, 'Định tuyến phải được đề xuất ôn');
  assert.deepEqual(weak.recent, { correct: 1, total: 5, accuracy: 20 });
  assert.equal(weak.quizSet.id, ctx.set.id);
  assert.equal(weak.subject.id, ctx.subjectId);
  assert.equal(weak.sourceFile.id, ctx.fileId, 'giữ liên kết tài liệu nguồn');
  assert.ok(weak.passages.length > 0, 'chỉ ra đoạn tài liệu nói về chủ đề (tìm theo từ khóa, không cần AI)');
  assert.equal(weak.wrongQuestions.length, 3);
  assert.equal(weak.openTask, null);
  assert.match(weak.suggestedDescription, new RegExp(`/drive\\?file=${ctx.fileId}`));
  assert.ok(data.notEnoughData.some((x) => x.topic === IP && x.answers === 2), 'Địa chỉ IP mới có 2 câu => chưa đủ để đánh giá');
  assert.deepEqual(data.untagged.find((x) => x.quizSet.id === ctx.set.id)?.questions, 1);

  // Người khác không xem được đề xuất từ bộ câu hỏi này
  assert.equal((await B.get(`/api/v1/study/review-suggestions?setId=${ctx.set.id}`)).status, 404);
  assert.equal((await B.get('/api/v1/study/review-suggestions')).body.data.suggestions.length, 0);
});

// ---------------------------------------------------------------- 3. Task ôn, chống trùng, quyền
test('Ôn tập 3: tạo task ôn – không trùng khi bấm lưu nhiều lần, không dùng được bộ câu hỏi của người khác', async (t) => {
  if (!need(t) || !ctx.set) return;
  const body = { items: [{ quizSetId: ctx.set.id, topic: 'dinh tuyen', title: 'Ôn định tuyến', priority: 'HIGH' }] }; // viết khác hoa/dấu vẫn là cùng chủ đề
  const [one, two] = await Promise.all([A.post('/api/v1/study/review-tasks', body), A.post('/api/v1/study/review-tasks', body)]);
  assert.equal(one.status, 201, JSON.stringify(one.body));
  assert.equal(two.status, 201, JSON.stringify(two.body));
  const created = [...one.body.data.created, ...two.body.data.created];
  const skipped = [...one.body.data.skipped, ...two.body.data.skipped];
  assert.equal(created.length, 1, 'bấm 2 lần cùng lúc chỉ tạo 1 task');
  assert.equal(skipped.length, 1);
  ctx.reviewTaskId = created[0].id;

  const again = (await A.post('/api/v1/study/review-tasks', body)).body.data;
  assert.equal(again.created.length, 0);
  assert.equal(again.skipped[0].taskId, ctx.reviewTaskId, 'đã có task ôn đang mở => chỉ ra task đó');

  const task = (await A.get(`/api/v1/tasks/${ctx.reviewTaskId}`)).body.data;
  assert.equal(task.reviewTopic, ROUTING, 'lưu đúng tên chủ đề trong bộ câu hỏi');
  assert.equal(task.quizSetId, ctx.set.id);
  assert.equal(task.quizSet.title, ctx.set.title);
  assert.equal(task.subject.id, ctx.subjectId);
  assert.equal(task.priority, 'HIGH');
  assert.match(task.description, /practice=/, 'mô tả mặc định có đường dẫn làm lại quiz');

  const suggestion = (await A.get(`/api/v1/study/review-suggestions?setId=${ctx.set.id}`)).body.data.suggestions.find((s) => s.topic === ROUTING);
  assert.equal(suggestion.openTask.id, ctx.reviewTaskId);

  // Quyền và dữ liệu sai
  assert.equal((await B.post('/api/v1/study/review-tasks', body)).status, 404, 'bộ câu hỏi của người khác');
  assert.equal((await B.get(`/api/v1/tasks/${ctx.reviewTaskId}`)).status, 404);
  assert.equal((await A.post('/api/v1/study/review-tasks', { items: [{ quizSetId: ctx.set.id, topic: 'Không có chủ đề này' }] })).status, 400);
  assert.equal((await A.post('/api/v1/study/review-tasks', { items: [] })).status, 422);
});

// ---------------------------------------------------------------- 4. Xếp lịch
test('Ôn tập 4: xếp phiên ôn – không đoán giờ khi tiết học chưa có giờ; có giờ thì tránh buổi học, phiên đã xếp, giờ đã qua', async (t) => {
  if (!need(t) || !ctx.set) return;
  const today = todayVN();
  const tomorrow = addDays(today, 1);
  const startAt = vnDateTime(tomorrow, timeToMinutes('09:45'));
  const endAt = vnDateTime(tomorrow, timeToMinutes('10:45'));

  // a) Lúc này A chưa có buổi học nào => xếp được phiên ôn ngày mai 09:45–10:45, nhắc trước 15 phút
  const scheduled = await A.post('/api/v1/study/review-tasks', {
    items: [{ quizSetId: ctx.set.id, topic: IP, startAt: startAt.toISOString(), dueAt: endAt.toISOString(), remindAt: new Date(startAt - 15 * 60000).toISOString() }],
  });
  assert.equal(scheduled.status, 201, JSON.stringify(scheduled.body));
  assert.equal(scheduled.body.data.created.length, 1, JSON.stringify(scheduled.body.data.skipped));
  assert.equal(scheduled.body.data.created[0].startAt, startAt.toISOString());

  // Phiên khác trùng giờ (bộ câu hỏi thứ 2) => bị từ chối vì khung giờ không còn trống
  const other = (await A.post('/api/v1/quiz/sets', { title: 'Chuyển mạch', questions: [{ type: 'TRUE_FALSE', content: 'Switch hoạt động ở tầng 2?', correctAnswer: true, topic: 'Chuyển mạch' }] })).body.data;
  ctx.otherSetId = other.id;
  const clash = (await A.post('/api/v1/study/review-tasks', { items: [{ quizSetId: other.id, topic: 'Chuyển mạch', startAt: startAt.toISOString(), dueAt: endAt.toISOString() }] })).body.data;
  assert.equal(clash.created.length, 0);
  assert.match(clash.skipped[0].reason, /không còn trống/);
  // Giờ bắt đầu trong quá khứ => 400
  assert.equal((await A.post('/api/v1/study/review-tasks', { items: [{ quizSetId: other.id, topic: 'Chuyển mạch', startAt: new Date(Date.now() - 3600000).toISOString(), dueAt: new Date().toISOString() }] })).status, 400);

  // b) Tạo lịch học tiết 1–3 mọi ngày trong tuần tới
  const sessions = [1, 2, 3, 4, 5, 6, 7].map((dayOfWeek) => ({ dayOfWeek, startPeriod: 1, endPeriod: 3 }));
  const subject = await A.patch(`/api/v1/schedules/subjects/${ctx.subjectId}`, { periods: [{ startDate: today, endDate: addDays(today, 6), sessions }] });
  assert.equal(subject.status, 200, JSON.stringify(subject.body));

  const params = { days: 3, windowStart: '07:00', windowEnd: '12:00', duration: 60, perDay: 3 };
  const fiveAm = vnDateTime(today, timeToMinutes('05:00'));

  // Tiết học chưa có giờ => KHÔNG đề xuất khung nào (không đoán giờ từ số tiết)
  const noTimes = Array.from({ length: 10 }, (_, i) => ({ periodNumber: i + 1, startTime: null, endTime: null }));
  const missing = await FreeTimeModel.getFreeSlots(A.user.id, params, { classPeriods: noTimes, now: fiveAm });
  assert.equal(missing.status, 'MISSING_PERIOD_TIMES');
  assert.equal(missing.slots.length, 0);
  assert.deepEqual(missing.missingPeriods, [1, 3]);

  // Tiết học có giờ: tiết 1–3 là 07:00–09:25 => bận 06:45–09:40 (đệm 15 phút)
  const times = [
    { periodNumber: 1, startTime: '07:00', endTime: '07:45' },
    { periodNumber: 2, startTime: '07:50', endTime: '08:35' },
    { periodNumber: 3, startTime: '08:40', endTime: '09:25' },
  ];
  const withTimes = await FreeTimeModel.getFreeSlots(A.user.id, params, { classPeriods: times, now: fiveAm });
  assert.equal(withTimes.status, 'OK');
  const firstOf = (date) => withTimes.slots.find((slot) => slot.date === date)?.start;
  assert.equal(firstOf(today), '09:45', 'hôm nay: ngay sau buổi học');
  assert.equal(firstOf(tomorrow), '10:45', 'ngày mai: 09:45–10:45 đã có phiên ôn => dời sang 10:45');
  assert.ok(!withTimes.slots.some((slot) => slot.date === tomorrow && slot.start === '09:45'));

  // Không đề xuất giờ đã qua: lúc 10:07 thì sớm nhất 10:30 (10:07 + 15 phút, làm tròn)
  const lateMorning = await FreeTimeModel.getFreeSlots(A.user.id, params, { classPeriods: times, now: vnDateTime(today, timeToMinutes('10:07')) });
  assert.ok(lateMorning.slots.filter((slot) => slot.date === today).every((slot) => slot.start >= '10:30'));

  // API dùng bảng tiết học thật trong database: trạng thái phải khớp với cấu hình hiện có
  const api = await A.get('/api/v1/study/free-slots?days=3&windowStart=07:00&windowEnd=12:00&duration=60');
  assert.equal(api.status, 200, JSON.stringify(api.body));
  const dbPeriods = await prisma.classPeriod.findMany({ where: { periodNumber: { in: [1, 3] } } });
  const dbHasTimes = dbPeriods.length === 2 && dbPeriods.every((p) => p.startTime && p.endTime);
  if (dbHasTimes) assert.notEqual(api.body.data.status, 'MISSING_PERIOD_TIMES');
  else {
    assert.equal(api.body.data.status, 'MISSING_PERIOD_TIMES');
    assert.equal(api.body.data.slots.length, 0);
  }
  assert.equal((await A.get('/api/v1/study/free-slots?windowStart=21:00&windowEnd=21:30&duration=60')).status, 422);
  assert.equal((await B.get('/api/v1/study/free-slots')).body.data.meetingCount, 0, 'không lẫn lịch học của người khác');
});

// ---------------------------------------------------------------- 5. Làm lại → tiến bộ
test('Ôn tập 5: làm lại quiz → so sánh theo chủ đề, chỉ kết luận khi đủ câu; thống kê cập nhật', async (t) => {
  if (!need(t) || !ctx.firstAttempt) return;
  // Lần 2: mọi câu SINGLE chọn 'a'; câu đúng/sai trả lời true chỉ với câu IPv4
  const secondAnswer = (q) => {
    if (q.type === 'SINGLE') return 'a';
    return q.content.startsWith('IPv4');
  };
  const second = await takeQuiz(A, ctx.set.id, secondAnswer);
  assert.equal(second.correctCount, 8);

  const res = await A.get(`/api/v1/study/attempts/${second.id}/progress`);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const progress = res.body.data;
  const routing = progress.topics.find((x) => x.topic === ROUTING);
  assert.deepEqual(routing.current, { correct: 5, total: 5, accuracy: 100 });
  assert.equal(routing.previous.accuracy, 20);
  assert.equal(routing.verdict, 'IMPROVED');
  assert.equal(routing.openReviewTask.id, ctx.reviewTaskId, 'gợi ý đánh dấu xong task ôn còn mở');
  assert.equal(progress.topics.find((x) => x.topic === IP).verdict, 'INSUFFICIENT', 'chỉ 2 câu => không kết luận');
  assert.equal(progress.overall.verdict, 'IMPROVED');
  assert.equal(progress.previousAttempt.id, ctx.firstAttempt.id);
  assert.deepEqual(progress.untagged, { correct: 1, total: 1, accuracy: 100 });

  // Quyền + bài chưa nộp
  assert.equal((await B.get(`/api/v1/study/attempts/${second.id}/progress`)).status, 404);
  const open = (await A.post(`/api/v1/quiz/sets/${ctx.set.id}/attempts`, { mode: 'MOCK' })).body.data;
  assert.equal((await A.get(`/api/v1/study/attempts/${open.attempt.id}/progress`)).status, 400);

  // Thống kê dùng lần làm mới nhất => Định tuyến hết "yếu"
  const after = (await A.get(`/api/v1/study/review-suggestions?setId=${ctx.set.id}`)).body.data;
  assert.ok(!after.suggestions.some((s) => s.topic === ROUTING));
});

// ---------------------------------------------------------------- 6. Dashboard
test('Ôn tập 6: "Việc nên học tiếp" dùng dữ liệu thật, giải thích dữ liệu còn thiếu, không lẫn dữ liệu người khác', async (t) => {
  if (!need(t) || !ctx.reviewTaskId) return;
  // a) Đã làm lại quiz (bài 5) SAU khi tạo task ôn, rồi mới đánh dấu xong => không nhắc làm lại nữa
  await A.patch(`/api/v1/tasks/${ctx.reviewTaskId}`, { status: 'DONE' });
  let steps = (await A.get('/api/v1/study/next-steps')).body.data;
  assert.ok(!steps.items.some((item) => item.kind === 'retest'), JSON.stringify(steps.items));
  assert.ok(steps.items.some((item) => item.kind === 'session'), 'phiên ôn ngày mai được nhắc');
  assert.ok(steps.notes.some((note) => note.kind === 'untagged'), 'báo câu hỏi chưa gắn chủ đề');
  assert.ok(!steps.notes.some((note) => note.kind === 'ai'), 'AI (giả lập) đã cấu hình => không báo');
  for (const item of steps.items) assert.ok(item.reason && item.href, 'mỗi mục có lý do và đường dẫn hành động');

  // b) Task ôn cũ đã xong => tạo task ôn mới được; đánh dấu xong khi CHƯA làm lại => nhắc làm lại để đo tiến bộ
  const second = (await A.post('/api/v1/study/review-tasks', { items: [{ quizSetId: ctx.set.id, topic: ROUTING }] })).body.data;
  assert.equal(second.created.length, 1, JSON.stringify(second.skipped));
  await A.patch(`/api/v1/tasks/${second.created[0].id}`, { status: 'DONE' });
  steps = (await A.get('/api/v1/study/next-steps')).body.data;
  assert.ok(steps.items.some((item) => item.kind === 'retest' && item.href.includes(`/quiz/${ctx.set.id}?practice=`)), JSON.stringify(steps.items));

  // Làm lại theo đường dẫn "Luyện tập": chế độ Practice, chỉ chủ đề Định tuyến (5 câu)
  const practice = (await A.post(`/api/v1/quiz/sets/${ctx.set.id}/attempts`, { mode: 'PRACTICE', topic: ROUTING })).body.data;
  assert.equal(practice.questions.length, 5);
  for (const question of practice.questions) await A.post(`/api/v1/quiz/attempts/${practice.attempt.id}/answer`, { questionId: question.id, answer: 'a' });
  assert.equal((await A.post(`/api/v1/quiz/attempts/${practice.attempt.id}/submit`, {})).status, 200);
  const progress = (await A.get(`/api/v1/study/attempts/${practice.attempt.id}/progress`)).body.data;
  assert.equal(progress.overall.verdict, 'NOT_COMPARABLE', 'luyện 5 câu không so điểm toàn bài với lần thi cả bộ 8 câu');
  assert.equal(progress.previousAttempt, null);
  assert.equal(progress.topics.length, 1);
  assert.deepEqual(progress.topics[0].previous.total, 5, 'theo chủ đề vẫn so được với lần trước');
  assert.equal(progress.topics[0].verdict, 'STABLE');

  steps = (await A.get('/api/v1/study/next-steps')).body.data;
  assert.ok(!steps.items.some((item) => item.kind === 'retest'), 'đã làm lại => hết nhắc');

  // c) Chủ đề yếu trở lại + task ôn có hạn chót gần => chỉ hiện MỘT lần (không vừa "hạn chót" vừa "task ôn")
  await takeQuiz(A, ctx.set.id, (q) => (q.type === 'SINGLE' ? 'b' : q.content.startsWith('IPv4')));
  const third = (await A.post('/api/v1/study/review-tasks', { items: [{ quizSetId: ctx.set.id, topic: ROUTING, dueAt: new Date(Date.now() + 24 * 3600000).toISOString() }] })).body.data;
  assert.equal(third.created.length, 1, JSON.stringify(third.skipped));
  steps = (await A.get('/api/v1/study/next-steps')).body.data;
  const taskIds = steps.items.map((item) => item.taskId).filter(Boolean);
  assert.ok(taskIds.includes(third.created[0].id));
  assert.equal(new Set(taskIds).size, taskIds.length, 'mỗi task chỉ hiện một lần');
  // Hạn chót gần mà chưa có phiên làm => đề xuất xếp lịch làm (mở thẳng hộp thoại xếp lịch)
  const thirdItem = steps.items.find((item) => item.taskId === third.created[0].id);
  assert.equal(thirdItem.action, 'Xếp lịch làm');
  assert.equal(thirdItem.href, `/tasks?open=${third.created[0].id}&schedule=1`);
  assert.ok(steps.rules.length >= 5, 'trả về thứ tự ưu tiên để giải thích');

  const other = (await B.get('/api/v1/study/next-steps')).body.data;
  assert.equal(other.items.length, 0);
  assert.ok(other.notes.some((note) => note.kind === 'no-quiz'));
  assert.ok(other.notes.some((note) => note.kind === 'no-schedule'));

  // Bộ câu hỏi đã xóa không dùng để tạo task ôn được nữa
  await A.del(`/api/v1/quiz/sets/${ctx.otherSetId}`);
  assert.equal((await A.post('/api/v1/study/review-tasks', { items: [{ quizSetId: ctx.otherSetId, topic: 'Chuyển mạch' }] })).status, 404);
});
