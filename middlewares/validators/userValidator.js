import { z } from 'zod';
import { validate } from '../validate.js';
import { emailText, idParams, optionalText, pagination, searchText } from './common.js';

export const validateProfile = validate({
  body: z.object({
    fullName: z.string().trim().min(2).max(120).optional(),
    university: optionalText(191),
    major: optionalText(191),
    className: optionalText(60),
    studentCode: optionalText(40),
    bio: optionalText(500),
  }),
});

export const validateSettings = validate({
  body: z.object({
    theme: z.enum(['light', 'dark', 'system']).optional(),
    notificationSettings: z
      .object({
        taskReminders: z.boolean().optional(),
        groupActivity: z.boolean().optional(),
        communityActivity: z.boolean().optional(),
        documentProcessing: z.boolean().optional(),
      })
      .optional(),
  }),
});

export const validateLookup = validate({ query: z.object({ email: emailText }) });

export const validateUserList = validate({
  query: pagination.extend({
    q: searchText,
    role: z.enum(['STUDENT', 'MODERATOR', 'ADMIN']).optional().catch(undefined), // giá trị lạ => bỏ lọc
    status: z.enum(['active', 'locked']).optional().catch(undefined),
  }),
});

export const validateAdminUpdateUser = validate({
  params: idParams,
  body: z.object({
    role: z.enum(['STUDENT', 'MODERATOR', 'ADMIN']).optional(),
    isActive: z.boolean().optional(),
  }),
});
