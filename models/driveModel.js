/**
 * UniDrive: thư mục, file, nhãn, hỏi đáp theo tài liệu.
 * Tầng Model: đọc/ghi MySQL và quy tắc nghiệp vụ, KHÔNG chứa req, res.
 */
import prisma from '../config/database.js';
import fileStorage from '../utils/fileStorage.js';
import { DocumentModel } from './documentModel.js';
import { LibraryModel } from './libraryModel.js';
import { ActivityModel } from './activityModel.js';
import { AiModel } from './aiModel.js';
import aiPrompts from '../utils/aiPrompts.js';
import { RetrievalModel } from './retrievalModel.js';
import config from '../config/index.js';
import { detectFileType, extOf, decodeOriginalName } from '../utils/fileType.js';
import { notFound, badRequest, conflict, forbidden } from '../utils/errors.js';
import { cleanCitations, pickSources } from '../utils/citations.js';

const ALLOWED_EXT = ['pdf', 'docx', 'doc', 'xlsx', 'xls', 'pptx', 'ppt', 'txt', 'md', 'csv', 'png', 'jpg', 'gif', 'webp', 'zip'];
const INLINE_EXT = new Set(['pdf', 'png', 'jpg', 'gif', 'webp', 'txt', 'md', 'csv']);

const FILE_SELECT = {
  id: true,
  userId: true,
  folderId: true,
  subjectId: true,
  originalName: true,
  mimeType: true,
  extension: true,
  size: true,
  description: true,
  createdAt: true,
  updatedAt: true,
  deletedAt: true,
  subject: { select: { id: true, name: true, color: true } },
  tags: { select: { tag: { select: { id: true, name: true, color: true } } } },
  document: { select: { status: true, errorMessage: true, charCount: true, pageCount: true, chunkCount: true, embeddedCount: true, embeddingModel: true } },
  user: { select: { id: true, fullName: true } },
};

function shapeFile(f, favs) {
  return {
    ...f,
    size: Number(f.size),
    tags: f.tags.map((t) => t.tag),
    favorite: favs ? favs.has(f.id) : undefined,
    previewable: INLINE_EXT.has(f.extension) || f.extension === 'docx',
  };
}

// ------------------------------------------------------------------ Quyền truy cập
async function ownFile(userId, id, { includeDeleted = false } = {}) {
  const f = await prisma.driveFile.findFirst({ where: { id, userId, ...(includeDeleted ? {} : { deletedAt: null }) } });
  if (!f) throw notFound('Không tìm thấy file');
  return f;
}

/**
 * Người dùng được đọc file khi: là chủ sở hữu, HOẶC file được chia sẻ trong nhóm mà họ là thành viên,
 * HOẶC file đính kèm một bài viết UniShare đang công khai.
 */
async function readableFile(userId, id) {
  const f = await prisma.driveFile.findFirst({
    where: {
      id,
      deletedAt: null,
      OR: [
        { userId },
        { groupResources: { some: { group: { deletedAt: null, members: { some: { userId } } } } } },
        { posts: { some: { status: 'PUBLISHED', deletedAt: null } } },
      ],
    },
  });
  if (!f) throw notFound('Không tìm thấy file hoặc bạn không có quyền truy cập');
  return f;
}

async function ownFolder(userId, id) {
  const f = await prisma.folder.findFirst({ where: { id, userId, deletedAt: null } });
  if (!f) throw notFound('Không tìm thấy thư mục');
  return f;
}

async function ownSubjectId(userId, subjectId) {
  if (!subjectId) return subjectId;
  const s = await prisma.subject.findFirst({ where: { id: subjectId, userId, deletedAt: null }, select: { id: true } });
  if (!s) throw badRequest('Môn học không hợp lệ');
  return subjectId;
}

