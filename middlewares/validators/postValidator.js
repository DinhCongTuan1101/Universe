import { z } from 'zod';
import { validate } from '../validate.js';
import { PostModel } from '../../models/postModel.js';
import { booleanQuery, id, idParams, optionalId, optionalText, pagination, searchText } from './common.js';

const postType = z.enum(['ARTICLE', 'DOCUMENT', 'NOTE', 'OUTLINE', 'RESOURCE', 'QUIZ']);
const postStatus = z.enum(['PUBLISHED', 'HIDDEN', 'REMOVED']);

const webLink = z.preprocess(
  (value) => (value === '' ? null : value),
  z
    .string()
    .url()
    .max(500)
    .refine((url) => /^https?:\/\//i.test(url), 'Liên kết phải là http(s)')
    .nullable()
    .optional()
);

const postFields = z.object({
  type: postType,
  title: z.string().trim().min(5, 'Tiêu đề tối thiểu 5 ký tự').max(191),
  content: z.string().trim().min(10, 'Nội dung tối thiểu 10 ký tự').max(100000),
  subjectName: optionalText(191),
  topic: optionalText(120),
  fileId: optionalId,
  noteId: optionalId,
  quizSetId: optionalId, // bộ câu hỏi UniQuiz (chỉ với type = QUIZ)
  externalUrl: webLink,
  license: optionalText(60),
  copyrightConfirmed: z.boolean().optional(),
});

export const validatePostList = validate({
  query: pagination.extend({
    type: postType.optional(),
    subject: z.string().trim().max(191).optional(),
    topic: z.string().trim().max(120).optional(),
    search: searchText,
    sort: z.enum(['new', 'top', 'rated']).default('new'),
    mine: booleanQuery,
    bookmarked: booleanQuery,
    status: postStatus.optional(),
  }),
});
export const validateCreatePost = validate({ body: postFields });
export const validateUpdatePost = validate({ params: idParams, body: postFields.partial() });
export const validateRatePost = validate({ params: idParams, body: z.object({ value: z.number().int().min(1).max(5) }) });
export const validateAddComment = validate({
  params: idParams,
  body: z.object({ content: z.string().trim().min(1).max(5000) }),
});

export const validateReport = validate({
  body: z.object({
    targetType: z.enum(['POST', 'COMMENT']),
    targetId: id,
    reason: z.enum(Object.keys(PostModel.REPORT_REASONS)),
    details: optionalText(2000),
  }),
});

// ---------- Kiểm duyệt ----------
export const validateReportList = validate({
  query: z.object({ status: z.enum(['OPEN', 'RESOLVED', 'REJECTED']).optional() }),
});
export const validateResolveReport = validate({
  params: idParams,
  body: z.object({ action: z.enum(['reject', 'hide', 'remove', 'restore']), note: optionalText(500) }),
});
export const validateModeratePost = validate({
  params: idParams,
  body: z.object({ status: postStatus, note: optionalText(500) }),
});
