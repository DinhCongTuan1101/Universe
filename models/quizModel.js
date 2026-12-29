/**
 * UniQuiz: bộ câu hỏi, làm bài, chấm điểm, flashcard.
 * Tầng Model: đọc/ghi MySQL và quy tắc nghiệp vụ, KHÔNG chứa req, res.
 */
import crypto from 'node:crypto';
import prisma from '../config/database.js';
import { LibraryModel } from './libraryModel.js';
import { ActivityModel } from './activityModel.js';
import { AiModel } from './aiModel.js';
import aiPrompts from '../utils/aiPrompts.js';
import { RetrievalModel } from './retrievalModel.js';
import { DriveModel } from './driveModel.js';
import { NoteModel } from './noteModel.js';
import { StudyModel } from './studyModel.js';
import config from '../config/index.js';
import { isCorrect, validateQuestion, sanitizeGenerated } from '../utils/quizGrading.js';
import { ApiError, notFound, badRequest, unprocessable } from '../utils/errors.js';

async function ownSet(userId, id) {
  const s = await prisma.quizSet.findFirst({ where: { id, userId, deletedAt: null } });
  if (!s) throw notFound('Không tìm thấy bộ câu hỏi');
  return s;
}

/**
 * Bộ câu hỏi người dùng được LÀM BÀI: của chính mình, HOẶC đang được chia sẻ qua một bài UniShare công khai
 * (bài PUBLISHED, chưa bị xóa) và bộ câu hỏi chưa vào Thùng rác.
 * Chỉ cấp quyền làm bài – xem đáp án, sửa câu hỏi, flashcard vẫn dùng ownSet (chỉ chủ sở hữu).
 */
async function playableSet(userId, id) {
  const s = await prisma.quizSet.findFirst({
    where: {
      id,
      deletedAt: null,
      OR: [{ userId }, { posts: { some: { type: 'QUIZ', status: 'PUBLISHED', deletedAt: null } } }],
    },
  });
  if (!s) throw notFound('Không tìm thấy bộ câu hỏi hoặc bộ câu hỏi không còn được chia sẻ');
  return s;
}

/** Thông tin công khai của bộ câu hỏi được chia sẻ – KHÔNG có câu hỏi, đáp án, giải thích hay tài liệu nguồn. */
async function sharedSummary(setId) {
  const s = await prisma.quizSet.findFirst({
    where: { id: setId, deletedAt: null },
    select: { id: true, title: true, description: true, chapter: true, _count: { select: { questions: true } } },
  });
  if (!s) return null;
  const topicRows = await prisma.question.findMany({
    where: { quizSetId: setId, topic: { not: null } },
    select: { topic: true },
    distinct: ['topic'],
    take: 50,
  });
  const topics = [];
  for (const row of topicRows) topics.push(row.topic);
  return { id: s.id, title: s.title, description: s.description, chapter: s.chapter, questionCount: s._count.questions, topics };
}

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Câu hỏi gửi cho người làm bài – KHÔNG kèm đáp án/giải thích. */
function publicQuestion(q) {
  return { id: q.id, type: q.type, content: q.content, options: q.options, difficulty: q.difficulty, topic: q.topic };
}

// ------------------------------------------------------------------ Bộ câu hỏi
async function listSets(userId, { search, subjectId }) {
  const where = { userId, deletedAt: null };
  if (subjectId) where.subjectId = subjectId;
  if (search) where.OR = [{ title: { contains: search } }, { chapter: { contains: search } }];

  const rows = await prisma.quizSet.findMany({
    where,
    include: {
      subject: { select: { id: true, name: true, color: true } },
      _count: { select: { questions: true, attempts: { where: { status: 'SUBMITTED' } } } },
      attempts: { where: { status: 'SUBMITTED' }, orderBy: { submittedAt: 'desc' }, take: 1, select: { score: true, submittedAt: true } },
    },
    orderBy: { updatedAt: 'desc' },
  });
  // attempts chỉ lấy 1 lượt nộp mới nhất => đổi tên thành lastAttempt cho frontend
  const sets = [];
  for (const row of rows) {
    const { attempts, ...set } = row;
    sets.push({ ...set, lastAttempt: attempts[0] || null });
  }
  return sets;
}

async function getSet(userId, id) {
  await ownSet(userId, id);
  const s = await prisma.quizSet.findUnique({
    where: { id },
    include: {
      subject: { select: { id: true, name: true, color: true } },
      sourceFile: { select: { id: true, originalName: true } },
      questions: { orderBy: [{ orderIndex: 'asc' }, { id: 'asc' }] },
    },
  });
  await LibraryModel.touchRecent(userId, 'QUIZ_SET', id);
  return s; // chủ sở hữu được xem đáp án ở chế độ soạn câu hỏi
}

