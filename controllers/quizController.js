/** UniQuiz – tầng Controller: nhận req, gọi Model, trả JSON về cho frontend. */
import { QuizModel } from '../models/quizModel.js';

// ---------- Bộ câu hỏi ----------

// GET /api/v1/quiz/sets
export const getQuizSets = async (req, res) => {
  const sets = await QuizModel.listSets(req.user.id, req.query);
  res.status(200).json({ success: true, message: 'Thành công', data: sets });
};

// POST /api/v1/quiz/sets
export const createQuizSet = async (req, res) => {
  const set = await QuizModel.createSet(req.user.id, req.body);
  res.status(201).json({ success: true, message: 'Đã tạo bộ câu hỏi', data: set });
};

// GET /api/v1/quiz/sets/:id
export const getQuizSetById = async (req, res) => {
  const set = await QuizModel.getSet(req.user.id, req.params.id);
  res.status(200).json({ success: true, message: 'Thành công', data: set });
};

// PATCH /api/v1/quiz/sets/:id
export const updateQuizSet = async (req, res) => {
  const set = await QuizModel.updateSet(req.user.id, req.params.id, req.body);
  res.status(200).json({ success: true, message: 'Đã lưu bộ câu hỏi', data: set });
};

// DELETE /api/v1/quiz/sets/:id
export const deleteQuizSet = async (req, res) => {
  await QuizModel.deleteSet(req.user.id, req.params.id);
  res.status(200).json({ success: true, message: 'Đã xóa bộ câu hỏi', data: null });
};

// POST /api/v1/quiz/generate – AI tạo câu hỏi, CHƯA lưu
export const generateQuiz = async (req, res) => {
  const result = await QuizModel.generate(req.user.id, req.body);
  res.status(200).json({ success: true, message: 'Thành công', data: result });
};

// ---------- Làm bài ----------

// POST /api/v1/quiz/sets/:id/attempts
export const startAttempt = async (req, res) => {
  const attempt = await QuizModel.startAttempt(req.user.id, req.params.id, req.body);
  res.status(201).json({ success: true, message: 'Bắt đầu làm bài', data: attempt });
};

// GET /api/v1/quiz/attempts – lịch sử làm bài
export const getAttempts = async (req, res) => {
  const attempts = await QuizModel.history(req.user.id, req.query);
  res.status(200).json({ success: true, message: 'Thành công', data: attempts });
};

// GET /api/v1/quiz/stats
export const getQuizStats = async (req, res) => {
  const stats = await QuizModel.stats(req.user.id, req.query);
  res.status(200).json({ success: true, message: 'Thành công', data: stats });
};

// GET /api/v1/quiz/attempts/:id
export const getAttemptById = async (req, res) => {
  const attempt = await QuizModel.getAttempt(req.user.id, req.params.id);
  res.status(200).json({ success: true, message: 'Thành công', data: attempt });
};

// POST /api/v1/quiz/attempts/:id/answer – chế độ luyện tập: chấm từng câu
export const answerQuestion = async (req, res) => {
  const result = await QuizModel.answerPractice(req.user.id, req.params.id, req.body);
  res.status(200).json({ success: true, message: 'Thành công', data: result });
};

// PUT /api/v1/quiz/attempts/:id/answers – lưu tạm khi đang làm
export const saveAnswers = async (req, res) => {
  const result = await QuizModel.saveAnswers(req.user.id, req.params.id, req.body.answers);
  res.status(200).json({ success: true, message: 'Thành công', data: result });
};

// POST /api/v1/quiz/attempts/:id/submit
export const submitAttempt = async (req, res) => {
  const result = await QuizModel.submit(req.user.id, req.params.id, req.body.answers);
  res.status(200).json({ success: true, message: 'Đã nộp bài', data: result });
};

// ---------- Flashcard ----------

// GET /api/v1/quiz/sets/:id/flashcards
export const getFlashcards = async (req, res) => {
  const cards = await QuizModel.flashcards(req.user.id, req.params.id);
  res.status(200).json({ success: true, message: 'Thành công', data: cards });
};

// POST /api/v1/quiz/sets/:id/flashcards/:questionId/reveal – lật thẻ xem đáp án
export const revealFlashcard = async (req, res) => {
  const card = await QuizModel.revealCard(req.user.id, req.params.id, req.params.questionId);
  res.status(200).json({ success: true, message: 'Thành công', data: card });
};
