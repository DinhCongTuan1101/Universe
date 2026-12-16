import { z } from 'zod';
import { validate } from '../validate.js';

const email = z.string().trim().toLowerCase().email('Email không hợp lệ').max(191);

const password = z
  .string()
  .min(8, 'Mật khẩu tối thiểu 8 ký tự')
  .max(72, 'Mật khẩu tối đa 72 ký tự')
  .regex(/[A-Za-z]/, 'Mật khẩu cần có chữ cái')
  .regex(/\d/, 'Mật khẩu cần có chữ số');

export const validateRegister = validate({
  body: z.object({
    email,
    password,
    fullName: z.string().trim().min(2, 'Họ tên tối thiểu 2 ký tự').max(120),
  }),
});

export const validateLogin = validate({
  body: z.object({
    email,
    password: z.string().min(1, 'Vui lòng nhập mật khẩu').max(72),
  }),
});

// Mã trong link đặt lại mật khẩu: 32 byte dạng base64url (43 ký tự)
const resetToken = z.string().trim().regex(/^[A-Za-z0-9_-]{32,128}$/, 'Link đặt lại mật khẩu không hợp lệ');

export const validateForgotPassword = validate({ body: z.object({ email }) });

// Bước 2 quên mật khẩu: mã OTP 6 chữ số + mật khẩu mới. KHÔNG nhận email – email lấy từ phiên đã yêu cầu mã.
export const validateOtpReset = validate({
  body: z.object({
    otp: z.string().trim().regex(/^\d{6}$/, 'Mã OTP gồm đúng 6 chữ số'),
    newPassword: password,
  }),
});

export const validateResetToken = validate({ body: z.object({ token: resetToken }) });

export const validateResetPassword = validate({
  body: z.object({ token: resetToken, newPassword: password }),
});

export const validateChangePassword = validate({
  body: z
    .object({
      currentPassword: z.string().min(1).max(72),
      newPassword: password,
    })
    .refine((data) => data.currentPassword !== data.newPassword, {
      message: 'Mật khẩu mới phải khác mật khẩu hiện tại',
      path: ['newPassword'],
    }),
});