async function checkSubject(userId, subjectId) {
  if (!subjectId) return;
  const s = await prisma.subject.findFirst({ where: { id: subjectId, userId, deletedAt: null } });
  if (!s) throw badRequest('Môn học không hợp lệ');
}

function assertQuestions(questions) {
  for (const [index, question] of questions.entries()) {
    const error = validateQuestion(question);
    if (error) throw unprocessable(`Câu ${index + 1}: ${error}`);
  }
}

/**
 * Đồng bộ danh sách câu hỏi khi sửa bộ: cập nhật câu có id, tạo câu mới, xóa câu bị bỏ.
 * Không xóa rồi tạo lại toàn bộ để giữ lịch sử làm bài của các câu còn lại.
 */
async function syncQuestions(tx, setId, questions) {
  const keepIds = [];
  for (const question of questions) {
    if (question.id) keepIds.push(question.id);
  }
  // notIn với mảng rỗng không hợp lệ => dùng [0] (không có id 0) để xóa hết câu cũ
  await tx.question.deleteMany({ where: { quizSetId: setId, id: { notIn: keepIds.length ? keepIds : [0] } } });

  for (const [index, question] of questions.entries()) {
    const { id: questionId, ...fields } = question;
    if (!questionId) {
      await tx.question.create({ data: { ...fields, quizSetId: setId, orderIndex: index } });
      continue;
    }
    // updateMany kèm quizSetId => không sửa được câu của bộ khác
    const result = await tx.question.updateMany({ where: { id: questionId, quizSetId: setId }, data: { ...fields, orderIndex: index } });
    if (!result.count) throw badRequest(`Câu hỏi #${questionId} không thuộc bộ này`);
  }
}

// ------------------------------------------------------------------ Nguồn của câu hỏi trong tài liệu
// Điểm từ khóa tối thiểu để coi một đoạn là nguồn của câu hỏi (thấp hơn => "chưa tìm thấy", không đoán)
const QUESTION_SOURCE_MIN_SCORE = 1;
const EXCERPT_LENGTH = 600;

/** Các đoạn văn bản của tài liệu đã xử lý xong (rỗng nếu chưa xử lý / không có văn bản). */
function documentChunks(fileId) {
  const where = { document: { fileId, status: 'READY' } };
  return prisma.documentChunk.findMany({ where, select: { chunkIndex: true, pageNumber: true, content: true }, orderBy: { chunkIndex: 'asc' }, take: 4000 });
}

/** Nội dung dùng để dò nguồn: câu hỏi + chữ của đáp án đúng (không dùng id "a", "b"...). */
function questionSearchText(question) {
  const parts = [question.content];
  const answers = Array.isArray(question.correctAnswer) ? question.correctAnswer : [question.correctAnswer];
  for (const answer of answers) {
    if (typeof answer !== 'string') continue;
    const option = question.options?.find((item) => item.id === answer);
    parts.push(option ? option.text : answer);
  }
  return parts.join(' ');
}

/**
 * Câu hỏi AI vừa sinh từ tài liệu => server tự dò đoạn khớp nhất theo từ khóa.
 * Trang lấy từ đoạn văn bản thật, KHÔNG lấy số trang do AI đưa ra.
 */
async function matchQuestionSources(fileId, questions) {
  const chunks = await documentChunks(fileId);
  const result = [];
  for (const question of questions) {
    const best = RetrievalModel.bestChunk(questionSearchText(question), chunks, QUESTION_SOURCE_MIN_SCORE);
    if (!best) {
      result.push({ ...question, sourceChunkIndex: null, source: null });
      continue;
    }
    const { chunkIndex, pageNumber, content } = best.chunk;
    result.push({ ...question, sourceChunkIndex: chunkIndex, source: { chunkIndex, page: pageNumber, excerpt: content.slice(0, EXCERPT_LENGTH) } });
  }
  return result;
}

/** Cột nguồn lưu vào câu hỏi từ một đoạn tài liệu (null => câu không có nguồn). */
function sourceColumns(chunk) {
  return {
    sourceChunkIndex: chunk ? chunk.chunkIndex : null,
    sourcePage: chunk ? chunk.pageNumber : null,
    sourceExcerpt: chunk ? chunk.content.slice(0, EXCERPT_LENGTH) : null,
  };
}

/**
 * Trước khi lưu: server tự xác minh nguồn theo NỘI DUNG CUỐI CÙNG của câu hỏi, không tin nguồn client gửi lên.
 *  - Câu đã có (có id) và không đổi nội dung câu hỏi/đáp án đúng => giữ nguồn đang lưu.
 *  - Câu mới hoặc đã sửa nội dung => dò lại đoạn khớp nhất; không đủ căn cứ => XÓA nguồn (không giữ nguồn cũ dẫn sai).
 * Trang + đoạn trích chép từ database vào câu hỏi. Không có tài liệu nguồn => không có nguồn.
 * existingById: câu hỏi đang lưu của bộ (khi sửa bộ).
 */
