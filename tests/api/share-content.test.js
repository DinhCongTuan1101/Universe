/**
 * UniShare – chia sẻ tài liệu UniDrive và bộ câu hỏi UniQuiz, trên database MySQL thật.
 * Kiểm tra: quyền sở hữu, không lộ đáp án trước khi nộp, không lộ tài liệu nguồn chưa chọn,
 * gỡ bài không xóa nội dung gốc, kiểm duyệt và Thùng rác. Tự động BỎ QUA nếu chưa kết nối được MySQL.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { prisma, registeredUser, cleanup, dbAvailable } from '../helpers.js';

let ok = false;
let P; // người đăng
let V; // người xem
let M; // kiểm duyệt viên
const ctx = {};

test.before(async () => {
  ok = await dbAvailable();
  if (!ok) return;
  P = await registeredUser('share-p');
  V = await registeredUser('share-v');
  M = await registeredUser('share-mod');
  await prisma.user.update({ where: { id: M.user.id }, data: { role: 'MODERATOR' } });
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

const QUESTIONS = [
  { type: 'SINGLE', content: 'Khóa chính dùng để làm gì?', options: [{ id: 'a', text: 'Định danh duy nhất mỗi dòng' }, { id: 'b', text: 'Tăng tốc mạng' }], correctAnswer: 'a', explanation: 'GIAI-THICH-BI-MAT', topic: 'Khóa' },
  { type: 'TRUE_FALSE', content: 'Khóa ngoại tham chiếu tới khóa chính bảng khác?', correctAnswer: true, explanation: 'GIAI-THICH-BI-MAT', topic: 'Khóa' },
  { type: 'SHORT', content: 'Viết tắt của Structured Query Language?', correctAnswer: ['SQL'], explanation: 'GIAI-THICH-BI-MAT', topic: 'SQL' },
];

/** Chuỗi JSON không được chứa đáp án / giải thích trước khi nộp */
function assertNoAnswers(body, where) {
  const json = JSON.stringify(body);
  assert.ok(!json.includes('correctAnswer'), `${where}: không được có correctAnswer`);
  assert.ok(!json.includes('GIAI-THICH-BI-MAT'), `${where}: không được có giải thích`);
}

const quizPost = (fields = {}) => ({ type: 'QUIZ', title: 'Bộ câu hỏi Cơ sở dữ liệu', content: 'Ôn tập chương khóa và SQL cơ bản', subjectName: 'Cơ sở dữ liệu', topic: 'Khóa', quizSetId: ctx.setId, copyrightConfirmed: true, ...fields });

