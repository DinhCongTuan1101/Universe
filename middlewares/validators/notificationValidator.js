import { z } from 'zod';
import { validate } from '../validate.js';
import { booleanQuery, id, idParams } from './common.js';

export const validateNotificationList = validate({
  query: z.object({
    unread: booleanQuery,
    limit: z.coerce.number().int().min(1).max(100).default(30),
    before: id.optional(),
  }),
});

export const validateNotificationUpdate = validate({
  params: idParams,
  body: z.object({ read: z.boolean() }),
});