async function withVerifiedSources(fileId, questions, existingById = new Map()) {
  let chunks = null; // chỉ đọc các đoạn tài liệu khi thật sự cần dò lại
  const result = [];
  for (const question of questions) {
    const { sourcePage, sourceExcerpt, ...fields } = question;
    const old = question.id ? existingById.get(question.id) : null;
    if (old && questionSearchText(old) === questionSearchText(question)) {
      result.push({ ...fields, sourceChunkIndex: old.sourceChunkIndex, sourcePage: old.sourcePage, sourceExcerpt: old.sourceExcerpt });
      continue;
    }
    if (!fileId) {
      result.push({ ...fields, ...sourceColumns(null) });
      continue;
    }
    if (!chunks) chunks = await documentChunks(fileId);
    const best = RetrievalModel.bestChunk(questionSearchText(question), chunks, QUESTION_SOURCE_MIN_SCORE);
    result.push({ ...fields, ...sourceColumns(best?.chunk) });
  }
  return result;
}

async function readableSourceFile(userId, fileId) {
  if (!fileId) return null;
  try {
    return await DriveModel.readableFile(userId, fileId);
  } catch {
    return null; // tài liệu đã xóa hoặc người làm bài (bộ được chia sẻ) không có quyền xem
  }
}

/**
 * Đoạn tài liệu để đối chiếu khi trả lời SAI, kèm mức độ chính xác trung thực:
 *  - 'question': đoạn đã dò khớp với chính câu hỏi này;
 *  - 'topic'   : câu chưa có nguồn riêng, chỉ là đoạn nhắc tới chủ đề của câu;
 *  - 'none'    : không có đoạn nào để đối chiếu (kèm lý do).
 * topicCache: tránh tìm lại cùng một chủ đề nhiều lần trong một bài.
 */
async function wrongAnswerSource(file, question, topicCache) {
  if (!file) return { level: 'none', note: 'Không có tài liệu nguồn để đối chiếu cho câu này.' };
  const base = { fileId: file.id, fileName: file.originalName };
  if (question.sourceChunkIndex !== null && question.sourceChunkIndex !== undefined) {
    return { ...base, level: 'question', chunkIndex: question.sourceChunkIndex, page: question.sourcePage, excerpt: question.sourceExcerpt, note: 'Đoạn tài liệu khớp với câu hỏi này (dò theo từ khóa khi tạo câu hỏi).' };
  }
  if (question.topic) {
    if (!topicCache.has(question.topic)) topicCache.set(question.topic, (await StudyModel.findTopicPassages(file.id, question.topic))[0] || null);
    const passage = topicCache.get(question.topic);
    if (passage) {
      return { ...base, level: 'topic', chunkIndex: passage.chunkIndex, page: passage.page, excerpt: passage.excerpt, note: `Câu này chưa có đoạn nguồn riêng – đây chỉ là đoạn nhắc tới chủ đề "${question.topic}".` };
    }
  }
  return { ...base, level: 'none', note: 'Không tìm thấy đoạn tài liệu liên quan tới câu này.' };
}

/** Bỏ các cột nguồn khỏi câu hỏi trả về (chỉ hiện qua wrongAnswerSource khi người xem đọc được tài liệu). */
function withoutSourceColumns(question) {
  const { sourceChunkIndex, sourcePage, sourceExcerpt, ...rest } = question;
  return rest;
}

async function createSet(userId, { questions = [], sourceFileId, subjectId, ...data }) {
  await checkSubject(userId, subjectId);
  if (sourceFileId) await DriveModel.readableFile(userId, sourceFileId);
  assertQuestions(questions);
  const storedQuestions = await withVerifiedSources(sourceFileId, questions);
  const s = await prisma.quizSet.create({
    data: {
      ...data,
      userId,
      subjectId: subjectId ?? null,
      sourceFileId: sourceFileId ?? null,
      questions: { create: storedQuestions.map((q, i) => ({ ...q, orderIndex: i })) },
    },
  });
  await ActivityModel.log(userId, 'quiz.create', `Tạo bộ câu hỏi "${s.title}" (${questions.length} câu)`, { entityType: 'QUIZ_SET', entityId: s.id });
  return getSet(userId, s.id);
}

async function updateSet(userId, id, { questions, subjectId, ...data }) {
  const set = await ownSet(userId, id);
  if (subjectId !== undefined) {
    await checkSubject(userId, subjectId);
    data.subjectId = subjectId;
  }
  let storedQuestions = null;
  if (questions) {
    assertQuestions(questions);
    const existing = await prisma.question.findMany({ where: { quizSetId: id } });
    storedQuestions = await withVerifiedSources(set.sourceFileId, questions, new Map(existing.map((q) => [q.id, q])));
  }
  await prisma.$transaction(async (tx) => {
    await tx.quizSet.update({ where: { id }, data });
    if (storedQuestions) await syncQuestions(tx, id, storedQuestions);
  });
  return getSet(userId, id);
}

