/**
 * Ôn tập: nối kết quả UniQuiz với UniTask và lịch học.
 *   chủ đề yếu (từ kết quả quiz) → đề xuất ôn → tạo task ôn (có thể xếp giờ) → làm quiz lại → đo tiến bộ
 * Tầng Model: đọc/ghi MySQL và quy tắc nghiệp vụ, KHÔNG chứa req, res. KHÔNG dùng AI.
 */
import prisma from '../config/database.js';
import config from '../config/index.js';
import { ActivityModel } from './activityModel.js';
import { RetrievalModel } from './retrievalModel.js';
import { FreeTimeModel } from './freeTimeModel.js';
import { STUDY_RULES, topicKey, summarize, isWeak, topicVerdict, groupByTopic, compareResults } from '../utils/studyStats.js';
import { badRequest, notFound } from '../utils/errors.js';
import { addDays, toVnParts } from '../utils/freeTime.js';

const MAX_SESSION_MINUTES = 4 * 60;
const ONE_DAY = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------- Đọc dữ liệu

/** Mọi lượt trả lời đã nộp của người dùng, MỚI NHẤT trước (bộ câu hỏi đã xóa thì bỏ qua). */
async function loadAnswerRows(userId, setId) {
  const quizSetFilter = { deletedAt: null };
  if (setId) quizSetFilter.id = setId;

  const answers = await prisma.quizAnswer.findMany({
    where: { attempt: { userId, status: 'SUBMITTED', quizSet: quizSetFilter } },
    select: {
      isCorrect: true,
      attemptId: true,
      questionId: true,
      question: { select: { topic: true, content: true } },
      attempt: { select: { quizSetId: true, submittedAt: true } },
    },
    orderBy: [{ attempt: { submittedAt: 'desc' } }, { id: 'desc' }],
    take: 20000,
  });
  return answers.map((answer) => ({
    quizSetId: answer.attempt.quizSetId,
    topic: answer.question.topic,
    isCorrect: Boolean(answer.isCorrect),
    attemptId: answer.attemptId,
    questionId: answer.questionId,
    submittedAt: answer.attempt.submittedAt,
    questionContent: answer.question.content.slice(0, 200),
  }));
}

/** Các bộ câu hỏi (chưa xóa) của người dùng kèm môn học, tài liệu nguồn và số câu chưa gắn chủ đề. */
async function loadSets(userId, setId) {
  const where = { userId, deletedAt: null };
  if (setId) where.id = setId;

  const sets = await prisma.quizSet.findMany({
    where,
    select: {
      id: true,
      title: true,
      subject: { select: { id: true, name: true, color: true, deletedAt: true } },
      sourceFile: { select: { id: true, originalName: true, deletedAt: true, document: { select: { status: true } } } },
      questions: { select: { topic: true } },
    },
  });
  const sourceFileIds = [];
  for (const set of sets) {
    if (set.sourceFile) sourceFileIds.push(set.sourceFile.id);
  }
  const readable = await readableFileIds(userId, sourceFileIds);

  const setById = new Map();
  for (const set of sets) setById.set(set.id, summarizeSet(set, readable));
  return setById;
}

/** Thông tin gọn của một bộ câu hỏi dùng cho trang ôn tập. */
function summarizeSet(set, readableFileIdSet) {
  let subject = null;
  if (set.subject && !set.subject.deletedAt) {
    subject = { id: set.subject.id, name: set.subject.name, color: set.subject.color };
  }

  // Chỉ hiện tài liệu nguồn khi người dùng còn quyền đọc
  let sourceFile = null;
  if (set.sourceFile && readableFileIdSet.has(set.sourceFile.id)) {
    sourceFile = {
      id: set.sourceFile.id,
      originalName: set.sourceFile.originalName,
      ready: set.sourceFile.document?.status === 'READY',
    };
  }

  let untaggedQuestions = 0;
  for (const question of set.questions) {
    if (!topicKey(question.topic)) untaggedQuestions++;
  }

  return { id: set.id, title: set.title, subject, sourceFile, questionCount: set.questions.length, untaggedQuestions };
}

/** Tài liệu người dùng được đọc: của mình hoặc được chia sẻ trong nhóm mình tham gia (giống UniDrive). */
async function readableFileIds(userId, fileIds) {
  if (!fileIds.length) return new Set();
  const files = await prisma.driveFile.findMany({
    where: {
      id: { in: fileIds },
      deletedAt: null,
      OR: [{ userId }, { groupResources: { some: { group: { deletedAt: null, members: { some: { userId } } } } } }],
    },
    select: { id: true },
  });
  return new Set(files.map((file) => file.id));
}

/** Task ôn còn mở của người dùng: Map "quizSetId:khóa chủ đề" → task */
async function loadOpenReviewTasks(userId, setIds, db = prisma) {
  if (!setIds.length) return new Map();
  const tasks = await db.task.findMany({
    where: { userId, groupId: null, deletedAt: null, status: { not: 'DONE' }, quizSetId: { in: setIds } },
    select: { id: true, title: true, status: true, startAt: true, dueAt: true, quizSetId: true, reviewTopic: true },
    orderBy: { createdAt: 'asc' },
  });
  const byKey = new Map();
  for (const task of tasks) {
    const key = `${task.quizSetId}:${topicKey(task.reviewTopic)}`;
    if (!byKey.has(key)) byKey.set(key, task);
  }
  return byKey;
}

/**
 * Đoạn tài liệu nguồn nhắc tới chủ đề (tìm theo từ khóa, KHÔNG gọi AI) để biết nên đọc lại trang nào.
 * @returns {Promise<Array<{ page: number|null, chunkIndex: number, excerpt: string }>>}
 */
async function findTopicPassages(fileId, topic) {
  const words = searchWords(topic);
  if (!words.length) return [];

  // Bước 1: lọc thô trong MySQL – đoạn chứa ít nhất một từ của chủ đề
  const wordConditions = [];
  for (const word of words) wordConditions.push({ content: { contains: word } });
  const chunks = await prisma.documentChunk.findMany({
    where: { document: { fileId, status: 'READY' }, OR: wordConditions },
    select: { content: true, pageNumber: true, chunkIndex: true },
    take: 200,
  });

  // Bước 2: chấm điểm từ khóa, giữ 2 đoạn khớp nhất
  const queryTerms = RetrievalModel.queryWords(topic);
  const scored = [];
  for (const chunk of chunks) {
    const score = RetrievalModel.keywordScore(queryTerms, chunk.content);
    if (score > 0) scored.push({ chunk, score });
  }
  scored.sort((a, b) => b.score - a.score);

  const passages = [];
  for (const item of scored.slice(0, 2)) {
    const excerpt = item.chunk.content.replace(/\s+/g, ' ').slice(0, 180);
    passages.push({ page: item.chunk.pageNumber, chunkIndex: item.chunk.chunkIndex, excerpt });
  }
  return passages;
}

/** Tối đa 5 từ khác nhau (dài hơn 2 ký tự) của chủ đề để tìm trong tài liệu. */
function searchWords(topic) {
  const words = [];
  for (const word of topic.split(/\s+/)) {
    if (word.length <= 2 || words.includes(word)) continue;
    words.push(word);
    if (words.length === 5) break;
  }
  return words;
}

