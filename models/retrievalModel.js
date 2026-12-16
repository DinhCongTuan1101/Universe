/**
 * Lớp truy xuất ngữ cảnh cho RAG – tách biệt để có thể thay thế bằng vector DB sau này.
 *
 *  - "semantic": embedding câu hỏi + cosine similarity trên embedding đã lưu (tính trong Node, brute-force).
 *                Chỉ dùng khi AI đã cấu hình VÀ tài liệu đã được người dùng bật embedding.
 *  - "keyword":  chấm điểm theo từ khóa (TF có chuẩn hóa độ dài) – KHÔNG phải tìm kiếm ngữ nghĩa.
 * Kết quả luôn ghi rõ phương thức đã dùng.
 *
 * Chỉ truy xuất từ tài liệu mà người dùng có quyền đọc (của mình hoặc được chia sẻ trong nhóm).
 */
import { Prisma } from '@prisma/client';
import prisma from '../config/database.js';
import config from '../config/index.js';
import { AiModel } from './aiModel.js';
import { fold, clean } from '../utils/importers/sheetGrid.js';

const MAX_CANDIDATES = 4000;
const STOPWORDS = new Set(
  'la va cua co cho cac nhung mot trong duoc voi khong nay do thi the nao gi khi tai ve de tu den nhu hay hoac neu vi da se dang bi boi sau truoc tren duoi ra vao lai con nen phai rat cung chi moi cai nguoi viec the what is the a an of to in and or for on with how why'.split(
    ' '
  )
);

/** Danh sách fileId (đã có Document READY) mà người dùng được phép đọc. */
async function accessibleDocumentFileIds(userId, fileIds) {
  const where = {
    deletedAt: null,
    document: { status: 'READY' },
    OR: [{ userId }, { groupResources: { some: { group: { deletedAt: null, members: { some: { userId } } } } } }],
  };
  if (fileIds?.length) where.id = { in: fileIds };
  const files = await prisma.driveFile.findMany({ where, select: { id: true }, take: 500 });
  return files.map((f) => f.id);
}

/** Các từ của văn bản: exact = chữ thường giữ dấu, folded = đã bỏ dấu. Bỏ từ quá ngắn và từ phổ biến. */
function words(text) {
  const result = [];
  for (const exact of clean(text).toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    const folded = fold(exact);
    if (folded.length > 1 && !STOPWORDS.has(folded)) result.push({ exact, folded });
  }
  return result;
}

/**
 * Từ khóa của câu hỏi. Tiếng Việt bỏ dấu dễ khớp nhầm ("thực" thành "thức"), nên:
 *  - từ người dùng gõ CÓ dấu => so khớp đúng dấu (hoặc với từ không dấu trong tài liệu);
 *  - từ gõ KHÔNG dấu => so khớp sau khi bỏ dấu như trước.
 */
function queryWords(query) {
  const unique = new Map();
  for (const w of words(query)) {
    const accented = w.exact !== w.folded;
    const text = accented ? w.exact : w.folded;
    unique.set(text, { text, folded: w.folded, accented });
  }
  return [...unique.values()];
}

function cosine(a, b) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / (Math.sqrt(na) * Math.sqrt(nb)) : 0;
}

/** @param {ReturnType<typeof queryWords>} queryTerms */
function keywordScore(queryTerms, content) {
  const contentWords = words(content);
  if (!contentWords.length || !queryTerms.length) return 0;
  const exactFreq = new Map(); // theo chữ giữ dấu
  const foldedFreq = new Map(); // theo chữ đã bỏ dấu
  for (const w of contentWords) {
    exactFreq.set(w.exact, (exactFreq.get(w.exact) || 0) + 1);
    foldedFreq.set(w.folded, (foldedFreq.get(w.folded) || 0) + 1);
  }
  let score = 0;
  let matched = 0;
  for (const term of queryTerms) {
    // Từ có dấu: khớp đúng dấu, hoặc khớp từ tài liệu viết không dấu (exact của từ đó chính là bản bỏ dấu)
    const f = term.accented ? (exactFreq.get(term.text) || 0) + (exactFreq.get(term.folded) || 0) : foldedFreq.get(term.folded) || 0;
    if (f) {
      matched++;
      score += (f * 2.2) / (f + 1.2 * (0.25 + 0.75 * (contentWords.length / 180)));
    }
  }
  // thưởng khi khớp nhiều từ khác nhau của câu hỏi
  return matched ? score * (matched / queryTerms.length) : 0;
}

const CHUNK_SELECT = {
  id: true,
  chunkIndex: true,
  content: true,
  pageNumber: true,
  document: { select: { fileId: true, embeddingModel: true, file: { select: { originalName: true } } } },
};

/**
 * Chấm điểm từng đoạn, bỏ đoạn có điểm <= minScore (nếu có), rồi lấy `limit` đoạn điểm cao nhất.
 * Trả về đoạn đã định dạng (shape) kèm điểm.
 */
