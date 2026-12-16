/**
 * Quên mật khẩu – tầng Model: đọc/ghi MySQL và quy tắc nghiệp vụ, KHÔNG chứa req, res.
 *
 * Luồng tự phục vụ (mã OTP qua email):
 *  1. Người dùng nhập email => nếu tài khoản tồn tại, đang hoạt động và SMTP đã cấu hình: tạo mã OTP 6 chữ số
 *     (crypto.randomInt), gửi qua email. Chưa cấu hình / gửi lỗi => ghi log + lưu yêu cầu PENDING, báo các Admin.
 *  2. Người dùng nhập mã + mật khẩu mới => chỉ đổi khi mã đúng, còn hạn (5 phút), chưa dùng, chưa bị khóa.
 *  3. Thành công => mã hết hiệu lực, mọi phiên đăng nhập bị thu hồi.
 *
 * Luồng hỗ trợ của Admin (giữ nguyên): Admin tạo link đặt lại (32 byte ngẫu nhiên) cho người dùng.
 *
 * Bảo mật:
 *  - Database chỉ lưu HMAC-SHA256(khóa bí mật server, muối + mã) – lộ database cũng không dò ngược được
 *    mã 6 chữ số (SHA-256 thuần thì dò 1 triệu khả năng rất nhanh). Mã gốc chỉ nằm trong email.
 *  - Mỗi mã: tối đa OTP_RULES.maxAttempts lần nhập sai rồi bị hủy. Gửi mã mới => mọi mã/link cũ bị hủy.
 *  - Giới hạn số mã gửi theo email (thời gian chờ + số lần/giờ) và theo IP.
 *  - Không bao giờ trả mã, hash hay việc email có tồn tại ra API.
 */
import crypto from 'node:crypto';
import prisma from '../config/database.js';
import config from '../config/index.js';
import logger from '../utils/logger.js';
import { sendMail, isMailConfigured } from '../utils/mailer.js';
import { badRequest, notFound } from '../utils/errors.js';
import { AuthModel } from './authModel.js';
import { ActivityModel } from './activityModel.js';
import { NotificationModel } from './notificationModel.js';

// Quy tắc OTP (dùng chung cho controller, giao diện và test)
export const OTP_RULES = {
  digits: 6,
  ttlMinutes: 5, // mã hết hạn sau 5 phút
  maxAttempts: 5, // nhập sai 5 lần => mã bị hủy, phải gửi mã mới
  resendSeconds: 60, // chờ 60 giây mới được gửi lại mã
  maxSendsPerHour: 5, // mỗi email tối đa 5 mã / giờ
  maxSendsPerIpPerHour: 20, // mỗi IP tối đa 20 mã / giờ (cho mọi email)
};
const HOUR_MS = 60 * 60 * 1000;
const OPEN_STATUSES = ['PENDING', 'ISSUED'];

const hashToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');
// HMAC với khóa bí mật của server (SESSION_SECRET) + muối riêng từng mã
const hashOtp = (otp, salt) => crypto.createHmac('sha256', config.session.secret).update(`${salt}:${otp}`).digest('hex');

/** So sánh hash an toàn về thời gian (không để lộ mã qua thời gian phản hồi). */
function sameHash(a, b) {
  const left = Buffer.from(String(a), 'hex');
  const right = Buffer.from(String(b), 'hex');
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

/** Mã OTP 6 chữ số từ bộ sinh số ngẫu nhiên an toàn của Node.js (có thể bắt đầu bằng 0). */
function createOtp() {
  const otp = String(crypto.randomInt(0, 10 ** OTP_RULES.digits)).padStart(OTP_RULES.digits, '0');
  const salt = crypto.randomBytes(16).toString('hex');
  const expiresAt = new Date(Date.now() + OTP_RULES.ttlMinutes * 60 * 1000);
  return { otp, salt, otpHash: hashOtp(otp, salt), expiresAt };
}

const invalidLink = () =>
  badRequest('Link đặt lại mật khẩu không hợp lệ hoặc đã hết hạn. Hãy yêu cầu link mới.', { code: 'RESET_LINK_INVALID' });

/** Tạo mã ngẫu nhiên + thời điểm hết hạn. Mã gốc chỉ nằm trong link, không lưu vào database. */
function createToken() {
  const token = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + config.passwordReset.ttlMinutes * 60 * 1000);
  return { token, tokenHash: hashToken(token), expiresAt };
}

// Đặt mã ở sau dấu # để trình duyệt KHÔNG gửi mã lên server (không lọt vào log hay header Referer)
const buildLink = (token) => `${config.appUrl}/reset-password#token=${token}`;

