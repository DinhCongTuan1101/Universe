/**
 * Thống kê kết quả UniQuiz theo chủ đề – các hàm thuần (không đọc database) để dễ kiểm thử.
 */
import { fold } from './importers/sheetGrid.js';

// Quy tắc dùng chung cho cả backend và phần giải thích trên giao diện
export const STUDY_RULES = {
  // Ngưỡng theo số câu của chủ đề (trong lần làm gần nhất – xem topicVerdict):
  //   ≥ 3 câu: cần ôn khi đúng dưới 60%;  2 câu: cần ôn khi sai cả 2;  1 câu (hoặc đúng 1/2): chưa đủ để kết luận.
  // "Kết quả gần đây" = lần làm bài GẦN NHẤT có chủ đề đó; chỉ gộp thêm các lần trước khi lần đó chưa đủ để
  // kết luận => ôn xong làm lại tốt thì chủ đề hết "yếu", và cảnh báo có ngay sau khi nộp bài.
  minAnswers: 3,
  weakBelow: 60, // tỉ lệ đúng dưới 60% => chủ đề yếu
  minQuestionsForVerdict: 5, // so sánh 2 lần làm: mỗi lần cần ít nhất 5 câu của chủ đề mới kết luận
  minDeltaForVerdict: 20, // và phải chênh ít nhất 20 điểm phần trăm
  weakRule: 'Cần ôn khi: chủ đề có từ 3 câu trở lên và đúng dưới 60%, hoặc chủ đề có 2 câu và sai cả 2. Chủ đề chỉ có 1 câu (hoặc đúng 1/2) chưa đủ để kết luận.',
};

/**
 * Kết luận về một chủ đề từ số câu đúng/tổng:
 *  'WEAK' (cần ôn) | 'OK' (đạt) | 'TOO_FEW' (quá ít câu để kết luận).
 */
export function topicVerdict(result) {
  if (result.total >= STUDY_RULES.minAnswers) return result.accuracy < STUDY_RULES.weakBelow ? 'WEAK' : 'OK';
  if (result.total === 2 && result.correct === 0) return 'WEAK';
  return 'TOO_FEW';
}

/** Khóa so sánh chủ đề: bỏ dấu, chữ thường, gộp khoảng trắng ("Định  tuyến" = "dinh tuyen"). Rỗng => null. */
export function topicKey(topic) {
  const text = String(topic ?? '').trim();
  if (!text) return null;
  return fold(text).replace(/\s+/g, ' ');
}

/** Tỉ lệ đúng (%) làm tròn; chưa có lượt nào => null */
export function accuracy(correct, total) {
  if (!total) return null;
  return Math.round((correct / total) * 100);
}

/** Đếm số câu đúng trong danh sách câu trả lời [{ isCorrect }] */
export function summarize(answers) {
  const total = answers.length;
  const correct = answers.filter((answer) => answer.isCorrect).length;
  return { correct, total, accuracy: accuracy(correct, total) };
}

/** Chủ đề yếu (cần ôn) theo topicVerdict */
export function isWeak(recent) {
  return topicVerdict(recent) === 'WEAK';
}

/**
 * Câu trả lời của các lần làm bài GẦN NHẤT: lấy lần mới nhất; chỉ gộp thêm lần cũ hơn khi phần đã lấy
 * chưa đủ để kết luận (topicVerdict = 'TOO_FEW') và chưa đủ minAnswers câu.
 * @param {Array} rows  câu trả lời của MỘT chủ đề, đã sắp xếp mới nhất trước
 */
export function latestAttemptsRows(rows) {
  const picked = [];
  const attemptsTaken = new Set();
  for (const row of rows) {
    const isNewAttempt = !attemptsTaken.has(row.attemptId);
    if (isNewAttempt && picked.length && topicVerdict(summarize(picked)) !== 'TOO_FEW') break; // đã kết luận được
    attemptsTaken.add(row.attemptId);
    picked.push(row);
  }
  return picked;
}

/**
 * Gom các lượt trả lời theo (bộ câu hỏi, chủ đề).
 * @param {Array} rows  [{ quizSetId, topic, isCorrect, attemptId, submittedAt, questionContent }]
 *                      ĐÃ sắp xếp từ MỚI NHẤT đến cũ nhất
 * @returns {{ groups: Array, untaggedBySet: Map<number, number> }}
 */
/** Tối đa `limit` câu sai khác nhau, theo thứ tự xuất hiện trong danh sách. */
function firstWrongQuestions(rows, limit) {
  const questions = new Set();
  for (const row of rows) {
    if (!row.isCorrect) questions.add(row.questionContent);
  }
  return [...questions].slice(0, limit);
}

export function groupByTopic(rows) {
  const groups = new Map();
  const untaggedBySet = new Map(); // số lượt trả lời của câu hỏi chưa gắn chủ đề

  for (const row of rows) {
    const key = topicKey(row.topic);
    if (!key) {
      untaggedBySet.set(row.quizSetId, (untaggedBySet.get(row.quizSetId) || 0) + 1);
      continue;
    }
    const groupKey = `${row.quizSetId}:${key}`;
    if (!groups.has(groupKey)) {
      // Lượt đầu tiên gặp là lượt mới nhất => lấy cách viết chủ đề hiện tại
      groups.set(groupKey, { quizSetId: row.quizSetId, key, topic: String(row.topic).trim(), rows: [] });
    }
    groups.get(groupKey).rows.push(row);
  }

  const result = [...groups.values()].map((group) => {
    const recentRows = latestAttemptsRows(group.rows);
    const wrongQuestions = firstWrongQuestions(recentRows, 3);
    return {
      quizSetId: group.quizSetId,
      key: group.key,
      topic: group.topic,
      recent: summarize(recentRows),
      overall: summarize(group.rows),
      attempts: new Set(recentRows.map((row) => row.attemptId)).size, // số lượt làm bài trong phần "gần đây"
      lastAnsweredAt: group.rows[0].submittedAt,
      wrongQuestions,
    };
  });
  return { groups: result, untaggedBySet };
}

/**
 * So sánh kết quả một chủ đề giữa lần làm hiện tại và lần trước.
 * @returns {{ delta: number|null, verdict: 'FIRST'|'INSUFFICIENT'|'IMPROVED'|'DECLINED'|'STABLE' }}
 */
export function compareResults(current, previous) {
  if (!previous || !previous.total) return { delta: null, verdict: 'FIRST' };
  const delta = current.accuracy - previous.accuracy;
  const enoughQuestions = current.total >= STUDY_RULES.minQuestionsForVerdict && previous.total >= STUDY_RULES.minQuestionsForVerdict;
  if (!enoughQuestions) return { delta, verdict: 'INSUFFICIENT' };
  if (delta >= STUDY_RULES.minDeltaForVerdict) return { delta, verdict: 'IMPROVED' };
  if (delta <= -STUDY_RULES.minDeltaForVerdict) return { delta, verdict: 'DECLINED' };
  return { delta, verdict: 'STABLE' };
}
