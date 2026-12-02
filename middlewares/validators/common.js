/** Các quy định dùng chung cho nhiều chức năng (id, màu, ngày, phân trang...). */
import { z } from 'zod';
import { validate } from '../validate.js';

export const id = z.coerce.number().int().positive(); // coerce: tự đổi chuỗi '5' thành số 5

// '' hoặc 'null' hoặc null => null (gỡ liên kết); không gửi lên => undefined (giữ nguyên giá trị cũ)
export const optionalId = z
  .preprocess((value) => (value === '' || value === 'null' ? null : value), z.coerce.number().int().positive().nullable().optional())
  .optional();

// Chuỗi không bắt buộc: để trống => null
export const optionalText = (max) =>
  z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? null : value),
    z.string().trim().max(max).nullable().optional()
  );

export const searchText = z.string().trim().max(100).optional();
export const color = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Màu phải có dạng #RRGGBB');
export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày phải có dạng YYYY-MM-DD');
export const emailText = z.string().trim().toLowerCase().email();

// Ngày giờ không bắt buộc: '' => null (xóa hạn)
export const optionalDateTime = z
  .preprocess((value) => (value === '' || value === undefined ? null : value), z.coerce.date().nullable())
  .optional();

// Giá trị đúng/sai trên URL luôn là chuỗi: ?unread=true
export const booleanQuery = z.preprocess((value) => {
  if (value === 'true' || value === '1') return true;
  if (value === 'false' || value === '0') return false;
  return value;
}, z.boolean().optional());

export const pagination = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export const idParams = z.object({ id });

/** Middleware dùng cho mọi route có :id trên đường dẫn. */
export const validateId = validate({ params: idParams });