// ---------------------------------------------------------------- Đề xuất ôn tập (A)

/** Chữ hiển thị của link Markdown không được chứa [ ] (sẽ làm vỡ cú pháp link) */
const linkText = (text) => String(text).replace(/[[\]]/g, ' ');

/** Link Markdown "Luyện tập lại" chủ đề. encodeURIComponent chừa lại ( ) nên tự mã hóa – dấu ")" sẽ cắt ngang link. */
function practiceLink(setId, topic) {
  const encoded = encodeURIComponent(topic).replace(/[()]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `[Luyện tập "${linkText(topic)}"](/quiz/${setId}?practice=${encoded})`;
}

/** Mô tả mặc định của task ôn (Markdown) – người dùng sửa được trước khi lưu. */
function buildDescription(suggestion) {
  const { topic, quizSet, sourceFile, recent, attempts, wrongQuestions, passages } = suggestion;
  const lines = [
    `Ôn lại chủ đề **${topic}** (bộ câu hỏi "${quizSet.title}").`,
    '',
    `- Kết quả gần đây: ${recent.correct}/${recent.total} câu đúng (${recent.accuracy}%) qua ${attempts} lượt làm bài.`,
  ];
  if (sourceFile) {
    let line = `- Tài liệu nguồn: [${linkText(sourceFile.originalName)}](/drive?file=${sourceFile.id})`;
    const pages = passages.map((passage) => passage.page).filter(Boolean);
    if (pages.length) line += ` – xem lại trang ${pages.join(', ')}`;
    lines.push(line);
  }
  if (wrongQuestions.length) {
    lines.push('- Câu làm sai gần đây:');
    for (const question of wrongQuestions) lines.push(`  - ${question}`);
  }
  lines.push('', `Ôn xong, làm lại quiz chủ đề này: ${practiceLink(quizSet.id, topic)}`);
  return lines.join('\n').slice(0, 10000);
}

/**
 * Chủ đề nên ôn, tính từ kết quả quiz THẬT của người dùng.
 * @param {{ setId?: number }} filter  chỉ xét một bộ câu hỏi
 */
async function getReviewSuggestions(userId, { setId } = {}) {
  const [sets, rows] = await Promise.all([loadSets(userId, setId), loadAnswerRows(userId, setId)]);
  if (setId && !sets.has(setId)) throw notFound('Không tìm thấy bộ câu hỏi');

  const { groups, untaggedBySet } = groupByTopic(rows);
  const openTasks = await loadOpenReviewTasks(userId, [...sets.keys()]);

  const suggestions = [];
  const notEnoughData = [];
  for (const group of groups) {
    const quizSet = sets.get(group.quizSetId);
    if (!quizSet) continue;

    // Quá ít lượt trả lời => chưa đủ cơ sở kết luận chủ đề này yếu (ngưỡng theo số câu: topicVerdict)
    if (topicVerdict(group.recent) === 'TOO_FEW') {
      notEnoughData.push({
        quizSet: { id: quizSet.id, title: quizSet.title },
        topic: group.topic,
        answers: group.recent.total,
        needed: STUDY_RULES.minAnswers,
      });
      continue;
    }
    if (!isWeak(group.recent)) continue;

    const openTask = openTasks.get(`${group.quizSetId}:${group.key}`) || null;
    suggestions.push(await buildSuggestion(group, quizSet, openTask));
  }
  suggestions.sort((a, b) => a.recent.accuracy - b.recent.accuracy);

  // Bộ câu hỏi có câu chưa gắn chủ đề => thống kê chủ đề không tính các câu này
  const untagged = [];
  for (const set of sets.values()) {
    if (set.untaggedQuestions === 0) continue;
    untagged.push({
      quizSet: { id: set.id, title: set.title },
      questions: set.untaggedQuestions,
      answers: untaggedBySet.get(set.id) || 0,
    });
  }

  return {
    rules: STUDY_RULES,
    suggestions,
    notEnoughData,
    untagged,
    totals: { quizSets: sets.size, answers: rows.length },
  };
}

/** Một đề xuất ôn: kết quả chủ đề yếu + đoạn tài liệu nên đọc lại + tiêu đề/mô tả task gợi ý. */
async function buildSuggestion(group, quizSet, openTask) {
  let passages = [];
  if (quizSet.sourceFile?.ready) passages = await findTopicPassages(quizSet.sourceFile.id, group.topic);

  let sourceFile = null;
  if (quizSet.sourceFile) sourceFile = { id: quizSet.sourceFile.id, originalName: quizSet.sourceFile.originalName };

  const suggestion = {
    key: `${group.quizSetId}:${group.key}`,
    quizSet: { id: quizSet.id, title: quizSet.title },
    subject: quizSet.subject,
    sourceFile,
    topic: group.topic,
    recent: group.recent,
    overall: group.overall,
    attempts: group.attempts,
    lastAnsweredAt: group.lastAnsweredAt,
    wrongQuestions: group.wrongQuestions,
    passages,
    openTask,
    priority: group.recent.accuracy < 40 ? 'HIGH' : 'MEDIUM',
  };
  suggestion.suggestedTitle = `Ôn: ${group.topic} – ${quizSet.title}`.slice(0, 255);
  suggestion.suggestedDescription = buildDescription(suggestion);
  return suggestion;
}

// ---------------------------------------------------------------- Tạo task ôn (A + B)

/** Kiểm tra thời gian của một mục trước khi lưu. Sai => ném lỗi 400. */
function checkTimes(item, now) {
  const { startAt, dueAt, remindAt } = item;
  if (startAt) {
    if (!dueAt) throw badRequest('Phiên ôn đã xếp giờ cần có giờ kết thúc');
    if (startAt <= now) throw badRequest('Giờ bắt đầu phiên ôn phải ở tương lai');
    const minutes = (dueAt - startAt) / 60000;
    if (minutes <= 0 || minutes > MAX_SESSION_MINUTES) throw badRequest('Một phiên ôn dài từ vài phút tới tối đa 4 giờ');
  } else if (dueAt && dueAt <= now) {
    throw badRequest('Hạn ôn phải ở tương lai');
  }
  if (remindAt && remindAt.getTime() < now.getTime() - 60000) throw badRequest('Thời điểm nhắc đã qua');
  if (remindAt && dueAt && remindAt > dueAt) throw badRequest('Thời điểm nhắc phải trước giờ kết thúc / hạn ôn');
}

/** Tìm đúng chủ đề trong bộ câu hỏi (không phân biệt hoa thường/khoảng trắng) và kiểm tra thời gian. */
function prepareReviewItem(item, set, now) {
  const key = topicKey(item.topic);
  let topic = null;
  for (const question of set.questions) {
    if (topicKey(question.topic) === key) {
      topic = question.topic;
      break;
    }
  }
  if (!topic) throw badRequest(`Chủ đề "${item.topic}" không có trong bộ câu hỏi "${set.title}"`);
  checkTimes(item, now);
  return { ...item, set, key, topic: topic.trim() };
}

/** Dữ liệu lưu cho một task ôn (tiêu đề/mô tả mặc định nếu người dùng để trống). */
function reviewTaskData(userId, item, sortOrder) {
  // Môn học của bộ câu hỏi đã bị xóa => không gắn task vào môn đó
  let subjectId = null;
  if (item.set.subjectId && !item.set.subject?.deletedAt) subjectId = item.set.subjectId;

  return {
    userId,
    title: item.title || `Ôn: ${item.topic} – ${item.set.title}`.slice(0, 255),
    description: item.description ?? defaultDescription(item.topic, item.set),
    priority: item.priority || 'MEDIUM',
    subjectId,
    quizSetId: item.set.id,
    reviewTopic: item.topic,
    startAt: item.startAt ?? null,
    dueAt: item.dueAt ?? null,
    remindAt: item.remindAt ?? null,
    sortOrder,
  };
}

const REVIEW_TASK_SELECT = {
  id: true,
  title: true,
  status: true,
  priority: true,
  startAt: true,
  dueAt: true,
  remindAt: true,
  quizSetId: true,
  reviewTopic: true,
  subjectId: true,
};

/** Mô tả ngắn khi người dùng không gửi mô tả riêng */
function defaultDescription(topic, set) {
  return `Ôn lại chủ đề **${topic}** (bộ câu hỏi "${set.title}").\n\nÔn xong, làm lại quiz chủ đề này: ${practiceLink(set.id, topic)}`;
}

/**
 * Tạo các task ôn người dùng đã chọn. Không tạo trùng: nếu đã có task ôn CÒN MỞ cho cùng
 * bộ câu hỏi + chủ đề (hoặc mục bị lặp trong cùng yêu cầu) thì bỏ qua và báo lại.
 * @param {Array} items  [{ quizSetId, topic, title?, description?, priority?, startAt?, dueAt?, remindAt? }]
 * Mục đã chọn xếp lịch (startAt) được kiểm tra lại khung giờ trên dữ liệu mới nhất; không còn trống => bỏ qua kèm lý do
 * (KHÔNG lưu thành task thiếu giờ).
 * @returns {Promise<{ created: Array, skipped: Array, summary: { scheduled, unscheduled, skipped } }>}
 */
async function createReviewTasks(userId, items) {
  const now = new Date();
  const setIds = [...new Set(items.map((item) => item.quizSetId))];

  // 1. Quyền: mọi bộ câu hỏi phải thuộc về người dùng (không lộ bộ của người khác => 404)
  const sets = await prisma.quizSet.findMany({
    where: { id: { in: setIds }, userId, deletedAt: null },
    select: { id: true, title: true, subjectId: true, subject: { select: { deletedAt: true } }, questions: { select: { topic: true } } },
  });
  if (sets.length !== setIds.length) throw notFound('Không tìm thấy bộ câu hỏi');
  const setById = new Map(sets.map((set) => [set.id, set]));

  // 2. Dữ liệu từng mục: chủ đề phải có trong bộ câu hỏi, thời gian hợp lệ
  const prepared = [];
  for (const item of items) {
    const set = setById.get(item.quizSetId);
    prepared.push(prepareReviewItem(item, set, now));
  }

  const created = [];
  const skipped = [];

  // 3. Lưu trong transaction có KHÓA theo người dùng: hai yêu cầu cùng lúc (bấm Lưu 2 lần)
  //    phải chờ nhau, yêu cầu sau sẽ thấy task yêu cầu trước vừa tạo => không tạo trùng.
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM \`User\` WHERE id = ${userId} FOR UPDATE`;
    const openTasks = await loadOpenReviewTasks(userId, setIds, tx);
    const maxOrder = await tx.task.aggregate({ where: { userId, groupId: null, status: 'TODO' }, _max: { sortOrder: true } });
    let sortOrder = maxOrder._max.sortOrder ?? 0;

    for (const item of prepared) {
      const duplicateKey = `${item.set.id}:${item.key}`;
      const existing = openTasks.get(duplicateKey);
      if (existing) {
        skipped.push({ quizSetId: item.set.id, topic: item.topic, reason: 'Đã có task ôn chủ đề này đang mở', taskId: existing.id });
        continue;
      }
      if (item.startAt) {
        const slot = await FreeTimeModel.checkSlot(userId, item.startAt, item.dueAt, { db: tx });
        if (!slot.free) {
          skipped.push({ quizSetId: item.set.id, topic: item.topic, reason: `Khung giờ không còn trống: ${slot.reason}` });
          continue;
        }
      }
      sortOrder++;
      const { plan, ...fields } = item; // plan chỉ để kiểm tra, không lưu
      const task = await tx.task.create({ data: reviewTaskData(userId, fields, sortOrder), select: REVIEW_TASK_SELECT });
      openTasks.set(duplicateKey, task); // mục lặp lại trong cùng yêu cầu cũng bị bỏ qua
      created.push(task);
    }
  });

  for (const task of created) {
    await ActivityModel.log(userId, 'task.create', `Tạo task ôn "${task.title}"`, { entityType: 'TASK', entityId: task.id });
  }
  // Đếm chính xác để giao diện báo "x đã xếp giờ, y chưa xếp giờ, z bị bỏ qua"
  const scheduled = created.filter((task) => task.startAt && task.dueAt).length;
  return { created, skipped, summary: { scheduled, unscheduled: created.length - scheduled, skipped: skipped.length } };
}