const escapeHtml = (text) =>
  String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

async function sendResetEmail(user, link) {
  const minutes = config.passwordReset.ttlMinutes;
  await sendMail({
    to: user.email,
    subject: 'UniVerse – Đặt lại mật khẩu',
    text:
      `Xin chào ${user.fullName},\n\n` +
      `Có người (hy vọng là bạn) vừa yêu cầu đặt lại mật khẩu UniVerse.\n` +
      `Mở link sau để đặt mật khẩu mới (hiệu lực ${minutes} phút, dùng 1 lần):\n\n${link}\n\n` +
      `Nếu bạn không yêu cầu, hãy bỏ qua email này – mật khẩu của bạn vẫn giữ nguyên.`,
    html:
      `<p>Xin chào <b>${escapeHtml(user.fullName)}</b>,</p>` +
      `<p>Có người (hy vọng là bạn) vừa yêu cầu đặt lại mật khẩu UniVerse.</p>` +
      `<p><a href="${escapeHtml(link)}">Đặt mật khẩu mới</a> (hiệu lực ${minutes} phút, dùng 1 lần)</p>` +
      `<p style="color:#666">Nếu bạn không yêu cầu, hãy bỏ qua email này – mật khẩu của bạn vẫn giữ nguyên.</p>`,
  });
}

async function sendOtpEmail(user, otp) {
  const minutes = OTP_RULES.ttlMinutes;
  await sendMail({
    to: user.email,
    subject: `UniVerse – Mã đặt lại mật khẩu: ${otp}`,
    text:
      `Xin chào ${user.fullName},\n\n` +
      `Mã OTP đặt lại mật khẩu UniVerse của bạn là: ${otp}\n\n` +
      `Mã có hiệu lực ${minutes} phút và chỉ dùng được 1 lần. Không chia sẻ mã này cho bất kỳ ai, kể cả người tự xưng là quản trị viên.\n` +
      `Nếu bạn không yêu cầu, hãy bỏ qua email này – mật khẩu của bạn vẫn giữ nguyên.`,
    html:
      `<p>Xin chào <b>${escapeHtml(user.fullName)}</b>,</p>` +
      `<p>Mã OTP đặt lại mật khẩu UniVerse của bạn là:</p>` +
      `<p style="font-size:28px;font-weight:700;letter-spacing:6px;font-family:monospace">${otp}</p>` +
      `<p>Mã có hiệu lực <b>${minutes} phút</b> và chỉ dùng được 1 lần. Không chia sẻ mã này cho bất kỳ ai, kể cả người tự xưng là quản trị viên.</p>` +
      `<p style="color:#666">Nếu bạn không yêu cầu, hãy bỏ qua email này – mật khẩu của bạn vẫn giữ nguyên.</p>`,
  });
}

async function notifyAdmins(user) {
  const admins = await prisma.user.findMany({ where: { role: 'ADMIN', isActive: true }, select: { id: true } });
  await NotificationModel.notify(
    admins.map((a) => a.id),
    {
      type: 'admin.password_reset',
      title: 'Yêu cầu hỗ trợ quên mật khẩu',
      body: `${user.fullName} (${user.email}) quên mật khẩu và cần được hỗ trợ.`,
      link: '/admin?tab=resets',
    }
  );
}

/**
 * Giới hạn gửi mã (đếm trong database nên đúng cả khi đổi trình duyệt / nhiều tab):
 *  - theo email: chờ resendSeconds giữa 2 lần gửi, tối đa maxSendsPerHour mã / giờ;
 *  - theo IP: tối đa maxSendsPerIpPerHour yêu cầu / giờ (chỉ yêu cầu của người dùng, không tính link Admin).
 * Trả về lý do bị chặn hoặc null.
 */
async function sendLimitReason(userId, requestIp) {
  const now = Date.now();
  const mine = { userId, issuedById: null };
  const [latest, lastHour, fromIp] = await Promise.all([
    prisma.passwordReset.findFirst({ where: mine, orderBy: { createdAt: 'desc' }, select: { createdAt: true } }),
    prisma.passwordReset.count({ where: { ...mine, createdAt: { gt: new Date(now - HOUR_MS) } } }),
    requestIp ? prisma.passwordReset.count({ where: { requestIp, issuedById: null, createdAt: { gt: new Date(now - HOUR_MS) } } }) : 0,
  ]);
  if (latest && now - latest.createdAt.getTime() < OTP_RULES.resendSeconds * 1000) return 'cooldown';
  if (lastHour >= OTP_RULES.maxSendsPerHour) return 'email-hourly-limit';
  if (fromIp >= OTP_RULES.maxSendsPerIpPerHour) return 'ip-hourly-limit';
  return null;
}

