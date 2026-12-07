/**
 * Gửi email qua SMTP bằng thư viện nodemailer.
 * Chỉ hoạt động khi đã cấu hình SMTP_HOST và MAIL_FROM trong .env (xem config/index.js).
 */
import nodemailer from 'nodemailer';
import config from '../config/index.js';

let transporter = null;

/** Thay "bưu điện" gửi thư – chỉ dùng trong bộ test (truyền null để trả lại như cũ). */
export function useTransport(customTransport) {
  transporter = customTransport;
}

export function isMailConfigured() {
  return config.mail.configured || transporter !== null;
}

function getTransporter() {
  if (!transporter) {
    const { host, port, secure, user, pass } = config.mail;
    transporter = nodemailer.createTransport({
      host,
      port,
      secure,
      auth: user ? { user, pass } : undefined,
      connectionTimeout: 15000,
      greetingTimeout: 15000,
    });
  }
  return transporter;
}

/** Gửi 1 email. Lỗi (sai mật khẩu SMTP, mất mạng...) được ném ra để nơi gọi tự xử lý. */
export async function sendMail({ to, subject, text, html }) {
  if (!isMailConfigured()) throw new Error('Chưa cấu hình gửi email (SMTP_HOST, MAIL_FROM)');
  await getTransporter().sendMail({ from: config.mail.from || 'UniVerse <test@universe.local>', to, subject, text, html });
}
