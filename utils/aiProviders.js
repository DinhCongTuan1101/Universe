/**
 * AI Provider Adapter – mỗi provider cài đặt cùng giao diện:
 *   chat({ system, messages:[{role:'user'|'assistant', content}], maxTokens, json, signal }) => { text, model, usage, truncated }
 *   embed({ texts, signal }) => { vectors: number[][], model, usage }
 *   listModels({ signal }) => string[]   (dùng cho "npm run ai:check" / nút kiểm tra kết nối)
 * Gọi REST bằng fetch có sẵn của Node – không cần SDK. API key chỉ tồn tại phía server.
 */

export class ProviderError extends Error {
  constructor(message, { status, code } = {}) {
    super(message);
    this.name = 'ProviderError';
    this.status = status;
    this.code = code;
  }
}

// Câu nhắc chung cho mọi lỗi khi gọi AI: chưa có nội dung nào được tạo hay lưu
const NOT_SAVED = 'Nội dung chưa được tạo hoặc lưu.';

// Lỗi HTTP của provider => thông báo dễ hiểu (tiếng Việt) + mã lỗi để frontend/log phân loại
// Mỗi mục: [thông báo, mã lỗi, mã HTTP UniVerse trả cho trình duyệt]
const HTTP_ERRORS = {
  400: ['Yêu cầu gửi tới AI không hợp lệ (thường do tên model hoặc API key sai định dạng)', 'AI_BAD_REQUEST', 502],
  401: ['API key AI không hợp lệ hoặc đã hết hạn – quản trị viên cần kiểm tra cấu hình', 'AI_AUTH', 502],
  403: ['API key AI không có quyền dùng model này (hoặc chưa bật API / chưa có billing)', 'AI_FORBIDDEN', 502],
  404: ['Model AI không tồn tại hoặc đã ngừng – đặt AI_CHAT_MODEL / AI_EMBEDDING_MODEL khác (chạy "npm run ai:check" để xem danh sách)', 'AI_MODEL_NOT_FOUND', 502],
  429: [`Dịch vụ AI đang giới hạn tần suất (quá nhiều yêu cầu) hoặc tài khoản AI đã hết hạn mức. ${NOT_SAVED} Hãy chờ một lúc rồi thử lại.`, 'AI_PROVIDER_RATE_LIMIT', 429],
  overloaded: [`AI đang quá tải hoặc tạm thời không phục vụ được. ${NOT_SAVED} Hãy thử lại sau ít phút.`, 'AI_OVERLOADED', 503],
  timeout: [`AI phản hồi quá lâu (timeout). ${NOT_SAVED} Hãy thử lại, hoặc rút ngắn nội dung gửi đi.`, 'AI_TIMEOUT', 504],
};
const UNKNOWN_HTTP_ERROR = [`Dịch vụ AI gặp lỗi. ${NOT_SAVED} Vui lòng thử lại sau.`, 'AI_PROVIDER_ERROR', 502];

// Provider báo quá tải / tạm ngừng (Gemini: 503 "The model is overloaded", "high demand", status UNAVAILABLE)
const OVERLOAD_TEXT = /overloaded|high demand|unavailable|try again later|capacity/i;

/** Mã lỗi tạm thời: có thể thử lại sau ít phút (aiModel chỉ tự thử lại đúng 1 lần với lỗi quá tải). */
export const TEMPORARY_AI_ERRORS = new Set(['AI_OVERLOADED', 'AI_TIMEOUT', 'AI_NETWORK', 'AI_PROVIDER_RATE_LIMIT']);

/** Lỗi mạng (không gửi được yêu cầu) => timeout (504) hoặc không kết nối được (502). */
function networkError(err) {
  if (err.name === 'AbortError' || err.name === 'TimeoutError') {
    const [message, code, status] = HTTP_ERRORS.timeout;
    return new ProviderError(message, { code, status });
  }
  const message = `Không kết nối được tới dịch vụ AI (kiểm tra Internet / tường lửa / proxy). ${NOT_SAVED}`;
  const e = new ProviderError(message, { code: 'AI_NETWORK', status: 502 });
  e.providerMessage = err.cause?.code || err.message;
  return e;
}

