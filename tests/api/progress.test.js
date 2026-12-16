/**
 * Tiến bộ học tập (GET /study/progress) trên database thật – KHÔNG dùng AI.
 * Kiểm tra: tỉ lệ đúng theo chủ đề, câu hay sai (đếm số lần) khác câu sai gần đây, hạn chót liên quan,
 * mức sẵn sàng chỉ tính khi có mục tiêu và đủ dữ liệu (không đưa ra % ảo), quyền truy cập.
 * Tự động BỎ QUA nếu chưa kết nối được MySQL.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { prisma, registeredUser, cleanup, dbAvailable } from '../helpers.js';
import { todayVN } from '../../utils/dates.js';
import { addDays } from '../../utils/freeTime.js';

let ok = false;
let A;
let B;
const ctx = {};

const ROUTING = 'Định tuyến';
const IP = 'Địa chỉ IP';
const single = (n) => ({ type: 'SINGLE', content: `Câu định tuyến ${n}?`, options: [{ id: 'a', text: 'Đúng' }, { id: 'b', text: 'Sai' }], correctAnswer: 'a', topic: ROUTING });

test.before(async () => {
  ok = await dbAvailable();
  if (!ok) return;
  A = await registeredUser('prog-a');
  B = await registeredUser('prog-b');
  const set = await A.post('/api/v1/quiz/sets', {
    title: 'Mạng máy tính',
    questions: [single(1), single(2), single(3), single(4), { type: 'TRUE_FALSE', content: 'IPv4 dài 32 bit?', correctAnswer: true, topic: IP }, { type: 'TRUE_FALSE', content: 'IPv6 dài 128 bit?', correctAnswer: true, topic: IP }, { type: 'TRUE_FALSE', content: 'Câu chưa gắn chủ đề?', correctAnswer: true }],
  });
  assert.equal(set.status, 201, JSON.stringify(set.body));
  ctx.setId = set.body.data.id;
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
const progress = async (query = '') => {
  const r = await A.get(`/api/v1/study/progress${query}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.data;
};

/** Thi thử cả bộ: sai mọi câu Định tuyến, đúng mọi câu Đúng/Sai */
async function takeQuiz() {
  const start = (await A.post(`/api/v1/quiz/sets/${ctx.setId}/attempts`, { mode: 'MOCK', shuffle: false })).body.data;
  const answers = start.questions.map((q) => ({ questionId: q.id, answer: q.type === 'SINGLE' ? 'b' : true }));
  assert.equal((await A.post(`/api/v1/quiz/attempts/${start.attempt.id}/submit`, { answers })).status, 200);
}

test('Tiến bộ 1: chưa làm bài => không có số liệu, không có mục tiêu => không tính sẵn sàng', async (t) => {
  if (!need(t)) return;
  const data = await progress();
  assert.equal(data.totals.answers, 0);
  assert.deepEqual(data.topics, []);
  assert.equal(data.readiness.status, 'NO_GOAL');
  assert.equal(data.readiness.score, undefined, 'không có % khi chưa có mục tiêu');
  assert.match(data.readiness.formula, /ít nhất 3 lượt trả lời/);
});

test('Tiến bộ 2: một lần làm => chủ đề yếu / chưa đủ dữ liệu; câu sai gần đây nhưng chưa phải "hay sai"; sẵn sàng = chưa đủ dữ liệu', async (t) => {
  if (!need(t)) return;
  await takeQuiz();
  const examDate = addDays(todayVN(), 10);
  const data = await progress(`?setId=${ctx.setId}&examDate=${examDate}`);

  const routing = data.topics.find((topic) => topic.topic === ROUTING);
  const ip = data.topics.find((topic) => topic.topic === IP);
  assert.deepEqual(routing.recent, { correct: 0, total: 4, accuracy: 0 });
  assert.equal(routing.weak, true);
  assert.equal(ip.enough, false, 'mới 2 lượt trả lời < 3');
  assert.equal(data.topics[0].topic, ROUTING, 'chủ đề đủ dữ liệu, tỉ lệ thấp đứng trước');

  assert.equal(data.repeatedWrong.length, 0, 'mỗi câu mới sai 1 lần');
  assert.equal(data.recentWrong.length, 4);
  assert.ok(data.recentWrong.every((item) => item.topic === ROUTING && item.wrongCount === 1));

  assert.equal(data.readiness.status, 'INSUFFICIENT');
  assert.equal(data.readiness.score, undefined, 'không đưa ra % khi thiếu dữ liệu');
  assert.deepEqual(data.readiness.missing, [{ topic: IP, answers: 2, needed: 3 }]);
  assert.equal(data.readiness.daysLeft, 10);

  assert.equal(data.nextAction.action, 'Tạo task ôn');
  assert.match(data.nextAction.title, /Định tuyến/);
});

test('Tiến bộ 3: làm lại => câu hay sai có số lần sai; đủ dữ liệu => sẵn sàng theo công thức công khai', async (t) => {
  if (!need(t)) return;
  await takeQuiz();
  const examDate = addDays(todayVN(), 10);
  const data = await progress(`?setId=${ctx.setId}&examDate=${examDate}`);

  assert.equal(data.repeatedWrong.length, 4);
  for (const item of data.repeatedWrong) {
    assert.equal(item.wrongCount, 2);
    assert.equal(item.answeredCount, 2);
    assert.equal(item.latestCorrect, false);
  }
  // Định tuyến: lần gần nhất 4 câu đúng 0 => 0%; IP: gộp 2 lần (2 + 2 câu) đúng hết => 100%
  assert.equal(data.readiness.status, 'OK');
  assert.equal(data.readiness.score, 50, 'trung bình (0 + 100) / 2');
  assert.equal(data.readiness.passedCount, 1);
  assert.equal(data.readiness.topicCount, 2, 'câu chưa gắn chủ đề không tính');

  const passed = await progress(`?setId=${ctx.setId}&examDate=${addDays(todayVN(), -1)}`);
  assert.equal(passed.readiness.status, 'EXAM_PASSED');
});

test('Tiến bộ 4: hạn chót liên quan tới bộ câu hỏi; quyền và dữ liệu đầu vào', async (t) => {
  if (!need(t)) return;
  const dueAt = new Date(Date.now() + 3 * 86400000).toISOString();
  const review = await A.post('/api/v1/study/review-tasks', { items: [{ quizSetId: ctx.setId, topic: ROUTING, dueAt }] });
  assert.equal(review.status, 201, JSON.stringify(review.body));
  await A.post('/api/v1/tasks', { title: 'Việc không liên quan', dueAt });

  const scoped = await progress(`?setId=${ctx.setId}`);
  assert.deepEqual(scoped.deadlines.map((task) => task.reviewTopic), [ROUTING], 'chỉ việc gắn với bộ câu hỏi');
  assert.equal(scoped.deadlines[0].sessionCount, 0);
  const all = await progress();
  assert.equal(all.deadlines.length, 2);

  assert.equal((await B.get(`/api/v1/study/progress?setId=${ctx.setId}`)).status, 404, 'không xem bộ câu hỏi của người khác');
  assert.equal((await A.get('/api/v1/study/progress?examDate=20-12-2026')).status, 422);
  const other = (await B.get('/api/v1/study/progress')).body.data;
  assert.equal(other.totals.answers, 0, 'không lẫn dữ liệu người khác');
});
