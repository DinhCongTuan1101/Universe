/**
 * Hồ sơ, cài đặt, ảnh đại diện và quản trị người dùng.
 * Tầng Model: đọc/ghi MySQL và quy tắc nghiệp vụ, KHÔNG chứa req, res.
 */
import prisma from "../config/database.js";
import config from "../config/index.js";
import fileStorage from "../utils/fileStorage.js";
import { detectFileType } from "../utils/fileType.js";
import { badRequest, notFound } from "../utils/errors.js";
import { NotificationModel } from "./notificationModel.js";
import { ActivityModel } from "./activityModel.js";
import { AuthModel } from "./authModel.js";

// Các cột được phép trả về cho client (KHÔNG có passwordHash)
export const PUBLIC_USER_SELECT = {
  id: true,
  email: true,
  fullName: true,
  role: true,
  avatarPath: true,
  university: true,
  major: true,
  className: true,
  studentCode: true,
  bio: true,
  theme: true,
  notificationSettings: true,
  storageQuota: true,
  isDemo: true,
  createdAt: true,
};

/** Tìm người dùng đang hoạt động theo id; tài khoản bị khóa hoặc không tồn tại => null. */
async function getActiveById(id) {
  const user = await prisma.user.findUnique({
    where: { id },
    select: { ...PUBLIC_USER_SELECT, isActive: true },
  });
  if (!user || !user.isActive) return null;
  const { isActive, ...publicUser } = user;
  return publicUser;
}

async function updateProfile(userId, data) {
  return prisma.user.update({
    where: { id: userId },
    data,
    select: PUBLIC_USER_SELECT,
  });
}

async function updateSettings(userId, { theme, notificationSettings }) {
  const data = {};
  if (theme) data.theme = theme;
  if (notificationSettings) {
    const current = await prisma.user.findUnique({
      where: { id: userId },
      select: { notificationSettings: true },
    });
    data.notificationSettings = {
      ...NotificationModel.effectiveSettings(current?.notificationSettings),
      ...notificationSettings,
    };
  }
  return prisma.user.update({
    where: { id: userId },
    data,
    select: PUBLIC_USER_SELECT,
  });
}

async function storageUsage(userId) {
  const [user, agg, byType] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { storageQuota: true },
    }),
    prisma.driveFile.aggregate({
      where: { userId },
      _sum: { size: true },
      _count: true,
    }),
    prisma.driveFile.groupBy({
      by: ["extension"],
      where: { userId },
      _sum: { size: true },
      _count: true,
    }),
  ]);
  return {
    quota: Number(user.storageQuota),
    used: Number(agg._sum.size || 0),
    fileCount: agg._count,
    byType: byType.map((t) => ({
      extension: t.extension,
      size: Number(t._sum.size || 0),
      count: t._count,
    })),
  };
}

/** Xóa file ảnh cũ sau khi đã cập nhật database; lỗi xóa file không ảnh hưởng kết quả. */
async function removeOldAvatar(avatarPath) {
  if (!avatarPath) return;
  await fileStorage.remove(avatarPath, config.storage.avatarDir).catch(() => {});
}

async function setAvatar(userId, file) {
  const type = detectFileType(file.buffer, file.originalname, [
    "png",
    "jpg",
    "webp",
    "gif",
  ]);
  if (!type) throw badRequest("Ảnh đại diện phải là PNG, JPG, WEBP hoặc GIF");
  const { storedName } = await fileStorage.save(
    file.buffer,
    type.ext,
    config.storage.avatarDir,
  );
  const old = await prisma.user.findUnique({
    where: { id: userId },
    select: { avatarPath: true },
  });
  const user = await prisma.user.update({
    where: { id: userId },
    data: { avatarPath: storedName },
    select: PUBLIC_USER_SELECT,
  });
  await removeOldAvatar(old?.avatarPath);
  return user;
}

async function removeAvatar(userId) {
  const old = await prisma.user.findUnique({
    where: { id: userId },
    select: { avatarPath: true },
  });
  const user = await prisma.user.update({
    where: { id: userId },
    data: { avatarPath: null },
    select: PUBLIC_USER_SELECT,
  });
  await removeOldAvatar(old?.avatarPath);
  return user;
}

const AVATAR_MIME = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

async function avatarFile(userId) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { avatarPath: true },
  });
  if (!user?.avatarPath) throw notFound("Người dùng chưa có ảnh đại diện");
  const ext = user.avatarPath.split(".").pop();
  return {
    path: fileStorage.absolutePath(user.avatarPath, config.storage.avatarDir),
    mime: AVATAR_MIME[ext] || "application/octet-stream",
  };
}

async function lookupByEmail(email) {
  const user = await prisma.user.findFirst({
    where: { email, isActive: true },
    select: { id: true, fullName: true, email: true, avatarPath: true },
  });
  if (!user) throw notFound("Không tìm thấy người dùng với email này");
  return user;
}

/** Danh sách người dùng cho Admin: tìm theo tên/email, lọc theo vai trò và trạng thái, phân trang. */
async function adminList({ page, pageSize, q, role, status }) {
  const where = {};
  if (q) where.OR = [{ email: { contains: q } }, { fullName: { contains: q } }];
  if (role) where.role = role;
  if (status === "active") where.isActive = true;
  if (status === "locked") where.isActive = false;

  const [users, total] = await Promise.all([
    prisma.user.findMany({
      where,
      select: {
        id: true,
        email: true,
        fullName: true,
        role: true,
        isActive: true,
        isDemo: true,
        createdAt: true,
        lastLoginAt: true,
      },
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.user.count({ where }),
  ]);

  // Đánh dấu người đang chờ Admin hỗ trợ quên mật khẩu
  const pending = await prisma.passwordReset.findMany({
    where: { userId: { in: users.map((u) => u.id) }, status: "PENDING" },
    select: { userId: true },
  });
  const pendingIds = new Set(pending.map((p) => p.userId));
  const items = users.map((u) => ({
    ...u,
    pendingPasswordReset: pendingIds.has(u.id),
  }));

  return { items, total, page, pageSize };
}

async function adminUpdate(adminId, userId, data) {
  // Admin không được tự hạ quyền hoặc tự khóa mình (tránh hệ thống mất Admin)
  const isSelf = adminId === userId;
  const demotes = Boolean(data.role) && data.role !== "ADMIN";
  const locks = data.isActive === false;
  if (isSelf && (demotes || locks)) {
    throw badRequest("Không thể tự hạ quyền hoặc khóa tài khoản của chính mình");
  }
  const user = await prisma.user.update({
    where: { id: userId },
    data,
    select: {
      id: true,
      email: true,
      fullName: true,
      role: true,
      isActive: true,
    },
  });
  if (data.isActive === false) {
    // Khóa tài khoản => thu hồi mọi phiên đăng nhập
    await prisma.$transaction((tx) => AuthModel.revokeAllSessions(userId, tx));
  }
  await ActivityModel.log(
    adminId,
    "admin.user_update",
    `Cập nhật tài khoản ${user.email}`,
    { entityType: "USER", entityId: userId, metadata: data },
  );
  return user;
}

export const UserModel = {
  getActiveById,
  updateProfile,
  updateSettings,
  storageUsage,
  setAvatar,
  removeAvatar,
  avatarFile,
  lookupByEmail,
  adminList,
  adminUpdate,
};
