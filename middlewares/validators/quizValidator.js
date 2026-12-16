import { z } from 'zod';
import { validate } from '../validate.js';
import { id, idParams, optionalId, optionalText, searchText } from './common.js';

const questionType = z.enum(['SINGLE', 'MULTIPLE', 'TRUE_FALSE', 'SHORT']);
const difficulty = z.enum(['EASY', 'MEDIUM', 'HARD']);

// Câu trả lời có thể là: 'a' | ['a', 'c'] | true/false | null (bỏ trống)
const answerValue = z.union([z.string().max(1000), z.array(z.string().max(10)).max(10), z.boolean(), z.null()]);

const question = z.object({
  id: z.number().int().positive().optional(),
  type: questionType,
  content: z.string().trim().min(1, 'Nội dung câu hỏi trống').max(5000),
  options: z
    .array(
      z.object({
        id: z.string().min(1).max(4),
        text: z.string().trim().min(1, 'Lựa chọn trống').max(1000),
      })
    )
    .max(8)
    .nullable()
    .optional(),
  correctAnswer: z.union([z.string().max(10), z.array(z.string().max(300)).max(10), z.boolean()]),
  explanation: optionalText(3000),
  difficulty: difficulty.default('MEDIUM'),
  topic: optionalText(120),
  // Chỉ nhận số thứ tự đoạn; trang và đoạn trích do server tự lấy từ tài liệu nguồn của bộ
  sourceChunkIndex: z.number().int().min(0).nullable().optional(),
});

const quizSet = z.object({
  title: z.string().trim().min(1).max(191),
  description: optionalText(5000),
  chapter: optionalText(120),
  subjectId: optionalId,
  sourceFileId: optionalId,
  questions: z.array(question).max(300).optional(),
});

const answers = z.object({
  answers: z.array(z.object({ questionId: id, answer: answerValue })).max(300).default([]),
});

export const validateQuizSetList = validate({ query: z.object({ search: searchText, subjectId: optionalId }) });
export const validateCreateQuizSet = validate({ body: quizSet });
export const validateUpdateQuizSet = validate({ params: idParams, body: quizSet.omit({ sourceFileId: true }).partial() });

export const validateGenerateQuiz = validate({
  body: z
    .object({
      fileId: optionalId,
      noteId: optionalId,
      text: z.string().max(30000).optional(),
      count: z.number().int().min(1).max(30).default(10),
      types: z.array(questionType).min(1).default(['SINGLE']),
      difficulty: difficulty.default('MEDIUM'),
      chapter: z.string().trim().max(120).optional(),
    })
    .refine((body) => body.fileId || body.noteId || body.text, 'Cần chọn tài liệu, ghi chú hoặc nhập nội dung'),
});

export const validateStartAttempt = validate({
  params: idParams,
  body: z.object({
    mode: z.enum(['QUICK', 'PRACTICE', 'MOCK']),
    count: z.number().int().min(1).max(300).optional(),
    shuffle: z.boolean().optional(),
    timeLimitMin: z.number().int().min(1).max(300).optional(),
    topic: z.string().max(120).optional(),
    difficulty: difficulty.optional(),
  }),
});

export const validateSetFilter = validate({ query: z.object({ setId: optionalId }) });

export const validateAnswerQuestion = validate({
  params: idParams,
  body: z.object({ questionId: id, answer: answerValue }),
});
export const validateAnswers = validate({ params: idParams, body: answers });
export const validateFlashcardParams = validate({ params: z.object({ id, questionId: id }) });
