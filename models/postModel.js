/**
 * UniShare: bài viết cộng đồng, bình luận, đánh giá, báo cáo vi phạm, kiểm duyệt.
 * Tầng Model: đọc/ghi MySQL và quy tắc nghiệp vụ, KHÔNG chứa req, res.
 */
import prisma from '../config/database.js';
import { ActivityModel } from './activityModel.js';
import { LibraryModel } from './libraryModel.js';
import { NotificationModel } from './notificationModel.js';
import { QuizModel } from './quizModel.js';
import { notFound, forbidden, badRequest, conflict } from '../utils/errors.js';

const isMod = (user) => user.role === 'MODERATOR' || user.role === 'ADMIN';
const AUTHOR = { select: { id: true, fullName: true, avatarPath: true, university: true, role: true } };

const REPORT_REASONS = {
  spam: 'Spam / quảng cáo',
  copyright: 'Vi phạm bản quyền',
  inappropriate: 'Nội dung không phù hợp',
  misinformation: 'Thông tin sai lệch',
  harassment: 'Quấy rối / xúc phạm',
  other: 'Khác',
};

const COMMENT_AUTHOR = { select: { id: true, fullName: true, avatarPath: true, role: true } };

// Kiểm duyệt viên xử lý báo cáo bài viết => trạng thái mới của bài ("reject" giữ nguyên bài)
const POST_STATUS_BY_ACTION = { hide: 'HIDDEN', remove: 'REMOVED', restore: 'PUBLISHED' };

function visibleWhere(user) {
  // Người thường thấy bài PUBLISHED + bài của chính mình; moderator thấy mọi bài chưa xóa
  if (isMod(user)) return { deletedAt: null };
  return { deletedAt: null, OR: [{ status: 'PUBLISHED' }, { authorId: user.id }] };
}

/** Thứ tự sắp xếp danh sách bài: nhiều lượt xem, đánh giá cao hoặc mới nhất (mặc định). */
function listOrder(sort) {
  if (sort === 'top') return [{ viewCount: 'desc' }, { createdAt: 'desc' }];
  if (sort === 'rated') return [{ ratingAvg: 'desc' }, { ratingCount: 'desc' }];
  return [{ createdAt: 'desc' }];
}