// ---------------------------------------------------------------- 1 + 2 + 5
test('Chia sẻ 1: chỉ chia sẻ được nội dung của mình; tài liệu nguồn KHÔNG tự công khai theo bộ câu hỏi', async (t) => {
  if (!need(t)) return;
  const up = await P.upload('/api/v1/drive/upload', 'files', Buffer.from('Tài liệu nguồn riêng tư về khóa chính, khóa ngoại.'), 'nguon-rieng.txt');
  ctx.sourceFileId = up.body.data.files[0].id;
  const set = await P.post('/api/v1/quiz/sets', { title: 'CSDL – Khóa', sourceFileId: ctx.sourceFileId, questions: QUESTIONS });
  assert.equal(set.status, 201, JSON.stringify(set.body));
  ctx.setId = set.body.data.id;
  const empty = await P.post('/api/v1/quiz/sets', { title: 'Bộ rỗng', questions: [] });
  const vSet = await V.post('/api/v1/quiz/sets', { title: 'Bộ của V', questions: QUESTIONS.slice(0, 1) });

  assert.equal((await P.post('/api/v1/community/posts', quizPost({ copyrightConfirmed: false }))).status, 400, 'bắt buộc xác nhận quyền chia sẻ');
  assert.equal((await P.post('/api/v1/community/posts', quizPost({ quizSetId: vSet.body.data.id }))).status, 400, 'không chia sẻ bộ câu hỏi của người khác');
  assert.equal((await V.post('/api/v1/community/posts', quizPost())).status, 400, 'V không chia sẻ được bộ của P');
  assert.equal((await V.post('/api/v1/community/posts', { type: 'DOCUMENT', title: 'Tài liệu của P', content: 'Chia sẻ hộ tài liệu', fileId: ctx.sourceFileId, copyrightConfirmed: true })).status, 400, 'V không chia sẻ được file của P');
  assert.equal((await P.post('/api/v1/community/posts', quizPost({ quizSetId: empty.body.data.id }))).status, 400, 'bộ câu hỏi rỗng');
  assert.equal((await P.post('/api/v1/community/posts', quizPost({ quizSetId: null }))).status, 400, 'loại QUIZ phải có bộ câu hỏi');
  assert.equal((await P.post('/api/v1/community/posts', quizPost({ type: 'ARTICLE' }))).status, 400, 'bộ câu hỏi chỉ gắn vào loại QUIZ');

  const created = await P.post('/api/v1/community/posts', quizPost());
  assert.equal(created.status, 201, JSON.stringify(created.body));
  ctx.postId = created.body.data.id;
  assert.equal(created.body.data.fileId, null, 'không tự đính kèm tài liệu nguồn');

  // Người xem: thấy thông tin công khai của bộ câu hỏi, KHÔNG thấy câu hỏi/đáp án/tài liệu nguồn
  const view = await V.get(`/api/v1/community/posts/${ctx.postId}`);
  assert.equal(view.status, 200);
  assert.deepEqual(view.body.data.quizSet, { id: ctx.setId, title: 'CSDL – Khóa', description: null, chapter: null, questionCount: 3, topics: view.body.data.quizSet.topics });
  assert.deepEqual([...view.body.data.quizSet.topics].sort(), ['Khóa', 'SQL']);
  assert.equal(view.body.data.canPlayQuiz, true);
  assertNoAnswers(view.body, 'chi tiết bài');
  assert.ok(!JSON.stringify(view.body).includes('nguon-rieng'), 'không lộ tên tài liệu nguồn');
  assert.equal((await V.get(`/api/v1/drive/files/${ctx.sourceFileId}/download`)).status, 404, 'tài liệu nguồn chưa được chia sẻ');
  assert.equal((await V.get(`/api/v1/quiz/sets/${ctx.setId}`)).status, 404, 'không xem được trang soạn (có đáp án)');
  assert.equal((await V.get(`/api/v1/quiz/sets/${ctx.setId}/flashcards`)).status, 404);
  const firstQuestion = await prisma.question.findFirst({ where: { quizSetId: ctx.setId } });
  assert.equal((await V.post(`/api/v1/quiz/sets/${ctx.setId}/flashcards/${firstQuestion.id}/reveal`)).status, 404, 'không lật thẻ xem đáp án');
  assert.equal((await V.patch(`/api/v1/quiz/sets/${ctx.setId}`, { title: 'Sửa trộm' })).status, 404, 'không sửa được bộ câu hỏi');

  const list = (await V.get('/api/v1/community/posts?type=QUIZ')).body.data.items;
  const listed = list.find((item) => item.id === ctx.postId);
  assert.deepEqual(listed.quizSet, { title: 'CSDL – Khóa' });

  // Người đăng CHỌN RIÊNG chia sẻ tài liệu nguồn => lúc đó người xem mới tải được
  const withSource = await P.patch(`/api/v1/community/posts/${ctx.postId}`, { fileId: ctx.sourceFileId });
  assert.equal(withSource.status, 200, JSON.stringify(withSource.body));
  assert.equal((await V.get(`/api/v1/drive/files/${ctx.sourceFileId}/download`)).status, 200);
  assert.equal((await P.patch(`/api/v1/community/posts/${ctx.postId}`, { fileId: null })).status, 200);
  assert.equal((await V.get(`/api/v1/drive/files/${ctx.sourceFileId}/download`)).status, 404, 'bỏ chọn => hết quyền tải');
});

