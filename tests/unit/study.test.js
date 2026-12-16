/** Kiểm thử phần tính toán của tính năng ôn tập: khung giờ trống và thống kê theo chủ đề (không cần DB). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { timeToMinutes, minutesToTime, vnDateTime, toVnParts, addDays, freeSlotsInDay } from '../../utils/freeTime.js';
import { STUDY_RULES, topicKey, summarize, isWeak, topicVerdict, latestAttemptsRows, groupByTopic, compareResults } from '../../utils/studyStats.js';

const at = (text) => timeToMinutes(text);
const show = (slots) => slots.map((slot) => `${minutesToTime(slot.start)}-${minutesToTime(slot.end)}`);

test('giờ Việt Nam: đổi qua lại giữa ngày + phút và Date', () => {
  assert.equal(at('19:30'), 1170);
  assert.equal(at('24:00'), null);
  assert.equal(at(''), null);
  assert.equal(minutesToTime(545), '09:05');
  assert.equal(vnDateTime('2026-12-14', at('19:00')).toISOString(), '2026-12-14T12:00:00.000Z');
  assert.deepEqual(toVnParts(new Date('2026-12-14T17:30:00Z')), { date: '2026-12-15', minutes: 30 }, '00:30 sáng hôm sau theo giờ VN');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
});

test('khung trống: tránh buổi học (đã cộng thời gian đệm) và không chồng nhau', () => {
  const busy = [{ start: at('06:45'), end: at('09:40') }]; // tiết 1–3 (07:00–09:25) ± 15 phút
  const slots = freeSlotsInDay({ busy, windowStart: at('07:00'), windowEnd: at('12:00'), duration: 60, max: 2 });
  assert.deepEqual(show(slots), ['09:45-10:45', '10:45-11:45']);
});

test('khung trống: không đề xuất giờ đã qua, làm tròn lên bội số 15 phút', () => {
  const slots = freeSlotsInDay({ busy: [], windowStart: at('07:00'), windowEnd: at('12:00'), duration: 45, earliest: at('10:07'), max: 5 });
  assert.deepEqual(show(slots), ['10:15-11:00', '11:00-11:45']);
});

test('khung trống: không xếp phiên ôn chứa đúng thời điểm hạn chót', () => {
  const deadline = { start: at('20:00'), end: at('20:00') + 1 };
  const slots = freeSlotsInDay({ busy: [deadline], windowStart: at('19:00'), windowEnd: at('22:00'), duration: 60, max: 3 });
  assert.deepEqual(show(slots), ['19:00-20:00', '20:15-21:15']);
});

test('khung trống: khung giờ quá ngắn hoặc kín lịch => không có khung nào', () => {
  assert.deepEqual(freeSlotsInDay({ busy: [], windowStart: at('19:00'), windowEnd: at('19:30'), duration: 60 }), []);
  assert.deepEqual(freeSlotsInDay({ busy: [{ start: at('18:00'), end: at('23:00') }], windowStart: at('19:00'), windowEnd: at('22:00'), duration: 30 }), []);
});

test('chủ đề: khóa so sánh không phân biệt hoa thường, dấu, khoảng trắng', () => {
  assert.equal(topicKey('  Định   Tuyến '), 'dinh tuyen');
  assert.equal(topicKey('dinh tuyen'), topicKey('ĐỊNH TUYẾN'));
  assert.equal(topicKey(''), null);
  assert.equal(topicKey(null), null);
});

test('kết quả gần đây = lần làm mới nhất (gộp lần cũ chỉ khi chưa đủ 3 câu)', () => {
  const row = (attemptId, isCorrect) => ({ attemptId, isCorrect });
  // Lần 2 (mới) làm đúng hết 5 câu, lần 1 sai hết => chỉ xét lần 2
  const improved = [...Array(5).fill(row(2, true)), ...Array(5).fill(row(1, false))];
  assert.deepEqual(summarize(latestAttemptsRows(improved)), { correct: 5, total: 5, accuracy: 100 });
  // Mỗi lần chỉ 1 câu => gộp 3 lần gần nhất
  const small = [row(9, false), row(8, true), row(7, false), row(6, true)];
  assert.equal(latestAttemptsRows(small).length, STUDY_RULES.minAnswers);
});

test('gom theo bộ câu hỏi + chủ đề; đếm câu chưa gắn chủ đề; nêu câu làm sai', () => {
  const t = new Date('2026-12-14T10:00:00Z');
  const rows = [
    { quizSetId: 1, topic: 'Định tuyến', isCorrect: false, attemptId: 5, submittedAt: t, questionContent: 'Câu A' },
    { quizSetId: 1, topic: 'định tuyến', isCorrect: false, attemptId: 5, submittedAt: t, questionContent: 'Câu B' },
    { quizSetId: 1, topic: 'Định tuyến', isCorrect: true, attemptId: 5, submittedAt: t, questionContent: 'Câu C' },
    { quizSetId: 1, topic: null, isCorrect: true, attemptId: 5, submittedAt: t, questionContent: 'Câu D' },
    { quizSetId: 2, topic: 'Định tuyến', isCorrect: true, attemptId: 6, submittedAt: t, questionContent: 'Câu E' },
  ];
  const { groups, untaggedBySet } = groupByTopic(rows);
  assert.equal(groups.length, 2, 'cùng chủ đề nhưng khác bộ câu hỏi => 2 nhóm');
  const set1 = groups.find((g) => g.quizSetId === 1);
  assert.deepEqual(set1.recent, { correct: 1, total: 3, accuracy: 33 });
  assert.deepEqual(set1.wrongQuestions, ['Câu A', 'Câu B']);
  assert.equal(untaggedBySet.get(1), 1);
  assert.equal(isWeak(set1.recent), true);
  assert.equal(isWeak({ correct: 1, total: 2, accuracy: 50 }), false, 'đúng 1/2 thì chưa kết luận');
  assert.equal(isWeak({ correct: 6, total: 10, accuracy: 60 }), false, '60% là đạt');
});

test('ngưỡng cần ôn theo số câu của chủ đề trong bài: 1 câu chưa kết luận, sai cả 2/2 là cần ôn', () => {
  const r = (correct, total) => ({ correct, total, accuracy: Math.round((correct / total) * 100) });
  assert.equal(topicVerdict(r(0, 1)), 'TOO_FEW');
  assert.equal(topicVerdict(r(1, 2)), 'TOO_FEW');
  assert.equal(topicVerdict(r(2, 2)), 'TOO_FEW');
  assert.equal(topicVerdict(r(0, 2)), 'WEAK');
  assert.equal(topicVerdict(r(1, 3)), 'WEAK');
  assert.equal(topicVerdict(r(2, 3)), 'OK');
  assert.equal(topicVerdict(r(5, 10)), 'WEAK');

  // Lần mới nhất sai cả 2 câu => đã kết luận được, không gộp lần cũ (dù lần cũ đúng hết)
  const row = (attemptId, isCorrect) => ({ attemptId, isCorrect });
  const latestWrong = [row(3, false), row(3, false), row(2, true), row(2, true), row(2, true)];
  assert.deepEqual(summarize(latestAttemptsRows(latestWrong)), { correct: 0, total: 2, accuracy: 0 });
});

test('so sánh tiến bộ: chỉ kết luận khi đủ số câu và chênh lệch rõ', () => {
  const r = (correct, total) => ({ correct, total, accuracy: Math.round((correct / total) * 100) });
  assert.equal(compareResults(r(5, 5), null).verdict, 'FIRST');
  assert.equal(compareResults(r(4, 4), r(1, 4)).verdict, 'INSUFFICIENT', '4 câu mỗi lần là quá ít');
  assert.deepEqual(compareResults(r(5, 5), r(1, 5)), { delta: 80, verdict: 'IMPROVED' });
  assert.equal(compareResults(r(1, 5), r(5, 5)).verdict, 'DECLINED');
  assert.equal(compareResults(r(7, 10), r(6, 10)).verdict, 'STABLE', 'chênh 10 điểm % chưa đủ để kết luận');
});