/** Đoạn trích ngắn của nội dung Markdown: bỏ ký hiệu định dạng và gộp khoảng trắng. */
function excerptOf(content) {
  return content
    .replace(/[#*_`>\[\]()!-]/g, '')
    .replace(/\s+/g, ' ')
    .slice(0, 220);
}

async function getAll(user, q) {
  const where = { AND: [visibleWhere(user)] };
  if (q.type) where.AND.push({ type: q.type });
  if (q.subject) where.AND.push({ subjectName: { contains: q.subject } });
  if (q.topic) where.AND.push({ topic: { contains: q.topic } });
  if (q.mine) where.AND.push({ authorId: user.id });
  if (q.status && isMod(user)) where.AND.push({ status: q.status });
  if (q.search) {
    const text = { contains: q.search };
    where.AND.push({ OR: [{ title: text }, { content: text }, { subjectName: text }, { topic: text }] });
  }
  if (q.bookmarked) {
    const favs = await prisma.favorite.findMany({ where: { userId: user.id, entityType: 'POST' }, select: { entityId: true } });
    where.AND.push({ id: { in: favs.map((f) => f.entityId) } });
  }
  const [posts, total] = await Promise.all([
    prisma.post.findMany({
      where,
      orderBy: listOrder(q.sort),
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
      select: {
        id: true,
        type: true,
        title: true,
        content: true,
        subjectName: true,
        topic: true,
        status: true,
        viewCount: true,
        ratingAvg: true,
        ratingCount: true,
        commentCount: true,
        createdAt: true,
        fileId: true,
        noteId: true,
        quizSetId: true,
        externalUrl: true,
        author: AUTHOR,
        file: { select: { originalName: true, extension: true } },
        quizSet: { select: { title: true, deletedAt: true } },
      },
    }),
    prisma.post.count({ where }),
  ]);
  const favs = await LibraryModel.favoriteIds(user.id, 'POST', posts.map((post) => post.id));

  // Danh sách chỉ trả đoạn trích, không trả toàn bộ nội dung
  const items = [];
  for (const post of posts) {
    let quizSet = null; // bộ câu hỏi đã xóa thì không hiện
    if (post.quizSet && !post.quizSet.deletedAt) quizSet = { title: post.quizSet.title };
    items.push({ ...post, excerpt: excerptOf(post.content), content: undefined, quizSet, bookmarked: favs.has(post.id) });
  }
  return {
    items,
    total,
    page: q.page,
    pageSize: q.pageSize,
  };
}

async function visiblePost(user, id) {
  const p = await prisma.post.findFirst({ where: { id, ...visibleWhere(user) } });
  if (!p) throw notFound('Không tìm thấy bài viết');
  return p;
}

async function getById(user, id) {
  await visiblePost(user, id);
  await prisma.post.update({ where: { id }, data: { viewCount: { increment: 1 } } });
  const p = await prisma.post.findUnique({
    where: { id },
    include: {
      author: AUTHOR,
      file: { select: { id: true, originalName: true, extension: true, size: true, deletedAt: true } },
      note: { select: { id: true, title: true, icon: true, deletedAt: true } },
    },
  });
  const [myRating, favs, myReport] = await Promise.all([
    prisma.postRating.findUnique({ where: { postId_userId: { postId: id, userId: user.id } } }),
    LibraryModel.favoriteIds(user.id, 'POST', [id]),
    prisma.report.findUnique({ where: { reporterId_targetType_targetId: { reporterId: user.id, targetType: 'POST', targetId: id } } }),
  ]);
  await LibraryModel.touchRecent(user.id, 'POST', id);

  // Nội dung đính kèm đã vào Thùng rác => không trả ra, chỉ báo "không còn khả dụng"
  const fileAvailable = Boolean(p.file) && !p.file.deletedAt;
  const file = fileAvailable ? { ...p.file, size: Number(p.file.size) } : null;
  const note = p.note && !p.note.deletedAt ? p.note : null;

  // Bộ câu hỏi: chỉ trả thông tin công khai (tiêu đề, số câu, chủ đề) – không câu hỏi, đáp án hay tài liệu nguồn
  let sharedQuiz = null;
  if (p.quizSetId) sharedQuiz = await QuizModel.sharedSummary(p.quizSetId);
  // Làm bài được khi bài đã đăng công khai (tác giả thì luôn làm thử được)
  const canPlayQuiz = Boolean(sharedQuiz) && (p.status === 'PUBLISHED' || p.authorId === user.id);

  return {
    ...p,
    file,
    note,
    fileUnavailable: Boolean(p.fileId) && !fileAvailable,
    quizSet: sharedQuiz,
    quizUnavailable: Boolean(p.quizSetId) && !sharedQuiz,
    canPlayQuiz,
    myRating: myRating?.value ?? null,
    bookmarked: favs.has(id),
    reported: Boolean(myReport),
    canEdit: p.authorId === user.id,
    canModerate: isMod(user),
  };
}

/**
 * Chỉ được đính kèm nội dung của CHÍNH MÌNH và chưa vào Thùng rác.
 * Bộ câu hỏi: đính kèm bộ câu hỏi KHÔNG tự đính kèm tài liệu nguồn của nó – muốn chia sẻ nguồn,
 * người dùng phải chọn file đó riêng (fileId) và xác nhận bản quyền.
 */
async function checkAttachments(userId, { fileId, noteId, quizSetId }) {
  if (quizSetId) {
    const set = await prisma.quizSet.findFirst({ where: { id: quizSetId, userId, deletedAt: null }, select: { _count: { select: { questions: true } } } });
    if (!set) throw badRequest('Chỉ chia sẻ được bộ câu hỏi của chính bạn');
    if (!set._count.questions) throw badRequest('Bộ câu hỏi chưa có câu nào để chia sẻ');
  }
  if (fileId) {
    const f = await prisma.driveFile.findFirst({ where: { id: fileId, userId, deletedAt: null } });
    if (!f) throw badRequest('Chỉ đính kèm được file của chính bạn');
  }
  if (noteId) {
    const n = await prisma.note.findFirst({ where: { id: noteId, userId, deletedAt: null } });
    if (!n) throw badRequest('Chỉ đính kèm được ghi chú của chính bạn');
  }
}

/** Bài loại QUIZ phải gắn đúng một bộ câu hỏi; bộ câu hỏi chỉ được gắn vào bài loại QUIZ. */
function checkQuizType(type, quizSetId) {
  if (type === 'QUIZ' && !quizSetId) throw badRequest('Hãy chọn bộ câu hỏi muốn chia sẻ');
  if (type !== 'QUIZ' && quizSetId) throw badRequest('Chỉ bài loại "Bộ câu hỏi" mới đính kèm được bộ câu hỏi');
}

/** Đính kèm tài liệu, bộ câu hỏi hoặc đăng đề cương => bắt buộc xác nhận có quyền chia sẻ. */
function needsCopyright(type, fileId, quizSetId) {
  return Boolean(fileId) || Boolean(quizSetId) || type === 'DOCUMENT' || type === 'OUTLINE';
}

/** Giá trị của một trường SAU khi sửa: giá trị gửi lên, nếu không gửi thì giữ giá trị cũ. */
function valueAfterUpdate(data, post, field) {
  if (data[field] !== undefined) return data[field];
  return post[field];
}

async function create(user, data) {
  checkQuizType(data.type, data.quizSetId);
  await checkAttachments(user.id, data);
  if (needsCopyright(data.type, data.fileId, data.quizSetId) && !data.copyrightConfirmed) {
    throw badRequest('Bạn cần xác nhận có quyền chia sẻ tài liệu này (tôn trọng bản quyền)');
  }
  const p = await prisma.post.create({ data: { ...data, authorId: user.id } });
  await ActivityModel.log(user.id, 'share.post', `Đăng bài "${p.title}"`, { entityType: 'POST', entityId: p.id });
  return getById(user, p.id);
}

async function update(user, id, data) {
  const p = await visiblePost(user, id);
  if (p.authorId !== user.id) throw forbidden('Bạn chỉ sửa được bài viết của mình');
  if (p.status === 'REMOVED') throw forbidden('Bài viết đã bị gỡ bởi kiểm duyệt viên');
  const typeAfter = valueAfterUpdate(data, p, 'type');
  const fileAfter = valueAfterUpdate(data, p, 'fileId');
  const quizAfter = valueAfterUpdate(data, p, 'quizSetId');
  const confirmedAfter = valueAfterUpdate(data, p, 'copyrightConfirmed');
  checkQuizType(typeAfter, quizAfter);
  // Chỉ kiểm tra quyền với nội dung được ĐỔI sang (bộ câu hỏi cũ đã xóa vẫn giữ liên kết để báo "không còn")
  await checkAttachments(user.id, data);
  if (needsCopyright(typeAfter, fileAfter, quizAfter) && !confirmedAfter) throw badRequest('Bạn cần xác nhận có quyền chia sẻ tài liệu này');
  await prisma.post.update({ where: { id }, data });
  return getById(user, id);
}

async function remove(user, id) {
  const p = await visiblePost(user, id);
  if (p.authorId !== user.id && !isMod(user)) throw forbidden('Bạn không có quyền xóa bài viết này');
  await prisma.post.update({ where: { id }, data: { deletedAt: new Date() } });
  // Kiểm duyệt viên xóa bài của người khác => ghi nhật ký và báo cho tác giả
  if (p.authorId !== user.id) {
    await ActivityModel.log(user.id, 'moderation.delete_post', `Xóa bài "${p.title}"`, { entityType: 'POST', entityId: id });
    await NotificationModel.notify(p.authorId, {
      type: 'share.moderation',
      title: `Bài viết "${p.title}" đã bị xóa bởi kiểm duyệt viên`,
      link: '/share?mine=1',
    });
  }
}

async function rate(user, id, value) {
  const p = await visiblePost(user, id);
  if (p.status !== 'PUBLISHED') throw badRequest('Không thể đánh giá bài viết này');
  if (p.authorId === user.id) throw badRequest('Bạn không thể tự đánh giá bài của mình');
  // Lưu đánh giá rồi tính lại điểm trung bình trong cùng transaction để số liệu luôn khớp
  await prisma.$transaction(async (tx) => {
    await tx.postRating.upsert({
      where: { postId_userId: { postId: id, userId: user.id } },
      create: { postId: id, userId: user.id, value },
      update: { value },
    });
    const agg = await tx.postRating.aggregate({ where: { postId: id }, _avg: { value: true }, _count: true });
    const ratingAvg = Math.round((agg._avg.value || 0) * 10) / 10; // làm tròn 1 chữ số thập phân
    await tx.post.update({ where: { id }, data: { ratingAvg, ratingCount: agg._count } });
  });
  const post = await prisma.post.findUnique({ where: { id }, select: { ratingAvg: true, ratingCount: true } });
  return { ...post, myRating: value };
}

// ------------------------------------------------------------------ Bình luận
async function listComments(user, postId) {
  await visiblePost(user, postId);
  const where = { targetType: 'POST', targetId: postId, deletedAt: null };
  // Bình luận bị ẩn: chỉ kiểm duyệt viên và chính người viết còn thấy
  if (!isMod(user)) where.OR = [{ hidden: false }, { userId: user.id }];
  return prisma.comment.findMany({
    where,
    include: { user: COMMENT_AUTHOR },
    orderBy: { createdAt: 'asc' },
    take: 500,
  });
}

async function addComment(user, postId, content) {
  const p = await visiblePost(user, postId);
  if (p.status !== 'PUBLISHED') throw badRequest('Bài viết không nhận bình luận');
  const c = await prisma.$transaction(async (tx) => {
    const created = await tx.comment.create({
      data: { userId: user.id, targetType: 'POST', targetId: postId, content },
      include: { user: COMMENT_AUTHOR },
    });
    await tx.post.update({ where: { id: postId }, data: { commentCount: { increment: 1 } } });
    return created;
  });
  if (p.authorId !== user.id) {
    await NotificationModel.notify(p.authorId, {
      type: 'share.comment',
      title: `${user.fullName} đã bình luận bài "${p.title}"`,
      body: content.slice(0, 120),
      link: `/share/${postId}`,
    });
  }
  return c;
}

async function deleteComment(user, commentId) {
  const c = await prisma.comment.findFirst({ where: { id: commentId, targetType: 'POST', deletedAt: null } });
  if (!c) throw notFound('Không tìm thấy bình luận');
  if (c.userId !== user.id && !isMod(user)) throw forbidden('Bạn chỉ xóa được bình luận của mình');
  await prisma.$transaction([
    prisma.comment.update({ where: { id: commentId }, data: { deletedAt: new Date() } }),
    prisma.post.update({ where: { id: c.targetId }, data: { commentCount: { decrement: 1 } } }),
  ]);
}

// ------------------------------------------------------------------ Báo cáo & kiểm duyệt
async function report(user, { targetType, targetId, reason, details }) {
  if (targetType === 'POST') {
    const p = await visiblePost(user, targetId);
    if (p.authorId === user.id) throw badRequest('Không thể báo cáo bài của chính bạn');
  } else {
    const c = await prisma.comment.findFirst({ where: { id: targetId, targetType: 'POST', deletedAt: null } });
    if (!c) throw notFound('Không tìm thấy bình luận');
    await visiblePost(user, c.targetId);
  }
  let created;
  try {
    created = await prisma.report.create({ data: { reporterId: user.id, targetType, targetId, reason, details } });
  } catch (e) {
    // P2002 = vi phạm UNIQUE (mỗi người chỉ báo cáo một nội dung một lần)
    if (e.code === 'P2002') throw conflict('Bạn đã báo cáo nội dung này');
    throw e;
  }

  const mods = await prisma.user.findMany({ where: { role: { in: ['MODERATOR', 'ADMIN'] }, isActive: true }, select: { id: true } });
  const modIds = mods.map((m) => m.id);
  await NotificationModel.notify(modIds, { type: 'share.moderation', title: `Báo cáo mới: ${REPORT_REASONS[reason]}`, link: '/share/moderation' });
  return created;
}

async function listReports({ status }) {
  const reports = await prisma.report.findMany({
    where: status ? { status } : {},
    include: { reporter: { select: { id: true, fullName: true } }, handledBy: { select: { id: true, fullName: true } } },
    orderBy: { createdAt: 'desc' },
    take: 200,
  });
  // Báo cáo trỏ tới bài viết hoặc bình luận => nạp hai loại riêng rồi ghép lại theo id
  const postIds = [];
  const commentIds = [];
  for (const r of reports) {
    if (r.targetType === 'POST') postIds.push(r.targetId);
    if (r.targetType === 'COMMENT') commentIds.push(r.targetId);
  }
  const posts = await prisma.post.findMany({
    where: { id: { in: postIds } },
    select: { id: true, title: true, status: true, deletedAt: true, author: { select: { id: true, fullName: true } } },
  });
  const comments = await prisma.comment.findMany({
    where: { id: { in: commentIds } },
    select: { id: true, content: true, hidden: true, deletedAt: true, targetId: true, user: { select: { id: true, fullName: true } } },
  });
  const postById = new Map(posts.map((post) => [post.id, post]));
  const commentById = new Map(comments.map((comment) => [comment.id, comment]));

  const result = [];
  for (const r of reports) {
    const targets = r.targetType === 'POST' ? postById : commentById;
    result.push({ ...r, reasonLabel: REPORT_REASONS[r.reason] || r.reason, target: targets.get(r.targetId) || null });
  }
  return result;
}

/** Áp dụng quyết định kiểm duyệt lên bài viết. Trả về { authorId, title } để báo cho tác giả. */
async function applyActionToPost(postId, action, note) {
  const post = await prisma.post.findUnique({ where: { id: postId } });
  if (!post) return { authorId: null, title: '' };
  const status = POST_STATUS_BY_ACTION[action];
  if (status) await prisma.post.update({ where: { id: post.id }, data: { status, moderationNote: note ?? null } });
  return { authorId: post.authorId, title: post.title };
}

/** Áp dụng quyết định kiểm duyệt lên bình luận: ẩn (hide/remove) hoặc hiện lại (restore). */
async function applyActionToComment(commentId, action) {
  const comment = await prisma.comment.findUnique({ where: { id: commentId } });
  if (!comment) return { authorId: null, title: '' };
  if (action === 'hide' || action === 'remove') await prisma.comment.update({ where: { id: comment.id }, data: { hidden: true } });
  if (action === 'restore') await prisma.comment.update({ where: { id: comment.id }, data: { hidden: false } });
  return { authorId: comment.userId, title: 'bình luận của bạn' };
}

/**
 * Xử lý báo cáo: action = "reject" (giữ nguyên), "hide" (ẩn tạm), "remove" (gỡ bài / xóa bình luận), "restore" (khôi phục).
 */
async function resolveReport(moderator, reportId, { action, note }) {
  const r = await prisma.report.findUnique({ where: { id: reportId } });
  if (!r) throw notFound('Không tìm thấy báo cáo');
  let target;
  if (r.targetType === 'POST') target = await applyActionToPost(r.targetId, action, note);
  else target = await applyActionToComment(r.targetId, action);

  // "Bác bỏ" hoặc "khôi phục" = báo cáo không đúng => REJECTED; còn lại là đã xử lý vi phạm
  const status = action === 'reject' || action === 'restore' ? 'REJECTED' : 'RESOLVED';
  const handled = { status, handledById: moderator.id, handledAt: new Date(), resolution: note ?? action };
  // Giải quyết luôn mọi báo cáo khác đang mở cho cùng đối tượng
  await prisma.report.updateMany({ where: { targetType: r.targetType, targetId: r.targetId, status: 'OPEN' }, data: handled });
  await prisma.report.update({ where: { id: reportId }, data: handled });
  await ActivityModel.log(moderator.id, 'moderation.resolve', `Xử lý báo cáo #${reportId}: ${action}`, { entityType: r.targetType, entityId: r.targetId });

  const isPenalty = action === 'hide' || action === 'remove';
  if (target.authorId && isPenalty) {
    await NotificationModel.notify(target.authorId, {
      type: 'share.moderation',
      title: `Nội dung "${target.title}" đã bị ${action === 'hide' ? 'ẩn' : 'gỡ'} do vi phạm`,
      body: note || REPORT_REASONS[r.reason],
      link: r.targetType === 'POST' ? `/share/${r.targetId}` : '/share',
    });
  }
  return { status };
}

async function moderatePost(moderator, id, { status, note }) {
  const p = await prisma.post.findFirst({ where: { id, deletedAt: null } });
  if (!p) throw notFound('Không tìm thấy bài viết');
  await prisma.post.update({ where: { id }, data: { status, moderationNote: note ?? null } });
  await ActivityModel.log(moderator.id, 'moderation.post_status', `Đổi trạng thái bài "${p.title}" thành ${status}`, { entityType: 'POST', entityId: id });
  if (status !== 'PUBLISHED') {
    const verb = status === 'HIDDEN' ? 'ẩn' : 'gỡ';
    await NotificationModel.notify(p.authorId, { type: 'share.moderation', title: `Bài viết "${p.title}" đã bị ${verb}`, body: note, link: `/share/${id}` });
  }
  return { status };
}

async function facets() {
  const [subjects, topics] = await Promise.all([
    prisma.post.groupBy({ by: ['subjectName'], where: { status: 'PUBLISHED', deletedAt: null, subjectName: { not: null } }, _count: true, orderBy: { _count: { subjectName: 'desc' } }, take: 30 }),
    prisma.post.groupBy({ by: ['topic'], where: { status: 'PUBLISHED', deletedAt: null, topic: { not: null } }, _count: true, orderBy: { _count: { topic: 'desc' } }, take: 30 }),
  ]);
  return {
    subjects: subjects.map((row) => ({ name: row.subjectName, count: row._count })),
    topics: topics.map((row) => ({ name: row.topic, count: row._count })),
    reasons: REPORT_REASONS,
  };
}

export const PostModel = { getAll, getById, create, update, delete: remove, rate, listComments, addComment, deleteComment, report, listReports, resolveReport, moderatePost, facets, REPORT_REASONS, isMod };