// ------------------------------------------------------------------ Danh sách
async function breadcrumb(userId, folderId) {
  const trail = [];
  let id = folderId;
  let guard = 0;
  while (id && guard++ < 50) {
    const f = await prisma.folder.findFirst({ where: { id, userId }, select: { id: true, name: true, parentId: true } });
    if (!f) break;
    trail.unshift({ id: f.id, name: f.name });
    id = f.parentId;
  }
  return trail;
}

/** Cách sắp xếp file: theo ngày sửa, dung lượng hoặc tên (mặc định). */
function fileOrder(sort) {
  if (sort === 'date') return { updatedAt: 'desc' };
  if (sort === 'size') return { size: 'desc' };
  return { originalName: 'asc' };
}

async function getAll(userId, q) {
  const { view = 'my', folderId = null, subjectId, tagId, search, sort = 'name', type } = q;
  const orderBy = fileOrder(sort);
  const typeFilter = type ? fileTypeFilter(type) : {};

  if (view === 'shared') {
    const rows = await prisma.groupResource.findMany({
      where: { type: 'FILE', group: { deletedAt: null, members: { some: { userId } } }, file: { deletedAt: null, NOT: { userId } } },
      include: { group: { select: { id: true, name: true } }, file: { select: FILE_SELECT } },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    const files = rows.map((row) => ({ ...shapeFile(row.file), sharedIn: row.group, sharedAt: row.createdAt }));
    return { view, folders: [], files, breadcrumb: [] };
  }

  if (view === 'favorites') {
    const favs = await prisma.favorite.findMany({ where: { userId, entityType: { in: ['FILE', 'FOLDER'] } } });
    const fileIds = [];
    const folderIds = [];
    for (const fav of favs) {
      if (fav.entityType === 'FILE') fileIds.push(fav.entityId);
      else folderIds.push(fav.entityId);
    }
    const [files, folders] = await Promise.all([
      prisma.driveFile.findMany({ where: { id: { in: fileIds }, userId, deletedAt: null }, select: FILE_SELECT, orderBy }),
      prisma.folder.findMany({ where: { id: { in: folderIds }, userId, deletedAt: null }, orderBy: { name: 'asc' } }),
    ]);
    const favoriteFileIds = new Set(fileIds);
    return {
      view,
      folders: folders.map((folder) => ({ ...folder, favorite: true })),
      files: files.map((file) => shapeFile(file, favoriteFileIds)),
      breadcrumb: [],
    };
  }

  if (view === 'recent') {
    const recents = await prisma.recentView.findMany({ where: { userId, entityType: 'FILE' }, orderBy: { viewedAt: 'desc' }, take: 50 });
    const recentIds = recents.map((r) => r.entityId);
    const files = await prisma.driveFile.findMany({ where: { id: { in: recentIds }, userId, deletedAt: null }, select: FILE_SELECT });
    // Giữ thứ tự "xem gần nhất trước"; file đã xóa hoặc không còn của mình thì bỏ qua
    const byId = new Map(files.map((f) => [f.id, f]));
    const ordered = [];
    for (const id of recentIds) {
      if (byId.has(id)) ordered.push(byId.get(id));
    }
    const favs = await LibraryModel.favoriteIds(userId, 'FILE', ordered.map((f) => f.id));
    return { view, folders: [], files: ordered.map((f) => shapeFile(f, favs)), breadcrumb: [] };
  }

  // view "my": duyệt thư mục hoặc tìm kiếm/lọc toàn bộ
  const filtering = Boolean(search || subjectId || tagId || type);
  if (folderId) await ownFolder(userId, folderId);
  const fileWhere = { userId, deletedAt: null, ...typeFilter };
  if (!filtering) fileWhere.folderId = folderId;
  if (subjectId) fileWhere.subjectId = subjectId;
  if (tagId) fileWhere.tags = { some: { tagId } };

  let contentMatches = new Map();
  if (search) {
    // Tìm theo tên + mô tả + NỘI DUNG đã trích xuất (tìm kiếm từ khóa)
    const chunks = await prisma.documentChunk.findMany({
      where: { userId, content: { contains: search }, document: { file: { deletedAt: null } } },
      select: { content: true, pageNumber: true, document: { select: { fileId: true } } },
      take: 300,
    });
    for (const c of chunks) {
      if (contentMatches.has(c.document.fileId)) continue;
      const idx = c.content.toLowerCase().indexOf(search.toLowerCase());
      const snippet = c.content.slice(Math.max(0, idx - 60), idx + search.length + 80).replace(/\s+/g, ' ');
      contentMatches.set(c.document.fileId, { snippet, pageNumber: c.pageNumber });
    }
    fileWhere.OR = [{ originalName: { contains: search } }, { description: { contains: search } }, { id: { in: [...contentMatches.keys()] } }];
  }

  const [files, folders] = await Promise.all([
    prisma.driveFile.findMany({ where: fileWhere, select: FILE_SELECT, orderBy, take: 500 }),
    filtering
      ? search
        ? prisma.folder.findMany({ where: { userId, deletedAt: null, name: { contains: search } }, orderBy: { name: 'asc' }, take: 100 })
        : []
      : prisma.folder.findMany({
          where: { userId, deletedAt: null, parentId: folderId },
          orderBy: { name: 'asc' },
          include: { _count: { select: { files: { where: { deletedAt: null } }, children: { where: { deletedAt: null } } } } },
        }),
  ]);
  const [favFiles, favFolders] = await Promise.all([
    LibraryModel.favoriteIds(userId, 'FILE', files.map((f) => f.id)),
    LibraryModel.favoriteIds(userId, 'FOLDER', folders.map((f) => f.id)),
  ]);
  return {
    view,
    filtering,
    folder: folderId ? await prisma.folder.findUnique({ where: { id: folderId } }) : null,
    breadcrumb: folderId ? await breadcrumb(userId, folderId) : [],
    folders: folders.map((f) => ({ ...f, favorite: favFolders.has(f.id) })),
    files: files.map((f) => ({ ...shapeFile(f, favFiles), match: contentMatches.get(f.id) })),
  };
}

function fileTypeFilter(type) {
  const groups = {
    document: ['pdf', 'docx', 'doc', 'txt', 'md'],
    spreadsheet: ['xlsx', 'xls', 'csv'],
    presentation: ['pptx', 'ppt'],
    image: ['png', 'jpg', 'gif', 'webp'],
    archive: ['zip'],
  };
  return groups[type] ? { extension: { in: groups[type] } } : {};
}

async function folderTree(userId) {
  return prisma.folder.findMany({ where: { userId, deletedAt: null }, select: { id: true, name: true, parentId: true }, orderBy: { name: 'asc' } });
}

// ------------------------------------------------------------------ Thư mục
async function createFolder(userId, { name, parentId = null, color }) {
  if (parentId) await ownFolder(userId, parentId);
  const dup = await prisma.folder.findFirst({ where: { userId, parentId, name, deletedAt: null } });
  if (dup) throw conflict('Đã có thư mục cùng tên ở vị trí này');
  const f = await prisma.folder.create({ data: { userId, parentId, name, color } });
  await ActivityModel.log(userId, 'drive.folder_create', `Tạo thư mục "${name}"`, { entityType: 'FOLDER', entityId: f.id });
  return f;
}

async function isDescendant(userId, candidateId, ancestorId) {
  let id = candidateId;
  let guard = 0;
  while (id && guard++ < 100) {
    if (id === ancestorId) return true;
    const f = await prisma.folder.findFirst({ where: { id, userId }, select: { parentId: true } });
    id = f?.parentId;
  }
  return false;
}

async function updateFolder(userId, id, { name, parentId, color }) {
  const folder = await ownFolder(userId, id);
  const data = {};
  if (name !== undefined) data.name = name;
  if (color !== undefined) data.color = color;
  if (parentId !== undefined) {
    if (parentId) {
      await ownFolder(userId, parentId);
      if (await isDescendant(userId, parentId, id)) throw badRequest('Không thể chuyển thư mục vào chính nó hoặc thư mục con của nó');
    }
    data.parentId = parentId;
  }
  const targetParent = data.parentId !== undefined ? data.parentId : folder.parentId;
  const targetName = data.name ?? folder.name;
  const dup = await prisma.folder.findFirst({ where: { userId, parentId: targetParent, name: targetName, deletedAt: null, NOT: { id } } });
  if (dup) throw conflict('Đã có thư mục cùng tên ở vị trí này');
  return prisma.folder.update({ where: { id }, data });
}

async function deleteFolder(userId, id) {
  const folder = await ownFolder(userId, id);
  const now = new Date();
  // Xóa mềm toàn bộ cây con cùng một mốc thời gian (để khôi phục chính xác)
  const queue = [id];
  const all = [];
  while (queue.length) {
    const cur = queue.shift();
    all.push(cur);
    const children = await prisma.folder.findMany({ where: { userId, parentId: cur, deletedAt: null }, select: { id: true } });
    queue.push(...children.map((c) => c.id));
  }
  await prisma.$transaction([
    prisma.folder.updateMany({ where: { id: { in: all } }, data: { deletedAt: now } }),
    prisma.driveFile.updateMany({ where: { userId, folderId: { in: all }, deletedAt: null }, data: { deletedAt: now } }),
  ]);
  await ActivityModel.log(userId, 'drive.folder_delete', `Chuyển thư mục "${folder.name}" vào thùng rác`, { entityType: 'FOLDER', entityId: id });
}

// ------------------------------------------------------------------ File
async function upload(userId, files, { folderId = null, subjectId = null }) {
  if (!files?.length) throw badRequest('Vui lòng chọn file');
  if (folderId) await ownFolder(userId, folderId);
  await ownSubjectId(userId, subjectId);
  const [user, used] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { storageQuota: true } }),
    prisma.driveFile.aggregate({ where: { userId }, _sum: { size: true } }),
  ]);
  const incoming = files.reduce((a, f) => a + f.size, 0);
  if (Number(used._sum.size || 0) + incoming > Number(user.storageQuota)) {
    throw badRequest('Không đủ dung lượng lưu trữ. Hãy xóa bớt file (kể cả trong thùng rác).', { code: 'QUOTA_EXCEEDED' });
  }
  const results = [];
  const rejected = [];
  for (const f of files) {
    const name = decodeOriginalName(f.originalname).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 255) || 'file';
    const type = detectFileType(f.buffer, name, ALLOWED_EXT);
    if (!type) {
      rejected.push({ name, reason: 'Định dạng không được hỗ trợ hoặc nội dung không khớp phần mở rộng' });
      continue;
    }
    const { storedName, checksum } = await fileStorage.save(f.buffer, type.ext);
    try {
      const rec = await prisma.driveFile.create({
        data: {
          userId,
          folderId,
          subjectId,
          originalName: name,
          storedName,
          mimeType: type.mime,
          extension: type.ext,
          size: BigInt(f.size),
          checksum,
          ...(DocumentModel.isExtractable(type.ext) ? { document: { create: { status: 'UPLOADED' } } } : {}),
        },
        select: { ...FILE_SELECT, document: { select: { id: true, status: true } } },
      });
      if (rec.document) DocumentModel.enqueue(rec.document.id);
      results.push(shapeFile({ ...rec, tags: [] }));
    } catch (err) {
      await fileStorage.remove(storedName).catch(() => {});
      throw err;
    }
  }
  if (results.length) {
    await ActivityModel.log(userId, 'drive.upload', `Tải lên ${results.length} file${results.length === 1 ? ` "${results[0].originalName}"` : ''}`, {
      entityType: 'FILE',
      entityId: results[0].id,
    });
  }
  return { files: results, rejected };
}

