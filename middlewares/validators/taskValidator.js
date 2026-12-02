import { z } from 'zod';
import { validate } from '../validate.js';
import { booleanQuery, idParams, optionalDateTime, optionalId, optionalText, searchText } from './common.js';

const status = z.enum(['TODO', 'IN_PROGRESS', 'DONE']);
const priority = z.enum(['LOW', 'MEDIUM', 'HIGH', 'URGENT']);
// Chấp nhận cả ngày giờ đầy đủ (2026-12-01T08:00:00Z) và chỉ có ngày (2026-12-01)
const dateFilter = z.string().datetime({ offset: true }).or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).optional();

const taskFields = z.object({
  title: z.string().trim().min(1, 'Vui lòng nhập tiêu đề').max(255),
  description: optionalText(10000),
  subjectId: optionalId,
  classMeetingId: optionalId,
  parentId: optionalId,
  dueAt: optionalDateTime,
  remindAt: optionalDateTime,
  priority: priority.optional(),
  status: status.optional(),
});

export const validateTaskList = validate({
  query: z.object({
    status: status.optional(),
    priority: priority.optional(),
    subjectId: optionalId,
    parentId: optionalId,
    search: searchText,
    from: dateFilter,
    to: dateFilter,
    sort: z.enum(['due', 'priority', 'created', 'manual']).default('due'),
    overdue: booleanQuery,
    includeGroup: booleanQuery.default(true),
    includeSubtasks: booleanQuery,
  }),
});

export const validateCreateTask = validate({ body: taskFields });
export const validateUpdateTask = validate({ params: idParams, body: taskFields.partial() });

export const validateReorderTasks = validate({
  body: z.object({ status, orderedIds: z.array(z.number().int().positive()).max(500) }),
});

export const validateCreateSubtasks = validate({
  params: idParams,
  body: z.object({
    items: z
      .array(
        z.object({
          title: z.string().trim().min(1).max(255),
          description: optionalText(2000),
          dueAt: optionalDateTime,
        })
      )
      .min(1)
      .max(20),
  }),
});
