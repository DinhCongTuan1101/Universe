/**
 * Sinh nhiều câu hỏi UniQuiz theo lô (database thật, AI GIẢ LẬP – không ra Internet, không tốn phí):
 * frontend gọi 1 lần, server chia lô vừa AI_MAX_OUTPUT_TOKENS = 2048, tránh lặp giữa các lô,
 * phân biệt JSON bị cắt vì hết token (AI_MAX_TOKENS) với JSON hỏng thật (AI_BAD_JSON),
 * giữ các lô hợp lệ khi lô sau lỗi, và chỉ lưu khi người dùng bấm Lưu.
 * Tự động BỎ QUA nếu chưa kết nối được MySQL.
 */
import { mockAi } from '../aiMock.js'; // phải đứng đầu: bật AI giả lập trước khi nạp config
import test from 'node:test';
import assert from 'node:assert/strict';
import { prisma, registeredUser, cleanup, dbAvailable, waitFor } from '../helpers.js'; // nạp setupEnv trước config
import config from '../../config/index.js';

let ok = false;
let A;
const ctx = {};

const UML = 'Biểu đồ lớp UML mô tả các lớp, thuộc tính, phương thức và quan hệ kế thừa, kết hợp, phụ thuộc giữa các lớp. '.repeat(14);
const SEQ = 'Biểu đồ tuần tự UML thể hiện thông điệp trao đổi giữa các đối tượng theo trục thời gian với đường sống. '.repeat(14);
const TEXT = 'Biểu đồ ca sử dụng UML mô tả tác nhân và các chức năng hệ thống cung cấp cho tác nhân đó. '.repeat(3);
const options = [
  { id: 'a', text: 'Lớp có thuộc tính' },
  { id: 'b', text: 'Lớp không có tên' },
  { id: 'c', text: 'Lớp có phương thức' },
  { id: 'd', text: 'Lớp là cơ sở dữ liệu' },
];

let seq = 0;
/** Một câu hợp lệ, nội dung khác nhau theo n */
function makeQuestion(type, n) {
  const base = { content: `Câu ${n}: phát biểu nào đúng về biểu đồ lớp UML, khía cạnh ${n}?`, explanation: 'Biểu đồ lớp có thuộc tính và phương thức.', difficulty: 'MEDIUM', topic: 'Biểu đồ lớp' };
  if (type === 'MULTIPLE') return { ...base, type, options, correctAnswer: ['a', 'c'] };
  if (type === 'TRUE_FALSE') return { ...base, type, correctAnswer: true };
  return { ...base, type: 'SINGLE', options, correctAnswer: 'a' };
}
const systemText = (call) => call.body.systemInstruction.parts[0].text;
const userText = (call) => call.body.contents[0].parts[0].text;
/** Số câu server yêu cầu trong prompt của lần gọi này */
const askedCount = (call) => Number(systemText(call).match(/tạo ĐÚNG (\d+) câu/)[1]);
/** AI giả lập trả đúng số câu được yêu cầu, mỗi câu mới */
const batchReply = (type = 'MULTIPLE') => (body) => ({ questions: Array.from({ length: askedCount({ body }) }, () => makeQuestion(type, ++seq)) });
/** JSON bị cắt giữa chừng kèm lý do dừng MAX_TOKENS */
const truncated = () => ({ text: JSON.stringify({ questions: [makeQuestion('MULTIPLE', 9000), makeQuestion('MULTIPLE', 9001)] }).slice(0, 260), finishReason: 'MAX_TOKENS' });

test.before(async () => {
  ok = await dbAvailable();
  if (!ok) return;
  A = await registeredUser('qgen');
  const up = await A.upload('/api/v1/drive/upload', 'files', Buffer.from(`${UML}\n\n${SEQ}`), 'uml.txt');
  assert.equal(up.status, 201, JSON.stringify(up.body));
  ctx.fileId = up.body.data.files[0].id;
  await waitFor(async () => (await prisma.document.findUnique({ where: { fileId: ctx.fileId } }))?.status === 'READY');
});
test.after(async () => {
  mockAi.replies = [];
  mockAi.failures = [];
  if (ok) await cleanup();
  await prisma.$disconnect();
});
test.beforeEach(() => {
  mockAi.replies = [];
  mockAi.failures = [];
  mockAi.reply = batchReply();
});
const need = (t) => {
  if (!ok) {
    t.skip('Chưa kết nối được MySQL – cấu hình DATABASE_URL và chạy "npm run db:deploy"');
    return false;
  }
  return true;
};