async function getFile(userId, id) {
  const f = await readableFile(userId, id);
  const full = await prisma.driveFile.findUnique({ where: { id: f.id }, select: FILE_SELECT });
  const favs = await LibraryModel.favoriteIds(userId, 'FILE', [id]);
  await LibraryModel.touchRecent(userId, 'FILE', id);
  const isOwner = f.userId === userId;
  // Đường dẫn thư mục chỉ có ý nghĩa với chủ sở hữu (người được chia sẻ không thấy thư mục của họ)
  let trail = [];
  if (isOwner && f.folderId) trail = await breadcrumb(userId, f.folderId);
  return { ...shapeFile(full, favs), isOwner, breadcrumb: trail };
}

async function setTags(userId, fileId, names) {
  const clean = [...new Set(names.map((n) => n.trim()).filter(Boolean))].slice(0, 10);
  const tags = [];
  for (const name of clean) {
    tags.push(await prisma.tag.upsert({ where: { userId_name: { userId, name } }, create: { userId, name }, update: {} }));
  }
  await prisma.$transaction([
    prisma.fileTag.deleteMany({ where: { fileId } }),
    prisma.fileTag.createMany({ data: tags.map((t) => ({ fileId, tagId: t.id })) }),
  ]);
}

async function updateFile(userId, id, { name, folderId, subjectId, description, tags }) {
  const file = await ownFile(userId, id);
  const data = {};
  if (name !== undefined) {
    let n = name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim();
    // Giữ nguyên phần mở rộng thật của file
    if (extOf(n) !== file.extension && !(file.extension === 'jpg' && extOf(n) === 'jpg')) n = `${n}.${file.extension}`;
    data.originalName = n.slice(0, 255);
  }
  if (folderId !== undefined) {
    if (folderId) await ownFolder(userId, folderId);
    data.folderId = folderId;
  }
  if (subjectId !== undefined) data.subjectId = await ownSubjectId(userId, subjectId);
  if (description !== undefined) data.description = description;
  await prisma.driveFile.update({ where: { id }, data });
  if (tags) await setTags(userId, id, tags);
  return getFile(userId, id);
}

