import { z } from 'zod';
import { validate } from '../validate.js';
import { color, id, idParams, isoDate, optionalId, optionalText } from './common.js';

const emptyToNull = (value) => (value === '' ? null : value);

// Một buổi học trong tuần, ví dụ: Thứ 3, tiết 1-3, phòng 604-TA1
const classSession = z
  .object({
    dayOfWeek: z.coerce.number().int().min(1).max(7),
    startPeriod: z.coerce.number().int().min(1).max(20),
    endPeriod: z.coerce.number().int().min(1).max(20),
    periods: z
      .union([z.string().max(60), z.array(z.coerce.number().int().min(1).max(20)).max(20)])
      .transform((value) => (Array.isArray(value) ? value.join(',') : value))
      .optional(),
    room: optionalText(80),
    location: optionalText(191),
    lecturer: optionalText(120),
  })
  .refine((session) => session.endPeriod >= session.startPeriod, {
    message: 'Tiết kết thúc phải ≥ tiết bắt đầu',
    path: ['endPeriod'],
  });

// Một khoảng ngày học, gồm nhiều buổi học lặp lại hằng tuần
const schedulePeriod = z
  .object({
    startDate: isoDate,
    endDate: isoDate,
    rawText: optionalText(5000),
    sessions: z.array(classSession).min(1, 'Mỗi khoảng ngày cần ít nhất 1 buổi học').max(14),
  })
  .refine((period) => period.startDate <= period.endDate, {
    message: 'Ngày bắt đầu phải trước ngày kết thúc',
    path: ['endDate'],
  });

const subjectFields = z.object({
  name: z.string().trim().min(1, 'Vui lòng nhập tên môn').max(191),
  code: optionalText(40),
  credits: z.preprocess(emptyToNull, z.coerce.number().int().min(0).max(30).nullable().optional()),
  classCode: optionalText(120),
  lecturer: optionalText(120),
  color: color.optional(),
  note: optionalText(5000),
  semesterId: optionalId,
  periods: z.array(schedulePeriod).max(40),
  // Danh sách môn cũ người dùng ĐÃ XÁC NHẬN xóa vì trùng lịch. Server vẫn tự kiểm tra lại, không tin mù quáng.
  replaceSubjectIds: z.array(id).max(60).optional(),
});

// Khi tạo mới: không gửi periods => môn học chưa có lịch
const newSubject = subjectFields.extend({ periods: z.array(schedulePeriod).max(40).default([]) });

const semesterFields = z.object({
  name: z.string().trim().min(1).max(120),
  academicYear: optionalText(20),
  term: optionalText(20),
  phase: optionalText(20),
  startDate: z.preprocess(emptyToNull, isoDate.nullable().optional()),
  endDate: z.preprocess(emptyToNull, isoDate.nullable().optional()),
  isCurrent: z.boolean().optional(),
});

const importData = z.object({
  semesterId: optionalId,
  newSemester: semesterFields.optional(),
  duplicateMode: z.enum(['skip', 'replace']).default('skip'),
  applyProfile: z.boolean().default(false),
  replaceSubjectIds: z.array(id).max(60).optional(),
  subjects: z
    .array(
      newSubject.omit({ semesterId: true }).extend({
        include: z.boolean().default(true),
        key: z.string().max(20).optional(),
      })
    )
    .min(1, 'Không có môn học nào để nhập')
    .max(60),
});

export const validateCreateSemester = validate({ body: semesterFields });
// partial(): mọi trường đều không bắt buộc, gửi trường nào thì cập nhật trường đó
export const validateUpdateSemester = validate({ params: idParams, body: semesterFields.partial() });

export const validateSubjectList = validate({ query: z.object({ semesterId: optionalId }) });
export const validateCreateSubject = validate({ body: newSubject });
export const validateUpdateSubject = validate({ params: idParams, body: subjectFields.partial() });
// Bước kiểm tra trùng lịch (không lưu): subjectId = môn đang sửa, để không tự so với chính nó
export const validateCheckSubjectConflicts = validate({
  body: z.object({
    subjectId: optionalId,
    name: z.string().trim().max(191).optional(),
    periods: z.array(schedulePeriod).max(40).default([]),
  }),
});

export const validateMeetingList = validate({
  query: z
    .object({ from: isoDate, to: isoDate, semesterId: optionalId, subjectId: optionalId })
    .refine((query) => query.from <= query.to, { message: 'Khoảng ngày không hợp lệ' }),
});

// Task ôn chưa xếp giờ: không phụ thuộc khoảng ngày, chỉ lọc theo học kỳ / môn như lịch
export const validateUnscheduledReviews = validate({
  query: z.object({ semesterId: optionalId, subjectId: optionalId }),
});

export const validateUpdateMeeting = validate({
  params: idParams,
  body: z.object({
    status: z.enum(['SCHEDULED', 'CANCELLED']).optional(),
    note: optionalText(2000),
    room: optionalText(80),
  }),
});

export const validateRevalidateImport = validate({ params: idParams, body: importData.pick({ subjects: true }) });
export const validateConfirmImport = validate({ params: idParams, body: importData });
export const validateCheckImportConflicts = validateConfirmImport; // cùng dữ liệu với bước xác nhận