async function deleteSet(userId, id) {
  const s = await ownSet(userId, id);
  await prisma.quizSet.update({ where: { id }, data: { deletedAt: new Date() } });
  await ActivityModel.log(userId, 'quiz.delete', `Xóa bộ câu hỏi "${s.title}"`, { entityType: 'QUIZ_SET', entityId: id });
}

// ------------------------------------------------------------------ Sinh câu hỏi bằng AI (xem trước, chưa lưu)
/** Nội dung nguồn để AI soạn câu hỏi: tài liệu UniDrive, ghi chú hoặc đoạn văn người dùng dán vào. */
async function loadGenerateSource(userId, { fileId, noteId, text, chapter }) {
  if (fileId) {
    const file = await DriveModel.readableFile(userId, fileId);
    const label = `Tài liệu "${file.originalName}"`;
    if (chapter) {
      // Có chương/chủ đề => chỉ lấy các đoạn liên quan thay vì toàn bộ tài liệu
      const { chunks } = await RetrievalModel.retrieve(userId, chapter, { fileIds: [fileId], limit: 12 });
      const source = chunks.map((chunk) => chunk.content).join('\n\n');
      if (source) return { label, source };
    }
    const fileText = await DriveModel.fileText(userId, fileId, { maxChars: config.ai.maxInputChars });
    if (fileText.status !== 'READY') throw badRequest('Tài liệu chưa xử lý xong hoặc không có nội dung văn bản');
    return { label, source: fileText.text };
  }
  if (noteId) {
    const note = await NoteModel.readableNote(userId, noteId);
    return { label: `Ghi chú "${note.title}"`, source: note.contentText };
  }
  return { label: 'Nội dung', source: text || '' };
}

// Ước lượng token đầu ra cho MỘT câu (tiếng Việt tốn nhiều token; câu nhiều đáp án + giải thích là dài nhất)
const QUESTION_TOKENS = { SINGLE: 230, MULTIPLE: 280, TRUE_FALSE: 140, SHORT: 170 };
// Phần dư mỗi lần gọi: khung JSON + phần "suy nghĩ" ngắn của model (cũng tính vào giới hạn token đầu ra)
const RESPONSE_RESERVE_TOKENS = 400;
// Số lần gọi thêm ngoài kế hoạch (chia nhỏ lô bị cắt / bù câu bị loại) và trần tuyệt đối cho một lần bấm "Sinh câu hỏi"
const EXTRA_GENERATE_CALLS = 3;
const MAX_GENERATE_CALLS = 12;
// Gửi kèm tối đa bấy nhiêu câu đã có (mỗi câu cắt ngắn) để AI không hỏi lặp ở lô sau
const AVOID_LIMIT = 40;
const AVOID_CHARS = 140;

/** Số câu tối đa cho một lần gọi AI để vừa giới hạn AI_MAX_OUTPUT_TOKENS (tính theo dạng câu tốn token nhất). */
function questionsPerCall(types) {
  const perQuestion = Math.max(...types.map((type) => QUESTION_TOKENS[type] || QUESTION_TOKENS.MULTIPLE));
  return Math.max(1, Math.floor((config.ai.maxOutputTokens - RESPONSE_RESERVE_TOKENS) / perQuestion));
}

