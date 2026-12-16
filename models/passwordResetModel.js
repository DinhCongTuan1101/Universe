/**
 * Quên mật khẩu – tầng Model: đọc/ghi MySQL và quy tắc nghiệp vụ, KHÔNG chứa req, res.
 *
 * Luồng xử lý:
 *  1. Người dùng nhập email ở trang "Quên mật khẩu".
 *     - Đã cấu hình SMTP  => tạo link và GỬI EMAIL ngay.
 *     - Chưa cấu hình (hoặc gửi email lỗi) => lưu yêu cầu PENDING và báo cho các Admin.
 *  2. Admin vào trang Quản trị, bấm "Tạo link đặt lại" => nhận link để gửi cho người dùng
 *     (qua Zalo, Messenger...) hoặc gửi qua email nếu đã cấu hình SMTP.
 *  3. Người dùng mở link, nhập mật khẩu mới => mật khẩu được đổi, mọi thiết bị bị đăng xuất.
 *
 * Bảo mật:
 *  - Mã trong link là 32 byte ngẫu nhiên; database chỉ lưu SHA-256 của mã.
 *  - Link chỉ dùng được 1 lần, có hạn (PASSWORD_RESET_TTL_MINUTES). Tạo link mới => link cũ bị hủy.
 *  - API "quên mật khẩu" luôn trả cùng một câu trả lời để không ai dò được email nào đã đăng ký.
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

// Trong 2 phút, cùng một tài khoản chỉ tạo được 1 yêu cầu (chống spam email / spam Admin)
const REQUEST_COOLDOWN_MS = 2 * 60 * 1000;
const OPEN_STATUSES = ['PENDING', 'ISSUED'];

const hashToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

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
 * Người dùng bấm "Quên mật khẩu". Trả về kết quả xử lý nội bộ (để ghi log/test),
 * controller KHÔNG được báo kết quả này cho người dùng.
 */
async function request(email, ip) {
  const user = await prisma.user.findUnique({ where: { email }, select: { id: true, email: true, fullName: true, isActive: true } });
  if (!user || !user.isActive) return 'ignored';

  // Chỉ tính các yêu cầu do người dùng tự gửi (issuedById null), không tính link Admin tạo
  const recent = await prisma.passwordReset.findFirst({
    where: { userId: user.id, issuedById: null, createdAt: { gt: new Date(Date.now() - REQUEST_COOLDOWN_MS) } },
    select: { id: true },
  });
  if (recent) return 'throttled';

  const requestIp = ip ? String(ip).slice(0, 64) : null;
  if (isMailConfigured()) return requestByEmail(user, requestIp);
  return requestAdminHelp(user, requestIp);
}

/** Cách 1: tự gửi email chứa link. Gửi lỗi => chuyển yêu cầu sang chờ Admin. */
async function requestByEmail(user, requestIp) {
  const { token, tokenHash, expiresAt } = createToken();
  const row = await prisma.$transaction(async (tx) => {
    await tx.passwordReset.updateMany({ where: { userId: user.id, status: { in: OPEN_STATUSES } }, data: { status: 'CANCELLED' } });
    return tx.passwordReset.create({
      data: { userId: user.id, status: 'ISSUED', tokenHash, expiresAt, issuedAt: new Date(), requestIp },
    });
  });
  try {
    await sendResetEmail(user, buildLink(token));
    await prisma.passwordReset.update({ where: { id: row.id }, data: { emailed: true } });
    return 'emailed';
  } catch (error) {
    // Gửi email lỗi => hủy link vừa tạo, chuyển yêu cầu cho Admin xử lý
    logger.warn('Không gửi được email đặt lại mật khẩu, chuyển cho Admin', { userId: user.id, error: error.message });
    await prisma.passwordReset.update({
      where: { id: row.id },
      data: { status: 'PENDING', tokenHash: null, expiresAt: null, issuedAt: null },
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
    const { issuedById, ...item } = row;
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
  await prisma.passwordReset.update({ where: { id }, data: { status: 'CANCELLED', tokenHash: null } });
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

async function countPending() {
  return prisma.passwordReset.count({ where: { status: 'PENDING' } });
}

export const PasswordResetModel = { request, issueByAdmin, listForAdmin, cancel, check, resetPassword, countPending };