// ---------------------------------------------------------------- Đo tiến bộ (D)

/** Gom câu trả lời của MỘT bài làm theo chủ đề: Map khóa → { topic, answers } */
function topicsOfAttempt(answers) {
  const byKey = new Map();
  const untagged = [];
  for (const answer of answers) {
    const key = topicKey(answer.question.topic);
    if (!key) {
      untagged.push(answer);
      continue;
    }
    if (!byKey.has(key)) byKey.set(key, { topic: answer.question.topic.trim(), answers: [] });
    byKey.get(key).answers.push(answer);
  }
  return { byKey, untagged };
}

/** Kết quả chủ đề ở lần làm trước GẦN NHẤT có câu thuộc chủ đề này (null nếu chưa từng làm). */
function findPreviousTopicResult(previousTopics, key) {
  for (const item of previousTopics) {
    if (!item.topics.has(key)) continue;
    const answers = item.topics.get(key).answers;
    return { attemptId: item.previous.id, submittedAt: item.previous.submittedAt, ...summarize(answers) };
  }
  return null;
}

/** Số câu đúng / tổng và % đúng của cả bài làm. */
function attemptResult(attempt) {
  let accuracy = 0;
  if (attempt.totalCount) accuracy = Math.round((attempt.correctCount / attempt.totalCount) * 100);
  return { correct: attempt.correctCount, total: attempt.totalCount, accuracy };
}

/**
 * Đoạn tài liệu nên đọc lại cho một chủ đề cần ôn của bài vừa nộp:
 *  - ưu tiên nguồn đã lưu của chính các câu làm SAI (level 'question');
 *  - không có => đoạn nhắc tới chủ đề, tìm theo từ khóa (level 'topic');
 *  - không có tài liệu / không đọc được / không khớp => [] kèm lý do (không tạo nguồn giả).
 * file: tài liệu nguồn người dùng ĐỌC ĐƯỢC (đã kiểm tra quyền) hoặc null.
 */