function topChunks(candidates, scoreOf, limit, minScore = null) {
  const scored = [];
  for (const c of candidates) {
    const score = scoreOf(c);
    if (minScore !== null && score <= minScore) continue;
    scored.push({ c, score });
  }
  scored.sort((a, b) => b.score - a.score);

  const result = [];
  for (const { c, score } of scored.slice(0, limit)) result.push(shape(c, score));
  return result;
}

/** Có ít nhất một tài liệu được phép đọc đã tạo embedding bằng đúng model hiện tại không. */
async function hasEmbeddedDocuments(allowed) {
  const embeddedDocs = await prisma.document.count({
    where: { fileId: { in: allowed }, embeddingModel: config.ai.embeddingModel || '__none__', embeddedCount: { gt: 0 } },
  });
  return embeddedDocs > 0;
}

/** Tìm theo nghĩa: so vector câu hỏi với vector đã lưu của từng đoạn (cosine). */
async function semanticSearch(userId, query, allowed, limit) {
  const { vectors } = await AiModel.embed(userId, 'rag.query', [query], { countQuota: false });
  const queryVector = vectors[0];
  const candidates = await prisma.documentChunk.findMany({
    where: { document: { fileId: { in: allowed }, embeddingModel: config.ai.embeddingModel }, NOT: { embedding: { equals: Prisma.DbNull } } },
    select: { ...CHUNK_SELECT, embedding: true },
    take: MAX_CANDIDATES,
  });
  const scoreOf = (c) => cosine(queryVector, Array.isArray(c.embedding) ? c.embedding : []);
  return topChunks(candidates, scoreOf, limit);
}

/** Tìm theo từ khóa: lọc sơ bộ bằng SQL LIKE, rồi chấm điểm keywordScore trong Node. */
async function keywordSearch(query, allowed, limit) {
  const queryTerms = queryWords(query);
  if (!queryTerms.length) return [];

  // Tối đa 8 từ (dài hơn 2 ký tự, không lặp) dùng để lọc sơ bộ trong database
  const words = query.split(/\s+/).filter((w) => w.length > 2);
  const terms = [...new Set(words)].slice(0, 8);
  const where = { document: { fileId: { in: allowed } } };
  if (terms.length) where.OR = terms.map((t) => ({ content: { contains: t } }));

  const candidates = await prisma.documentChunk.findMany({ where, select: CHUNK_SELECT, take: MAX_CANDIDATES });
  return topChunks(candidates, (c) => keywordScore(queryTerms, c.content), limit, 0);
}

/**
 * @returns {Promise<{ method: 'semantic'|'keyword'|'none', chunks: Array }>}
 */
async function retrieve(userId, query, { fileIds, limit = 6 } = {}) {
  const allowed = await accessibleDocumentFileIds(userId, fileIds);
  if (!allowed.length) return { method: 'none', chunks: [] };

  // Ưu tiên tìm theo nghĩa khi AI hỗ trợ embedding VÀ đã có tài liệu được bật embedding
  if (AiModel.embeddingsAvailable() && (await hasEmbeddedDocuments(allowed))) {
    return { method: 'semantic', chunks: await semanticSearch(userId, query, allowed, limit) };
  }
  return { method: 'keyword', chunks: await keywordSearch(query, allowed, limit) };
}

function shape(c, score) {
  return {
    chunkId: c.id,
    fileId: c.document.fileId,
    fileName: c.document.file.originalName,
    chunkIndex: c.chunkIndex,
    pageNumber: c.pageNumber,
    content: c.content,
    score: Math.round(score * 1000) / 1000,
  };
}

/**
 * Đoạn khớp nhất với một câu văn (vd. câu hỏi quiz + đáp án đúng), chấm bằng keywordScore.
 * Điểm thấp hơn minScore => coi như không tìm thấy (trả null) thay vì đoán đại.
 */
function bestChunk(text, chunks, minScore) {
  const terms = queryWords(text);
  let best = null;
  for (const chunk of chunks) {
    const score = keywordScore(terms, chunk.content);
    if (score >= minScore && (!best || score > best.score)) best = { chunk, score };
  }
  return best;
}

/** Định dạng các đoạn trích thành ngữ cảnh gửi AI kèm số thứ tự nguồn [n]. */
function formatContext(chunks) {
  const parts = [];
  for (const [i, c] of chunks.entries()) {
    const page = c.pageNumber ? `, trang ${c.pageNumber}` : '';
    parts.push(`[${i + 1}] (${c.fileName}${page}, đoạn ${c.chunkIndex + 1})\n${c.content}`);
  }
  return parts.join('\n\n---\n\n');
}

export const RetrievalModel = { retrieve, formatContext, accessibleDocumentFileIds, keywordScore, queryWords, bestChunk, cosine };
