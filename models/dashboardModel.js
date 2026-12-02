/** Dashboard: tổng hợp dữ liệu THẬT từ các bảng của người dùng hiện tại. */
import prisma from '../config/database.js';
import { TaskModel } from './taskModel.js';
import { ScheduleModel } from './scheduleModel.js';
import { LibraryModel } from './libraryModel.js';
import { ClassPeriodModel } from './classPeriodModel.js';

const ONE_DAY = 24 * 60 * 60 * 1000;

/** Các công việc chưa xong, đến hạn trong 7 ngày tới (gồm cả quá hạn). */
const getUpcomingTasks = (userId) =>
  prisma.task.findMany({
    where: {
      deletedAt: null,
      status: { not: 'DONE' },
      dueAt: { lte: new Date(Date.now() + 7 * ONE_DAY) },
      OR: [{ userId, groupId: null }, { assigneeId: userId }],
    },
    include: { subject: { select: { name: true, color: true } }, group: { select: { id: true, name: true } } },
    orderBy: { dueAt: 'asc' },
    take: 8,
  });

const getRecentFiles = async (userId) => {
  const files = await prisma.driveFile.findMany({
    where: { userId, deletedAt: null },
    select: { id: true, originalName: true, extension: true, size: true, updatedAt: true, document: { select: { status: true } } },
    orderBy: { updatedAt: 'desc' },
    take: 6,
  });
  return files.map((file) => ({ ...file, size: Number(file.size) }));
};

const getRecentNotes = (userId) =>
  prisma.note.findMany({
    where: { userId, deletedAt: null },
    select: { id: true, title: true, icon: true, updatedAt: true },
    orderBy: { updatedAt: 'desc' },
    take: 6,
  });

const getGroupActivity = (userId) =>
  prisma.activityLog.findMany({
    where: { group: { deletedAt: null, members: { some: { userId } } } },
    include: { user: { select: { id: true, fullName: true } }, group: { select: { id: true, name: true } } },
    orderBy: { createdAt: 'desc' },
    take: 8,
  });

/** Các con số thống kê ở đầu trang. */
const getStats = async (user, today) => {
  const userId = user.id;
  const weekStart = new Date(`${today}T00:00:00Z`);
  const weekEnd = new Date(weekStart.getTime() + 6 * ONE_DAY);
  const thirtyDaysAgo = new Date(Date.now() - 30 * ONE_DAY);

  // Promise.all: chạy các câu truy vấn song song, nhanh hơn await lần lượt từng câu
  const [subjects, notes, files, quizAttempts, quizScore, groups, classesThisWeek, storage] = await Promise.all([
    prisma.subject.count({ where: { userId, deletedAt: null } }),
    prisma.note.count({ where: { userId, deletedAt: null } }),
    prisma.driveFile.count({ where: { userId, deletedAt: null } }),
    prisma.quizAttempt.count({ where: { userId, status: 'SUBMITTED' } }),
    prisma.quizAttempt.aggregate({ where: { userId, status: 'SUBMITTED', submittedAt: { gte: thirtyDaysAgo } }, _avg: { score: true } }),
    prisma.groupMember.count({ where: { userId, group: { deletedAt: null } } }),
    prisma.classMeeting.count({
      where: { userId, status: 'SCHEDULED', subject: { deletedAt: null }, date: { gte: weekStart, lte: weekEnd } },
    }),
    prisma.driveFile.aggregate({ where: { userId }, _sum: { size: true } }),
  ]);

  const averageScore = quizScore._avg.score;
  return {
    subjects,
    notes,
    files,
    quizAttempts,
    avgQuizScore30d: averageScore === null ? null : Math.round(averageScore * 10) / 10,
    groups,
    classesThisWeek,
    storageUsed: Number(storage._sum.size || 0),
    storageQuota: Number(user.storageQuota),
  };
};

async function getSummary(user, today) {
  const userId = user.id;
  const [todayClasses, classPeriods, taskStats, upcoming, recentFiles, recentNotes, recentlyViewed, groupActivity, stats] = await Promise.all([
    ScheduleModel.listMeetings(userId, { from: today, to: today }),
    ClassPeriodModel.getAll(),
    TaskModel.stats(userId),
    getUpcomingTasks(userId),
    getRecentFiles(userId),
    getRecentNotes(userId),
    LibraryModel.listRecent(userId, { limit: 6 }),
    getGroupActivity(userId),
    getStats(user, today),
  ]);

  return {
    today,
    todayClasses,
    classPeriods,
    tasks: { stats: taskStats, upcoming },
    recentFiles,
    recentNotes,
    recentlyViewed,
    groupActivity,
    stats,
  };
}

export const DashboardModel = { getSummary };
