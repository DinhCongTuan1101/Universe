/**
 * Lỗi nhà cung cấp AI (giả lập, không ra Internet): phân loại đúng nguyên nhân, thử lại tối đa 1 lần
 * chỉ khi quá tải, và không lưu nội dung khi AI thất bại.
 * Tự động BỎ QUA nếu chưa kết nối được MySQL.
 */
import { mockAi } from '../aiMock.js'; // phải đứng đầu: bật AI giả lập trước khi nạp config
import test from 'node:test';
import assert from 'node:assert/strict';
import { prisma, registeredUser, cleanup, dbAvailable } from '../helpers.js';

const HIGH_DEMAND = { status: 503, message: 'This model is currently experiencing high demand. Please try again later.' };
const QUIZ_TEXT = 'Giao thức định tuyến OSPF dùng thuật toán Dijkstra để tìm đường đi ngắn nhất trong mạng. '.repeat(3);
const QUIZ_REPLY = { questions: [{ type: 'SINGLE', content: 'OSPF dùng thuật toán nào?', options: [{ id: 'a', text: 'Dijkstra' }, { id: 'b', text: 'Bellman-Ford' }, { id: 'c', text: 'Prim' }, { id: 'd', text: 'Kruskal' }], correctAnswer: 'a', topic: 'Định tuyến' }] };

let ok = false;
let A;

test.before(async () => {
  ok = await dbAvailable();
  if (ok) A = await registeredUser('aierr');
});
test.after(async () => {
  mockAi.failures = [];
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
const generate = () => A.post('/api/v1/quiz/generate', { text: QUIZ_TEXT, count: 1, types: ['SINGLE'], difficulty: 'MEDIUM' });

test('Lỗi AI 1: quá tải 2 lần liên tiếp => 503 AI_OVERLOADED, chỉ gọi tối đa 2 lần, không báo nhầm lỗi định dạng', async (t) => {
  if (!need(t)) return;
  mockAi.failures = [HIGH_DEMAND, HIGH_DEMAND, HIGH_DEMAND];
  const before = mockAi.calls.length;
  const r = await generate();
  assert.equal(r.status, 503, JSON.stringify(r.body));
  assert.equal(r.body.code, 'AI_OVERLOADED');
  assert.match(r.body.message, /quá tải/);
  assert.match(r.body.message, /chưa được tạo hoặc lưu/);
  assert.doesNotMatch(r.body.message, /định dạng/);
  assert.equal(mockAi.calls.length - before, 2, 'thử lại đúng 1 lần');
  mockAi.failures = [];
});

test('Lỗi AI 2: quá tải 1 lần rồi thành công => trả kết quả sau lần thử lại duy nhất', async (t) => {
  if (!need(t)) return;
  mockAi.failures = [HIGH_DEMAND];
  mockAi.reply = QUIZ_REPLY;
  const before = mockAi.calls.length;
  const r = await generate();
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.questions.length, 1);
  assert.equal(mockAi.calls.length - before, 2);
});

test('Lỗi AI 3: giới hạn tần suất 429 và API key sai => báo đúng nguyên nhân, không thử lại', async (t) => {
  if (!need(t)) return;
  let before = mockAi.calls.length;
  mockAi.failures = [{ status: 429, message: 'Resource has been exhausted (e.g. check quota).' }];
  let r = await generate();
  assert.equal(r.status, 429, JSON.stringify(r.body));
  assert.equal(r.body.code, 'AI_PROVIDER_RATE_LIMIT');
  assert.equal(mockAi.calls.length - before, 1);

  before = mockAi.calls.length;
  mockAi.failures = [{ status: 400, message: 'API key not valid. Please pass a valid API key.' }];
  r = await generate();
  assert.equal(r.status, 502, JSON.stringify(r.body));
  assert.equal(r.body.code, 'AI_AUTH');
  assert.equal(mockAi.calls.length - before, 1);
  mockAi.failures = [];
});

test('Lỗi AI 4: AI trả dữ liệu hỏng => AI_BAD_JSON (lỗi định dạng thật); không thử lại', async (t) => {
  if (!need(t)) return;
  mockAi.reply = 'đây không phải JSON';
  const before = mockAi.calls.length;
  const r = await generate();
  assert.equal(r.status, 502, JSON.stringify(r.body));
  assert.equal(r.body.code, 'AI_BAD_JSON');
  assert.equal(mockAi.calls.length - before, 1);
});

test('Lỗi AI 5: hỏi UniAI khi AI quá tải => không lưu câu hỏi, cuộc trò chuyện vẫn trống', async (t) => {
  if (!need(t)) return;
  const conv = await A.post('/api/v1/ai/conversations', {});
  assert.equal(conv.status, 201, JSON.stringify(conv.body));
  mockAi.failures = [HIGH_DEMAND, HIGH_DEMAND];
  const r = await A.post(`/api/v1/ai/conversations/${conv.body.data.id}/messages`, { content: 'Định tuyến là gì?' });
  assert.equal(r.status, 503, JSON.stringify(r.body));
  assert.equal(r.body.code, 'AI_OVERLOADED');
  assert.equal(await prisma.aiMessage.count({ where: { conversationId: conv.body.data.id } }), 0);
  const usage = await prisma.aiUsage.findFirst({ where: { userId: A.user.id }, orderBy: { id: 'desc' } });
  assert.equal(usage.success, false);
  assert.equal(usage.errorCode, 'AI_OVERLOADED');
  mockAi.failures = [];
});

test('Lỗi AI 6: chat văn bản bị cắt vì hết token => vẫn trả phần đã nhận như trước, không thử lại', async (t) => {
  if (!need(t)) return;
  const conv = await A.post('/api/v1/ai/conversations', {});
  mockAi.reply = { text: 'Định tuyến là quá trình chọn đường đi cho gói', finishReason: 'MAX_TOKENS' };
  const before = mockAi.calls.length;
  const r = await A.post(`/api/v1/ai/conversations/${conv.body.data.id}/messages`, { content: 'Định tuyến là gì?' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.assistantMessage.content, 'Định tuyến là quá trình chọn đường đi cho gói');
  assert.equal(mockAi.calls.length - before, 1);
});
