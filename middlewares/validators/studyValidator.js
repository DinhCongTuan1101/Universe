import { z } from 'zod';
import { validate } from '../validate.js';
import { id, idParams, optionalDateTime, optionalId, optionalText } from './common.js';

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Giờ dạng HH:MM');
const toMinutes = (text) => Number(text.slice(0, 2)) * 60 + Number(text.slice(3, 5));

export const validateReviewSuggestions = validate({ query: z.object({ setId: optionalId }) });

// Một task ôn người dùng đã chọn (và có thể đã chỉnh sửa) trong hộp thoại xem trước
// plan: cách lên lịch người dùng đã chọn – SLOT (giờ trống theo lịch học), MANUAL (tự chọn giờ), NONE (chưa xếp giờ).
// SLOT/MANUAL BẮT BUỘC có startAt + dueAt: không bao giờ âm thầm lưu task "đã chọn xếp lịch" mà thiếu giờ.
// Không gửi plan => giữ hành vi cũ (có startAt thì là phiên đã xếp giờ).
const reviewItem = z
  .object({
    quizSetId: id,
    topic: z.string().trim().min(1, 'Thiếu chủ đề').max(120),
    title: z.string().trim().min(1).max(255).optional(),
    description: optionalText(10000),
    priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'URGENT']).optional(),
    plan: z.enum(['SLOT', 'MANUAL', 'NONE']).optional(),
    startAt: optionalDateTime, // có => phiên ôn đã xếp giờ (dueAt là giờ kết thúc)
    dueAt: optionalDateTime,
    remindAt: optionalDateTime,
  })
  .refine((item) => !['SLOT', 'MANUAL'].includes(item.plan) || (item.startAt && item.dueAt), {
    message: 'Đã chọn xếp lịch nhưng chưa có giờ bắt đầu và kết thúc – chọn khung giờ hoặc chuyển sang "Chưa xếp giờ"',
    path: ['startAt'],
  })
  .refine((item) => item.plan !== 'NONE' || !item.startAt, {
    message: '"Chưa xếp giờ" không được kèm giờ bắt đầu',
    path: ['startAt'],
  });

export const validateCreateReviewTasks = validate({
  body: z.object({ items: z.array(reviewItem).min(1, 'Chọn ít nhất 1 chủ đề').max(10) }),
});

export const validateFreeSlots = validate({
  query: z
    .object({
      days: z.coerce.number().int().min(1).max(14).default(7),
      windowStart: time.default('19:00'),
      windowEnd: time.default('22:00'),
      duration: z.coerce.number().int().min(15).max(240).default(60),
      perDay: z.coerce.number().int().min(1).max(4).default(2),
    })
    .refine((query) => toMinutes(query.windowStart) + query.duration <= toMinutes(query.windowEnd), {
      message: 'Khung giờ phải dài hơn thời lượng phiên ôn (và kết thúc trong cùng ngày)',
      path: ['windowEnd'],
    }),
});

export const validateAttemptProgress = validate({ params: idParams });

// Tiến bộ học tập: mục tiêu (bộ câu hỏi + ngày thi) do người dùng chọn, không bắt buộc
export const validateProgress = validate({
  query: z.object({
    setId: optionalId,
    examDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày thi dạng YYYY-MM-DD').optional(),
  }),
});