/** Khóa so trùng: chữ thường, bỏ dấu câu và khoảng trắng thừa. */
function questionKey(question) {
  return question.content.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** Nội dung ngắn của các câu đã có – gửi cho AI ở lô sau để tránh lặp. */
function avoidList(questions) {
  return questions.slice(-AVOID_LIMIT).map((q) => q.content.replace(/\s+/g, ' ').slice(0, AVOID_CHARS));
}

// Lý do thiếu câu khi đã có một phần kết quả (không dùng nguyên thông báo lỗi vì chúng nói "chưa có gì được tạo")
const SHORTFALL_REASONS = {
  AI_MAX_TOKENS: 'phần còn lại bị cắt vì AI dùng hết giới hạn token, kể cả sau khi đã chia nhỏ',
  AI_BAD_JSON: 'một lần gọi AI sau trả dữ liệu sai định dạng',
  AI_DAILY_LIMIT: 'bạn đã dùng hết lượt AI hôm nay',
  AI_OVERLOADED: 'AI đang quá tải ở lần gọi sau',
  AI_PROVIDER_RATE_LIMIT: 'dịch vụ AI đang giới hạn tần suất',
  AI_TIMEOUT: 'AI phản hồi quá lâu ở lần gọi sau',
};

function generateNote({ count, total, stopError, stalled, calls }) {
  const parts = [];
  if (total < count) {
    let reason;
    if (stopError) reason = SHORTFALL_REASONS[stopError.code] || `lần gọi AI sau gặp lỗi (${stopError.code || 'AI_ERROR'})`;
    else if (stalled) reason = 'AI không tạo thêm được câu hợp lệ, không trùng lặp từ nội dung này (nội dung hoặc chủ đề có thể quá hẹp)';
    else reason = `đã đạt giới hạn ${calls} lần gọi AI cho một lần sinh`;
    parts.push(`Chỉ nhận được ${total}/${count} câu hợp lệ: ${reason}.`);
  }
  if (calls > 1) parts.push(`Đã dùng ${calls} lượt AI.`);
  parts.push('Hãy xem lại, chỉnh sửa rồi bấm Lưu. Câu hỏi chưa được lưu.');
  return parts.join(' ');
}

/**
 * Sinh câu hỏi (xem trước, CHƯA lưu). Nguồn được tải một lần; nhiều câu => server chia thành các lô
 * vừa giới hạn token đầu ra, mỗi lô một lần gọi AI (một lượt AI). Lô bị cắt vì hết token => chia đôi và gọi lại
 * (trong giới hạn số lần gọi). Lỗi khác (JSON hỏng, quá tải sau khi đã thử lại, hết hạn mức...) => dừng ngay,
 * giữ các câu hợp lệ đã nhận; chưa nhận được câu nào thì báo đúng lỗi đó.
 */
async function generate(userId, { fileId, noteId, text, count, types, difficulty, chapter }) {
  AiModel.ensureConfigured();
  const { label, source } = await loadGenerateSource(userId, { fileId, noteId, text, chapter });
  if (source.trim().length < 50) throw badRequest('Nội dung quá ngắn để tạo câu hỏi');
  const messages = [{ role: 'user', content: `${label}:\n\n${source}` }];

  // Chia đều: 15 câu, tối đa 5 câu/lần => 3 lô × 5 câu
  let batchSize = Math.ceil(count / Math.ceil(count / questionsPerCall(types)));
  const maxCalls = Math.min(Math.ceil(count / batchSize) + EXTRA_GENERATE_CALLS, MAX_GENERATE_CALLS);

  const questions = [];
  const seen = new Set();
  let received = 0;
  let calls = 0;
  let stopError = null;
  let stalled = false;
  while (questions.length < count && calls < maxCalls) {
    const size = Math.min(batchSize, count - questions.length);
    calls += 1;
    let data;
    try {
      ({ data } = await AiModel.completeJson(userId, 'quiz.generate', {
        system: aiPrompts.quizPrompt({ count: size, types, difficulty, chapter, avoid: avoidList(questions) }),
        messages,
        maxTokens: config.ai.maxOutputTokens,
      }));
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      stopError = err;
      // Bị cắt vì hết token => lô sau nhỏ bằng một nửa; lô 1 câu vẫn bị cắt => không chia được nữa, dừng
      if (err.code === 'AI_MAX_TOKENS' && size > 1) {
        batchSize = Math.ceil(size / 2);
        continue;
      }
      break;
    }
    stopError = null;

    // Không tin dữ liệu AI: làm sạch từng câu, bỏ câu sai định dạng, sai loại đã chọn hoặc trùng câu đã có
    const raw = Array.isArray(data?.questions) ? data.questions : [];
    received += raw.length;
    let added = 0;
    for (const item of raw) {
      if (questions.length >= count) break;
      const question = sanitizeGenerated(item);
      if (!question || !types.includes(question.type)) continue;
      const key = questionKey(question);
      if (seen.has(key)) continue;
      seen.add(key);
      questions.push(question);
      added += 1;
    }
    // Lô không thêm được câu mới nào => gọi tiếp cũng khó khá hơn, dừng để không tốn lượt AI
    if (!added) {
      stalled = true;
      break;
    }
  }
  if (!questions.length && stopError) throw stopError;

  // Sinh từ tài liệu => dò nguồn cho từng câu (người dùng xem trước nguồn trước khi lưu)
  const preview = fileId ? await matchQuestionSources(fileId, questions) : questions;
  return {
    questions: preview,
    requested: count,
    received,
    discarded: received - questions.length,
    note: generateNote({ count, total: questions.length, stopError, stalled, calls }),
  };
}

// ------------------------------------------------------------------ Làm bài
async function startAttempt(userId, setId, { mode, count, shuffle: doShuffle = true, timeLimitMin, topic, difficulty }) {
  // Người khác làm được bộ câu hỏi đang chia sẻ công khai; câu hỏi gửi về luôn qua publicQuestion (không kèm đáp án)
  await playableSet(userId, setId);
  const where = { quizSetId: setId };
  if (topic) where.topic = topic;
  if (difficulty) where.difficulty = difficulty;

  let questions = await prisma.question.findMany({ where, orderBy: [{ orderIndex: 'asc' }, { id: 'asc' }] });
  if (!questions.length) throw badRequest('Bộ câu hỏi chưa có câu nào phù hợp');
  if (doShuffle || mode === 'QUICK') questions = shuffle(questions);
  questions = questions.slice(0, questionLimit(mode, count, questions.length));
  const attempt = await prisma.quizAttempt.create({
    data: {
      userId,
      quizSetId: setId,
      mode,
      questionIds: questions.map((q) => q.id),
      totalCount: questions.length,
      timeLimitSec: mode === 'MOCK' && timeLimitMin ? timeLimitMin * 60 : null,
    },
  });
  return { attempt, questions: questions.map(publicQuestion) };
}

/** Số câu của bài làm: QUICK mặc định 10 câu; chế độ khác lấy hết nếu không chọn số câu. */
function questionLimit(mode, count, available) {
  if (mode === 'QUICK') return Math.min(count || 10, available);
  if (count) return Math.min(count, available);
  return available;
}

async function ownAttempt(userId, id) {
  const a = await prisma.quizAttempt.findFirst({ where: { id, userId }, include: { quizSet: { select: { id: true, title: true, userId: true, sourceFileId: true } } } });
  if (!a) throw notFound('Không tìm thấy bài làm');
  return a;
}

/**
 * Bài làm trả cho frontend: thêm canManage (người làm có phải chủ bộ câu hỏi) và sharedPostId
 * (bài UniShare để quay lại khi làm bộ câu hỏi của người khác). Không trả id chủ sở hữu.
 */
async function attemptView(userId, a) {
  // sourceFileId chỉ dùng nội bộ (dò đoạn đối chiếu), không trả cho người làm bộ được chia sẻ
  const { userId: ownerId, sourceFileId, ...quizSet } = a.quizSet;
  const canManage = ownerId === userId;
  let sharedPostId = null;
  if (!canManage) {
    const post = await prisma.post.findFirst({
      where: { quizSetId: a.quizSetId, type: 'QUIZ', status: 'PUBLISHED', deletedAt: null },
      select: { id: true },
      orderBy: { createdAt: 'desc' },
    });
    sharedPostId = post?.id ?? null;
  }
  return { ...a, quizSet, canManage, sharedPostId };
}

function deadlinePassed(a) {
  return a.timeLimitSec && Date.now() > a.startedAt.getTime() + (a.timeLimitSec + 30) * 1000; // 30s dung sai mạng
}

/** Câu hỏi của bài làm theo đúng thứ tự lúc bắt đầu (bỏ qua câu đã bị xóa khỏi bộ). */
async function attemptQuestions(a) {
  const rows = await prisma.question.findMany({ where: { id: { in: a.questionIds } } });
  const byId = new Map(rows.map((q) => [q.id, q]));
  const ordered = [];
  for (const questionId of a.questionIds) {
    const question = byId.get(questionId);
    if (question) ordered.push(question);
  }
  return ordered;
}

/**
 * Câu hỏi của bài CHƯA nộp: không kèm đáp án.
 * Riêng chế độ Luyện tập, câu đã trả lời được xem đáp án và giải thích ngay.
 */
function inProgressQuestion(a, question, answer) {
  const base = { ...publicQuestion(question), yourAnswer: answer?.answer ?? null };
  if (a.mode !== 'PRACTICE' || !answer) return base;
  return { ...base, locked: true, isCorrect: answer.isCorrect, correctAnswer: question.correctAnswer, explanation: question.explanation };
}

/** Số giây còn lại của bài có giới hạn thời gian (null nếu không giới hạn). */
function remainingSeconds(a) {
  if (!a.timeLimitSec) return null;
  const endsAt = a.startedAt.getTime() + a.timeLimitSec * 1000;
  return Math.max(0, Math.round((endsAt - Date.now()) / 1000));
}

async function getAttempt(userId, id) {
  const a = await ownAttempt(userId, id);
  const ordered = await attemptQuestions(a);
  const answers = await prisma.quizAnswer.findMany({ where: { attemptId: id } });
  const answerByQuestion = new Map(answers.map((answer) => [answer.questionId, answer]));
  const attempt = await attemptView(userId, a);

  if (a.status === 'SUBMITTED') {
    // Đã nộp => được xem đáp án và giải thích; câu SAI kèm đoạn tài liệu để đối chiếu (nếu đọc được tài liệu)
    const file = await readableSourceFile(userId, a.quizSet.sourceFileId);
    const topicCache = new Map();
    const review = [];
    for (const question of ordered) {
      const answer = answerByQuestion.get(question.id);
      const correct = answer?.isCorrect ?? false;
      const source = correct ? null : await wrongAnswerSource(file, question, topicCache);
      review.push({ ...withoutSourceColumns(question), yourAnswer: answer?.answer ?? null, isCorrect: correct, source });
    }
    return { attempt, review };
  }

  const questions = [];
  for (const question of ordered) {
    questions.push(inProgressQuestion(a, question, answerByQuestion.get(question.id)));
  }
  return { attempt, questions, remainingSec: remainingSeconds(a) };
}

/** Practice mode: trả lời từng câu, nhận phản hồi ngay cho CHÍNH câu đó. */
async function answerPractice(userId, id, { questionId, answer }) {
  const a = await ownAttempt(userId, id);
  if (a.status !== 'IN_PROGRESS') throw badRequest('Bài làm đã kết thúc');
  if (a.mode !== 'PRACTICE') throw badRequest('Chỉ chế độ Luyện tập mới chấm từng câu');
  if (!a.questionIds.includes(questionId)) throw badRequest('Câu hỏi không thuộc bài làm');
  const existing = await prisma.quizAnswer.findUnique({ where: { attemptId_questionId: { attemptId: id, questionId } } });
  if (existing) throw badRequest('Câu này đã được trả lời');
  const q = await prisma.question.findUnique({ where: { id: questionId } });
  const correct = isCorrect(q, answer);
  await prisma.quizAnswer.create({ data: { attemptId: id, questionId, answer, isCorrect: correct } });
  let source = null;
  if (!correct) source = await wrongAnswerSource(await readableSourceFile(userId, a.quizSet.sourceFileId), q, new Map());
  return { questionId, isCorrect: correct, correctAnswer: q.correctAnswer, explanation: q.explanation, source };
}

/** Lưu tạm câu trả lời (Quick/Mock) – không chấm, không trả đáp án. */
async function saveAnswers(userId, id, answers) {
  const a = await ownAttempt(userId, id);
  if (a.status !== 'IN_PROGRESS') throw badRequest('Bài làm đã kết thúc');
  if (a.mode === 'PRACTICE') throw badRequest('Chế độ Luyện tập trả lời từng câu');
  // Chỉ lưu câu thuộc bài làm này (bỏ qua id câu hỏi lạ)
  const valid = answers.filter((item) => a.questionIds.includes(item.questionId));
  const upserts = [];
  for (const item of valid) {
    upserts.push(
      prisma.quizAnswer.upsert({
        where: { attemptId_questionId: { attemptId: id, questionId: item.questionId } },
        create: { attemptId: id, questionId: item.questionId, answer: item.answer ?? undefined },
        update: { answer: item.answer ?? undefined, answeredAt: new Date() },
      })
    );
  }
  await prisma.$transaction(upserts);
  return { saved: valid.length };
}

async function submit(userId, id, answers = []) {
  const a = await ownAttempt(userId, id);
  if (a.status === 'SUBMITTED') return getAttempt(userId, id);
  // Bài thi quá giờ: không nhận câu trả lời gửi kèm lúc nộp, chỉ chấm những gì đã lưu trước đó
  if (a.mode !== 'PRACTICE' && answers.length && !deadlinePassed(a)) await saveAnswers(userId, id, answers);
  const qs = await prisma.question.findMany({ where: { id: { in: a.questionIds } } });
  const saved = await prisma.quizAnswer.findMany({ where: { attemptId: id } });
  const ansMap = new Map(saved.map((x) => [x.questionId, x]));
  let correctCount = 0;
  const updates = [];
  for (const q of qs) {
    const ans = ansMap.get(q.id);
    const ok = ans ? isCorrect(q, ans.answer) : false;
    if (ok) correctCount++;
    if (ans) updates.push(prisma.quizAnswer.update({ where: { id: ans.id }, data: { isCorrect: ok } }));
    else updates.push(prisma.quizAnswer.create({ data: { attemptId: id, questionId: q.id, isCorrect: false } }));
  }
  const score = a.totalCount ? Math.round((correctCount / a.totalCount) * 100) / 10 : 0; // thang 10
  // Lưu kết quả từng câu và trạng thái "đã nộp" cùng lúc (hoặc tất cả, hoặc không gì cả)
  updates.push(prisma.quizAttempt.update({ where: { id }, data: { status: 'SUBMITTED', submittedAt: new Date(), correctCount, score } }));
  await prisma.$transaction(updates);
  await ActivityModel.log(userId, 'quiz.submit', `Hoàn thành "${a.quizSet.title}": ${correctCount}/${a.totalCount} câu đúng (${score}/10)`, {
    entityType: 'QUIZ_SET',
    entityId: a.quizSetId,
  });
  return getAttempt(userId, id);
}

async function history(userId, { setId }) {
  const where = { userId };
  if (setId) where.quizSetId = setId;
  return prisma.quizAttempt.findMany({
    where,
    include: { quizSet: { select: { id: true, title: true } } },
    orderBy: { startedAt: 'desc' },
    take: 100,
  });
}

/** Thống kê kết quả + chủ đề còn yếu (tỉ lệ đúng < 60%, cần ≥ 3 lượt trả lời). */
/**
 * Gom câu trả lời theo một tiêu chí (chủ đề, độ khó, loại câu) và tính % đúng.
 * Kết quả sắp xếp từ nhóm làm kém nhất. Câu không có giá trị tiêu chí (vd. chưa gắn chủ đề) bị bỏ qua.
 */
function accuracyBy(answers, getKey) {
  const groups = new Map();
  for (const answer of answers) {
    const key = getKey(answer);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, { key, total: 0, correct: 0 });
    const group = groups.get(key);
    group.total++;
    if (answer.isCorrect) group.correct++;
  }

  const result = [];
  for (const group of groups.values()) {
    result.push({ ...group, accuracy: Math.round((group.correct / group.total) * 100) });
  }
  return result.sort((x, y) => x.accuracy - y.accuracy);
}