async function copyFile(userId, id, { folderId }) {
  const file = await ownFile(userId, id);
  const target = folderId === undefined ? file.folderId : folderId;
  if (target) await ownFolder(userId, target);
  const [user, used] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { storageQuota: true } }),
    prisma.driveFile.aggregate({ where: { userId }, _sum: { size: true } }),
  ]);
  if (Number(used._sum.size || 0) + Number(file.size) > Number(user.storageQuota)) throw badRequest('Không đủ dung lượng lưu trữ');
  const storedName = await fileStorage.copy(file.storedName, file.extension);
  const dot = file.originalName.lastIndexOf('.');
  const copyName = dot > 0 ? `${file.originalName.slice(0, dot)} (bản sao)${file.originalName.slice(dot)}` : `${file.originalName} (bản sao)`;
  const rec = await prisma.driveFile.create({
    data: {
      userId,
      folderId: target,
      subjectId: file.subjectId,
      originalName: copyName.slice(0, 255),
      storedName,
      mimeType: file.mimeType,
      extension: file.extension,
      size: file.size,
      checksum: file.checksum,
      description: file.description,
      ...(DocumentModel.isExtractable(file.extension) ? { document: { create: { status: 'UPLOADED' } } } : {}),
    },
    include: { document: true },
  });
  if (rec.document) DocumentModel.enqueue(rec.document.id);
  return getFile(userId, rec.id);
}

