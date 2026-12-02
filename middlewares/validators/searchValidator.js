import { z } from 'zod';
import { validate } from '../validate.js';
import { SearchModel } from '../../models/searchModel.js';

// ?types=notes,tasks => ['notes', 'tasks']; không gửi => tìm tất cả các loại
const types = z
  .string()
  .optional()
  .transform((text) => (text ? text.split(',').filter((type) => SearchModel.TYPES.includes(type)) : SearchModel.TYPES));

export const validateSearch = validate({
  query: z.object({
    q: z.string().trim().min(1, 'Nhập từ khóa').max(100),
    types,
    limit: z.coerce.number().int().min(1).max(30).default(8),
  }),
});
