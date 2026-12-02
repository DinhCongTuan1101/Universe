import { z } from 'zod';
import { validate } from '../validate.js';
import { id, idParams, optionalId, searchText } from './common.js';

const BLOCK_TYPES = [
  'paragraph', 'heading1', 'heading2', 'heading3', 'bullet', 'numbered', 'todo',
  'quote', 'code', 'divider', 'table', 'image', 'link', 'callout',
];

// Ghi chú được lưu thành danh sách các khối (đoạn văn, tiêu đề, bảng, ảnh...)
const block = z.object({
  id: z.string().max(40),
  type: z.enum(BLOCK_TYPES),
  text: z.string().max(20000).default(''),
  checked: z.boolean().optional(),
  language: z.string().max(30).optional(),
  url: z
    .string()
    .max(2000)
    .refine((url) => url === '' || /^https?:\/\//i.test(url), 'Liên kết phải bắt đầu bằng http:// hoặc https://')
    .optional(),
  fileId: z.number().int().positive().optional(),
  caption: z.string().max(500).optional(),
  rows: z.array(z.array(z.string().max(2000)).max(20)).max(100).optional(),
  indent: z.number().int().min(0).max(6).optional(),
});

const content = z.object({ blocks: z.array(block).max(3000) });
const icon = z.string().max(16).nullable().optional();

export const validateNoteList = validate({ query: z.object({ search: searchText, subjectId: optionalId }) });

export const validateCreateNote = validate({
  body: z.object({
    title: z.string().trim().max(255).default(''),
    icon,
    parentId: optionalId,
    subjectId: optionalId,
    content: content.optional(),
  }),
});

export const validateUpdateNote = validate({
  params: idParams,
  body: z.object({
    title: z.string().max(255).optional(),
    icon,
    subjectId: optionalId,
    parentId: optionalId,
    content: content.optional(),
    version: z.number().int().positive(), // để phát hiện ghi chú đã bị sửa ở nơi khác
  }),
});

export const validateNoteImageParams = validate({ params: z.object({ id, fileId: id }) });

export const validateNoteAi = validate({
  params: idParams,
  body: z.object({
    action: z.enum(['summarize', 'rewrite', 'explain', 'explainCode', 'quiz', 'flashcards']),
    text: z.string().max(20000).optional(),
    count: z.number().int().min(1).max(20).optional(),
  }),
});