/** Điểm trung bình (1 chữ số thập phân) và điểm cao nhất; null nếu chưa nộp bài nào. */
function scoreSummary(attempts) {
  if (!attempts.length) return { averageScore: null, bestScore: null };
  let sum = 0;
  let best = 0;
  for (const attempt of attempts) {
    const score = attempt.score || 0;
    sum += score;
    if (score > best) best = score;
  }
  return { averageScore: Math.round((sum / attempts.length) * 10) / 10, bestScore: best };
}

async function stats(userId, { setId }) {
  const attemptFilter = { userId, status: 'SUBMITTED' };
  if (setId) attemptFilter.quizSetId = setId;

  const answers = await prisma.quizAnswer.findMany({
    where: { attempt: attemptFilter },
    select: { isCorrect: true, question: { select: { topic: true, difficulty: true, type: true, quizSet: { select: { id: true, title: true } } } } },
    take: 20000,
  });
  const attempts = await prisma.quizAttempt.findMany({
    where: attemptFilter,
    select: { score: true, submittedAt: true, mode: true, quizSet: { select: { title: true } } },
    orderBy: { submittedAt: 'asc' },
    take: 200,
  });

  const byTopic = accuracyBy(answers, (answer) => answer.question.topic || null);
  const { averageScore, bestScore } = scoreSummary(attempts);
  // 20 lượt gần nhất để vẽ biểu đồ xu hướng
  const trend = [];
  for (const attempt of attempts.slice(-20)) {
    trend.push({ score: attempt.score, date: attempt.submittedAt, title: attempt.quizSet.title, mode: attempt.mode });
  }

  return {
    totalAttempts: attempts.length,
    averageScore,
    bestScore,
    trend,
    byTopic,
    byDifficulty: accuracyBy(answers, (answer) => answer.question.difficulty),
    byType: accuracyBy(answers, (answer) => answer.question.type),
    // Chủ đề yếu: đủ 3 lượt trả lời và đúng dưới 60%
    weakTopics: byTopic.filter((topic) => topic.total >= 3 && topic.accuracy < 60),
  };
}

