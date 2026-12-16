/**
 * Cảnh báo chủ đề cần ôn NGAY sau khi nộp bài (database thật, không cần AI):
 * ngưỡng theo số câu của chủ đề trong bài, nguồn tài liệu thật (có kiểm tra quyền), nhất quán với
 * "Tạo task ôn" và Dashboard. Tự động BỎ QUA nếu chưa kết nối được MySQL.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { prisma, registeredUser, cleanup, dbAvailable, waitFor } from '../helpers.js';

const OSPF = 'Giao thức OSPF dùng thuật toán Dijkstra để tính đường đi ngắn nhất trong bảng định tuyến. '.repeat(16);
const TCP = 'Giao thức TCP thiết lập kết nối bằng bắt tay ba bước gồm SYN, SYN-ACK và ACK. '.repeat(16);
const option = (id, text) => ({ id, text });
const single = (content, right, wrong, topic) => ({ type: 'SINGLE', content, options: [option('a', right), option('b', wrong)], correctAnswer: 'a', topic });
const QUESTIONS = [
  // "Định tuyến": 2 câu, sẽ sai cả 2 => cần ôn
  single('OSPF dùng thuật toán nào để tính đường đi ngắn nhất?', 'Dijkstra', 'Bellman-Ford', 'Định tuyến'),
  single('OSPF lưu kết quả tính đường đi vào đâu?', 'Bảng định tuyến', 'Bảng ARP', 'Định tuyến'),
  // "Giao vận": 1 câu, sai => quá ít để kết luận
  single('TCP thiết lập kết nối bằng cách nào?', 'Bắt tay ba bước SYN, SYN-ACK, ACK', 'Gửi một gói UDP', 'Giao vận'),
  // "Ứng dụng": 3 câu, đúng 2 => đạt
  single('HTTP chạy ở tầng nào?', 'Ứng dụng', 'Mạng', 'Ứng dụng'),
  single('DNS chạy ở tầng nào?', 'Ứng dụng', 'Liên kết', 'Ứng dụng'),
  single('FTP chạy ở tầng nào?', 'Ứng dụng', 'Vật lý', 'Ứng dụng'),
];
// Trả lời: sai 2 câu Định tuyến, sai câu TCP, đúng 2/3 câu Ứng dụng
const ANSWERS = ['b', 'b', 'b', 'a', 'a', 'b'];

let ok = false;
let A;
let B;
const ctx = {};

test.before(async () => {
  ok = await dbAvailable();
  if (!ok) return;
  A = await registeredUser('weak-a');
  B = await registeredUser('weak-b');
  const up = await A.upload('/api/v1/drive/upload', 'files', Buffer.from(`${OSPF}\n\n${TCP}`), 'mang.txt');
  assert.equal(up.status, 201, JSON.stringify(up.body));
  ctx.fileId = up.body.data.files[0].id;
  await waitFor(async () => (await prisma.document.findUnique({ where: { fileId: ctx.fileId } }))?.status === 'READY');
  const set = await A.post('/api/v1/quiz/sets', { title: 'Mạng máy tính', sourceFileId: ctx.fileId, questions: QUESTIONS });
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

/** Làm bài Thi thử theo đúng thứ tự, trả lời theo ANSWERS, nộp bài; trả về id bài làm */
async function takeQuiz(client) {
  const start = await client.post(`/api/v1/quiz/sets/${ctx.setId}/attempts`, { mode: 'MOCK', shuffle: false });
  assert.equal(start.status, 201, JSON.stringify(start.body));
  const { attempt, questions } = start.body.data;
  const answers = questions.map((q, i) => ({ questionId: q.id, answer: ANSWERS[i] }));
  const submit = await client.post(`/api/v1/quiz/attempts/${attempt.id}/submit`, { answers });
  assert.equal(submit.status, 200, JSON.stringify(submit.body));
  return attempt.id;
}
const topicOf = (progress, name) => progress.topics.find((t) => t.topic === name);