/**
 * Người dùng bấm "Gửi mã OTP". Trả về kết quả xử lý NỘI BỘ (để ghi log/test) –
 * controller KHÔNG được báo kết quả này cho người dùng (không lộ email có tài khoản hay không).
 */
async function request(email, ip) {
  const user = await prisma.user.findUnique({ where: { email }, select: { id: true, email: true, fullName: true, isActive: true } });
  if (!user || !user.isActive) return 'ignored'; // email không tồn tại / tài khoản bị khóa => không gửi thư

  const requestIp = ip ? String(ip).slice(0, 64) : null;
  const limited = await sendLimitReason(user.id, requestIp);
  if (limited) {
    logger.warn('Chặn yêu cầu mã OTP quên mật khẩu do vượt giới hạn', { userId: user.id, reason: limited });
    return 'throttled';
  }
  if (isMailConfigured()) return requestByEmail(user, requestIp);
  logger.warn('Quên mật khẩu: chưa cấu hình SMTP nên không gửi được mã OTP – chuyển cho Admin hỗ trợ', { userId: user.id });
  return requestAdminHelp(user, requestIp);
}

/** Cách 1: tạo mã OTP và gửi email. Mã mới => mọi mã/link cũ còn mở bị hủy. Gửi lỗi => hủy mã, chuyển Admin. */
async function requestByEmail(user, requestIp) {
  const { otp, salt, otpHash, expiresAt } = createOtp();
  const row = await prisma.$transaction(async (tx) => {
    await tx.passwordReset.updateMany({ where: { userId: user.id, status: { in: OPEN_STATUSES } }, data: { status: 'CANCELLED' } });
    return tx.passwordReset.create({
      data: { userId: user.id, status: 'ISSUED', otpHash, otpSalt: salt, expiresAt, issuedAt: new Date(), requestIp },
    });
  });
  try {
    await sendOtpEmail(user, otp);
    await prisma.passwordReset.update({ where: { id: row.id }, data: { emailed: true } });
    return 'emailed';
  } catch (error) {
    // Không ghi mã vào log; chỉ ghi lỗi SMTP
    logger.error('Không gửi được email mã OTP quên mật khẩu – chuyển cho Admin hỗ trợ', { userId: user.id, error: error.message });
    await prisma.passwordReset.update({
      where: { id: row.id },
      data: { status: 'PENDING', otpHash: null, otpSalt: null, expiresAt: null, issuedAt: null },
    });
    await notifyAdmins(user);
    return 'pending';
  }
}

/** Cách 2: chờ Admin hỗ trợ (mỗi người chỉ giữ 1 yêu cầu đang chờ). */
async function requestAdminHelp(user, requestIp) {
  const pending = await prisma.passwordReset.findFirst({ where: { userId: user.id, status: 'PENDING' }, select: { id: true } });
  if (!pending) {
    await prisma.passwordReset.create({ data: { userId: user.id, status: 'PENDING', requestIp } });
    await notifyAdmins(user);
  }
  return 'pending';
}