// ------------------------------------------------------------------ Flashcards
async function flashcards(userId, setId) {
  await ownSet(userId, setId);
  const qs = await prisma.question.findMany({ where: { quizSetId: setId }, orderBy: [{ orderIndex: 'asc' }, { id: 'asc' }] });
  return qs.map((q) => ({ id: q.id, front: q.content, type: q.type, options: q.options, topic: q.topic }));
}

async function revealCard(userId, setId, questionId) {
  await ownSet(userId, setId);
  const q = await prisma.question.findFirst({ where: { id: questionId, quizSetId: setId } });
  if (!q) throw notFound('Không tìm thấy thẻ');
  return { id: q.id, back: cardBack(q), explanation: q.explanation };
}

/** Mặt sau của thẻ: nội dung đáp án đúng, viết theo từng loại câu hỏi. */
function cardBack(q) {
  if (q.type === 'SINGLE') {
    const option = q.options?.find((o) => o.id === q.correctAnswer);
    return option?.text ?? q.correctAnswer;
  }
  if (q.type === 'MULTIPLE') {
    const texts = [];
    for (const option of q.options || []) {
      if (q.correctAnswer.includes(option.id)) texts.push(option.text);
    }
    return texts.join('; ');
  }
  if (q.type === 'TRUE_FALSE') return q.correctAnswer ? 'Đúng' : 'Sai';
  return (q.correctAnswer || []).join(' / '); // câu điền: các đáp án chấp nhận được
}

export const QuizModel = {
  listSets,
  getSet,
  sharedSummary,
  createSet,
  updateSet,
  deleteSet,
  generate,
  startAttempt,
  getAttempt,
  answerPractice,
  saveAnswers,
  submit,
  history,
  stats,
  flashcards,
  revealCard,
};
