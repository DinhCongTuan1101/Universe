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
  startAt: optionalDateTime, // giờ bắt đầu phiên đã xếp giờ (dueAt = giờ kết thúc); null => bỏ lịch phiên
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

// ---------- Xếp lịch làm (phiên làm) cho một công việc
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Giờ dạng HH:MM');
const toMinutes = (text) => Number(text.slice(0, 2)) * 60 + Number(text.slice(3, 5));

export const validateScheduleSuggestions = validate({
  params: idParams,
  query: z
    .object({
      totalMinutes: z.coerce.number().int().min(15).max(1440).default(60), // tổng thời lượng cần làm
      sessionMinutes: z.coerce.number().int().min(15).max(240).default(60), // độ dài tối đa một phiên
      windowStart: time.default('19:00'),
      windowEnd: time.default('22:00'),
      perDay: z.coerce.number().int().min(1).max(4).default(2),
      deadline: optionalDateTime, // chỉ dùng khi công việc chưa có hạn chót
    })
    .refine((query) => toMinutes(query.windowStart) + Math.min(query.sessionMinutes, query.totalMinutes) <= toMinutes(query.windowEnd), {
      message: 'Khung giờ mỗi ngày phải dài hơn một phiên (và kết thúc trong cùng ngày)',
      path: ['windowEnd'],
    }),
});

export const validateCreateWorkSessions = validate({
  params: idParams,
  body: z.object({
    sessions: z
      .array(z.object({ startAt: z.coerce.date(), endAt: z.coerce.date() }))
      .min(1, 'Chọn ít nhất 1 phiên')
      .max(20),
    deadline: optionalDateTime,
  }),
});