// ---------------------------------------------------------------- 4
test('Chia sẻ 2: người xem làm bài bằng cơ chế quiz có sẵn – không thấy đáp án trước khi nộp', async (t) => {
  if (!need(t)) return;
  const start = await V.post(`/api/v1/quiz/sets/${ctx.setId}/attempts`, { mode: 'MOCK', shuffle: false });
  assert.equal(start.status, 201, JSON.stringify(start.body));
  assertNoAnswers(start.body, 'bắt đầu làm bài');
  const attemptId = start.body.data.attempt.id;

  const during = await V.get(`/api/v1/quiz/attempts/${attemptId}`);
  assert.equal(during.status, 200);
  assertNoAnswers(during.body, 'đang làm bài');
  assert.equal(during.body.data.attempt.canManage, false);
  assert.equal(during.body.data.attempt.sharedPostId, ctx.postId);
  assert.equal(during.body.data.attempt.quizSet.userId, undefined, 'không trả id chủ bộ câu hỏi');
  assert.equal((await P.get(`/api/v1/quiz/attempts/${attemptId}`)).status, 404, 'bài làm của V chỉ V xem được');

  const saved = await V.put(`/api/v1/quiz/attempts/${attemptId}/answers`, { answers: [{ questionId: start.body.data.questions[0].id, answer: 'a' }] });
  assert.equal(saved.status, 200);
  assertNoAnswers(saved.body, 'lưu tạm');

  const submitted = await V.post(`/api/v1/quiz/attempts/${attemptId}/submit`, { answers: [] });
  assert.equal(submitted.status, 200);
  assert.ok(JSON.stringify(submitted.body).includes('correctAnswer'), 'nộp rồi mới xem đáp án');
  assert.equal(submitted.body.data.attempt.correctCount, 1);

  // Chế độ Luyện tập: chỉ câu ĐÃ trả lời mới có đáp án
  const practice = await V.post(`/api/v1/quiz/sets/${ctx.setId}/attempts`, { mode: 'PRACTICE', shuffle: false });
  assertNoAnswers(practice.body, 'bắt đầu luyện tập');
  const answered = await V.post(`/api/v1/quiz/attempts/${practice.body.data.attempt.id}/answer`, { questionId: practice.body.data.questions[0].id, answer: 'b' });
  assert.equal(answered.status, 200);
  assert.equal(answered.body.data.isCorrect, false);
  const practiceView = (await V.get(`/api/v1/quiz/attempts/${practice.body.data.attempt.id}`)).body.data;
  assert.ok(practiceView.questions[0].correctAnswer !== undefined, 'câu đã trả lời có đáp án');
  assert.equal(practiceView.questions[1].correctAnswer, undefined, 'câu chưa trả lời không có đáp án');

  // Chủ bộ câu hỏi vẫn quản lý như cũ
  assert.equal((await P.get(`/api/v1/quiz/sets/${ctx.setId}`)).body.data.questions.length, 3);
});

// ---------------------------------------------------------------- 6
test('Chia sẻ 3: báo cáo & kiểm duyệt – bài bị ẩn thì không ai khác làm bài được; khôi phục thì làm lại được', async (t) => {
  if (!need(t)) return;
  assert.equal((await P.post('/api/v1/community/reports', { targetType: 'POST', targetId: ctx.postId, reason: 'spam' })).status, 400, 'không tự báo cáo bài mình');
  assert.equal((await V.post('/api/v1/community/reports', { targetType: 'POST', targetId: ctx.postId, reason: 'copyright' })).status, 201);
  assert.equal((await V.get('/api/v1/community/moderation/reports')).status, 403, 'người thường không vào được kiểm duyệt');

  const report = (await M.get('/api/v1/community/moderation/reports?status=OPEN')).body.data.find((r) => r.targetId === ctx.postId);
  assert.ok(report);
  assert.equal((await M.post(`/api/v1/community/moderation/reports/${report.id}/resolve`, { action: 'hide', note: 'Kiểm tra bản quyền' })).status, 200);
  assert.equal((await V.get(`/api/v1/community/posts/${ctx.postId}`)).status, 404);
  assert.equal((await V.post(`/api/v1/quiz/sets/${ctx.setId}/attempts`, { mode: 'QUICK' })).status, 404, 'bài bị ẩn => hết quyền làm bài');
  const authorView = (await P.get(`/api/v1/community/posts/${ctx.postId}`)).body.data;
  assert.equal(authorView.status, 'HIDDEN');
  assert.equal((await P.patch(`/api/v1/community/posts/${ctx.postId}`, { title: 'Tác giả vẫn sửa được khi bị ẩn' })).status, 200);

  assert.equal((await M.patch(`/api/v1/community/moderation/posts/${ctx.postId}`, { status: 'PUBLISHED' })).status, 200);
  assert.equal((await V.post(`/api/v1/quiz/sets/${ctx.setId}/attempts`, { mode: 'QUICK' })).status, 201, 'khôi phục => làm bài lại được');

  assert.equal((await M.patch(`/api/v1/community/moderation/posts/${ctx.postId}`, { status: 'REMOVED' })).status, 200);
  assert.equal((await P.patch(`/api/v1/community/posts/${ctx.postId}`, { title: 'Sửa bài đã bị gỡ' })).status, 403);
  assert.equal((await V.post(`/api/v1/quiz/sets/${ctx.setId}/attempts`, { mode: 'QUICK' })).status, 404);
  assert.equal((await M.patch(`/api/v1/community/moderation/posts/${ctx.postId}`, { status: 'PUBLISHED' })).status, 200);
});

