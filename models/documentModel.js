/**
 * Xử lý tài liệu UniDrive (chạy cục bộ, KHÔNG gửi lên AI):
 *   File storage -> Text extraction -> Chunking -> lưu DocumentChunk (phục vụ tìm kiếm nội dung).
 * Embedding chỉ được tạo khi người dùng CHỦ ĐỘNG yêu cầu (generateEmbeddings).
 *
 * Trạng thái Document: UPLOADED -> PROCESSING -> READY | FAILED (có thể thử lại).
 * PDF scan (không có lớp chữ) => FAILED với thông báo rõ ràng; OCR CHƯA được triển khai.
 */
import mammoth from 'mammoth';
import { PDFParse } from 'pdf-parse';
import { Prisma } from '@prisma/client';
import prisma from '../config/database.js';
import fileStorage from '../utils/fileStorage.js';
import logger from '../utils/logger.js';
import { AiModel } from './aiModel.js';
import config from '../config/index.js';
import { NotificationModel } from './notificationModel.js';
import { badRequest, notFound } from '../utils/errors.js';

const EXTRACTABLE = new Set(['pdf', 'docx', 'txt', 'md', 'csv']);
const CHUNK_SIZE = 1200;
const CHUNK_OVERLAP = 200;
const MAX_TEXT_CHARS = 2_000_000;
const EMBED_BATCH = 64;

const processing = new Set();

function isExtractable(ext) {
  return EXTRACTABLE.has(ext);
}

/** @returns {Promise<{ pages: Array<{ page: number|null, text: string }>, pageCount: number|null }>} */
async function extractText(buffer, ext) {
  if (ext === 'pdf') {
    const parser = new PDFParse({ data: buffer });
    try {
      const r = await parser.getText();
      const pages = (r.pages || []).map((p) => ({ page: p.num, text: (p.text || '').trim() }));
      return { pages, pageCount: r.total ?? pages.length };
    } finally {
      await parser.destroy().catch(() => {});
    }
  }
  if (ext === 'docx') {
    const r = await mammoth.extractRawText({ buffer });
    return { pages: [{ page: null, text: r.value || '' }], pageCount: null };
  }
  return { pages: [{ page: null, text: buffer.toString('utf8').replace(/^﻿/, '') }], pageCount: null };
}

