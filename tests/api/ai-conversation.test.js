/**
 * UniAI hỏi đáp có/không đính kèm tài liệu, trên database thật, AI được GIẢ LẬP (không ra Internet).
 * Kiểm tra: không gọi AI khi không có căn cứ, chỉ lưu nguồn đã truy xuất thật, không lưu câu hỏi dở dang khi lỗi.
 * Tự động BỎ QUA nếu chưa kết nối được MySQL.
 */
import { mockAi } from '../aiMock.js'; // phải đứng đầu: bật AI giả lập trước khi nạp config
import test from 'node:test';
import assert from 'node:assert/strict';
import { prisma, registeredUser, cleanup, dbAvailable, waitFor } from '../helpers.js';
import { RetrievalModel } from '../../models/retrievalModel.js';
import { AiModel } from '../../models/aiModel.js';
import { badRequest } from '../../utils/errors.js';

const NO_SOURCE = 'Không tìm thấy căn cứ trong tài liệu đã chọn. Hãy thử đổi cách hỏi hoặc kiểm tra tài liệu.';

let ok = false;
let A;
let B;
const ctx = {};

test.before(async () => {
  ok = await dbAvailable();
  if (!ok) return;
  A = await registeredUser('aiconv-a');
  B = await registeredUser('aiconv-b');
  const text = 'Giao thức định tuyến OSPF dùng thuật toán Dijkstra để tìm đường đi ngắn nhất.\n'.repeat(4);
  const up = await A.upload('/api/v1/drive/upload', 'files', Buffer.from(text), 'ospf.txt');
  assert.equal(up.status, 201, JSON.stringify(up.body));
  ctx.fileId = up.body.data.files[0].id;
  await waitFor(async () => (await prisma.document.findUnique({ where: { fileId: ctx.fileId } }))?.status === 'READY');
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

async function newConversation(documentIds) {
  const r = await A.post('/api/v1/ai/conversations', documentIds ? { documentIds } : {});
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.data.id;
}
const send = (id, content) => A.post(`/api/v1/ai/conversations/${id}/messages`, { content });
const messageCount = (conversationId) => prisma.aiMessage.count({ where: { conversationId } });
const lastAiRequest = () => JSON.stringify(mockAi.calls.at(-1).body);

test('UniAI 1: không đính kèm tài liệu => AI trả lời kiến thức chung, không có nguồn', async (t) => {
  if (!need(t)) return;
  const id = await newConversation();
  const before = mockAi.calls.length;
  mockAi.reply = 'Định tuyến là chọn đường đi cho gói tin.';

  const r = await send(id, 'Định tuyến là gì?');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(mockAi.calls.length, before + 1, 'gọi AI đúng 1 lần');
  assert.equal(r.body.data.assistantMessage.content, 'Định tuyến là chọn đường đi cho gói tin.');
  assert.equal(r.body.data.assistantMessage.sources, null);
  assert.ok(!lastAiRequest().includes('ĐOẠN TRÍCH TÀI LIỆU'), 'không gửi đoạn tài liệu khi không đính kèm');
  assert.equal(await messageCount(id), 2);
});

test('UniAI 2: có tài liệu + tìm thấy đoạn => AI chỉ dựa trên đoạn, số trích dẫn bịa bị bỏ', async (t) => {
  if (!need(t)) return;
  const id = await newConversation([ctx.fileId]);
  mockAi.reply = 'OSPF dùng thuật toán Dijkstra [1]. Ngoài ra còn dùng Bellman-Ford [5].';

  const r = await send(id, 'OSPF dùng thuật toán nào?');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const sentToAi = lastAiRequest();
  assert.ok(sentToAi.includes('Dijkstra'), 'AI nhận đoạn tài liệu đã truy xuất');
  assert.ok(sentToAi.includes('Chỉ trả lời dựa trên các đoạn trích'), 'prompt yêu cầu chỉ dựa trên tài liệu');
  assert.ok(!sentToAi.includes('kiến thức chung nhưng nói rõ'), 'không còn cho phép trả lời bằng kiến thức chung');

  const answer = r.body.data.assistantMessage;
  assert.equal(answer.content, 'OSPF dùng thuật toán Dijkstra [1]. Ngoài ra còn dùng Bellman-Ford.');
  assert.equal(r.body.data.retrieval, 'keyword');
  assert.equal(answer.sources.uncited, false);
  assert.deepEqual(answer.sources.items.map((s) => s.ref), [1], 'chỉ lưu nguồn được trích dẫn');
  const [source] = answer.sources.items;
  assert.equal(source.fileId, ctx.fileId);
  assert.equal(source.fileName, 'ospf.txt');
  assert.ok(Number.isInteger(source.chunkIndex));

  // Nguồn lưu trong database đúng là một đoạn có thật của tài liệu
  const chunk = await prisma.documentChunk.findFirst({ where: { chunkIndex: source.chunkIndex, document: { fileId: ctx.fileId } } });
  assert.ok(chunk.content.startsWith(source.excerpt));
  const saved = await prisma.aiMessage.findUnique({ where: { id: answer.id } });
  assert.deepEqual(saved.sources, answer.sources);
});

test('UniAI 3: AI không ghi số trích dẫn => giữ các đoạn đã dùng, đánh dấu uncited', async (t) => {
  if (!need(t)) return;
  const id = await newConversation([ctx.fileId]);
  mockAi.reply = 'OSPF tìm đường đi ngắn nhất.';
  const r = await send(id, 'OSPF tìm đường đi như thế nào?');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const { sources } = r.body.data.assistantMessage;
  assert.equal(sources.uncited, true);
  assert.ok(sources.items.length >= 1);
  for (const s of sources.items) assert.equal(s.fileId, ctx.fileId);
});

test('UniAI 4: có tài liệu nhưng không có đoạn liên quan => KHÔNG gọi AI, trả câu cố định', async (t) => {
  if (!need(t)) return;
  const id = await newConversation([ctx.fileId]);
  const before = mockAi.calls.length;
  mockAi.reply = 'AI không được phép trả lời câu này';

  const r = await send(id, 'Quang hợp ở thực vật diễn ra thế nào?');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(mockAi.calls.length, before, 'không có request nào tới AI');
  const answer = r.body.data.assistantMessage;
  assert.equal(answer.content, NO_SOURCE);
  assert.equal(answer.sources.noSource, true);
  assert.deepEqual(answer.sources.items, []);
  assert.equal(answer.model, null);
  assert.equal(await messageCount(id), 2, 'lưu đủ cặp hỏi–đáp');
});

test('UniAI 5: tài liệu đính kèm không còn đọc được => cũng không gọi AI', async (t) => {
  if (!need(t)) return;
  // Tài liệu thứ hai rồi xóa đi => hội thoại vẫn còn id nhưng không đọc được nữa
  const up = await A.upload('/api/v1/drive/upload', 'files', Buffer.from('Nội dung tạm thời về OSPF.'), 'tam.txt');
  const tempId = up.body.data.files[0].id;
  const id = await newConversation([tempId]);
  assert.equal((await A.del(`/api/v1/drive/files/${tempId}`)).status, 200);

  const before = mockAi.calls.length;
  const r = await send(id, 'OSPF là gì?');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(mockAi.calls.length, before);
  assert.ok(r.body.data.assistantMessage.content.startsWith('Không tìm thấy căn cứ trong tài liệu đã chọn'));
});

test('UniAI 6: truy xuất lỗi hoặc AI lỗi => không lưu câu hỏi dở dang', async (t) => {
  if (!need(t)) return;
  const id = await newConversation([ctx.fileId]);
  const originalRetrieve = RetrievalModel.retrieve;
  const originalComplete = AiModel.complete;
  try {
    RetrievalModel.retrieve = async () => {
      throw badRequest('Truy xuất giả lập bị lỗi');
    };
    const r1 = await send(id, 'OSPF dùng thuật toán nào?');
    assert.equal(r1.status, 400);
    assert.equal(await messageCount(id), 0, 'truy xuất lỗi => không có tin nhắn nào');
    RetrievalModel.retrieve = originalRetrieve;

    AiModel.complete = async () => {
      throw badRequest('AI giả lập bị lỗi');
    };
    const r2 = await send(id, 'OSPF dùng thuật toán nào?');
    assert.equal(r2.status, 400);
    assert.equal(await messageCount(id), 0, 'AI lỗi => không có tin nhắn nào');
  } finally {
    RetrievalModel.retrieve = originalRetrieve;
    AiModel.complete = originalComplete;
  }
  const conversation = await prisma.aiConversation.findUnique({ where: { id } });
  assert.equal(conversation.title, 'Cuộc hội thoại mới', 'tiêu đề không bị đổi khi gửi thất bại');
});

test('UniDrive hỏi tài liệu: không có căn cứ => không gọi AI; có căn cứ => chỉ trả nguồn được trích', async (t) => {
  if (!need(t)) return;
  const before = mockAi.calls.length;
  const none = await A.post('/api/v1/drive/ask', { fileIds: [ctx.fileId], question: 'Quang hợp ở thực vật?' });
  assert.equal(none.status, 200, JSON.stringify(none.body));
  assert.equal(mockAi.calls.length, before);
  assert.equal(none.body.data.answer, NO_SOURCE);
  assert.deepEqual(none.body.data.sources, []);

  mockAi.reply = 'Dijkstra [1], và [4].';
  const found = await A.post('/api/v1/drive/ask', { fileIds: [ctx.fileId], question: 'OSPF dùng thuật toán nào?' });
  assert.equal(found.status, 200, JSON.stringify(found.body));
  assert.equal(found.body.data.answer, 'Dijkstra [1], và.');
  assert.deepEqual(found.body.data.sources.map((s) => s.ref), [1]);
});

test('Mở nguồn: lấy đúng đoạn được trích; người không có quyền nhận 404', async (t) => {
  if (!need(t)) return;
  const r = await A.get(`/api/v1/drive/files/${ctx.fileId}/chunks/0`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.chunkIndex, 0);
  assert.equal(r.body.data.fileName, 'ospf.txt');
  assert.ok(r.body.data.content.includes('OSPF'));

  assert.equal((await A.get(`/api/v1/drive/files/${ctx.fileId}/chunks/999`)).status, 404);
  assert.equal((await A.get(`/api/v1/drive/files/${ctx.fileId}/chunks/-1`)).status, 422);
  assert.equal((await B.get(`/api/v1/drive/files/${ctx.fileId}/chunks/0`)).status, 404);
});
