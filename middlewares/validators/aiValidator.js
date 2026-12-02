import { z } from 'zod';
import { validate } from '../validate.js';
import { id, idParams, searchText } from './common.js';

const documentIds = z.array(id).max(10).optional();

export const validateConversationList = validate({ query: z.object({ search: searchText }) });

export const validateCreateConversation = validate({
  body: z.object({ title: z.string().trim().max(191).optional(), documentIds }),
});

export const validateUpdateConversation = validate({
  params: idParams,
  body: z.object({ title: z.string().trim().min(1).max(191).optional(), documentIds }),
});

export const validateSendMessage = validate({
  params: idParams,
  body: z.object({ content: z.string().trim().min(1, 'Hãy nhập câu hỏi').max(8000) }),
});