/** Chuẩn hóa xuống dòng: bỏ \r, bỏ khoảng trắng cuối dòng, gộp 3+ dòng trống thành 1 dòng trống. */
function normalizeText(text) {
  return text.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Vị trí kết thúc của đoạn bắt đầu tại `start`: tối đa CHUNK_SIZE ký tự.
 * Nếu chưa tới cuối văn bản thì lùi về ranh giới đoạn/câu/dòng gần nhất,
 * chỉ tìm trong 40% cuối của đoạn để đoạn không bị quá ngắn.
 */
function chunkEnd(clean, start) {
  const maxEnd = Math.min(start + CHUNK_SIZE, clean.length);
  if (maxEnd >= clean.length) return maxEnd;

  const searchFrom = start + Math.floor(CHUNK_SIZE * 0.6);
  const window = clean.slice(searchFrom, maxEnd);
  const cut = Math.max(window.lastIndexOf('\n\n'), window.lastIndexOf('. '), window.lastIndexOf('\n'));
  if (cut > 0) return searchFrom + cut + 1;
  return maxEnd;
}

/** Chia văn bản thành đoạn ~1200 ký tự, chồng lấn 200, ưu tiên cắt ở ranh giới đoạn/câu. */
function chunkText(pages) {
  const chunks = [];
  let offset = 0; // vị trí ký tự tính trên toàn tài liệu (cộng dồn qua các trang)
  for (const { page, text } of pages) {
    const clean = normalizeText(text);
    let start = 0;
    while (start < clean.length) {
      const end = chunkEnd(clean, start);
      const content = clean.slice(start, end).trim();
      // Bỏ đoạn quá ngắn (<= 20 ký tự), trừ khi tài liệu chưa có đoạn nào
      const isFirstChunk = chunks.length === 0;
      if (content.length > 20 || (content && isFirstChunk)) {
        chunks.push({ content, pageNumber: page, charStart: offset + start, charEnd: offset + end });
      }
      if (end >= clean.length) break;
      // Đoạn sau lùi lại CHUNK_OVERLAP ký tự để chồng lấn, nhưng luôn tiến ít nhất 1 ký tự
      start = Math.max(end - CHUNK_OVERLAP, start + 1);
    }
    offset += clean.length + 2;
  }
  return chunks;
}

function totalTextLength(pages) {
  let total = 0;
  for (const p of pages) total += p.text.length;
  return total;
}

/** Chỉ giữ `limit` ký tự đầu tiên của cả tài liệu (cắt dần từ trang đầu tới trang cuối). */
function trimPages(pages, limit) {
  let budget = limit;
  for (const p of pages) {
    p.text = p.text.slice(0, Math.max(0, budget));
    budget -= p.text.length;
  }
}

function emptyTextMessage(extension) {
  if (extension === 'pdf') return 'PDF không có lớp văn bản (có thể là bản scan). OCR chưa được hỗ trợ trong phiên bản này.';
  return 'Tài liệu không có nội dung văn bản.';
}

/** Thay toàn bộ đoạn cũ bằng đoạn mới và đánh dấu READY trong cùng một transaction. */
async function saveChunks(doc, chunks, charCount, pageCount) {
  const rows = [];
  for (const [i, c] of chunks.entries()) {
    rows.push({ documentId: doc.id, userId: doc.file.userId, chunkIndex: i, ...c });
  }
  await prisma.$transaction([
    prisma.documentChunk.deleteMany({ where: { documentId: doc.id } }),
    prisma.documentChunk.createMany({ data: rows }),
    prisma.document.update({
      where: { id: doc.id },
      data: { status: 'READY', charCount, pageCount, chunkCount: chunks.length, embeddedCount: 0, embeddingModel: null, processedAt: new Date() },
    }),
  ]);
}

async function markFailed(documentId) {
  const errorMessage = 'Không đọc được nội dung tài liệu (file hỏng, có mật khẩu hoặc định dạng không hỗ trợ).';
  await prisma.document
    .update({ where: { id: documentId }, data: { status: 'FAILED', errorMessage, processedAt: new Date() } })
    .catch(() => {}); // đang xử lý lỗi rồi: không để lỗi cập nhật trạng thái che mất lỗi gốc
}

async function processDocument(documentId) {
  // Tránh xử lý cùng một tài liệu hai lần song song (vd. vừa upload vừa chạy job định kỳ)
  if (processing.has(documentId)) return;
  processing.add(documentId);
  let doc;
  try {
    doc = await prisma.document.findUnique({ where: { id: documentId }, include: { file: true } });
    if (!doc || doc.file.deletedAt) return;
    await prisma.document.update({ where: { id: documentId }, data: { status: 'PROCESSING', errorMessage: null } });

    // 1. Đọc file và trích xuất chữ
    const buffer = await fileStorage.read(doc.file.storedName);
    const { pages, pageCount } = await extractText(buffer, doc.file.extension);
    let total = totalTextLength(pages);

    // 2. Không có chữ nào => FAILED kèm lý do dễ hiểu
    if (total === 0) {
      const errorMessage = emptyTextMessage(doc.file.extension);
      await prisma.document.update({ where: { id: documentId }, data: { status: 'FAILED', errorMessage, pageCount, processedAt: new Date() } });
      return;
    }

    // 3. Văn bản quá dài => chỉ giữ MAX_TEXT_CHARS ký tự đầu
    if (total > MAX_TEXT_CHARS) {
      trimPages(pages, MAX_TEXT_CHARS);
      total = MAX_TEXT_CHARS;
    }

    // 4. Chia đoạn và lưu
    const chunks = chunkText(pages);
    await saveChunks(doc, chunks, total, pageCount);
  } catch (err) {
    logger.warn('Xử lý tài liệu thất bại', { documentId, error: err.message });
    await markFailed(documentId);
    if (doc) {
      await NotificationModel.notify(doc.file.userId, {
        type: 'document.processed',
        title: `Không xử lý được "${doc.file.originalName}"`,
        body: 'Bạn có thể thử xử lý lại trong UniDrive.',
        link: `/drive?file=${doc.fileId}`,
      });
    }
  } finally {
    processing.delete(documentId);
  }
}

/** Đưa tài liệu vào hàng đợi xử lý nền (không chặn request upload). */
function enqueue(documentId) {
  setImmediate(() => processDocument(documentId).catch(() => {}));
}

/** Gọi định kỳ từ jobs.js: xử lý các tài liệu còn ở trạng thái UPLOADED (vd sau khi khởi động lại). */
async function processPending() {
  const stuckBefore = new Date(Date.now() - 10 * 60 * 1000);
  const docs = await prisma.document.findMany({
    where: { OR: [{ status: 'UPLOADED' }, { status: 'PROCESSING', updatedAt: { lt: stuckBefore } }], file: { deletedAt: null } },
    select: { id: true },
    take: 5,
  });
  for (const d of docs) await processDocument(d.id);
}

async function retry(userId, fileId) {
  const doc = await prisma.document.findFirst({ where: { fileId, file: { userId, deletedAt: null } } });
  if (!doc) throw notFound('Tài liệu không hỗ trợ trích xuất văn bản');
  if (doc.status === 'PROCESSING') throw badRequest('Tài liệu đang được xử lý');
  await prisma.document.update({ where: { id: doc.id }, data: { status: 'UPLOADED', errorMessage: null } });
  enqueue(doc.id);
  return { status: 'UPLOADED' };
}

/**
 * Tạo embedding cho các đoạn của tài liệu – CHỈ khi người dùng bấm "Bật hỏi đáp ngữ nghĩa".
 * Gửi nội dung các đoạn tới AI provider đã cấu hình để lấy vector.
 */
async function generateEmbeddings(userId, fileId) {
  const doc = await prisma.document.findFirst({ where: { fileId, file: { userId, deletedAt: null } } });
  if (!doc) throw notFound('Không tìm thấy tài liệu');
  if (doc.status !== 'READY') throw badRequest('Tài liệu chưa sẵn sàng (cần trích xuất văn bản xong trước)');
  AiModel.ensureConfigured();
  const model = config.ai.embeddingModel;
  // Đổi model embedding => vector cũ không còn so sánh được, xóa để tạo lại.
  if (doc.embeddingModel && doc.embeddingModel !== model) {
    await prisma.documentChunk.updateMany({ where: { documentId: doc.id }, data: { embedding: Prisma.DbNull } });
  }
  const pending = await prisma.documentChunk.findMany({
    where: { documentId: doc.id, embedding: { equals: Prisma.DbNull } },
    select: { id: true, content: true },
    orderBy: { chunkIndex: 'asc' },
  });
  let done = doc.chunkCount - pending.length;
  let first = true;
  for (let i = 0; i < pending.length; i += EMBED_BATCH) {
    const batch = pending.slice(i, i + EMBED_BATCH);
    // Chỉ lô đầu tiên tính vào hạn mức lượt/ngày; các lô sau thuộc cùng một yêu cầu của người dùng.
    const texts = batch.map((c) => c.content);
    const { vectors } = await AiModel.embed(userId, 'drive.embed', texts, { countQuota: first });
    first = false;
    // Lưu vector của từng đoạn (vectors[j] tương ứng batch[j])
    const updates = [];
    for (const [j, c] of batch.entries()) {
      updates.push(prisma.documentChunk.update({ where: { id: c.id }, data: { embedding: vectors[j] } }));
    }
    await prisma.$transaction(updates);
    done += batch.length;
    await prisma.document.update({ where: { id: doc.id }, data: { embeddedCount: Math.min(done, doc.chunkCount), embeddingModel: model } });
  }
  return prisma.document.findUnique({ where: { id: doc.id } });
}

export const DocumentModel = { isExtractable, extractText, chunkText, processDocument, enqueue, processPending, retry, generateEmbeddings };
