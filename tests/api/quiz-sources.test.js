/**
 * Nguồn của từng câu hỏi quiz sinh từ tài liệu (database thật, AI GIẢ LẬP – không ra Internet):
 * server tự dò đoạn khớp (không tin số trang AI đưa), lưu kèm câu hỏi, câu SAI hiện đoạn đối chiếu
 * với mức độ chính xác trung thực, người làm bộ được chia sẻ không thấy nội dung tài liệu.
 * Tự động BỎ QUA nếu chưa kết nối được MySQL.
 */
import { mockAi } from '../aiMock.js'; // phải đứng đầu: bật AI giả lập trước khi nạp config
import test from 'node:test';
import assert from 'node:assert/strict';
import { prisma, registeredUser, cleanup, dbAvailable, waitFor } from '../helpers.js';

let ok = false;
let A;
let B;
const ctx = {};

// Ba phần nội dung khác hẳn nhau, mỗi phần dài hơn 1 đoạn (1200 ký tự) => nằm ở các đoạn khác nhau
const OSPF = 'Giao thức OSPF dùng thuật toán Dijkstra để tính đường đi ngắn nhất trong bảng định tuyến. '.repeat(16);
const TCP = 'Giao thức TCP thiết lập kết nối bằng bắt tay ba bước gồm SYN, SYN-ACK và ACK. '.repeat(16);
const DNS = 'Hệ thống DNS phân giải tên miền thành địa chỉ IP thông qua máy chủ tên miền. '.repeat(16);

const option = (id, text) => ({ id, text });
const AI_QUESTIONS = [
  { type: 'SINGLE', content: 'OSPF dùng thuật toán nào để tính đường đi ngắn nhất?', options: [option('a', 'Dijkstra'), option('b', 'Bellman-Ford')], correctAnswer: 'a', topic: 'Định tuyến', page: 99 },
  { type: 'SINGLE', content: 'TCP thiết lập kết nối bằng cách nào?', options: [option('a', 'Bắt tay ba bước SYN, SYN-ACK, ACK'), option('b', 'Gửi một gói UDP')], correctAnswer: 'a', topic: 'Giao vận' },
  { type: 'TRUE_FALSE', content: 'Món phở bò cần nấu nước dùng trong nhiều giờ?', correctAnswer: true, topic: 'Định tuyến' },
  { type: 'TRUE_FALSE', content: 'Bóng đá có mười một cầu thủ mỗi đội?', correctAnswer: true },
];