// ---------------------------------------------------------------- 6 (Thùng rác)
test('Chia sẻ 4: bộ câu hỏi gốc vào Thùng rác => bài báo "không còn", không làm bài được; khôi phục thì dùng lại được', async (t) => {
  if (!need(t)) return;
  assert.equal((await P.del(`/api/v1/quiz/sets/${ctx.setId}`)).status, 200);
  const view = (await V.get(`/api/v1/community/posts/${ctx.postId}`)).body.data;
  assert.equal(view.quizSet, null);
  assert.equal(view.quizUnavailable, true);
  assert.equal(view.canPlayQuiz, false);
  assert.equal((await V.post(`/api/v1/quiz/sets/${ctx.setId}/attempts`, { mode: 'QUICK' })).status, 404);

  assert.equal((await P.post('/api/v1/library/trash/restore', { entityType: 'QUIZ_SET', entityId: ctx.setId })).status, 200);
  assert.equal((await V.get(`/api/v1/community/posts/${ctx.postId}`)).body.data.canPlayQuiz, true);

  // File đính kèm vào Thùng rác => bài báo tài liệu không còn, người xem không tải được
  const up = await P.upload('/api/v1/drive/upload', 'files', Buffer.from('Đề cương ôn tập chia sẻ công khai'), 'de-cuong.txt');
  const fileId = up.body.data.files[0].id;
  const docPost = await P.post('/api/v1/community/posts', { type: 'DOCUMENT', title: 'Đề cương CSDL', content: 'Đề cương ôn tập cuối kỳ', fileId, copyrightConfirmed: true });
  assert.equal(docPost.status, 201, JSON.stringify(docPost.body));
  ctx.docPostId = docPost.body.data.id;
  ctx.docFileId = fileId;
  assert.equal((await V.get(`/api/v1/drive/files/${fileId}/download`)).status, 200);
  assert.equal((await P.del(`/api/v1/drive/files/${fileId}`)).status, 200);
  const docView = (await V.get(`/api/v1/community/posts/${ctx.docPostId}`)).body.data;
  assert.equal(docView.file, null);
  assert.equal(docView.fileUnavailable, true);
  assert.equal((await V.get(`/api/v1/drive/files/${fileId}/download`)).status, 404);
  assert.equal((await P.post('/api/v1/library/trash/restore', { entityType: 'FILE', entityId: fileId })).status, 200);
});

// ---------------------------------------------------------------- 3
test('Chia sẻ 5: gỡ bài chia sẻ KHÔNG xóa bộ câu hỏi / file gốc; người xem mất quyền truy cập', async (t) => {
  if (!need(t)) return;
  assert.equal((await V.del(`/api/v1/community/posts/${ctx.postId}`)).status, 403, 'người khác không gỡ được bài');
  assert.equal((await P.del(`/api/v1/community/posts/${ctx.postId}`)).status, 200);
  assert.equal((await P.del(`/api/v1/community/posts/${ctx.docPostId}`)).status, 200);

  const set = await P.get(`/api/v1/quiz/sets/${ctx.setId}`);
  assert.equal(set.status, 200, 'bộ câu hỏi gốc vẫn còn');
  assert.equal(set.body.data.questions.length, 3);
  assert.equal((await P.get(`/api/v1/drive/files/${ctx.docFileId}/download`)).status, 200, 'file gốc vẫn còn');
  assert.equal((await P.get(`/api/v1/drive/files/${ctx.sourceFileId}/download`)).status, 200);

  assert.equal((await V.get(`/api/v1/community/posts/${ctx.postId}`)).status, 404);
  assert.equal((await V.post(`/api/v1/quiz/sets/${ctx.setId}/attempts`, { mode: 'QUICK' })).status, 404, 'gỡ bài => hết quyền làm bài');
  assert.equal((await V.get(`/api/v1/drive/files/${ctx.docFileId}/download`)).status, 404, 'gỡ bài => hết quyền tải file');
  const history = (await V.get('/api/v1/quiz/attempts')).body.data;
  assert.ok(history.some((attempt) => attempt.quizSetId === ctx.setId), 'kết quả đã làm của người xem vẫn còn');
});
