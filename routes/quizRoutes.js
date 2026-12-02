/** UniQuiz – tầng Route: chỉ ánh xạ đường dẫn -> middleware -> hàm Controller. */
import { Router } from 'express';
import {
  getQuizSets,
  createQuizSet,
  getQuizSetById,
  updateQuizSet,
  deleteQuizSet,
  generateQuiz,
  startAttempt,
  getAttempts,
  getQuizStats,
  getAttemptById,
  answerQuestion,
  saveAnswers,
  submitAttempt,
  getFlashcards,
  revealFlashcard,
} from '../controllers/quizController.js';
import { requireAuth } from '../middlewares/auth.js';
import { aiLimiter } from '../middlewares/rateLimiters.js';
import { validateId } from '../middlewares/validators/common.js';
import {
  validateQuizSetList,
  validateCreateQuizSet,
  validateUpdateQuizSet,
  validateGenerateQuiz,
  validateStartAttempt,
  validateSetFilter,
  validateAnswerQuestion,
  validateAnswers,
  validateFlashcardParams,
} from '../middlewares/validators/quizValidator.js';

const router = Router();

router.use(requireAuth); // mọi route bên dưới đều yêu cầu đăng nhập

// Bộ câu hỏi
router.get('/sets', validateQuizSetList, getQuizSets);
router.post('/sets', validateCreateQuizSet, createQuizSet);
router.get('/sets/:id', validateId, getQuizSetById);
router.patch('/sets/:id', validateUpdateQuizSet, updateQuizSet);
router.delete('/sets/:id', validateId, deleteQuizSet);
router.post('/generate', aiLimiter, validateGenerateQuiz, generateQuiz);

// Làm bài
router.post('/sets/:id/attempts', validateStartAttempt, startAttempt);
router.get('/attempts', validateSetFilter, getAttempts);
router.get('/stats', validateSetFilter, getQuizStats);
router.get('/attempts/:id', validateId, getAttemptById);
router.post('/attempts/:id/answer', validateAnswerQuestion, answerQuestion);
router.put('/attempts/:id/answers', validateAnswers, saveAnswers);
router.post('/attempts/:id/submit', validateAnswers, submitAttempt);

// Flashcard
router.get('/sets/:id/flashcards', validateId, getFlashcards);
router.post('/sets/:id/flashcards/:questionId/reveal', validateFlashcardParams, revealFlashcard);

export default router;