/** Phân loại mã HTTP + nội dung lỗi gốc của provider thành một mục của HTTP_ERRORS. */
function classifyHttpError(status, raw) {
  // Gemini trả 400 (không phải 401) khi API key sai
  if (status === 400 && /api key (not valid|invalid|expired)/i.test(raw)) return HTTP_ERRORS[401];
  if (status === 429) return HTTP_ERRORS[429];
  if (status === 504) return HTTP_ERRORS.timeout;
  if (status === 503 || status === 500 || status === 502) return HTTP_ERRORS.overloaded;
  if (HTTP_ERRORS[status]) return HTTP_ERRORS[status];
  if (OVERLOAD_TEXT.test(raw)) return HTTP_ERRORS.overloaded;
  return UNKNOWN_HTTP_ERROR;
}

/**
 * Provider trả mã lỗi HTTP. Không đưa nguyên văn lỗi provider ra người dùng thường – chỉ phân loại.
 * Chi tiết gốc nằm ở providerStatus/providerMessage (cho log và trang Admin).
 */
function httpError(res, text, data) {
  const raw = data?.error?.message || text || '';
  const [message, code, status] = classifyHttpError(res.status, raw);
  const err = new ProviderError(message, { status, code });
  err.providerStatus = res.status;
  err.providerMessage = raw.slice(0, 500);
  return err;
}

/** Gửi yêu cầu HTTP tới provider và đọc JSON trả về. Lỗi mạng/HTTP => ném ProviderError. */
async function requestJson(url, { method = 'POST', headers, body, signal }) {
  const allHeaders = {};
  if (body) allHeaders['Content-Type'] = 'application/json';
  Object.assign(allHeaders, headers); // header riêng của provider (API key) – giữ thứ tự ưu tiên như cũ

  let res;
  try {
    res = await fetch(url, { method, headers: allHeaders, body: body ? JSON.stringify(body) : undefined, signal });
  } catch (err) {
    throw networkError(err);
  }

  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // Phản hồi không phải JSON (vd. trang lỗi HTML) => data = null, vẫn dùng text làm thông điệp lỗi
  }
  if (!res.ok) throw httpError(res, text, data);
  return data;
}

// Model "suy nghĩ" (reasoning) tiêu tốn token đầu ra cho bước suy luận => giảm mức suy luận để tiết kiệm.
const OPENAI_REASONING = /^(o\d|gpt-5|gpt-6)/i;

