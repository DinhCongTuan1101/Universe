/**
 * Số liệu tổng quan cho trang Quản trị.
 * Tầng Model: đọc/ghi MySQL và quy tắc nghiệp vụ, KHÔNG chứa req, res.
 */
import prisma from '../config/database.js';
import config from '../config/index.js';
import { isMailConfigured } from '../utils/mailer.js';

const ONE_DAY = 24 * 60 * 60 * 1000;

async function getStats() {
  const now = Date.now();
  const [total, locked, newLast7Days, activeLast24h, roles, pendingResets, openReports, files, notes, tasks, posts] = await Promise.all([
    prisma.user.count(),
    prisma.user.count({ where: { isActive: false } }),
    prisma.user.count({ where: { createdAt: { gte: new Date(now - 7 * ONE_DAY) } } }),
    prisma.user.count({ where: { lastLoginAt: { gte: new Date(now - ONE_DAY) } } }),
    prisma.user.groupBy({ by: ['role'], _count: true }),
    prisma.passwordReset.count({ where: { status: 'PENDING' } }),
    prisma.report.count({ where: { status: 'OPEN' } }),
    prisma.driveFile.aggregate({ where: { deletedAt: null }, _count: true, _sum: { size: true } }),
    prisma.note.count({ where: { deletedAt: null } }),
    prisma.task.count({ where: { deletedAt: null } }),
    prisma.post.count({ where: { deletedAt: null } }),
  ]);

  const byRole = { STUDENT: 0, MODERATOR: 0, ADMIN: 0 };
  for (const r of roles) byRole[r.role] = r._count;

  return {
    users: { total, active: total - locked, locked, newLast7Days, activeLast24h, byRole },
    pendingResets,
    openReports,
    content: { files: files._count, storageUsed: Number(files._sum.size || 0), notes, tasks, posts },
    // Để trang Quản trị biết có hiện nút "Gửi qua email" hay không
    mail: { configured: isMailConfigured(), appUrl: config.appUrl, resetTtlMinutes: config.passwordReset.ttlMinutes },
  };
}

export const AdminModel = { getStats };
