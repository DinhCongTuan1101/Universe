import { z } from 'zod';
import { validate } from '../validate.js';
import { idParams, pagination } from './common.js';

export const validatePasswordResetList = validate({
  query: pagination.extend({
    status: z.enum(['PENDING', 'ISSUED', 'USED', 'CANCELLED']).optional().catch(undefined),
  }),
});

export const validateIssuePasswordReset = validate({
  params: idParams,
  body: z.object({ sendEmail: z.boolean().optional().default(false) }),
});
