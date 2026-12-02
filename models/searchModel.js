/**
 * UniSearch – tìm kiếm từ khóa trên toàn hệ thống.
 * Chỉ trả về dữ liệu người dùng có quyền xem: của mình, của nhóm mình tham gia, bài viết cộng đồng công khai.
 */
import prisma from '../config/database.js';

/** Cắt một đoạn ngắn quanh vị trí từ khóa để hiển thị dưới tiêu đề kết quả. */
const snippet = (text, keyword) => {
  if (!text) return null;
  const index = text.toLowerCase().indexOf(keyword.toLowerCase());
  if (index < 0) return text.slice(0, 120);
  return text.slice(Math.max(0, index - 50), index + keyword.length + 70).replace(/\s+/g, ' ');
};

/** Điều kiện "nhóm còn hoạt động và người dùng là thành viên". */
const groupOfUser = (userId) => ({ deletedAt: null, members: { some: { userId } } });

/** Điều kiện "của tôi HOẶC được chia sẻ trong nhóm của tôi". */
const ownedOrShared = (userId) => [{ userId }, { groupResources: { some: { group: groupOfUser(userId) } } }];

const searchFiles = async (userId, keyword, limit) => {
  // 1. Tìm trong nội dung tài liệu đã trích xuất
  const chunks = await prisma.documentChunk.findMany({
    where: { content: { contains: keyword }, document: { file: { deletedAt: null, OR: ownedOrShared(userId) } } },
    select: { content: true, pageNumber: true, document: { select: { fileId: true } } },
    take: 50,
  });
  // 2. Tìm theo tên, mô tả, hoặc thuộc các file vừa tìm thấy ở bước 1
  const fileIds = chunks.map((chunk) => chunk.document.fileId);
  const files = await prisma.driveFile.findMany({
    where: {
      deletedAt: null,
      AND: [
        { OR: ownedOrShared(userId) },
        { OR: [{ originalName: { contains: keyword } }, { description: { contains: keyword } }, { id: { in: fileIds } }] },
      ],
    },
    select: { id: true, originalName: true, extension: true, updatedAt: true, userId: true },
    orderBy: { updatedAt: 'desc' },
    take: limit,
  });

  return files.map((file) => {
    const chunk = chunks.find((c) => c.document.fileId === file.id);
    let subtitle = file.extension.toUpperCase();
    if (chunk) {
      const page = chunk.pageNumber ? ` (trang ${chunk.pageNumber})` : '';
      subtitle = `…${snippet(chunk.content, keyword)}…${page}`;
    }
    return { id: file.id, title: file.originalName, subtitle, link: `/drive?file=${file.id}`, shared: file.userId !== userId, updatedAt: file.updatedAt };
  });
};

const searchNotes = async (userId, keyword, limit) => {
  const notes = await prisma.note.findMany({
    where: {
      deletedAt: null,
      AND: [{ OR: ownedOrShared(userId) }, { OR: [{ title: { contains: keyword } }, { contentText: { contains: keyword } }] }],
    },
    select: { id: true, title: true, icon: true, contentText: true, updatedAt: true },
    orderBy: { updatedAt: 'desc' },
    take: limit,
  });
  return notes.map((note) => ({
    id: note.id,
    title: note.title || 'Không tiêu đề',
    icon: note.icon,
    subtitle: snippet(note.contentText, keyword),
    link: `/notes/${note.id}`,
    updatedAt: note.updatedAt,
  }));
};

const searchTasks = async (userId, keyword, limit) => {
  const tasks = await prisma.task.findMany({
    where: {
      deletedAt: null,
      AND: [
        { OR: [{ userId, groupId: null }, { groupId: { not: null }, group: groupOfUser(userId) }] },
        { OR: [{ title: { contains: keyword } }, { description: { contains: keyword } }] },
      ],
    },
    select: { id: true, title: true, status: true, dueAt: true, groupId: true },
    orderBy: { updatedAt: 'desc' },
    take: limit,
  });
  return tasks.map((task) => ({
    id: task.id,
    title: task.title,
    subtitle: task.status,
    link: task.groupId ? `/groups/${task.groupId}?tab=tasks` : `/tasks?open=${task.id}`,
    dueAt: task.dueAt,
  }));
};

const searchGroups = async (userId, keyword, limit) => {
  const groups = await prisma.group.findMany({
    where: { ...groupOfUser(userId), OR: [{ name: { contains: keyword } }, { description: { contains: keyword } }] },
    select: { id: true, name: true, description: true },
    take: limit,
  });
  return groups.map((group) => ({ id: group.id, title: group.name, subtitle: snippet(group.description, keyword), link: `/groups/${group.id}` }));
};

const searchPosts = async (userId, keyword, limit) => {
  const posts = await prisma.post.findMany({
    where: {
      deletedAt: null,
      status: 'PUBLISHED',
      OR: [{ title: { contains: keyword } }, { content: { contains: keyword } }, { subjectName: { contains: keyword } }, { topic: { contains: keyword } }],
    },
    select: { id: true, title: true, content: true, type: true, createdAt: true },
    orderBy: { createdAt: 'desc' },
    take: limit,
  });
  return posts.map((post) => ({ id: post.id, title: post.title, subtitle: snippet(post.content, keyword), link: `/share/${post.id}`, createdAt: post.createdAt }));
};

const searchSubjects = async (userId, keyword, limit) => {
  const subjects = await prisma.subject.findMany({
    where: { userId, deletedAt: null, OR: [{ name: { contains: keyword } }, { code: { contains: keyword } }] },
    select: { id: true, name: true, code: true, color: true },
    take: limit,
  });
  return subjects.map((s) => ({ id: s.id, title: s.name, subtitle: s.code, color: s.color, link: `/schedule?subject=${s.id}` }));
};

const searchWorkbooks = async (userId, keyword, limit) => {
  const workbooks = await prisma.workbook.findMany({
    where: { userId, deletedAt: null, title: { contains: keyword } },
    select: { id: true, title: true, updatedAt: true },
    take: limit,
  });
  return workbooks.map((w) => ({ id: w.id, title: w.title, link: `/sheets/${w.id}`, updatedAt: w.updatedAt }));
};

const searchQuizzes = async (userId, keyword, limit) => {
  const sets = await prisma.quizSet.findMany({
    where: { userId, deletedAt: null, OR: [{ title: { contains: keyword } }, { description: { contains: keyword } }] },
    select: { id: true, title: true, chapter: true },
    take: limit,
  });
  return sets.map((s) => ({ id: s.id, title: s.title, subtitle: s.chapter, link: `/quiz/${s.id}` }));
};

// Loại dữ liệu -> hàm tìm kiếm tương ứng. Muốn tìm thêm loại mới: viết hàm rồi khai báo tại đây.
const SEARCHERS = {
  files: searchFiles,
  notes: searchNotes,
  tasks: searchTasks,
  groups: searchGroups,
  posts: searchPosts,
  subjects: searchSubjects,
  workbooks: searchWorkbooks,
  quizzes: searchQuizzes,
};

const TYPES = Object.keys(SEARCHERS);

async function search(userId, { q, types, limit }) {
  const selected = TYPES.filter((type) => types.includes(type));
  const lists = await Promise.all(selected.map((type) => SEARCHERS[type](userId, q, limit)));

  const results = {};
  let total = 0;
  selected.forEach((type, index) => {
    results[type] = lists[index];
    total += lists[index].length;
  });
  return { q, total, results };
}

export const SearchModel = { TYPES, search };