// ------------------------------------------------------------------ OpenAI
function openai({ apiKey, chatModel, embeddingModel }) {
  const headers = { Authorization: `Bearer ${apiKey}` };
  const base = 'https://api.openai.com/v1';
  return {
    name: 'openai',
    async chat({ system, messages, maxTokens, json, signal, model = chatModel }) {
      // OpenAI đặt hướng dẫn hệ thống thành tin nhắn đầu tiên có role "system"
      const allMessages = [];
      if (system) allMessages.push({ role: 'system', content: system });
      allMessages.push(...messages);
      const body = { model, messages: allMessages, max_completion_tokens: maxTokens };
      if (OPENAI_REASONING.test(model)) body.reasoning_effort = 'low';
      if (json) body.response_format = { type: 'json_object' };
      const data = await requestJson(`${base}/chat/completions`, { headers, body, signal });
      const choice = data?.choices?.[0];
      const text = choice?.message?.content ?? '';
      if (!text.trim() && choice?.finish_reason === 'length') {
        const message = 'AI dùng hết giới hạn token trước khi trả lời – tăng AI_MAX_OUTPUT_TOKENS hoặc dùng model không suy luận';
        throw new ProviderError(message, { code: 'AI_MAX_TOKENS', status: 502 });
      }
      if (choice?.message?.refusal) throw new ProviderError('AI từ chối trả lời yêu cầu này', { code: 'AI_BLOCKED', status: 422 });
      const u = data?.usage || {};
      const usage = { promptTokens: u.prompt_tokens ?? null, completionTokens: u.completion_tokens ?? null, totalTokens: u.total_tokens ?? null };
      // truncated: đã có chữ nhưng bị cắt vì hết token (finish_reason "length") – aiModel dùng để báo đúng lỗi khi cần JSON
      return { text, model: data?.model || model, usage, truncated: choice?.finish_reason === 'length' };
    },
    async embed({ texts, signal }) {
      const data = await requestJson(`${base}/embeddings`, { headers, body: { model: embeddingModel, input: texts }, signal });
      // Sắp theo index để vector thứ i khớp với đoạn văn thứ i đã gửi
      const items = [...(data?.data || [])].sort((a, b) => a.index - b.index);
      const vectors = items.map((item) => item.embedding);
      const u = data?.usage || {};
      const usage = { promptTokens: u.prompt_tokens ?? null, completionTokens: 0, totalTokens: u.total_tokens ?? null };
      return { vectors, model: embeddingModel, usage };
    },
    async listModels({ signal } = {}) {
      const data = await requestJson(`${base}/models`, { method: 'GET', headers, signal });
      return (data?.data || []).map((m) => m.id).sort();
    },
  };
}

// ------------------------------------------------------------------ Gemini
/**
 * Giới hạn chế độ "suy nghĩ" (thinking): để mặc định, model mới có thể suy nghĩ rất lâu (vượt timeout)
 * và tiêu hết maxOutputTokens. Gemini 2.5 Flash: tắt hẳn (thinkingBudget 0). Gemini 3 và bí danh
 * "-latest": mức suy nghĩ thấp (thinkingLevel). Gemini 2.5 Pro không tắt được => để mặc định (null).
 */
function geminiThinkingConfig(model) {
  if (/2\.5-flash/.test(model)) return { thinkingBudget: 0 };
  if (/gemini-3|-latest$/.test(model)) return { thinkingLevel: 'low' };
  return null;
}

/** Kiểu cấu hình thinking còn lại – dùng khi model từ chối kiểu đầu tiên. */
function otherThinkingConfig(thinking) {
  if (thinking.thinkingLevel) return { thinkingBudget: 0 };
  return { thinkingLevel: 'low' };
}

/** Lỗi 400 do model không nhận kiểu cấu hình thinking đã gửi (chưa sinh nội dung => thử lại an toàn). */
function isThinkingConfigError(err) {
  return err.providerStatus === 400 && /thinking/i.test(err.providerMessage || '');
}

/** Ghép chữ trả lời từ các phần nội dung, bỏ các phần "suy nghĩ" nội bộ của model. */
function geminiAnswerText(candidate) {
  let text = '';
  for (const part of candidate?.content?.parts || []) {
    if (!part.thought) text += part.text || '';
  }
  return text;
}

/** Câu trả lời rỗng => giải thích lý do: hết token hoặc bị bộ lọc an toàn chặn. */
function checkEmptyGeminiAnswer(candidate) {
  const reason = candidate?.finishReason;
  if (reason === 'MAX_TOKENS') {
    throw new ProviderError('AI dùng hết giới hạn token (có thể do bước suy nghĩ) – tăng AI_MAX_OUTPUT_TOKENS', { code: 'AI_MAX_TOKENS', status: 502 });
  }
  if (reason === 'SAFETY' || reason === 'PROHIBITED_CONTENT') {
    throw new ProviderError('Nội dung bị bộ lọc an toàn của AI từ chối', { code: 'AI_BLOCKED', status: 422 });
  }
}