/** Gọi API sinh câu hỏi, trả về phản hồi và các lần gọi AI phát sinh */
async function generate(body, client = A) {
  const before = mockAi.calls.length;
  const res = await client.post('/api/v1/quiz/generate', body);
  return { res, calls: mockAi.calls.slice(before) };
}
const fromFile = (extra) => ({ fileId: ctx.fileId, difficulty: 'MEDIUM', ...extra });

test('Sinh theo lô 1: trần 2048 token – 1, 10, 11, 15, 30 câu đều nhận đúng số câu, mỗi lô vừa ngân sách', async (t) => {
  if (!need(t)) return;
  assert.equal(config.ai.maxOutputTokens, 2048);
  const cases = [
    [1, ['SINGLE'], 1],
    [10, ['SINGLE'], 2],
    [11, ['SINGLE'], 2],
    [15, ['SINGLE'], 3],
    [30, ['SINGLE'], 5],
    [15, ['MULTIPLE'], 3], // trường hợp trong ảnh: 15 câu chỉ Nhiều đáp án
    [30, ['MULTIPLE'], 6],
  ];
  for (const [count, types, expectedCalls] of cases) {
    mockAi.reply = batchReply(types[0]);
    const { res, calls } = await generate(fromFile({ count, types }));
    const label = `${count} câu ${types}`;
    assert.equal(res.status, 200, `${label}: ${JSON.stringify(res.body)}`);
    const data = res.body.data;
    assert.equal(data.questions.length, count, label);
    assert.equal(data.requested, count);
    assert.equal(data.received, count);
    assert.equal(data.discarded, 0);
    assert.equal(calls.length, expectedCalls, `${label}: số lần gọi AI`);
    assert.equal(calls.reduce((sum, call) => sum + askedCount(call), 0), count, `${label}: tổng số câu yêu cầu các lô = số câu`);
    for (const call of calls) {
      assert.equal(call.body.generationConfig.maxOutputTokens, 2048);
      assert.ok(askedCount(call) <= (types[0] === 'MULTIPLE' ? 5 : 7), `${label}: lô không vượt ngân sách token`);
      assert.match(systemText(call), new RegExp(`Dạng câu hỏi cho phép: ${types[0]}\\. Độ khó: MEDIUM`));
      assert.equal(userText(call), userText(calls[0]), 'nguồn giống nhau ở mọi lô (tải một lần)');
    }
    assert.ok(data.questions.every((q) => types.includes(q.type)));
    assert.equal(new Set(data.questions.map((q) => q.content)).size, count, 'không có câu trùng');
    if (expectedCalls > 1) {
      assert.match(systemText(calls[1]), /ĐÃ CÓ các câu hỏi/, 'lô sau gửi kèm câu đã có để tránh lặp');
      assert.ok(systemText(calls[1]).includes(data.questions[0].content.slice(0, 40)));
      assert.match(data.note, new RegExp(`Đã dùng ${expectedCalls} lượt AI`));
    } else {
      assert.doesNotMatch(systemText(calls[0]), /ĐÃ CÓ/);
    }
    assert.match(data.note, /chưa được lưu/);
  }
  assert.equal(await prisma.quizSet.count({ where: { userId: A.user.id } }), 0, 'sinh câu hỏi không tự lưu');
});

