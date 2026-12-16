/**
 * UniAI: cuộc hội thoại và tin nhắn với AI.
 * Tầng Model: đọc/ghi MySQL và quy tắc nghiệp vụ, KHÔNG chứa req, res.
 */
import prisma from '../config/database.js';
import { AiModel } from './aiModel.js';
import aiPrompts from '../utils/aiPrompts.js';
import { RetrievalModel } from './retrievalModel.js';
import { LibraryModel } from './libraryModel.js';
import config from '../config/index.js';
import { notFound } from '../utils/errors.js';
import { cleanCitations, pickSources } from '../utils/citations.js';

const HISTORY_LIMIT = 20;

async function own(userId, id) {
  const c = await prisma.aiConversation.findFirst({ where: { id, userId, deletedAt: null } });
  if (!c) throw notFound('Không tìm thấy cuộc hội thoại');
  return c;
}

async function validDocIds(userId, ids) {
  if (!ids?.length) return [];
  // Chỉ giữ tài liệu người dùng có quyền đọc
  const files = await prisma.driveFile.findMany({
    where: {
      id: { in: ids },
      deletedAt: null,
      OR: [{ userId }, { groupResources: { some: { group: { deletedAt: null, members: { some: { userId } } } } } }],
    },
    select: { id: true },
  });
  return files.map((f) => f.id);
}

async function attachedDocs(ids) {
  if (!ids?.length) return [];
  return prisma.driveFile.findMany({
    where: { id: { in: ids }, deletedAt: null },
    select: { id: true, originalName: true, extension: true, document: { select: { status: true, embeddedCount: true, embeddingModel: true } } },
  });
}

async function getAll(userId, { search }) {
  return prisma.aiConversation.findMany({
    where: { userId, deletedAt: null, ...(search ? { title: { contains: search } } : {}) },
    select: { id: true, title: true, updatedAt: true, createdAt: true, _count: { select: { messages: true } } },
    orderBy: { updatedAt: 'desc' },
    take: 200,
  });
}

async function create(userId, { title, documentIds }) {
  const ids = await validDocIds(userId, documentIds);
  const c = await prisma.aiConversation.create({ data: { userId, title: title || 'Cuộc hội thoại mới', documentIds: ids } });
  return getById(userId, c.id);
}

async function getById(userId, id) {
  const c = await own(userId, id);
  const messages = await prisma.aiMessage.findMany({ where: { conversationId: id }, orderBy: { id: 'asc' } });
  await LibraryModel.touchRecent(userId, 'CONVERSATION', id);
  return { ...c, documents: await attachedDocs(c.documentIds), messages, ai: AiModel.status() };
}

async function update(userId, id, { title, documentIds }) {
  await own(userId, id);
  const data = {};
  if (title) data.title = title;
  if (documentIds) data.documentIds = await validDocIds(userId, documentIds);
  await prisma.aiConversation.update({ where: { id }, data });
  return getById(userId, id);
}

async function remove(userId, id) {
  await own(userId, id);
  await prisma.aiConversation.update({ where: { id }, data: { deletedAt: new Date() } });
}

/** Câu trả lời cố định khi có đính kèm tài liệu nhưng không tìm thấy căn cứ – KHÔNG gọi AI. */
const NO_SOURCE_ANSWER = 'Không tìm thấy căn cứ trong tài liệu đã chọn. Hãy thử đổi cách hỏi hoặc kiểm tra tài liệu.';
const NO_READY_DOCUMENT_ANSWER =
  'Không tìm thấy căn cứ trong tài liệu đã chọn: tài liệu chưa xử lý xong, không có nội dung văn bản hoặc bạn không còn quyền xem. Hãy kiểm tra tài liệu trong UniDrive.';

/** Nguồn trích dẫn lưu kèm câu trả lời: số [1], [2]... khớp với số trong câu trả lời của AI. */
function sourceItems(chunks) {
  const items = [];
  for (const [index, chunk] of chunks.entries()) {
    items.push({
      ref: index + 1,
      fileId: chunk.fileId,
      fileName: chunk.fileName,
      pageNumber: chunk.pageNumber,
      chunkIndex: chunk.chunkIndex,
      excerpt: chunk.content.slice(0, 280),
    });
  }
  return items;
}

/**
 * Chọn cách trả lời theo tài liệu đính kèm (chưa ghi gì vào database):
 *  - mode 'general'   : hội thoại KHÔNG đính kèm tài liệu => AI trả lời bằng kiến thức chung như trước.
 *  - mode 'no-source' : CÓ đính kèm nhưng không tìm thấy đoạn liên quan => trả câu cố định, KHÔNG gọi AI.
 *  - mode 'documents' : tìm thấy đoạn => AI chỉ được trả lời dựa trên các đoạn này.
 */