function gemini({ apiKey, chatModel, embeddingModel }) {
  const headers = { 'x-goog-api-key': apiKey };
  const base = 'https://generativelanguage.googleapis.com/v1beta/models';
  const path = (m) => encodeURIComponent(String(m).replace(/^models\//, ''));
  return {
    name: 'gemini',
    async chat({ system, messages, maxTokens, json, signal, model = chatModel }) {
      // Gemini gọi vai trò trợ lý là "model"
      const contents = [];
      for (const m of messages) {
        contents.push({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] });
      }
      const body = { contents, generationConfig: { maxOutputTokens: maxTokens } };
      if (system) body.systemInstruction = { parts: [{ text: system }] };
      if (json) body.generationConfig.responseMimeType = 'application/json';
      const thinking = geminiThinkingConfig(model);
      if (thinking) body.generationConfig.thinkingConfig = thinking;

      const url = `${base}/${path(model)}:generateContent`;
      let data;
      try {
        data = await requestJson(url, { headers, body, signal });
      } catch (err) {
        // Model không nhận kiểu cấu hình thinking này => thử lại 1 lần với kiểu còn lại
        if (!thinking || !isThinkingConfigError(err)) throw err;
        body.generationConfig.thinkingConfig = otherThinkingConfig(thinking);
        data = await requestJson(url, { headers, body, signal });
      }

      const candidate = data?.candidates?.[0];
      if (!candidate && data?.promptFeedback?.blockReason) {
        throw new ProviderError('Nội dung bị bộ lọc an toàn của AI từ chối', { code: 'AI_BLOCKED', status: 422 });
      }
      const text = geminiAnswerText(candidate);
      if (!text.trim()) checkEmptyGeminiAnswer(candidate);

      // Token đầu ra = phần trả lời + phần suy nghĩ (cả hai đều tính phí)
      const u = data?.usageMetadata || {};
      const completionTokens = (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0) || null;
      const usage = { promptTokens: u.promptTokenCount ?? null, completionTokens, totalTokens: u.totalTokenCount ?? null };
      // truncated: đã có chữ nhưng bị cắt vì hết token (MAX_TOKENS) – aiModel dùng để báo đúng lỗi khi cần JSON
      return { text, model: data?.modelVersion || model, usage, truncated: candidate?.finishReason === 'MAX_TOKENS' };
    },
    async embed({ texts, signal }) {
      const modelName = `models/${String(embeddingModel).replace(/^models\//, '')}`;
      const requests = texts.map((text) => ({ model: modelName, content: { parts: [{ text }] } }));
      const data = await requestJson(`${base}/${path(embeddingModel)}:batchEmbedContents`, { headers, body: { requests }, signal });
      const vectors = (data?.embeddings || []).map((e) => e.values);
      return { vectors, model: embeddingModel, usage: { promptTokens: null, completionTokens: 0, totalTokens: null } };
    },
    async listModels({ signal } = {}) {
      const out = [];
      let pageToken = '';
      // Danh sách model chia trang: đọc tối đa 5 trang × 200 model
      for (let page = 0; page < 5; page++) {
        let url = `${base}?pageSize=200`;
        if (pageToken) url += `&pageToken=${encodeURIComponent(pageToken)}`;
        const data = await requestJson(url, { method: 'GET', headers, signal });

        for (const m of data?.models || []) {
          const methods = m.supportedGenerationMethods || [];
          const canChat = methods.includes('generateContent');
          const canEmbed = methods.includes('embedContent');
          if (!canChat && !canEmbed) continue;
          let label = m.name.replace(/^models\//, '');
          if (canEmbed && !canChat) label += ' (embedding)';
          out.push(label);
        }
        pageToken = data?.nextPageToken;
        if (!pageToken) break;
      }
      return out.sort();
    },
  };
}

const FACTORIES = { openai, gemini };

export function createProvider(cfg) {
  const f = FACTORIES[cfg.provider];
  if (!f || !cfg.apiKey) return null;
  return f(cfg);
}
