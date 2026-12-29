/**
 * Giả lập nhà cung cấp AI (Gemini) cho bộ test – KHÔNG gọi Internet, không tốn phí.
 * Import file này ĐẦU TIÊN (trước helpers.js) để config đọc thấy AI đã "cấu hình".
 *
 *   import '../aiMock.js';
 *   mockAi.reply = { questions: [...] };   // nội dung AI sẽ "trả lời" ở lần gọi tiếp theo
 *   mockAi.reply = (body) => ({ ... });    // hoặc hàm tạo câu trả lời theo yêu cầu đã gửi (body Gemini)
 *   mockAi.replies = [a, b];               // hàng đợi: mỗi lần gọi lấy 1 phần tử trước, hết thì dùng reply
 *   // phần tử dạng { text, finishReason } => giả lập lý do dừng (vd. 'MAX_TOKENS' khi bị cắt giữa chừng)
 */
process.env.UNIVERSE_TEST_AI_MOCK = '1';
process.env.AI_PROVIDER = 'gemini';
process.env.GEMINI_API_KEY = 'test-key-gia-lap'; // đặt trước khi config nạp .env => key thật không được dùng
process.env.AI_EMBEDDINGS_ENABLED = 'false';
process.env.AI_MAX_OUTPUT_TOKENS = '2048'; // trần token cố định cho test (không phụ thuộc .env)

// failures: hàng đợi lỗi provider giả lập [{ status, message }] – mỗi lần gọi lấy ra 1 lỗi trước khi trả lời bình thường
export const mockAi = { reply: {}, replies: [], calls: [], failures: [] };

/** Nội dung + lý do dừng của lần trả lời này. */
function nextAnswer(body) {
  let answer = mockAi.replies.length ? mockAi.replies.shift() : mockAi.reply;
  if (typeof answer === 'function') answer = answer(body);
  let finishReason = 'STOP';
  if (answer && typeof answer === 'object' && 'finishReason' in answer) {
    finishReason = answer.finishReason;
    answer = answer.text;
  }
  const text = typeof answer === 'string' ? answer : JSON.stringify(answer);
  return { text, finishReason };
}

globalThis.fetch = async (url, options = {}) => {
  const address = String(url);
  if (!address.startsWith('https://generativelanguage.googleapis.com/')) {
    throw new Error(`Bộ test chặn request ra ngoài: ${address}`);
  }
  const requestBody = options.body ? JSON.parse(options.body) : null;
  mockAi.calls.push({ url: address, body: requestBody });
  const failure = mockAi.failures.shift();
  if (failure) {
    const errorBody = { error: { code: failure.status, message: failure.message } };
    return new Response(JSON.stringify(errorBody), { status: failure.status, headers: { 'content-type': 'application/json' } });
  }
  const { text, finishReason } = nextAnswer(requestBody);
  const body = {
    candidates: [{ content: { parts: [{ text }] }, finishReason }],
    modelVersion: 'gia-lap',
    usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
  };
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
};
