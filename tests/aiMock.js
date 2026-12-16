/**
 * Giả lập nhà cung cấp AI (Gemini) cho bộ test – KHÔNG gọi Internet, không tốn phí.
 * Import file này ĐẦU TIÊN (trước helpers.js) để config đọc thấy AI đã "cấu hình".
 *
 *   import '../aiMock.js';
 *   mockAi.reply = { questions: [...] };   // nội dung AI sẽ "trả lời" ở lần gọi tiếp theo
 */
process.env.UNIVERSE_TEST_AI_MOCK = '1';
process.env.AI_PROVIDER = 'gemini';
process.env.GEMINI_API_KEY = 'test-key-gia-lap'; // đặt trước khi config nạp .env => key thật không được dùng
process.env.AI_EMBEDDINGS_ENABLED = 'false';

// failures: hàng đợi lỗi provider giả lập [{ status, message }] – mỗi lần gọi lấy ra 1 lỗi trước khi trả lời bình thường
export const mockAi = { reply: {}, calls: [], failures: [] };

globalThis.fetch = async (url, options = {}) => {
  const address = String(url);
  if (!address.startsWith('https://generativelanguage.googleapis.com/')) {
    throw new Error(`Bộ test chặn request ra ngoài: ${address}`);
  }
  mockAi.calls.push({ url: address, body: options.body ? JSON.parse(options.body) : null });
  const failure = mockAi.failures.shift();
  if (failure) {
    const errorBody = { error: { code: failure.status, message: failure.message } };
    return new Response(JSON.stringify(errorBody), { status: failure.status, headers: { 'content-type': 'application/json' } });
  }
  const text = typeof mockAi.reply === 'string' ? mockAi.reply : JSON.stringify(mockAi.reply);
  const body = {
    candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }],
    modelVersion: 'gia-lap',
    usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
  };
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
};