async function topicSources(file, topic, wrongAnswers) {
  if (!file) return { passages: [], level: 'none' };
  const passages = [];
  const seen = new Set();
  for (const answer of wrongAnswers) {
    const q = answer.question;
    if (q.sourceChunkIndex === null || seen.has(q.sourceChunkIndex) || passages.length >= 3) continue;
    seen.add(q.sourceChunkIndex);
    passages.push({ page: q.sourcePage, chunkIndex: q.sourceChunkIndex, excerpt: String(q.sourceExcerpt || '').replace(/\s+/g, ' ').slice(0, 180) });
  }
  if (passages.length) return { passages, level: 'question' };
  if (!file.ready) return { passages: [], level: 'none' };
  const byTopic = await findTopicPassages(file.id, topic);
  return { passages: byTopic, level: byTopic.length ? 'topic' : 'none' };
}

/** Tài liệu nguồn của bộ câu hỏi nếu người làm bài ĐỌC ĐƯỢC (bộ được chia sẻ => thường là null). */
async function readableSourceOfSet(userId, quizSet) {
  if (!quizSet.sourceFile || quizSet.sourceFile.deletedAt) return null;
  const readable = await readableFileIds(userId, [quizSet.sourceFile.id]);
  if (!readable.has(quizSet.sourceFile.id)) return null;
  return { id: quizSet.sourceFile.id, originalName: quizSet.sourceFile.originalName, ready: quizSet.sourceFile.document?.status === 'READY' };
}

/** Lý do không có đoạn tài liệu để mở (hiện cho người dùng thay vì đường dẫn giả). */
function noSourceReason(quizSet, file) {
  if (!quizSet.sourceFile) return 'Bộ câu hỏi không gắn tài liệu nguồn – chưa tìm thấy tài liệu phù hợp.';
  if (!file) return 'Bạn không có quyền xem tài liệu nguồn của bộ câu hỏi này (hoặc tài liệu đã bị xóa).';
  if (!file.ready) return 'Tài liệu nguồn chưa xử lý xong nên chưa tìm được đoạn liên quan.';
  return 'Chưa tìm thấy đoạn tài liệu phù hợp với chủ đề này.';
}

/** So sánh kết quả một bài làm đã nộp với lần làm trước của cùng bộ câu hỏi, theo từng chủ đề. */
async function getAttemptProgress(userId, attemptId) {
  const answerSelect = { select: { isCorrect: true, question: { select: { topic: true } } } };
  const currentAnswerSelect = {
    select: { isCorrect: true, question: { select: { topic: true, content: true, sourceChunkIndex: true, sourcePage: true, sourceExcerpt: true } } },
  };
  const attempt = await prisma.quizAttempt.findFirst({
    where: { id: attemptId, userId },
    select: {
      id: true,
      quizSetId: true,
      status: true,
      score: true,
      correctCount: true,
      totalCount: true,
      submittedAt: true,
      answers: currentAnswerSelect,
      quizSet: {
        select: { userId: true, title: true, sourceFile: { select: { id: true, originalName: true, deletedAt: true, document: { select: { status: true } } } } },
      },
    },
  });
  if (!attempt) throw notFound('Không tìm thấy bài làm');
  if (attempt.status !== 'SUBMITTED') throw badRequest('Bài làm chưa nộp');

  const previousAttempts = await prisma.quizAttempt.findMany({
    where: { userId, quizSetId: attempt.quizSetId, status: 'SUBMITTED', submittedAt: { lt: attempt.submittedAt } },
    orderBy: { submittedAt: 'desc' },
    take: 20,
    select: { id: true, score: true, correctCount: true, totalCount: true, submittedAt: true, answers: answerSelect },
  });
  const openTasks = await loadOpenReviewTasks(userId, [attempt.quizSetId]);
  const isOwner = attempt.quizSet.userId === userId;
  const sourceFile = await readableSourceOfSet(userId, attempt.quizSet);

  const current = topicsOfAttempt(attempt.answers);
  // Chủ đề của từng lần làm trước (mới nhất trước)
  const previousTopics = [];
  for (const previous of previousAttempts) {
    previousTopics.push({ previous, topics: topicsOfAttempt(previous.answers).byKey });
  }

  const topics = [];
  for (const [key, value] of current.byKey) {
    const thisTime = summarize(value.answers);
    const before = findPreviousTopicResult(previousTopics, key);
    const task = openTasks.get(`${attempt.quizSetId}:${key}`);
    let openReviewTask = null;
    if (task) openReviewTask = { id: task.id, title: task.title, status: task.status };
    const verdict = topicVerdict(thisTime);
    const item = {
      topic: value.topic,
      current: thisTime,
      previous: before,
      ...compareResults(thisTime, before),
      weakVerdict: verdict,
      weakNow: verdict === 'WEAK',
      openReviewTask,
    };
    if (verdict === 'WEAK') {
      // Chủ đề cần ôn => kèm đoạn tài liệu nên đọc lại (chỉ khi người làm đọc được tài liệu nguồn)
      const wrong = value.answers.filter((answer) => !answer.isCorrect);
      const { passages, level } = await topicSources(sourceFile, value.topic, wrong);
      item.wrongQuestions = wrong.slice(0, 3).map((answer) => answer.question.content.slice(0, 200));
      item.source = passages.length
        ? { fileId: sourceFile.id, fileName: sourceFile.originalName, level, passages }
        : { level: 'none', reason: noSourceReason(attempt.quizSet, sourceFile) };
    }
    topics.push(item);
  }

  // Điểm TOÀN BÀI chỉ so với lần trước có CÙNG SỐ CÂU (mốc phù hợp): luyện riêng 1 chủ đề (5 câu)
  // không so với thi thử cả bộ (8 câu). Không có mốc như vậy => NOT_COMPARABLE, xem theo từng chủ đề.
  const baseline = previousAttempts.find((item) => item.totalCount === attempt.totalCount) || null;
  const overallNow = attemptResult(attempt);
  const overallBefore = baseline ? attemptResult(baseline) : null;
  let overall = compareResults(overallNow, overallBefore);
  if (!baseline && previousAttempts.length) overall = { delta: null, verdict: 'NOT_COMPARABLE' };

  return {
    rules: STUDY_RULES,
    // Chủ bộ câu hỏi => tạo task ôn gắn bộ (POST /study/review-tasks); bộ được chia sẻ => tạo task thường
    canCreateReviewTask: isOwner,
    quizSet: { id: attempt.quizSetId, title: attempt.quizSet.title },
    attempt: { id: attempt.id, quizSetId: attempt.quizSetId, score: attempt.score, ...overallNow, submittedAt: attempt.submittedAt },
    previousAttempt: baseline ? { id: baseline.id, score: baseline.score, ...overallBefore, submittedAt: baseline.submittedAt } : null,
    previousCount: previousAttempts.length, // số lần đã nộp trước đó (tối đa 20 lần gần nhất)
    overall,
    topics: topics.sort((a, b) => a.current.accuracy - b.current.accuracy),
    untagged: summarize(current.untagged),
  };
}

// ---------------------------------------------------------------- Việc nên học tiếp (C)

/** Khoảng thời gian dễ đọc: dưới 2 ngày tính bằng giờ, lâu hơn tính bằng ngày */
function formatSpan(milliseconds) {
  const hours = Math.max(1, Math.round(Math.abs(milliseconds) / (60 * 60 * 1000)));
  return hours < 48 ? `${hours} giờ` : `${Math.round(hours / 24)} ngày`;
}