test.before(async () => {
  ok = await dbAvailable();
  if (!ok) return;
  A = await registeredUser('qsrc-a');
  B = await registeredUser('qsrc-b');
  const up = await A.upload('/api/v1/drive/upload', 'files', Buffer.from(`${OSPF}\n\n${TCP}\n\n${DNS}`), 'mang-may-tinh.txt');
  assert.equal(up.status, 201, JSON.stringify(up.body));
  ctx.fileId = up.body.data.files[0].id;
  await waitFor(async () => (await prisma.document.findUnique({ where: { fileId: ctx.fileId } }))?.status === 'READY');
  ctx.chunks = await prisma.documentChunk.findMany({ where: { document: { fileId: ctx.fileId } }, orderBy: { chunkIndex: 'asc' } });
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
const chunkContent = (index) => ctx.chunks.find((chunk) => chunk.chunkIndex === index).content;

/** Làm bài Thi thử, trả lời SAI mọi câu, rồi nộp */
async function takeAllWrong(client, setId) {
  const start = (await client.post(`/api/v1/quiz/sets/${setId}/attempts`, { mode: 'MOCK', shuffle: false })).body.data;
  const answers = start.questions.map((q) => ({ questionId: q.id, answer: q.type === 'TRUE_FALSE' ? false : 'b' }));
  const result = await client.post(`/api/v1/quiz/attempts/${start.attempt.id}/submit`, { answers });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return result.body.data.review;
}

test('Nguồn câu hỏi 1: sinh từ tài liệu => server dò đúng đoạn, không dùng số trang của AI', async (t) => {
  if (!need(t)) return;
  assert.ok(ctx.chunks.length >= 3, 'tài liệu được chia thành nhiều đoạn');
  mockAi.reply = { questions: AI_QUESTIONS };
  const r = await A.post('/api/v1/quiz/generate', { fileId: ctx.fileId, count: 4, types: ['SINGLE', 'TRUE_FALSE'] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const [ospf, tcp, pho, football] = r.body.data.questions;

  assert.ok(chunkContent(ospf.sourceChunkIndex).includes('Dijkstra'), 'câu OSPF trỏ tới đoạn nói về Dijkstra');
  assert.ok(chunkContent(tcp.sourceChunkIndex).includes('SYN-ACK'), 'câu TCP trỏ tới đoạn nói về bắt tay ba bước');
  assert.equal(ospf.source.page, null, 'file .txt không có trang – không lấy số 99 do AI đưa');
  assert.equal(ospf.page, undefined, 'trường page của AI bị bỏ khi làm sạch');
  assert.equal(pho.source, null, 'câu không liên quan => không gán nguồn');
  assert.equal(football.sourceChunkIndex, null);
  ctx.generated = r.body.data.questions;
});

test('Nguồn câu hỏi 2: lưu bộ => trang và đoạn trích lấy lại từ database, chỉ số đoạn lạ bị bỏ', async (t) => {
  if (!need(t)) return;
  // Client gửi lại câu xem trước; thêm trường sourceExcerpt/sourcePage giả => phải bị bỏ qua
  const questions = ctx.generated.map((q) => ({ ...q, sourceExcerpt: 'đoạn giả', sourcePage: 77 }));
  questions[3] = { ...questions[3], sourceChunkIndex: 999 }; // đoạn không tồn tại
  const set = await A.post('/api/v1/quiz/sets', { title: 'Mạng máy tính', sourceFileId: ctx.fileId, questions });
  assert.equal(set.status, 201, JSON.stringify(set.body));
  ctx.setId = set.body.data.id;

  const saved = await prisma.question.findMany({ where: { quizSetId: ctx.setId }, orderBy: { orderIndex: 'asc' } });
  assert.equal(saved[0].sourceChunkIndex, ctx.generated[0].sourceChunkIndex);
  assert.ok(chunkContent(saved[0].sourceChunkIndex).startsWith(saved[0].sourceExcerpt), 'đoạn trích chép từ tài liệu thật');
  assert.equal(saved[0].sourcePage, null);
  assert.equal(saved[2].sourceChunkIndex, null);
  assert.equal(saved[3].sourceChunkIndex, null, 'chỉ số đoạn không tồn tại => không có nguồn');
  assert.equal(saved[3].sourceExcerpt, null);
  for (const question of saved) assert.notEqual(question.sourceExcerpt, 'đoạn giả');

  // Không có tài liệu nguồn => không lưu nguồn dù client gửi chỉ số đoạn
  const noFile = await A.post('/api/v1/quiz/sets', { title: 'Không nguồn', questions: [{ ...ctx.generated[0] }] });
  assert.equal(noFile.status, 201, JSON.stringify(noFile.body));
  const [noFileQuestion] = await prisma.question.findMany({ where: { quizSetId: noFile.body.data.id } });
  assert.equal(noFileQuestion.sourceChunkIndex, null);
});

test('Nguồn câu hỏi 3: lưu lại câu không đổi nội dung (không gửi nguồn) => nguồn được giữ nguyên', async (t) => {
  if (!need(t)) return;
  const current = (await A.get(`/api/v1/quiz/sets/${ctx.setId}`)).body.data.questions;
  // Giống trang soạn câu hỏi: chỉ gửi các trường nội dung, không gửi sourceChunkIndex
  const questions = current.map((q) => ({ id: q.id, type: q.type, content: `${q.content} `, options: q.options, correctAnswer: q.correctAnswer, explanation: q.explanation, difficulty: q.difficulty, topic: q.topic }));
  const updated = await A.patch(`/api/v1/quiz/sets/${ctx.setId}`, { questions });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  const first = await prisma.question.findUnique({ where: { id: current[0].id } });
  assert.equal(first.sourceChunkIndex, current[0].sourceChunkIndex);
  assert.equal(first.sourceExcerpt, current[0].sourceExcerpt);
});

test('Nguồn câu hỏi 4: câu sai hiện đoạn đối chiếu với mức độ chính xác trung thực', async (t) => {
  if (!need(t)) return;
  const review = await takeAllWrong(A, ctx.setId);
  const [ospf, tcp, pho, football] = review;

  assert.equal(ospf.source.level, 'question');
  assert.equal(ospf.source.fileId, ctx.fileId);
  assert.equal(ospf.source.fileName, 'mang-may-tinh.txt');
  assert.ok(ospf.source.excerpt.includes('Dijkstra'));
  assert.equal(tcp.source.level, 'question');

  // Câu không có nguồn riêng nhưng có chủ đề "Định tuyến" xuất hiện trong tài liệu => chỉ là đoạn theo chủ đề
  assert.equal(pho.source.level, 'topic');
  assert.ok(pho.source.note.includes('chỉ là đoạn nhắc tới chủ đề'));
  assert.ok(chunkContent(pho.source.chunkIndex).toLowerCase().includes('định tuyến'));

  // Không nguồn, không chủ đề => nói rõ không có đoạn đối chiếu
  assert.equal(football.source.level, 'none');
  assert.equal(football.source.excerpt, undefined);

  for (const item of review) assert.equal(item.sourceExcerpt, undefined, 'cột nguồn thô không trả về trực tiếp');
});

test('Nguồn câu hỏi 5: trả lời đúng không kèm nguồn; Luyện tập trả lời sai có nguồn ngay', async (t) => {
  if (!need(t)) return;
  const start = (await A.post(`/api/v1/quiz/sets/${ctx.setId}/attempts`, { mode: 'PRACTICE', shuffle: false })).body.data;
  const [first, second] = start.questions;
  const right = await A.post(`/api/v1/quiz/attempts/${start.attempt.id}/answer`, { questionId: first.id, answer: 'a' });
  assert.equal(right.status, 200, JSON.stringify(right.body));
  assert.equal(right.body.data.isCorrect, true);
  assert.equal(right.body.data.source, null);

  const wrong = await A.post(`/api/v1/quiz/attempts/${start.attempt.id}/answer`, { questionId: second.id, answer: 'b' });
  assert.equal(wrong.body.data.isCorrect, false);
  assert.equal(wrong.body.data.source.level, 'question');
  assert.ok(wrong.body.data.source.excerpt.includes('SYN-ACK'));
});

test('Nguồn câu hỏi 6: người làm bộ được chia sẻ không đọc được tài liệu => không thấy đoạn trích', async (t) => {
  if (!need(t)) return;
  const post = await A.post('/api/v1/community/posts', { type: 'QUIZ', title: 'Ôn mạng máy tính', content: 'Bộ câu hỏi ôn tập', quizSetId: ctx.setId, copyrightConfirmed: true });
  assert.equal(post.status, 201, JSON.stringify(post.body));

  const review = await takeAllWrong(B, ctx.setId);
  const text = JSON.stringify(review);
  assert.ok(!text.includes('Dijkstra để tính'), 'không lộ nội dung tài liệu');
  assert.ok(!text.includes('mang-may-tinh.txt'), 'không lộ tên tài liệu');
  for (const item of review) {
    assert.equal(item.source.level, 'none');
    assert.equal(item.source.fileId, undefined);
  }
  const attempt = (await B.get(`/api/v1/quiz/attempts?setId=${ctx.setId}`)).body;
  assert.ok(!JSON.stringify(attempt).includes(`"sourceFileId":${ctx.fileId}`), 'không trả id tài liệu nguồn');
});

test('Nguồn câu hỏi 7: sửa nội dung câu hỏi => tính lại nguồn; không xác minh được => xóa nguồn cũ', async (t) => {
  if (!need(t)) return;
  const set = await A.post('/api/v1/quiz/sets', { title: 'Sửa nguồn', sourceFileId: ctx.fileId, questions: ctx.generated.slice(0, 2) });
  assert.equal(set.status, 201, JSON.stringify(set.body));
  const [ospf, tcp] = set.body.data.questions;
  assert.ok(chunkContent(ospf.sourceChunkIndex).includes('Dijkstra'));

  const editable = (q, changes = {}) => ({ id: q.id, type: q.type, content: q.content, options: q.options, correctAnswer: q.correctAnswer, topic: q.topic, ...changes });
  // Câu 1 đổi sang hỏi về DNS; câu 2 đổi sang nội dung không có trong tài liệu; client cố gửi nguồn cũ
  const updated = await A.patch(`/api/v1/quiz/sets/${set.body.data.id}`, {
    questions: [
      editable(ospf, { content: 'Hệ thống DNS phân giải tên miền thành gì?', options: [option('a', 'Địa chỉ IP qua máy chủ tên miền'), option('b', 'Địa chỉ MAC')], sourceChunkIndex: ospf.sourceChunkIndex }),
      editable(tcp, { content: 'Món bún chả ăn kèm rau gì?', options: [option('a', 'Rau sống'), option('b', 'Rau muống')], sourceChunkIndex: tcp.sourceChunkIndex }),
    ],
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  const [dns, food] = await prisma.question.findMany({ where: { quizSetId: set.body.data.id }, orderBy: { orderIndex: 'asc' } });
  assert.ok(chunkContent(dns.sourceChunkIndex).includes('DNS'), 'nguồn mới khớp nội dung mới');
  assert.ok(dns.sourceExcerpt.includes('DNS'));
  assert.equal(food.sourceChunkIndex, null, 'không xác minh được => bỏ nguồn cũ');
  assert.equal(food.sourceExcerpt, null);

  // Kết quả làm bài phản ánh nguồn mới: câu DNS "Đúng câu hỏi", câu bún chả không còn trỏ tới đoạn TCP
  const review = await takeAllWrong(A, set.body.data.id);
  assert.equal(review[0].source.level, 'question');
  assert.ok(review[0].source.excerpt.includes('DNS'));
  assert.notEqual(review[1].source.level, 'question');
  assert.ok(!JSON.stringify(review[1].source).includes('SYN-ACK'));
});