async function buildDocumentContext(userId, documentIds, question) {
  if (!documentIds?.length) return { mode: 'general', system: aiPrompts.BASE, items: [], method: null };

  // Đã đính kèm nhưng không còn tài liệu nào đọc được (bị xóa / hết quyền) => vẫn KHÔNG trả lời bằng kiến thức chung
  const docIds = await validDocIds(userId, documentIds);
  if (!docIds.length) return { mode: 'no-source', answer: NO_READY_DOCUMENT_ANSWER, items: [], method: 'none' };

  const r = await RetrievalModel.retrieve(userId, question, { fileIds: docIds, limit: 6 });
  if (!r.chunks.length) {
    // method 'none' = không tài liệu nào xử lý xong; còn lại là đã tìm nhưng không có đoạn khớp
    const answer = r.method === 'none' ? NO_READY_DOCUMENT_ANSWER : NO_SOURCE_ANSWER;
    return { mode: 'no-source', answer, items: [], method: r.method };
  }

  const system = [
    aiPrompts.BASE,
    '',
    `Người dùng đã đính kèm tài liệu. ${aiPrompts.DOC_RULES}`,
    'Chỉ trả lời dựa trên các đoạn trích dưới đây, không dùng kiến thức bên ngoài để khẳng định như sự thật.',
    'Nếu các đoạn trích không đủ căn cứ để trả lời (một phần hoặc toàn bộ), hãy nói rõ phần nào tài liệu không đề cập.',
    'Chỉ dùng số trích dẫn [n] có trong danh sách đoạn trích.',
    '',
    'ĐOẠN TRÍCH TÀI LIỆU:',
    RetrievalModel.formatContext(r.chunks),
  ].join('\n');
  return { mode: 'documents', system, items: sourceItems(r.chunks), method: r.method };
}

/** Lưu câu hỏi + câu trả lời cùng lúc (một transaction) => lịch sử không bao giờ có câu hỏi dở dang. */
async function saveExchange(conv, history, content, assistantData) {
  // Tin nhắn đầu tiên của hội thoại chưa đặt tên => dùng câu hỏi làm tiêu đề
  const conversationData = { updatedAt: new Date() };
  if (conv.title === 'Cuộc hội thoại mới' && history.length === 0) {
    conversationData.title = content.replace(/\s+/g, ' ').slice(0, 60);
  }
  const [userMessage, assistantMessage] = await prisma.$transaction([
    prisma.aiMessage.create({ data: { conversationId: conv.id, role: 'USER', content } }),
    prisma.aiMessage.create({ data: { conversationId: conv.id, role: 'ASSISTANT', ...assistantData } }),
    prisma.aiConversation.update({ where: { id: conv.id }, data: conversationData }),
  ]);
  return { userMessage, assistantMessage, title: conversationData.title || conv.title };
}

/** Lịch sử (đang mới nhất trước) => đúng thứ tự thời gian, định dạng tin nhắn của provider AI. */
function historyMessages(history) {
  const messages = [];
  for (const message of [...history].reverse()) {
    messages.push({ role: message.role === 'USER' ? 'user' : 'assistant', content: message.content });
  }
  return messages;
}

/**
 * Gửi tin nhắn. Thứ tự: truy xuất tài liệu → (nếu cần) gọi AI → lưu câu hỏi + câu trả lời trong MỘT transaction.
 * Truy xuất lỗi hoặc AI lỗi => chưa có gì được lưu, người dùng gửi lại được; lịch sử luôn đủ cặp hỏi–đáp.
 * AI chưa cấu hình => báo lỗi 503 rõ ràng, KHÔNG tạo câu trả lời giả.
 */
async function send(userId, id, content) {
  const conv = await own(userId, id);
  AiModel.ensureConfigured();

  const history = await prisma.aiMessage.findMany({ where: { conversationId: id }, orderBy: { id: 'desc' }, take: HISTORY_LIMIT });
  const context = await buildDocumentContext(userId, conv.documentIds, content);

  // Có tài liệu nhưng không có căn cứ => trả câu cố định, không gọi AI (AI không được tự trả lời)
  if (context.mode === 'no-source') {
    const saved = await saveExchange(conv, history, content, {
      content: context.answer,
      sources: { method: context.method, items: [], noSource: true },
    });
    return { ...saved, retrieval: context.method };
  }

  const result = await AiModel.complete(userId, 'chat', {
    system: context.system,
    messages: [...historyMessages(history), { role: 'user', content }],
  });

  let answer = result.text;
  let sources;
  if (context.mode === 'documents') {
    // Bỏ số trích dẫn AI tự bịa; chỉ lưu nguồn là các đoạn đã truy xuất thật
    const checked = cleanCitations(result.text, context.items.length);
    answer = checked.text;
    const picked = pickSources(context.items, checked.citedRefs);
    sources = { method: context.method, items: picked.items, uncited: picked.uncited };
  }

  const saved = await saveExchange(conv, history, content, {
    content: answer,
    sources,
    provider: config.ai.provider,
    model: result.model,
  });
  return { ...saved, retrieval: context.method };
}

export const ConversationModel = { getAll, create, getById, update, delete: remove, send };