test('Sinh theo lô 2: chủ đề phù hợp, chủ đề "dtyj" và bỏ trống chủ đề – 15 câu MULTIPLE, có nguồn', async (t) => {
  if (!need(t)) return;
  for (const chapter of ['biểu đồ tuần tự', 'dtyj', undefined]) {
    const { res, calls } = await generate(fromFile({ count: 15, types: ['MULTIPLE'], chapter }));
    assert.equal(res.status, 200, `${chapter}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.data.questions.length, 15);
    assert.equal(calls.length, 3);
    for (const call of calls) {
      if (chapter) assert.ok(systemText(call).includes(`chủ đề: ${chapter}`), 'mỗi lô giữ chủ đề');
      else assert.doesNotMatch(systemText(call), /Tập trung vào/);
      assert.match(userText(call), /Biểu đồ/, 'AI nhận nội dung tài liệu');
    }
    // Nguồn do server dò từ tài liệu (câu nhắc "biểu đồ lớp", "thuộc tính", "phương thức")
    for (const q of res.body.data.questions) {
      assert.ok(q.source?.excerpt, 'câu có nguồn dò từ tài liệu');
      assert.equal(q.sourceChunkIndex, q.source.chunkIndex);
    }
  }
});

test('Sinh theo lô 3: lô bị cắt vì hết token => chia nhỏ, vẫn đủ 15 câu; không vá JSON dở', async (t) => {
  if (!need(t)) return;
  mockAi.replies = [batchReply(), truncated()];
  const { res, calls } = await generate(fromFile({ count: 15, types: ['MULTIPLE'] }));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const data = res.body.data;
  assert.equal(data.questions.length, 15);
  assert.deepEqual(calls.map(askedCount), [5, 5, 3, 3, 3, 1], 'lô bị cắt được chia đôi');
  assert.ok(!data.questions.some((q) => /khía cạnh 900[01]/.test(q.content)), 'không lấy câu từ JSON bị cắt');
  assert.equal(data.received, 15);
  assert.match(data.note, /Đã dùng 6 lượt AI/);
  assert.doesNotMatch(data.note, /Chỉ nhận được/);
});

test('Sinh theo lô 4: lô sau luôn bị cắt => giữ các lô hợp lệ, báo thiếu x/y; không chia được nữa thì dừng', async (t) => {
  if (!need(t)) return;
  mockAi.replies = [batchReply()];
  mockAi.reply = truncated;
  let { res, calls } = await generate(fromFile({ count: 15, types: ['MULTIPLE'] }));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.data.questions.length, 5, 'giữ 5 câu của lô đầu');
  assert.deepEqual(calls.map(askedCount), [5, 5, 3, 2, 1], 'chia tới lô 1 câu rồi dừng');
  assert.match(res.body.data.note, /Chỉ nhận được 5\/15 câu hợp lệ: .*hết giới hạn token/);

  // Không có lô nào thành công => báo đúng nguyên nhân AI_MAX_TOKENS, không phải AI_BAD_JSON
  ({ res, calls } = await generate(fromFile({ count: 4, types: ['MULTIPLE'] })));
  assert.equal(res.status, 502, JSON.stringify(res.body));
  assert.equal(res.body.code, 'AI_MAX_TOKENS');
  assert.match(res.body.message, /hết giới hạn token/);
  assert.doesNotMatch(res.body.message, /định dạng/);
  assert.deepEqual(calls.map(askedCount), [4, 2, 1]);

  ({ res, calls } = await generate({ text: TEXT, count: 1, types: ['MULTIPLE'] }));
  assert.equal(res.body.code, 'AI_MAX_TOKENS');
  assert.equal(calls.length, 1, 'lô 1 câu bị cắt => không gọi lại');
});

test('Sinh theo lô 5: JSON hỏng thật => AI_BAD_JSON, không tự thử lại; ở lô sau thì giữ lô trước', async (t) => {
  if (!need(t)) return;
  mockAi.reply = 'đây không phải JSON';
  let { res, calls } = await generate(fromFile({ count: 15, types: ['MULTIPLE'] }));
  assert.equal(res.status, 502, JSON.stringify(res.body));
  assert.equal(res.body.code, 'AI_BAD_JSON');
  assert.equal(calls.length, 1);

  mockAi.replies = [batchReply(), 'vẫn không phải JSON'];
  mockAi.reply = batchReply();
  ({ res, calls } = await generate(fromFile({ count: 15, types: ['MULTIPLE'] })));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.data.questions.length, 5);
  assert.equal(calls.length, 2, 'dừng ngay sau JSON hỏng, không gọi thêm');
  assert.match(res.body.data.note, /Chỉ nhận được 5\/15 câu hợp lệ: .*sai định dạng/);
});

test('Sinh theo lô 6: câu trùng, sai loại, sai định dạng bị loại và được bù bằng lô sau', async (t) => {
  if (!need(t)) return;
  const first = makeQuestion('MULTIPLE', ++seq);
  const duplicate = { ...first, content: `  ${first.content.toUpperCase()} !! ` };
  mockAi.replies = [{ questions: [first, makeQuestion('MULTIPLE', ++seq), duplicate, makeQuestion('SINGLE', ++seq), { type: 'MULTIPLE', content: 'Thiếu đáp án' }] }];
  const { res, calls } = await generate(fromFile({ count: 5, types: ['MULTIPLE'] }));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const data = res.body.data;
  assert.equal(data.questions.length, 5);
  assert.deepEqual(calls.map(askedCount), [5, 3], 'lô bù đúng số câu còn thiếu');
  assert.equal(data.received, 8);
  assert.equal(data.discarded, 3);
  assert.ok(data.questions.every((q) => q.type === 'MULTIPLE'));
  assert.equal(new Set(data.questions.map((q) => q.content.toLowerCase())).size, 5);
});

test('Sinh theo lô 7: AI chỉ trả câu trùng => dừng sớm; AI trả thiếu mãi => dừng ở giới hạn số lần gọi', async (t) => {
  if (!need(t)) return;
  const same = makeQuestion('MULTIPLE', ++seq);
  mockAi.reply = { questions: [same] };
  let { res, calls } = await generate(fromFile({ count: 15, types: ['MULTIPLE'] }));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.data.questions.length, 1);
  assert.equal(calls.length, 2, 'lô thứ hai không thêm được câu mới => dừng');
  assert.match(res.body.data.note, /Chỉ nhận được 1\/15 câu hợp lệ: AI không tạo thêm được/);

  mockAi.reply = () => ({ questions: [makeQuestion('MULTIPLE', ++seq)] }); // mỗi lần chỉ 1 câu
  ({ res, calls } = await generate(fromFile({ count: 15, types: ['MULTIPLE'] })));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(calls.length, 6, '3 lô kế hoạch + 3 lần gọi thêm');
  assert.equal(res.body.data.questions.length, 6);
  assert.match(res.body.data.note, /Chỉ nhận được 6\/15 câu hợp lệ: đã đạt giới hạn 6 lần gọi AI/);
});

test('Sinh theo lô 8: quá tải ở lô sau => giữ lô trước; mỗi lần gọi ghi một lượt AI', async (t) => {
  if (!need(t)) return;
  const usageBefore = await prisma.aiUsage.count({ where: { userId: A.user.id, feature: 'quiz.generate' } });
  const overloaded = { status: 503, message: 'The model is overloaded. Please try again later.' };
  mockAi.replies = [batchReply()];
  const realFetch = globalThis.fetch;
  let n = 0;
  // Lần gọi thứ 2 và lần thử lại của nó đều quá tải
  globalThis.fetch = (url, opts) => {
    n += 1;
    if (n === 2 || n === 3) mockAi.failures = [overloaded];
    return realFetch(url, opts);
  };
  try {
    const { res, calls } = await generate(fromFile({ count: 10, types: ['MULTIPLE'] }));
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.questions.length, 5);
    assert.equal(calls.length, 3, 'lô 1 + lô 2 (thử lại 1 lần do quá tải)');
    assert.match(res.body.data.note, /Chỉ nhận được 5\/10 câu hợp lệ: AI đang quá tải/);
  } finally {
    globalThis.fetch = realFetch;
  }
  const usageAfter = await prisma.aiUsage.count({ where: { userId: A.user.id, feature: 'quiz.generate' } });
  assert.equal(usageAfter - usageBefore, 2, 'mỗi lần gọi complete() ghi 1 dòng usage (lô thành công + lô lỗi)');
});

test('Sinh theo lô 9: hết hạn mức AI giữa chừng => giữ lô trước, báo hết lượt', async (t) => {
  if (!need(t)) return;
  const B = await registeredUser('qgen-quota');
  const rows = Array.from({ length: config.ai.dailyRequestLimit - 1 }, () => ({ userId: B.user.id, feature: 'test.fill', provider: 'gemini', model: 'gia-lap', success: true, durationMs: 0 }));
  await prisma.aiUsage.createMany({ data: rows });
  mockAi.reply = batchReply('SINGLE');
  const { res, calls } = await generate({ text: TEXT, count: 10, types: ['SINGLE'] }, B);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(calls.length, 1, 'lô 2 bị chặn bởi hạn mức trước khi gọi AI');
  assert.equal(res.body.data.questions.length, 5);
  assert.match(res.body.data.note, /hết lượt AI hôm nay/);

  const again = await generate({ text: TEXT, count: 10, types: ['SINGLE'] }, B);
  assert.equal(again.res.status, 429);
  assert.equal(again.res.body.code, 'AI_DAILY_LIMIT');
  assert.equal(again.calls.length, 0);
});

test('Sinh theo lô 10: chỉ lưu khi bấm Lưu – lưu các câu đã chọn kèm nguồn đã xác minh', async (t) => {
  if (!need(t)) return;
  const { res } = await generate(fromFile({ count: 11, types: ['MULTIPLE'], chapter: 'biểu đồ lớp' }));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(await prisma.quizSet.count({ where: { userId: A.user.id } }), 0);
  const chosen = res.body.data.questions.slice(0, 9);
  const set = await A.post('/api/v1/quiz/sets', { title: 'Ôn UML', sourceFileId: ctx.fileId, questions: chosen });
  assert.equal(set.status, 201, JSON.stringify(set.body));
  const saved = await prisma.question.findMany({ where: { quizSetId: set.body.data.id }, orderBy: { orderIndex: 'asc' } });
  assert.equal(saved.length, 9);
  assert.ok(saved.every((q) => q.type === 'MULTIPLE' && q.sourceChunkIndex !== null && q.sourceExcerpt));
});