async function deleteFile(userId, id) {
  const f = await ownFile(userId, id);
  await prisma.driveFile.update({ where: { id }, data: { deletedAt: new Date() } });
  await ActivityModel.log(userId, 'drive.delete', `Chuyển "${f.originalName}" vào thùng rác`, { entityType: 'FILE', entityId: id });
}

/** Trả về thông tin để controller stream file. */
async function fileForDownload(userId, id, { inline }) {
  const f = await readableFile(userId, id);
  if (f.userId === userId) await LibraryModel.touchRecent(userId, 'FILE', id);
  return {
    path: fileStorage.absolutePath(f.storedName),
    name: f.originalName,
    mime: f.mimeType,
    inline: inline && INLINE_EXT.has(f.extension),
    ext: f.extension,
  };
}

/** Văn bản đã trích xuất (dùng xem trước DOCX/TXT và đọc nội dung). */
async function fileText(userId, id, { maxChars = 200000 } = {}) {
  const f = await readableFile(userId, id);
  const doc = await prisma.document.findUnique({ where: { fileId: f.id } });
  if (!doc) throw badRequest('Định dạng này không hỗ trợ trích xuất văn bản');
  if (doc.status !== 'READY') return { status: doc.status, errorMessage: doc.errorMessage, text: '' };
  const chunks = await prisma.documentChunk.findMany({
    where: { documentId: doc.id },
    orderBy: { chunkIndex: 'asc' },
    select: { content: true, charStart: true, charEnd: true, pageNumber: true },
  });
  // Ghép lại các đoạn. Các đoạn liền nhau có phần chồng lấn (để tìm kiếm không mất ngữ cảnh) => bỏ phần lặp
  let text = '';
  let lastEnd = 0;
  for (const chunk of chunks) {
    const overlap = Math.max(0, lastEnd - chunk.charStart);
    // Không chồng lấn = đoạn mới (vd. trang mới) => thêm dòng trống ngăn cách
    if (text && overlap === 0) text += '\n\n';
    text += chunk.content.slice(overlap);
    lastEnd = chunk.charEnd;
    if (text.length > maxChars) break;
  }
  return { status: doc.status, pageCount: doc.pageCount, charCount: doc.charCount, text: text.slice(0, maxChars), truncated: text.length > maxChars };
}