/** Admin tạo link đặt lại mật khẩu cho một người dùng (có hoặc không có yêu cầu trước). */
async function issueByAdmin(adminId, userId, { sendEmail = false } = {}) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, email: true, fullName: true, isActive: true } });
  if (!user) throw notFound('Không tìm thấy người dùng');
  if (!user.isActive) throw badRequest('Tài khoản đang bị khóa. Hãy mở khóa trước khi tạo link đặt lại mật khẩu.');
  if (sendEmail && !isMailConfigured()) throw badRequest('Chưa cấu hình gửi email (SMTP) – hãy sao chép link và gửi thủ công.');

  const { token, tokenHash, expiresAt } = createToken();
  const issued = { status: 'ISSUED', tokenHash, expiresAt, issuedById: adminId, issuedAt: new Date() };

  const row = await prisma.$transaction(async (tx) => {
    // Chỉ link mới nhất còn hiệu lực
    await tx.passwordReset.updateMany({ where: { userId, status: 'ISSUED' }, data: { status: 'CANCELLED' } });
    // Có yêu cầu đang chờ => xử lý luôn yêu cầu đó (yêu cầu mới nhất), các yêu cầu cũ hơn bị hủy
    const pending = await tx.passwordReset.findFirst({ where: { userId, status: 'PENDING' }, orderBy: { createdAt: 'desc' } });
    if (pending) {
      const updated = await tx.passwordReset.update({ where: { id: pending.id }, data: issued });
      await tx.passwordReset.updateMany({ where: { userId, status: 'PENDING' }, data: { status: 'CANCELLED' } });
      return updated;
    }
    return tx.passwordReset.create({ data: { userId, ...issued } });
  });

  const link = buildLink(token);
  let emailed = false;
  let emailError = null;
  if (sendEmail) {
    try {
      await sendResetEmail(user, link);
      emailed = true;
      await prisma.passwordReset.update({ where: { id: row.id }, data: { emailed: true } });
    } catch (error) {
      logger.warn('Admin gửi email đặt lại mật khẩu thất bại', { userId, error: error.message });
      emailError = 'Không gửi được email – hãy sao chép link và gửi thủ công.';
    }
  }

  await ActivityModel.log(adminId, 'admin.password_reset_link', `Tạo link đặt lại mật khẩu cho ${user.email}`, {
    entityType: 'USER',
    entityId: userId,
    metadata: { emailed },
  });
  // Link chỉ trả về MỘT lần ở đây; sau này không xem lại được vì database không lưu mã gốc.
  return { id: row.id, link, expiresAt, emailed, emailError, user: { id: user.id, email: user.email, fullName: user.fullName } };
}

/** Danh sách yêu cầu cho trang Quản trị (không bao giờ trả tokenHash). */
async function listForAdmin({ status, page, pageSize }) {
  const where = status ? { status } : {};
  const [rows, total, pendingCount] = await Promise.all([
    prisma.passwordReset.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        id: true,
        status: true,
        expiresAt: true,
        issuedById: true,
        issuedAt: true,
        emailed: true,
        usedAt: true,
        createdAt: true,
        otpSalt: true, // chỉ để biết đây là yêu cầu mã OTP – không trả ra ngoài
        otpAttempts: true,
        user: { select: { id: true, email: true, fullName: true, isActive: true } },
      },
    }),
    prisma.passwordReset.count({ where }),
    prisma.passwordReset.count({ where: { status: 'PENDING' } }),
  ]);

  const adminName = await adminNamesById(rows);
  const now = new Date();
  const items = [];
  for (const row of rows) {
    // Thay issuedById bằng issuedBy { id, fullName } để giao diện hiển thị tên Admin
    const { issuedById, otpSalt, ...item } = row;
    item.method = otpSalt ? 'OTP' : issuedById ? 'ADMIN_LINK' : null; // mã OTP qua email / link do Admin tạo
    item.expired = row.status === 'ISSUED' && row.expiresAt < now;
    item.issuedBy = null;
    if (issuedById) item.issuedBy = { id: issuedById, fullName: adminName.get(issuedById) || '(đã xóa)' };
    items.push(item);
  }
  return { items, total, page, pageSize, pendingCount };
}

/** Map id Admin -> họ tên, cho các Admin đã tạo link trong danh sách. */
async function adminNamesById(rows) {
  const adminIds = new Set();
  for (const r of rows) {
    if (r.issuedById) adminIds.add(r.issuedById);
  }
  const admins = await prisma.user.findMany({ where: { id: { in: [...adminIds] } }, select: { id: true, fullName: true } });
  const names = new Map();
  for (const a of admins) names.set(a.id, a.fullName);
  return names;
}

/** Admin hủy một yêu cầu đang chờ hoặc một link chưa dùng. */
async function cancel(adminId, id) {
  const row = await prisma.passwordReset.findUnique({ where: { id }, include: { user: { select: { email: true } } } });
  if (!row) throw notFound('Không tìm thấy yêu cầu');
  if (!OPEN_STATUSES.includes(row.status)) throw badRequest('Yêu cầu này đã được xử lý xong');
  await prisma.passwordReset.update({ where: { id }, data: { status: 'CANCELLED', tokenHash: null, otpHash: null } });
  await ActivityModel.log(adminId, 'admin.password_reset_cancel', `Hủy yêu cầu đặt lại mật khẩu của ${row.user.email}`, {
    entityType: 'USER',
    entityId: row.userId,
  });
}

/** Link dùng được khi: đã cấp (ISSUED), chưa hết hạn, và tài khoản chưa bị khóa. */
function isUsableLink(row) {
  if (!row) return false;
  if (row.status !== 'ISSUED') return false;
  if (!row.expiresAt || row.expiresAt <= new Date()) return false;
  return row.user.isActive;
}