const daysFrom = (now, days) => new Date(now.getTime() + days * ONE_DAY);
const SHORT_TASK_SELECT = { id: true, title: true, dueAt: true, groupId: true };

/** Task của tôi: task cá nhân hoặc task nhóm được giao cho tôi. */
function myTasksFilter(userId) {
  return { OR: [{ userId, groupId: null }, { assigneeId: userId }] };
}

/** 2 việc quá hạn lâu nhất. */
function findOverdueTasks(userId, now) {
  return prisma.task.findMany({
    where: { deletedAt: null, status: { not: 'DONE' }, dueAt: { lt: now }, ...myTasksFilter(userId) },
    orderBy: { dueAt: 'asc' },
    take: 2,
    select: SHORT_TASK_SELECT,
  });
}

/** 3 việc có hạn chót trong 3 ngày tới (không tính phiên đã xếp giờ – phiên được nhắc riêng), kèm số phiên làm sắp tới. */
function findUpcomingDeadlines(userId, now) {
  return prisma.task.findMany({
    where: { deletedAt: null, status: { not: 'DONE' }, dueAt: { gte: now, lte: daysFrom(now, 3) }, startAt: null, ...myTasksFilter(userId) },
    orderBy: { dueAt: 'asc' },
    take: 3,
    select: { ...SHORT_TASK_SELECT, _count: { select: { subtasks: { where: { deletedAt: null, status: { not: 'DONE' }, startAt: { gt: now } } } } } },
  });
}

/** Phiên đã xếp giờ (phiên ôn VÀ phiên làm) đang diễn ra hoặc bắt đầu trong 2 ngày tới. */
function findUpcomingSessions(userId, now) {
  return prisma.task.findMany({
    where: { deletedAt: null, status: { not: 'DONE' }, startAt: { not: null, lte: daysFrom(now, 2) }, dueAt: { gt: now }, ...myTasksFilter(userId) },
    orderBy: { startAt: 'asc' },
    take: 4,
    select: { id: true, title: true, startAt: true, dueAt: true, groupId: true, quizSetId: true },
  });
}


/** Task ôn đã xong trong 30 ngày qua (để nhắc làm lại quiz). */
function findRecentlyDoneReviews(userId, now) {
  return prisma.task.findMany({
    where: {
      userId,
      groupId: null,
      deletedAt: null,
      status: 'DONE',
      quizSetId: { not: null },
      completedAt: { gte: daysFrom(now, -30) },
      quizSet: { deletedAt: null },
    },
    orderBy: { completedAt: 'desc' },
    take: 10,
    select: { id: true, quizSetId: true, reviewTopic: true, createdAt: true },
  });
}

/** Tình trạng dữ liệu nền: đã làm quiz chưa, có thời khóa biểu chưa, tiết nào thiếu giờ. */
async function loadSetupStatus(userId, now) {
  const attemptCount = await prisma.quizAttempt.count({ where: { userId, status: 'SUBMITTED' } });
  const subjectCount = await prisma.subject.count({ where: { userId, deletedAt: null } });
  const missingPeriods = await findPeriodsWithoutTime(userId, now);
  return { attemptCount, subjectCount, missingPeriods };
}

/** Các tiết mà buổi học 14 ngày tới thật sự dùng nhưng chưa cấu hình giờ (=> chưa xếp được giờ trống). */
async function findPeriodsWithoutTime(userId, now) {
  const classPeriods = await prisma.classPeriod.findMany({ select: { periodNumber: true, startTime: true, endTime: true } });
  const upcomingMeetings = await prisma.classMeeting.findMany({
    where: { userId, status: 'SCHEDULED', date: { gte: daysFrom(now, -1), lte: daysFrom(now, 14) }, subject: { deletedAt: null } },
    select: { startPeriod: true, endPeriod: true },
    take: 500,
  });

  const periodsWithTime = new Set();
  for (const period of classPeriods) {
    if (period.startTime && period.endTime) periodsWithTime.add(period.periodNumber);
  }
  const usedPeriods = new Set();
  for (const meeting of upcomingMeetings) {
    usedPeriods.add(meeting.startPeriod);
    usedPeriods.add(meeting.endPeriod);
  }

  const missing = [];
  for (const period of usedPeriods) {
    if (!periodsWithTime.has(period)) missing.push(period);
  }
  return missing.sort((a, b) => a - b);
}

/** Task nhóm mở ở tab công việc của nhóm, task cá nhân mở ở UniTask. */
function taskHref(task) {
  return task.groupId ? `/groups/${task.groupId}?tab=tasks` : `/tasks?open=${task.id}`;
}

/** Phiên ôn / phiên làm đang diễn ra hoặc bắt đầu trong 2 ngày tới. */
function sessionItems(sessions, now) {
  const items = [];
  for (const task of sessions) {
    const label = task.quizSetId ? 'Phiên ôn' : 'Phiên làm';
    const running = task.startAt <= now;
    items.push({
      kind: 'session',
      taskId: task.id,
      title: task.title,
      reason: running ? `${label} đang diễn ra` : `${label} đã xếp, bắt đầu sau ${formatSpan(task.startAt - now)}`,
      at: task.startAt,
      href: taskHref(task),
      action: `Xem ${label.toLowerCase()}`,
    });
  }
  return items;
}

/** Hạn chót gần: chưa có phiên làm nào => đề xuất xếp lịch làm (chỉ việc cá nhân); đã có => nêu số phiên. */
function deadlineItems(deadlines, now) {
  const items = [];
  for (const task of deadlines) {
    const sessionCount = task._count.subtasks;
    const left = `Hạn chót còn ${formatSpan(task.dueAt - now)}`;
    const canSchedule = !task.groupId && sessionCount === 0;
    items.push({
      kind: 'deadline',
      taskId: task.id,
      title: task.title,
      reason: sessionCount ? `${left}; đã có ${sessionCount} phiên làm sắp tới.` : `${left}; chưa có phiên làm nào trong lịch.`,
      href: canSchedule ? `/tasks?open=${task.id}&schedule=1` : taskHref(task),
      action: canSchedule ? 'Xếp lịch làm' : 'Mở công việc',
    });
  }
  return items;
}

/** "hôm nay 15:00" / "ngày mai 07:30" / "ngày 2026-12-20 19:00" */
function slotText(slot, now) {
  const today = toVnParts(now).date;
  let day = `ngày ${slot.date}`;
  if (slot.date === today) day = 'hôm nay';
  else if (slot.date === addDays(today, 1)) day = 'ngày mai';
  return `${slot.start} ${day}`;
}

/**
 * Khung trống THẬT gần nhất (hôm nay hoặc ngày mai) để ôn chủ đề yếu – tính từ lịch học và phiên đã xếp.
 * Tiết học chưa có giờ / không còn khung trống => null (không đoán giờ).
 */
async function nearestReviewSlot(userId, now) {
  const params = { days: 2, ...NEXT_STEP_WINDOW, duration: NEXT_STEP_REVIEW_MINUTES, perDay: 1 };
  const free = await FreeTimeModel.getFreeSlots(userId, params, { now });
  if (free.status !== 'OK') return null; // thiếu giờ tiết / không còn khung trống => không đưa ra giờ chưa xác minh
  // Căn cứ thật của khung trống: số buổi học và phiên đã xếp đã trừ trong 2 ngày tới
  const basis = free.meetingCount
    ? `đã trừ ${free.meetingCount} buổi học theo thời khóa biểu và ${free.scheduledCount} phiên đã xếp`
    : `chưa có buổi học nào trong thời khóa biểu 2 ngày tới – chỉ trừ ${free.scheduledCount} phiên đã xếp`;
  return { ...free.slots[0], basis };
}

