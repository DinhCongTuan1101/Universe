/** Kiểm thử cấu hình "suy nghĩ" (thinking) gửi tới Gemini – fetch giả, KHÔNG gọi Internet. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createProvider } from '../../utils/aiProviders.js';

const realFetch = globalThis.fetch;
test.after(() => (globalThis.fetch = realFetch));

/** Thay fetch bằng hàm trả lần lượt các phản hồi cho trước; ghi lại body đã gửi */
function fakeFetch(responses) {
  const sent = [];
  globalThis.fetch = async (url, options) => {
    sent.push(JSON.parse(options.body));
    const { status = 200, body } = responses[sent.length - 1];
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
  return sent;
}
const ok = { candidates: [{ content: { parts: [{ text: '{"ok":true}' }] }, finishReason: 'STOP' }], usageMetadata: {} };
const chat = (chatModel) => createProvider({ provider: 'gemini', apiKey: 'khoa-gia', chatModel, embeddingModel: 'x' }).chat({ messages: [{ role: 'user', content: 'hi' }], maxTokens: 100, json: true });

test('Gemini: bí danh "-latest" và Gemini 3 dùng mức suy nghĩ thấp; 2.5 Flash tắt suy nghĩ', async () => {
  let sent = fakeFetch([{ body: ok }]);
  await chat('gemini-flash-latest');
  assert.deepEqual(sent[0].generationConfig.thinkingConfig, { thinkingLevel: 'low' });

  sent = fakeFetch([{ body: ok }]);
  await chat('gemini-2.5-flash');
  assert.deepEqual(sent[0].generationConfig.thinkingConfig, { thinkingBudget: 0 });

  sent = fakeFetch([{ body: ok }]);
  await chat('gemini-2.5-pro');
  assert.equal(sent[0].generationConfig.thinkingConfig, undefined, '2.5 Pro không tắt được suy nghĩ => để mặc định');
});

test('Gemini: model không nhận kiểu cấu hình suy nghĩ (400) => thử lại đúng 1 lần với kiểu còn lại', async () => {
  const sent = fakeFetch([{ status: 400, body: { error: { message: 'Thinking level is not supported for this model.' } } }, { body: ok }]);
  const result = await chat('gemini-flash-latest');
  assert.equal(result.text, '{"ok":true}');
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1].generationConfig.thinkingConfig, { thinkingBudget: 0 });

  // Lỗi 400 khác (không liên quan thinking) => không thử lại
  const once = fakeFetch([{ status: 400, body: { error: { message: 'Invalid JSON payload' } } }]);
  await assert.rejects(chat('gemini-flash-latest'), { code: 'AI_BAD_REQUEST' });
  assert.equal(once.length, 1);
});

test('Phân loại lỗi provider: quá tải, giới hạn tần suất, API key, timeout, mạng', async () => {
  const cases = [
    [503, 'This model is currently experiencing high demand. Spikes in demand are usually temporary.', 'AI_OVERLOADED', 503],
    [500, 'An internal error has occurred.', 'AI_OVERLOADED', 503],
    [429, 'You exceeded your current quota', 'AI_PROVIDER_RATE_LIMIT', 429],
    [400, 'API key not valid. Please pass a valid API key.', 'AI_AUTH', 502],
    [403, 'Permission denied', 'AI_FORBIDDEN', 502],
    [504, 'Deadline exceeded', 'AI_TIMEOUT', 504],
  ];
  for (const [providerStatus, message, code, status] of cases) {
    fakeFetch([{ status: providerStatus, body: { error: { message } } }]);
    await assert.rejects(chat('gemini-2.5-flash'), (err) => {
      assert.equal(err.code, code, `HTTP ${providerStatus}`);
      assert.equal(err.status, status);
      assert.doesNotMatch(err.message, /định dạng/, 'lỗi provider không được báo nhầm thành lỗi định dạng');
      if (code === 'AI_OVERLOADED') assert.match(err.message, /quá tải.*chưa được tạo hoặc lưu/s);
      return true;
    });
  }

  globalThis.fetch = async () => {
    throw Object.assign(new Error('aborted'), { name: 'TimeoutError' });
  };
  await assert.rejects(chat('gemini-2.5-flash'), { code: 'AI_TIMEOUT', status: 504 });
  globalThis.fetch = async () => {
    throw new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } });
  };
  await assert.rejects(chat('gemini-2.5-flash'), { code: 'AI_NETWORK', status: 502 });
});

test('Hết token: có chữ nhưng bị cắt => truncated = true; không chữ => AI_MAX_TOKENS như cũ', async () => {
  const cut = '{"questions":[{"type":"MULTIPLE","content":"Câu bị cắt';
  // Gemini
  fakeFetch([{ body: { candidates: [{ content: { parts: [{ text: cut }] }, finishReason: 'MAX_TOKENS' }], usageMetadata: {} } }]);
  let result = await chat('gemini-2.5-flash');
  assert.equal(result.text, cut, 'giữ nguyên văn bản (chat văn bản vẫn dùng được)');
  assert.equal(result.truncated, true);
  fakeFetch([{ body: ok }]);
  assert.equal((await chat('gemini-2.5-flash')).truncated, false);
  fakeFetch([{ body: { candidates: [{ content: { parts: [{ text: '' }] }, finishReason: 'MAX_TOKENS' }] } }]);
  await assert.rejects(chat('gemini-2.5-flash'), { code: 'AI_MAX_TOKENS' });

  // OpenAI
  const openaiChat = () => createProvider({ provider: 'openai', apiKey: 'khoa-gia', chatModel: 'gpt-4o-mini', embeddingModel: 'x' }).chat({ messages: [{ role: 'user', content: 'hi' }], maxTokens: 100, json: true });
  fakeFetch([{ body: { choices: [{ message: { content: cut }, finish_reason: 'length' }], usage: {} } }]);
  result = await openaiChat();
  assert.equal(result.truncated, true);
  fakeFetch([{ body: { choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }], usage: {} } }]);
  assert.equal((await openaiChat()).truncated, false);
  fakeFetch([{ body: { choices: [{ message: { content: '' }, finish_reason: 'length' }], usage: {} } }]);
  await assert.rejects(openaiChat(), { code: 'AI_MAX_TOKENS' });
});
