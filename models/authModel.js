/**
 * Tài khoản và phiên đăng nhập: đăng ký, kiểm tra mật khẩu, đổi mật khẩu, quản lý thiết bị.
 * Tầng Model: đọc/ghi MySQL và quy tắc nghiệp vụ, KHÔNG chứa req, res.
 */
import bcrypt from 'bcrypt';
import prisma from '../config/database.js';
import config from '../config/index.js';
import { conflict, unauthorized, badRequest, notFound } from '../utils/errors.js';
import { PUBLIC_USER_SELECT } from './userModel.js';
import { ActivityModel } from './activityModel.js';

const BCRYPT_ROUNDS = config.isTest ? 4 : 12;
// Hash giả để so sánh khi email không tồn tại => thời gian phản hồi tương đương, tránh dò email.
const DUMMY_HASH = bcrypt.hashSync('universe-dummy-password', BCRYPT_ROUNDS);

/** Mã hóa mật khẩu một chiều bằng bcrypt trước khi lưu vào database. */
function hashPassword(password) {
  return bcrypt.hash(password, BCRYPT_ROUNDS);
}

/**
 * Đăng xuất người dùng khỏi mọi thiết bị: xóa phiên trong bảng sessions và bảng UserSession.
 * Truyền `db` là transaction (tx) để chạy chung với thao tác khác. Trả về số phiên đã xóa.
 */
async function revokeAllSessions(userId, db = prisma) {
  const sessions = await db.userSession.findMany({ where: { userId }, select: { sid: true } });
  const sids = sessions.map((s) => s.sid);
  await db.session.deleteMany({ where: { session_id: { in: sids } } });
  await db.userSession.deleteMany({ where: { userId } });
  return sids.length;
}

async function register({ email, password, fullName }) {
  const existing = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (existing) throw conflict('Email này đã được đăng ký');
  const passwordHash = await hashPassword(password);
  const user = await prisma.user.create({
    data: { email, passwordHash, fullName, storageQuota: BigInt(config.storage.defaultQuotaBytes) },
    select: PUBLIC_USER_SELECT,
  });
  await ActivityModel.log(user.id, 'auth.register', 'Tạo tài khoản UniVerse');
  return user;
}

async function verifyCredentials({ email, password }) {
  const user = await prisma.user.findUnique({ where: { email } });
  const ok = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
  if (!user || !ok) throw unauthorized('Email hoặc mật khẩu không đúng');
  if (!user.isActive) throw unauthorized('Tài khoản đã bị khóa. Liên hệ quản trị viên.');
  await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  return prisma.user.findUnique({ where: { id: user.id }, select: PUBLIC_USER_SELECT });
}

/** Lưu thiết bị vừa đăng nhập (để người dùng xem / đăng xuất từ xa). */
async function recordSession(userId, sid, { userAgent, ip }) {
  await prisma.userSession.upsert({
    where: { sid },
    create: { sid, userId, userAgent: (userAgent || '').slice(0, 255), ip: ip?.slice(0, 64) },
    update: { userId, lastSeenAt: new Date() },
  });
}

/** Cập nhật thời điểm hoạt động gần nhất của phiên. */
async function touchSession(sid) {
  await prisma.userSession.updateMany({ where: { sid }, data: { lastSeenAt: new Date() } });
}

async function forgetSession(sid) {
  await prisma.userSession.deleteMany({ where: { sid } });
}

async function changePassword(userId, { currentPassword, newPassword }, currentSid) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw notFound();
  const ok = await bcrypt.compare(currentPassword, user.passwordHash);
  if (!ok) throw badRequest('Mật khẩu hiện tại không đúng');
  const passwordHash = await hashPassword(newPassword);
  // Đổi mật khẩu => đăng xuất mọi thiết bị khác (transaction để dữ liệu nhất quán).
  const others = await prisma.userSession.findMany({ where: { userId, NOT: { sid: currentSid } }, select: { sid: true } });
  const sids = others.map((s) => s.sid);
  await prisma.$transaction([
    prisma.user.update({ where: { id: userId }, data: { passwordHash } }),
    prisma.session.deleteMany({ where: { session_id: { in: sids } } }),
    prisma.userSession.deleteMany({ where: { sid: { in: sids } } }),
  ]);
  await ActivityModel.log(userId, 'auth.password_changed', 'Đổi mật khẩu');
  return { revokedSessions: sids.length };
}

async function listSessions(userId, currentSid) {
  const rows = await prisma.userSession.findMany({ where: { userId }, orderBy: { lastSeenAt: 'desc' } });
  // Loại các phiên đã hết hạn trong store
  const alive = await prisma.session.findMany({
    where: { session_id: { in: rows.map((r) => r.sid) }, expires: { gt: Math.floor(Date.now() / 1000) } },
    select: { session_id: true },
  });
  const aliveSet = new Set(alive.map((a) => a.session_id));
  const stale = rows.filter((r) => !aliveSet.has(r.sid) && r.sid !== currentSid).map((r) => r.id);
  if (stale.length) await prisma.userSession.deleteMany({ where: { id: { in: stale } } });
  return rows
    .filter((r) => aliveSet.has(r.sid) || r.sid === currentSid)
    .map((r) => ({
      id: r.id,
      userAgent: r.userAgent,
      ip: r.ip,
      createdAt: r.createdAt,
      lastSeenAt: r.lastSeenAt,
      current: r.sid === currentSid,
    }));
}

async function revokeSession(userId, id, currentSid) {
  const row = await prisma.userSession.findFirst({ where: { id, userId } });
  if (!row) throw notFound('Không tìm thấy phiên đăng nhập');
  if (row.sid === currentSid) throw badRequest('Hãy dùng chức năng Đăng xuất cho phiên hiện tại');
  await prisma.$transaction([
    prisma.session.deleteMany({ where: { session_id: row.sid } }),
    prisma.userSession.delete({ where: { id: row.id } }),
  ]);
}

export const AuthModel = {
  hashPassword,
  revokeAllSessions,
  register,
  verifyCredentials,
  recordSession,
  touchSession,
  forgetSession,
  changePassword,
  listSessions,
  revokeSession,
};