/**
 * Chủ đề yếu: chưa có task ôn => đề xuất tạo; có task ôn chưa xếp giờ => đề xuất xếp giờ.
 * Mục đầu tiên kèm khung trống gần nhất (vd. "Ôn chủ đề X trong 45 phút lúc 15:00 hôm nay").
 */
async function weakTopicItems(userId, suggestions, shownTaskIds, now) {
  const items = [];
  let slot;
  for (const suggestion of suggestions.slice(0, 3)) {
    const { recent, quizSet, openTask } = suggestion;
    // Task đã xếp giờ được nhắc ở mục "phiên"; task đã hiện ở mục hạn chót thì không lặp lại
    if (openTask && (openTask.startAt || shownTaskIds.has(openTask.id))) continue;

    const base = `Đúng ${recent.correct}/${recent.total} câu gần đây (${recent.accuracy}%) – bộ "${quizSet.title}"`;
    if (slot === undefined) slot = await nearestReviewSlot(userId, now); // chỉ tính một lần, cho mục đầu tiên
    const withSlot = items.length === 0 && slot;
    const slotReason = withSlot ? ` Khung trống gần nhất ${slot.start}–${slot.end} (trong ${NEXT_STEP_WINDOW.windowStart}–${NEXT_STEP_WINDOW.windowEnd}; ${slot.basis}).` : '';
    const title = withSlot ? `Ôn chủ đề "${suggestion.topic}" trong ${NEXT_STEP_REVIEW_MINUTES} phút lúc ${slotText(slot, now)}` : null;

    if (!openTask) {
      items.push({
        kind: 'weak',
        title: title || `Chủ đề yếu: ${suggestion.topic}`,
        reason: `${base}. Chưa có task ôn.${slotReason}`,
        href: `/quiz?review=1&set=${quizSet.id}&topic=${encodeURIComponent(suggestion.topic)}`,
        action: 'Tạo task ôn',
      });
      continue;
    }
    items.push({
      kind: 'review',
      taskId: openTask.id,
      title: title || openTask.title,
      reason: `${base}. Task ôn chưa hoàn thành, chưa xếp giờ.${slotReason}`,
      href: `/tasks?open=${openTask.id}&schedule=1`,
      action: 'Xếp giờ ôn',
    });
  }
  return items;
}

/** Lần cuối người dùng trả lời câu hỏi của từng "bộ câu hỏi:chủ đề". */
async function lastAnsweredByTopic(userId) {
  const lastAnswered = new Map();
  const rows = await loadAnswerRows(userId); // mới nhất trước => lần đầu gặp là lần gần nhất
  for (const row of rows) {
    const key = `${row.quizSetId}:${topicKey(row.topic)}`;
    if (!lastAnswered.has(key)) lastAnswered.set(key, row.submittedAt);
  }
  return lastAnswered;
}

/**
 * Đã ôn xong nhưng chưa làm quiz lại => chưa biết có tiến bộ không (tối đa 2 mục).
 * "Làm lại" = có lượt trả lời chủ đề đó SAU lúc tạo task ôn – kể cả khi người dùng ôn sớm hơn giờ phiên
 * đã xếp, hoặc làm lại rồi mới bấm "Đánh dấu xong" trên trang kết quả.
 */
async function retestItems(userId, doneReviews) {
  const lastAnswered = await lastAnsweredByTopic(userId);
  const items = [];
  const seenKeys = new Set();
  for (const task of doneReviews) {
    const key = `${task.quizSetId}:${topicKey(task.reviewTopic)}`;
    if (seenKeys.has(key)) continue;
    const lastAnsweredAt = lastAnswered.get(key);
    if (lastAnsweredAt && lastAnsweredAt > task.createdAt) continue; // đã làm lại rồi
    if (items.length === 2) break;

    seenKeys.add(key);
    items.push({
      kind: 'retest',
      title: `Làm lại quiz: ${task.reviewTopic}`,
      reason: 'Bạn đã ôn xong chủ đề này nhưng chưa làm lại quiz để đo tiến bộ.',
      href: `/quiz/${task.quizSetId}?practice=${encodeURIComponent(task.reviewTopic)}`,
      action: 'Luyện tập',
    });
  }
  return items;
}

/** Dữ liệu còn thiếu – giải thích vì sao một phần chưa chạy được. */
function missingDataNotes(user, review, setup) {
  const notes = [];

  if (!review.totals.quizSets) {
    notes.push({ kind: 'no-quiz', text: 'Chưa có bộ câu hỏi nào – tạo quiz (tự soạn hoặc từ tài liệu) để biết chủ đề cần ôn.', href: '/quiz', action: 'Mở UniQuiz' });
  } else if (!setup.attemptCount) {
    notes.push({ kind: 'no-attempt', text: 'Chưa nộp bài quiz nào – làm bài để có số liệu theo chủ đề.', href: '/quiz', action: 'Làm quiz' });
  }

  // Câu chưa gắn chủ đề: dẫn tới bộ có nhiều câu chưa gắn nhất
  let untaggedQuestions = 0;
  let worst = null;
  for (const item of review.untagged) {
    untaggedQuestions += item.questions;
    if (!worst || item.questions > worst.questions) worst = item;
  }
  if (untaggedQuestions) {
    notes.push({
      kind: 'untagged',
      text: `${untaggedQuestions} câu hỏi chưa gắn chủ đề nên không được tính vào thống kê chủ đề yếu.`,
      href: `/quiz/${worst.quizSet.id}?edit=1`,
      action: 'Gắn chủ đề',
    });
  }

  if (review.notEnoughData.length) {
    notes.push({ kind: 'few-answers', text: `${review.notEnoughData.length} chủ đề có quá ít câu trả lời để đánh giá (1 câu, hoặc đúng 1/2).` });
  }

  if (!setup.subjectCount) {
    notes.push({ kind: 'no-schedule', text: 'Chưa có thời khóa biểu – nhập lịch học để phiên ôn tránh giờ học.', href: '/schedule/import', action: 'Nhập thời khóa biểu' });
  } else if (setup.missingPeriods.length) {
    // Chỉ quản trị viên cấu hình được giờ tiết học
    const isAdmin = user.role === 'ADMIN';
    notes.push({
      kind: 'period-times',
      text: `Tiết ${setup.missingPeriods.join(', ')} chưa có giờ bắt đầu/kết thúc – không tự xếp phiên ôn vào những ngày có buổi học dùng tiết này (các ngày khác vẫn tìm được giờ trống; vẫn tạo task ôn chưa xếp giờ được).`,
      href: isAdmin ? '/admin' : null,
      action: isAdmin ? 'Cấu hình tiết học' : null,
    });
  }

  if (!config.ai.configured) {
    notes.push({ kind: 'ai', text: 'AI chưa được cấu hình – ôn tập vẫn hoạt động; chỉ phần sinh câu hỏi từ tài liệu cần AI.' });
  }
  return notes;
}