async function listTags(userId) {
  return prisma.tag.findMany({ where: { userId }, orderBy: { name: 'asc' }, include: { _count: { select: { files: true } } } });
}

// ------------------------------------------------------------------ AI cho tài liệu
async function docTextForAi(userId, id) {
  const t = await fileText(userId, id, { maxChars: config.ai.maxInputChars });
  if (t.status !== 'READY') throw badRequest('Tài liệu chưa được xử lý xong hoặc không có nội dung văn bản');
  return t;
}

async function aiAction(userId, id, action) {
  const file = await readableFile(userId, id);
  AiModel.ensureConfigured();
  if (action === 'classify') {
    if (file.userId !== userId) throw forbidden('Chỉ chủ sở hữu mới phân loại được tài liệu');
    const t = await docTextForAi(userId, id);
    const subjects = await prisma.subject.findMany({ where: { userId, deletedAt: null }, select: { id: true, name: true } });
    const subjectNames = subjects.map((subject) => subject.name).join('; ') || '(chưa có)';
    const content = `Tên file: ${file.originalName}\nDanh sách môn học: ${subjectNames}\n\nNội dung (trích đầu tài liệu):\n${t.text.slice(0, 6000)}`;
    const { data } = await AiModel.completeJson(userId, 'drive.classify', {
      system: aiPrompts.CLASSIFY,
      messages: [{ role: 'user', content }],
      maxTokens: 400,
    });
    // AI chỉ trả TÊN môn => tìm môn thật của người dùng có cùng tên (không phân biệt hoa thường)
    let match = null;
    if (data?.subject) {
      const suggestedName = String(data.subject).toLowerCase();
      match = subjects.find((subject) => subject.name.toLowerCase() === suggestedName);
    }
    return {
      suggestion: {
        subjectId: match?.id ?? null,
        subjectName: data?.subject ?? null,
        tags: Array.isArray(data?.tags) ? data.tags.slice(0, 5).map(String) : [],
        documentType: data?.documentType ?? null,
        reason: data?.reason ?? null,
      },
      note: 'Đây chỉ là gợi ý – bấm "Áp dụng" để lưu.',
    };
  }
  const spec = aiPrompts.TEXT_ACTIONS[action];
  if (!spec) throw badRequest('Thao tác AI không hợp lệ');
  const t = await docTextForAi(userId, id);
  const truncatedNote = t.truncated ? ' (đã cắt bớt vì quá dài)' : '';
  const result = await AiModel.complete(userId, `drive.${action}`, {
    system: aiPrompts.BASE,
    messages: [{ role: 'user', content: `${spec.instruction}\n\nTài liệu "${file.originalName}"${truncatedNote}:\n\n${t.text}` }],
  });
  return { action, title: spec.title, content: result.text, truncated: t.truncated };
}

