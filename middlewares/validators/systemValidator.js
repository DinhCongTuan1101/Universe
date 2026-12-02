import { z } from 'zod';
import { validate } from '../validate.js';

const time = z.preprocess(
  (value) => (value === '' ? null : value),
  z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Giờ dạng HH:MM').nullable()
);

const classPeriod = z.object({
  periodNumber: z.number().int().min(1).max(20),
  shift: z.enum(['MORNING', 'AFTERNOON', 'EVENING']),
  startTime: time.optional(),
  endTime: time.optional(),
});

export const validateClassPeriods = validate({
  body: z.object({ periods: z.array(classPeriod).min(1).max(20) }),
});
