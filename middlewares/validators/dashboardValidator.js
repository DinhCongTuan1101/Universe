import { z } from 'zod';
import { validate } from '../validate.js';
import { isoDate } from './common.js';

export const validateDashboard = validate({ query: z.object({ today: isoDate.optional() }) });