test('Cảnh báo 1: ngay lần nộp đầu – sai 2/2 là cần ôn, sai 1/1 chưa kết luận, đúng 2/3 là đạt', async (t) => {
  if (!need(t)) return;
  ctx.attemptA = await takeQuiz(A);
  const r = await A.get(`/api/v1/study/attempts/${ctx.attemptA}/progress`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const p = r.body.data;
  assert.equal(p.canCreateReviewTask, true);
  assert.match(p.rules.weakRule, /2 câu và sai cả 2/);

  const routing = topicOf(p, 'Định tuyến');
  assert.equal(routing.weakNow, true);
  assert.equal(routing.weakVerdict, 'WEAK');
  assert.deepEqual(routing.current, { correct: 0, total: 2, accuracy: 0 });
  assert.equal(routing.verdict, 'FIRST', 'kết luận so sánh tiến bộ vẫn giữ nguyên');

  const transport = topicOf(p, 'Giao vận');
  assert.equal(transport.weakNow, false);
  assert.equal(transport.weakVerdict, 'TOO_FEW');
  assert.equal(transport.source, undefined, 'chưa kết luận => không gợi ý nguồn');
  assert.equal(topicOf(p, 'Ứng dụng').weakVerdict, 'OK');
});

test('Cảnh báo 2: chủ đề cần ôn dẫn tới đúng tài liệu + đoạn của câu làm sai (nguồn thật)', async (t) => {
  if (!need(t)) return;
  const p = (await A.get(`/api/v1/study/attempts/${ctx.attemptA}/progress`)).body.data;
  const { source } = topicOf(p, 'Định tuyến');
  assert.equal(source.fileId, ctx.fileId);
  assert.equal(source.fileName, 'mang.txt');
  assert.equal(source.level, 'question');
  assert.ok(source.passages.length >= 1);
  const chunks = await prisma.documentChunk.findMany({ where: { document: { fileId: ctx.fileId } } });
  for (const passage of source.passages) {
    const chunk = chunks.find((c) => c.chunkIndex === passage.chunkIndex);
    assert.ok(chunk, 'đoạn tồn tại trong tài liệu');
    assert.ok(chunk.content.includes('Dijkstra'), 'đoạn nói về OSPF/Dijkstra');
  }
});

test('Cảnh báo 3: nhất quán – "Tạo task ôn" và Dashboard cũng thấy chủ đề cần ôn ngay sau khi nộp', async (t) => {
  if (!need(t)) return;
  const review = (await A.get(`/api/v1/study/review-suggestions?setId=${ctx.setId}`)).body.data;
  assert.deepEqual(review.suggestions.map((s) => s.topic), ['Định tuyến']);
  assert.ok(review.notEnoughData.some((item) => item.topic === 'Giao vận'));

  const steps = (await A.get('/api/v1/study/next-steps')).body.data;
  assert.ok(steps.items.some((item) => item.title.includes('Định tuyến')), JSON.stringify(steps.items.map((i) => i.title)));
  assert.ok(!steps.items.some((item) => item.title.includes('Giao vận')));

  // Tạo task ôn từ cảnh báo (người dùng đã xác nhận) => lần tải lại cảnh báo hiện task đang mở
  const created = await A.post('/api/v1/study/review-tasks', { items: [{ quizSetId: ctx.setId, topic: 'Định tuyến' }] });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.data.created.length, 1);
  const p = (await A.get(`/api/v1/study/attempts/${ctx.attemptA}/progress`)).body.data;
  assert.equal(topicOf(p, 'Định tuyến').openReviewTask.id, created.body.data.created[0].id);
});

test('Cảnh báo 4: bộ được chia sẻ – vẫn cảnh báo nhưng không lộ tài liệu người khác, không gắn task vào bộ của họ', async (t) => {
  if (!need(t)) return;
  const post = await A.post('/api/v1/community/posts', { type: 'QUIZ', title: 'Ôn mạng', content: 'Bộ câu hỏi ôn tập', quizSetId: ctx.setId, copyrightConfirmed: true });
  assert.equal(post.status, 201, JSON.stringify(post.body));
  const attemptB = await takeQuiz(B);
  const r = await B.get(`/api/v1/study/attempts/${attemptB}/progress`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const p = r.body.data;
  assert.equal(p.canCreateReviewTask, false);
  const routing = topicOf(p, 'Định tuyến');
  assert.equal(routing.weakNow, true);
  assert.equal(routing.source.level, 'none');
  assert.match(routing.source.reason, /không có quyền xem tài liệu/);
  const text = JSON.stringify(p);
  assert.ok(!text.includes('mang.txt'), 'không lộ tên tài liệu');
  assert.ok(!text.includes('Dijkstra để tính'), 'không lộ nội dung tài liệu');

  // Người khác không xem được tiến bộ bài làm của B
  assert.equal((await A.get(`/api/v1/study/attempts/${attemptB}/progress`)).status, 404);
  // B không gắn được task ôn vào bộ câu hỏi của A
  const denied = await B.post('/api/v1/study/review-tasks', { items: [{ quizSetId: ctx.setId, topic: 'Định tuyến' }] });
  assert.equal(denied.status, 404);
});

test('Cảnh báo 5: bộ không gắn tài liệu => ghi rõ chưa tìm thấy tài liệu phù hợp, không tạo đường dẫn', async (t) => {
  if (!need(t)) return;
  const set = await A.post('/api/v1/quiz/sets', { title: 'Không tài liệu', questions: QUESTIONS.slice(0, 2) });
  assert.equal(set.status, 201, JSON.stringify(set.body));
  const start = (await A.post(`/api/v1/quiz/sets/${set.body.data.id}/attempts`, { mode: 'MOCK', shuffle: false })).body.data;
  await A.post(`/api/v1/quiz/attempts/${start.attempt.id}/submit`, { answers: start.questions.map((q) => ({ questionId: q.id, answer: 'b' })) });
  const p = (await A.get(`/api/v1/study/attempts/${start.attempt.id}/progress`)).body.data;
  const routing = topicOf(p, 'Định tuyến');
  assert.equal(routing.source.level, 'none');
  assert.match(routing.source.reason, /chưa tìm thấy tài liệu phù hợp/);
  assert.equal(routing.source.fileId, undefined);
});