/** Tìm link còn hiệu lực theo mã; không hợp lệ => ném lỗi. */
async function findValid(token, db = prisma) {
  const row = await db.passwordReset.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { user: { select: { id: true, email: true, fullName: true, isActive: true } } },
  });
  if (!isUsableLink(row)) throw invalidLink();
  return row;
}

/** Trang đặt lại mật khẩu gọi trước để biết link còn dùng được không. */
async function check(token) {
  const row = await findValid(token);
  return { email: row.user.email, fullName: row.user.fullName, expiresAt: row.expiresAt };
}

/** Đặt mật khẩu mới bằng link. Thành công => link hết hiệu lực, mọi thiết bị bị đăng xuất. */
async function resetPassword(token, newPassword) {
  const passwordHash = await AuthModel.hashPassword(newPassword);
  const row = await prisma.$transaction(async (tx) => {
    const found = await findValid(token, tx);
    // Điều kiện status: 'ISSUED' đảm bảo 2 request cùng lúc không dùng được cùng 1 link
    const used = await tx.passwordReset.updateMany({ where: { id: found.id, status: 'ISSUED' }, data: { status: 'USED', usedAt: new Date() } });
    if (!used.count) throw invalidLink();
    await tx.passwordReset.updateMany({ where: { userId: found.userId, status: { in: OPEN_STATUSES } }, data: { status: 'CANCELLED' } });
    await tx.user.update({ where: { id: found.userId }, data: { passwordHash } });
    await AuthModel.revokeAllSessions(found.userId, tx);
    return found;
  });
  await ActivityModel.log(row.userId, 'auth.password_reset', 'Đặt lại mật khẩu bằng link quên mật khẩu');
  return { email: row.user.email };
}

/**
 * Đặt mật khẩu mới bằng mã OTP. email lấy từ PHIÊN đã yêu cầu mã (không lấy từ body).
 * passwordHash đã được băm sẵn (controller luôn băm, kể cả khi email không tồn tại => thời gian phản hồi như nhau).
 * Trả về { ok: true } hoặc { ok: false } – KHÔNG phân biệt "email không tồn tại", "chưa có mã" hay "sai mã".
 */
async function resetWithOtp(email, otp, passwordHash) {
  const user = await prisma.user.findUnique({ where: { email }, select: { id: true, email: true, isActive: true } });
  if (!user || !user.isActive) return { ok: false };
  // Mã OTP còn mở mới nhất của chính tài khoản này (quyền sở hữu: theo userId của email đã yêu cầu)
  const row = await prisma.passwordReset.findFirst({
    where: { userId: user.id, status: 'ISSUED', otpHash: { not: null }, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: 'desc' },
  });
  if (!row) return { ok: false };

  if (!sameHash(hashOtp(otp, row.otpSalt), row.otpHash)) {
    // Sai mã: tăng số lần sai; quá giới hạn => hủy mã (phải gửi mã mới). Điều kiện status chống đếm sai khi gửi đồng thời.
    const attempts = row.otpAttempts + 1;
    await prisma.passwordReset.updateMany({
      where: { id: row.id, status: 'ISSUED' },
      data: attempts >= OTP_RULES.maxAttempts ? { otpAttempts: attempts, status: 'CANCELLED', otpHash: null } : { otpAttempts: attempts },
    });
    return { ok: false };
  }

  await prisma.$transaction(async (tx) => {
    // Điều kiện status + otpHash: 2 request cùng lúc không dùng được cùng 1 mã
    const used = await tx.passwordReset.updateMany({
      where: { id: row.id, status: 'ISSUED', otpHash: row.otpHash, expiresAt: { gt: new Date() } },
      data: { status: 'USED', usedAt: new Date(), otpHash: null },
    });
    if (!used.count) throw badRequest('Mã OTP không còn hiệu lực. Hãy gửi lại mã mới.', { code: 'OTP_INVALID' });
    await tx.passwordReset.updateMany({ where: { userId: user.id, status: { in: OPEN_STATUSES } }, data: { status: 'CANCELLED' } });
    await tx.user.update({ where: { id: user.id }, data: { passwordHash } });
    await AuthModel.revokeAllSessions(user.id, tx);
  });
  await ActivityModel.log(user.id, 'auth.password_reset', 'Đặt lại mật khẩu bằng mã OTP qua email');
  return { ok: true };
}

async function countPending() {
  return prisma.passwordReset.count({ where: { status: 'PENDING' } });
}

export const PasswordResetModel = { request, resetWithOtp, issueByAdmin, listForAdmin, cancel, check, resetPassword, countPending };
