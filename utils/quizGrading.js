/** Chấm điểm câu hỏi – logic thuần để kiểm thử độc lập. */
import { fold } from './importers/sheetGrid.js';

export function normalizeShort(s) {
  return fold(String(s ?? ''))
    .replace(/[.,;:!?"'()[\]{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * @param {{type:string, correctAnswer:any}} q
 * @param {any} answer câu trả lời của người dùng
 * @returns {boolean}
 */
export function isCorrect(q, answer) {
  if (answer === undefined || answer === null) return false;
  switch (q.type) {
    case 'SINGLE':
      return typeof answer === 'string' && answer === q.correctAnswer;
    case 'MULTIPLE': {
      if (!Array.isArray(answer) || !Array.isArray(q.correctAnswer)) return false;
      const a = new Set(answer);
      const c = new Set(q.correctAnswer);
      return a.size === c.size && [...c].every((x) => a.has(x));
    }
    case 'TRUE_FALSE':
      return typeof answer === 'boolean' && answer === q.correctAnswer;
    case 'SHORT': {
      const accepted = (Array.isArray(q.correctAnswer) ? q.correctAnswer : [q.correctAnswer]).map(normalizeShort).filter(Boolean);
      return accepted.includes(normalizeShort(answer));
    }
    default:
      return false;
  }
}

/** Kiểm tra câu hỏi hợp lệ về cấu trúc đáp án. Trả về thông báo lỗi hoặc null. */
export function validateQuestion(q) {
  const ids = (q.options || []).map((o) => o.id);
  if (new Set(ids).size !== ids.length) return 'Mã lựa chọn bị trùng';
  switch (q.type) {
    case 'SINGLE':
      if (ids.length < 2) return 'Câu một đáp án cần ít nhất 2 lựa chọn';
      if (typeof q.correctAnswer !== 'string' || !ids.includes(q.correctAnswer)) return 'Chưa chọn đáp án đúng';
      return null;
    case 'MULTIPLE':
      if (ids.length < 2) return 'Câu nhiều đáp án cần ít nhất 2 lựa chọn';
      if (!Array.isArray(q.correctAnswer) || q.correctAnswer.length < 1) return 'Đáp án đúng không hợp lệ';
      // Mọi đáp án đúng phải là mã của một lựa chọn có thật
      for (const answer of q.correctAnswer) {
        if (!ids.includes(answer)) return 'Đáp án đúng không hợp lệ';
      }
      return null;
    case 'TRUE_FALSE':
      return typeof q.correctAnswer === 'boolean' ? null : 'Chưa chọn Đúng/Sai';
    case 'SHORT':
      return Array.isArray(q.correctAnswer) && q.correctAnswer.some((a) => String(a).trim()) ? null : 'Cần ít nhất một đáp án chấp nhận';
    default:
      return 'Loại câu hỏi không hợp lệ';
  }
}

/** Luôn trả về mảng: AI có lúc trả một giá trị đơn thay vì mảng. */
function toArray(value) {
  return Array.isArray(value) ? value : [value];
}

/** Lựa chọn của câu trắc nghiệm (tối đa 8). Thiếu mã lựa chọn => đặt a, b, c... theo thứ tự. */
function sanitizeOptions(rawOptions) {
  const list = Array.isArray(rawOptions) ? rawOptions : [];
  const options = [];
  for (const [index, option] of list.slice(0, 8).entries()) {
    const defaultId = String.fromCharCode(97 + index); // 97 = 'a'
    options.push({
      id: String(option?.id ?? defaultId).slice(0, 4),
      text: String(option?.text ?? option ?? '').slice(0, 1000), // AI có thể trả chuỗi thay vì { id, text }
    });
  }
  return options;
}

/** Đáp án đúng của câu trắc nghiệm: SINGLE là một mã (chuỗi), MULTIPLE là mảng mã. */
function sanitizeChoiceAnswer(type, rawAnswer) {
  if (type === 'SINGLE') return String(Array.isArray(rawAnswer) ? rawAnswer[0] : rawAnswer);
  return toArray(rawAnswer).map(String);
}

/** Chuẩn hóa câu hỏi do AI sinh ra; trả về null nếu không dùng được. */
export function sanitizeGenerated(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const type = ['SINGLE', 'MULTIPLE', 'TRUE_FALSE', 'SHORT'].includes(raw.type) ? raw.type : null;
  if (!type || !raw.content) return null;
  const q = {
    type,
    content: String(raw.content).slice(0, 5000),
    explanation: raw.explanation ? String(raw.explanation).slice(0, 3000) : null,
    difficulty: ['EASY', 'MEDIUM', 'HARD'].includes(raw.difficulty) ? raw.difficulty : 'MEDIUM',
    topic: raw.topic ? String(raw.topic).slice(0, 120) : null,
    options: null,
    correctAnswer: null,
  };
  if (type === 'SINGLE' || type === 'MULTIPLE') {
    q.options = sanitizeOptions(raw.options);
    q.correctAnswer = sanitizeChoiceAnswer(type, raw.correctAnswer);
  } else if (type === 'TRUE_FALSE') {
    q.correctAnswer = raw.correctAnswer === true || String(raw.correctAnswer).toLowerCase() === 'true';
  } else {
    // Câu điền ngắn: danh sách các đáp án chấp nhận được, bỏ đáp án rỗng
    const accepted = [];
    for (const answer of toArray(raw.correctAnswer)) {
      const text = String(answer).slice(0, 300);
      if (text) accepted.push(text);
    }
    q.correctAnswer = accepted;
  }
  // Câu vẫn sai định dạng sau khi chuẩn hóa => bỏ
  if (validateQuestion(q)) return null;
  return q;
}