/** Hỏi đáp dựa trên tài liệu (RAG): chỉ gửi các đoạn liên quan, không gửi toàn bộ tài liệu. */
async function ask(userId, fileIds, question) {
  AiModel.ensureConfigured();
  for (const id of fileIds) await readableFile(userId, id);
  const { method, chunks } = await RetrievalModel.retrieve(userId, question, { fileIds, limit: 6 });
  // Không có đoạn liên quan => trả lời ngay, không gọi AI (tránh AI tự bịa nội dung)
  if (!chunks.length) {
    const answer = 'Không tìm thấy căn cứ trong tài liệu đã chọn. Hãy thử đổi cách hỏi hoặc kiểm tra tài liệu.';
    return { answer, sources: [], method, noSource: true };
  }
  const result = await AiModel.complete(userId, 'drive.ask', {
    system: `${aiPrompts.BASE}\n${aiPrompts.DOC_RULES}\nChỉ dùng số trích dẫn [n] có trong danh sách đoạn trích.`,
    messages: [{ role: 'user', content: `ĐOẠN TRÍCH TÀI LIỆU:\n${RetrievalModel.formatContext(chunks)}\n\nCÂU HỎI: ${question}` }],
  });
  // Nguồn trích dẫn: số thứ tự [1], [2]... khớp với số trong câu trả lời của AI
  const allSources = [];
  for (const [index, chunk] of chunks.entries()) {
    allSources.push({
      ref: index + 1,
      fileId: chunk.fileId,
      fileName: chunk.fileName,
      pageNumber: chunk.pageNumber,
      chunkIndex: chunk.chunkIndex,
      excerpt: chunk.content.slice(0, 300),
      score: chunk.score,
    });
  }
  // Bỏ số trích dẫn không khớp đoạn nào; chỉ trả về nguồn AI thực sự trích (nếu AI không ghi số => giữ tất cả, đánh dấu uncited)
  const checked = cleanCitations(result.text, allSources.length);
  const picked = pickSources(allSources, checked.citedRefs);
  return { answer: checked.text, method, sources: picked.items, uncited: picked.uncited };
}

/** Một đoạn văn bản cụ thể của tài liệu (mở đúng đoạn khi bấm vào nguồn trích dẫn). */
async function getChunk(userId, id, chunkIndex) {
  const f = await readableFile(userId, id);
  const chunk = await prisma.documentChunk.findFirst({
    where: { chunkIndex, document: { fileId: f.id, status: 'READY' } },
    select: { chunkIndex: true, pageNumber: true, content: true },
  });
  if (!chunk) throw notFound('Không tìm thấy đoạn này – tài liệu có thể đã được xử lý lại');
  return { fileId: f.id, fileName: f.originalName, ...chunk };
}

export const DriveModel = {
  ALLOWED_EXT,
  getAll,
  folderTree,
  createFolder,
  updateFolder,
  deleteFolder,
  upload,
  getFile,
  updateFile,
  copyFile,
  deleteFile,
  fileForDownload,
  fileText,
  listTags,
  aiAction,
  ask,
  getChunk,
  readableFile,
  ownFile,
};