// Thứ tự ưu tiên của "Việc nên học tiếp" – trả về cho giao diện để giải thích vì sao việc này đứng trước
const NEXT_STEP_RULES = [
  'Việc đã quá hạn (quá hạn lâu nhất trước).',
  'Phiên ôn / phiên làm đang diễn ra hoặc bắt đầu trong 2 ngày tới (sớm nhất trước).',
  'Hạn chót trong 3 ngày tới – nếu chưa có phiên làm thì đề xuất xếp lịch.',
  `Chủ đề cần ôn từ kết quả quiz gần nhất (${STUDY_RULES.weakRule}) – kèm khung trống gần nhất nếu tính được.`,
  'Chủ đề đã ôn xong nhưng chưa làm lại quiz để đo tiến bộ.',
];
const NEXT_STEP_LIMIT = 6;
const NEXT_STEP_REVIEW_MINUTES = 45;
const NEXT_STEP_WINDOW = { windowStart: '07:00', windowEnd: '22:00' };

/**
 * Danh sách gọn cho Dashboard, chỉ dựa trên dữ liệu thật, kèm lý do và đường dẫn hành động.
 * Thứ tự ưu tiên theo NEXT_STEP_RULES (tối đa 6 mục; mỗi công việc chỉ hiện một lần).
 * Đồng thời báo những dữ liệu còn thiếu (quiz, chủ đề, giờ tiết học, AI).
 */
async function getNextSteps(user, { now = new Date() } = {}) {
  const userId = user.id;

  // Các truy vấn độc lập với nhau => chạy song song cho nhanh
  const [review, overdue, deadlines, sessions, doneReviews, setup] = await Promise.all([
    getReviewSuggestions(userId),
    findOverdueTasks(userId, now),
    findUpcomingDeadlines(userId, now),
    findUpcomingSessions(userId, now),
    findRecentlyDoneReviews(userId, now),
    loadSetupStatus(userId, now),
  ]);

  const items = [];
  for (const task of overdue) {
    items.push({ kind: 'overdue', taskId: task.id, title: task.title, reason: `Đã quá hạn ${formatSpan(now - task.dueAt)}`, href: taskHref(task), action: 'Mở công việc' });
  }
  items.push(...sessionItems(sessions, now));
  items.push(...deadlineItems(deadlines, now));

  // Một task chỉ hiện một lần (vd. task ôn có hạn chót gần đã hiện ở trên)
  const shownTaskIds = new Set();
  for (const item of items) shownTaskIds.add(item.taskId);
  items.push(...(await weakTopicItems(userId, review.suggestions, shownTaskIds, now)));
  items.push(...(await retestItems(userId, doneReviews)));

  const notes = missingDataNotes(user, review, setup);
  return { items: items.slice(0, NEXT_STEP_LIMIT), hiddenCount: Math.max(0, items.length - NEXT_STEP_LIMIT), rules: NEXT_STEP_RULES, notes };
}

// ---------------------------------------------------------------- Theo dõi tiến bộ (Bước 5)

const PROGRESS_RULES = {
  ...STUDY_RULES,
  repeatedWrongMin: 2, // sai từ 2 lần trở lên (ở các lần làm khác nhau hoặc cùng bài) => "câu hay sai"
  deadlineDays: 14,
};

/**
 * Câu hay sai (đếm TẤT CẢ lần sai của từng câu) và danh sách câu sai gần đây (mới nhất trước).
 * Hai danh sách khác nhau: một câu sai 1 lần hôm qua nằm ở "gần đây" nhưng chưa phải "hay sai".
 */
function wrongQuestionLists(rows, sets) {
  const byQuestion = new Map();
  for (const row of rows) {
    if (!byQuestion.has(row.questionId)) {
      // Lượt đầu tiên gặp là lượt mới nhất
      byQuestion.set(row.questionId, { row, answered: 0, wrong: 0, lastWrongAt: null, latestCorrect: row.isCorrect });
    }
    const item = byQuestion.get(row.questionId);
    item.answered++;
    if (!row.isCorrect) {
      item.wrong++;
      if (!item.lastWrongAt) item.lastWrongAt = row.submittedAt;
    }
  }
  const describe = (item) => ({
    questionId: item.row.questionId,
    content: item.row.questionContent,
    topic: item.row.topic,
    quizSet: { id: item.row.quizSetId, title: sets.get(item.row.quizSetId)?.title },
    wrongCount: item.wrong,
    answeredCount: item.answered,
    lastWrongAt: item.lastWrongAt,
    latestCorrect: item.latestCorrect,
  });

  const repeated = [];
  for (const item of byQuestion.values()) {
    if (item.wrong >= PROGRESS_RULES.repeatedWrongMin) repeated.push(describe(item));
  }
  repeated.sort((a, b) => b.wrongCount - a.wrongCount || b.lastWrongAt - a.lastWrongAt);

  const recent = [];
  const seen = new Set();
  for (const row of rows) {
    if (row.isCorrect || seen.has(row.questionId)) continue;
    seen.add(row.questionId);
    recent.push({ ...describe(byQuestion.get(row.questionId)), answeredAt: row.submittedAt });
    if (recent.length === 10) break;
  }
  return { repeatedWrong: repeated.slice(0, 10), recentWrong: recent };
}

/** Hạn chót trong 14 ngày tới kèm liên kết (môn học, chủ đề ôn, số phiên làm). Có bộ câu hỏi => chỉ việc liên quan. */
async function upcomingDeadlines(userId, set, now) {
  const where = { userId, groupId: null, parentId: null, deletedAt: null, status: { not: 'DONE' }, startAt: null, dueAt: { gte: now, lte: daysFrom(now, PROGRESS_RULES.deadlineDays) } };
  if (set) {
    const related = [{ quizSetId: set.id }];
    if (set.subject) related.push({ subjectId: set.subject.id });
    where.OR = related;
  }
  const tasks = await prisma.task.findMany({
    where,
    orderBy: { dueAt: 'asc' },
    take: 10,
    select: {
      id: true,
      title: true,
      dueAt: true,
      reviewTopic: true,
      subject: { select: { name: true } },
      _count: { select: { subtasks: { where: { deletedAt: null, status: { not: 'DONE' }, startAt: { gt: now } } } } },
    },
  });
  const result = [];
  for (const task of tasks) {
    result.push({ id: task.id, title: task.title, dueAt: task.dueAt, reviewTopic: task.reviewTopic, subject: task.subject?.name ?? null, sessionCount: task._count.subtasks });
  }
  return result;
}

/**
 * Mức sẵn sàng cho một mục tiêu (bộ câu hỏi = phạm vi ôn, ngày thi). Công thức công khai:
 *   - mọi chủ đề của bộ phải có ít nhất minAnswers lượt trả lời gần đây, nếu không => "chưa đủ dữ liệu" (không đưa ra %);
 *   - sẵn sàng (%) = trung bình tỉ lệ đúng gần đây của các chủ đề (mỗi chủ đề trọng số như nhau);
 *   - chủ đề "đạt" khi đúng từ weakBelow% trở lên.
 */
async function readiness(set, examDate, topicStats, now) {
  const formula = `Sẵn sàng = trung bình tỉ lệ đúng gần đây của các chủ đề trong bộ câu hỏi (mỗi chủ đề trọng số như nhau). Chỉ tính khi MỌI chủ đề có ít nhất ${STUDY_RULES.minAnswers} lượt trả lời gần đây; chủ đề đạt khi đúng từ ${STUDY_RULES.weakBelow}% trở lên.`;
  if (!set || !examDate) {
    return { status: 'NO_GOAL', formula, message: 'Chưa có mục tiêu – chọn bộ câu hỏi (phạm vi ôn) và ngày thi để tính mức sẵn sàng.' };
  }
  const today = toVnParts(now).date;
  const daysLeft = Math.round((new Date(`${examDate}T00:00:00Z`) - new Date(`${today}T00:00:00Z`)) / ONE_DAY);
  const base = { formula, examDate, daysLeft, quizSet: { id: set.id, title: set.title } };
  if (daysLeft < 0) return { ...base, status: 'EXAM_PASSED', message: 'Ngày thi đã qua – hãy chọn ngày thi mới.' };

  const questionTopics = await prisma.question.findMany({ where: { quizSetId: set.id, topic: { not: null } }, select: { topic: true } });
  const scope = new Map(); // khóa chủ đề => cách viết
  for (const question of questionTopics) {
    const key = topicKey(question.topic);
    if (key && !scope.has(key)) scope.set(key, question.topic.trim());
  }
  if (!scope.size) return { ...base, status: 'INSUFFICIENT', message: 'Bộ câu hỏi chưa có câu nào gắn chủ đề – chưa thể đánh giá theo chủ đề.', missing: [] };

  const statByKey = new Map();
  for (const stat of topicStats) if (stat.quizSet.id === set.id) statByKey.set(stat.key, stat);

  const missing = [];
  const covered = [];
  for (const [key, topic] of scope) {
    const stat = statByKey.get(key);
    const answers = stat ? stat.recent.total : 0;
    if (answers < STUDY_RULES.minAnswers) missing.push({ topic, answers, needed: STUDY_RULES.minAnswers });
    else covered.push({ topic, accuracy: stat.recent.accuracy, passed: stat.recent.accuracy >= STUDY_RULES.weakBelow });
  }
  if (missing.length) {
    return { ...base, status: 'INSUFFICIENT', message: `Chưa đủ dữ liệu: ${missing.length}/${scope.size} chủ đề chưa có đủ ${STUDY_RULES.minAnswers} lượt trả lời gần đây.`, missing, topicCount: scope.size };
  }
  let sum = 0;
  for (const topic of covered) sum += topic.accuracy;
  const passedCount = covered.filter((topic) => topic.passed).length;
  return { ...base, status: 'OK', score: Math.round(sum / covered.length), passedCount, topicCount: covered.length, topics: covered.sort((a, b) => a.accuracy - b.accuracy) };
}

/** Việc nên làm tiếp dựa trên chính số liệu tiến bộ (ưu tiên: chủ đề yếu nhất → câu hay sai → hạn chót gần nhất → chủ đề thiếu dữ liệu). */
function progressNextAction(topics, repeatedWrong, deadlines) {
  const weakest = topics.find((topic) => topic.weak);
  if (weakest) {
    return { title: `Ôn chủ đề "${weakest.topic}"`, reason: `Đúng ${weakest.recent.correct}/${weakest.recent.total} câu gần đây (${weakest.recent.accuracy}%) – thấp nhất trong các chủ đề đủ dữ liệu.`, href: `/quiz?review=1&set=${weakest.quizSet.id}&topic=${encodeURIComponent(weakest.topic)}`, action: 'Tạo task ôn' };
  }
  const repeated = repeatedWrong.find((item) => !item.latestCorrect);
  if (repeated) {
    const practice = repeated.topic ? `?practice=${encodeURIComponent(repeated.topic)}` : '';
    return { title: 'Luyện lại câu hay sai', reason: `Câu "${repeated.content.slice(0, 80)}" đã sai ${repeated.wrongCount} lần, lần gần nhất vẫn sai.`, href: `/quiz/${repeated.quizSet.id}${practice}`, action: 'Luyện tập' };
  }
  if (deadlines.length) {
    const [first] = deadlines;
    return { title: first.title, reason: first.sessionCount ? `Hạn chót gần nhất; đã có ${first.sessionCount} phiên làm.` : 'Hạn chót gần nhất, chưa có phiên làm.', href: first.sessionCount ? `/tasks?open=${first.id}` : `/tasks?open=${first.id}&schedule=1`, action: first.sessionCount ? 'Mở công việc' : 'Xếp lịch làm' };
  }
  // Chủ đề ít lượt trả lời nhất => làm thêm để đủ dữ liệu đánh giá
  let fewest = null;
  for (const topic of topics) if (!topic.enough && (!fewest || topic.recent.total < fewest.recent.total)) fewest = topic;
  if (fewest) {
    return { title: `Luyện thêm chủ đề "${fewest.topic}"`, reason: `Mới có ${fewest.recent.total}/${STUDY_RULES.minAnswers} lượt trả lời gần đây – chưa đủ để đánh giá chủ đề này.`, href: `/quiz/${fewest.quizSet.id}?practice=${encodeURIComponent(fewest.topic)}`, action: 'Luyện tập' };
  }
  return null;
}

/**
 * Tiến bộ học tập: chủ đề + tỉ lệ đúng, câu hay sai vs câu sai gần đây, hạn chót liên quan, mức sẵn sàng.
 * @param {object} query { setId?, examDate? ('YYYY-MM-DD') } – mục tiêu do người dùng chọn, không lưu vào database
 */
async function getProgress(userId, { setId, examDate } = {}, { now = new Date() } = {}) {
  const [sets, rows] = await Promise.all([loadSets(userId, setId), loadAnswerRows(userId, setId)]);
  if (setId && !sets.has(setId)) throw notFound('Không tìm thấy bộ câu hỏi');
  const set = setId ? sets.get(setId) : null;

  const topics = [];
  for (const group of groupByTopic(rows).groups) {
    const quizSet = sets.get(group.quizSetId);
    if (!quizSet) continue;
    const enough = topicVerdict(group.recent) !== 'TOO_FEW';
    topics.push({ quizSet: { id: quizSet.id, title: quizSet.title }, key: group.key, topic: group.topic, recent: group.recent, overall: group.overall, enough, weak: isWeak(group.recent), lastAnsweredAt: group.lastAnsweredAt });
  }
  // Đủ dữ liệu trước, trong đó tỉ lệ đúng thấp trước
  topics.sort((a, b) => Number(b.enough) - Number(a.enough) || a.recent.accuracy - b.recent.accuracy);

  const { repeatedWrong, recentWrong } = wrongQuestionLists(rows, sets);
  const deadlines = await upcomingDeadlines(userId, set, now);
  return {
    rules: PROGRESS_RULES,
    totals: { answers: rows.length, attempts: new Set(rows.map((row) => row.attemptId)).size, quizSets: sets.size },
    topics: topics.map(({ key, ...topic }) => topic),
    repeatedWrong,
    recentWrong,
    deadlines,
    readiness: await readiness(set, examDate, topics, now),
    nextAction: progressNextAction(topics, repeatedWrong, deadlines),
  };
}

export const StudyModel = { getReviewSuggestions, createReviewTasks, getAttemptProgress, getNextSteps, findTopicPassages, getProgress };
