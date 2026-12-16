/** Làm bài & xem lại kết quả. Đáp án chỉ được server trả về sau khi nộp (hoặc sau mỗi câu ở chế độ Luyện tập). */
import { h, icon, btn, append } from '../core/dom.js';
import { api } from '../core/api.js';
import { navigate, addLeaveGuard } from '../core/router.js';
import { toast, showError, confirmDialog, errorState, loading, withLoading, skeleton, modal, field } from '../core/ui.js';
import { fmtDateTime } from '../core/format.js';
import { TYPE_LABELS, questionSourceBox } from './quiz.js';
import { openReviewDialog } from './study-review.js';
import { sourceHref } from './drive.js';

const MODE_LABELS = { QUICK: 'Quick Quiz', PRACTICE: 'Luyện tập', MOCK: 'Thi thử' };
// Kết luận so sánh do server tính (chỉ kết luận khi đủ số câu – xem rules)
const VERDICTS = {
  IMPROVED: { label: 'Tiến bộ', tone: 'success' },
  DECLINED: { label: 'Giảm', tone: 'danger' },
  STABLE: { label: 'Ổn định', tone: '' },
  INSUFFICIENT: { label: 'Chưa đủ câu để kết luận', tone: 'warning' },
  FIRST: { label: 'Lần đầu', tone: 'info' },
  NOT_COMPARABLE: { label: 'Không so được', tone: '' },
};
const result = (r) => `${r.correct}/${r.total} (${r.accuracy}%)`;
// Mức tin cậy của đoạn tài liệu gợi ý đọc lại (server quyết định – xem studyModel.topicSources)
const PASSAGE_LEVELS = {
  question: { label: 'Nguồn của câu làm sai', tone: 'success', hint: 'Đoạn đã dò khớp với chính các câu bạn làm sai.' },
  topic: { label: 'Theo chủ đề', tone: 'warning', hint: 'Chỉ là đoạn nhắc tới tên chủ đề (tìm theo từ khóa) – có thể chưa sát nội dung câu sai.' },
};

/** Danh sách đoạn tài liệu nên đọc lại cho một chủ đề cần ôn; không có nguồn => nêu rõ lý do. */
function topicSourceBlock(source) {
  if (!source || source.level === 'none') return h('div', { class: 'tiny muted mt-8' }, icon('info', { size: 12 }), ` ${source?.reason || 'Chưa tìm thấy tài liệu phù hợp.'}`);
  const level = PASSAGE_LEVELS[source.level];
  return h(
    'div',
    { class: 'mt-8' },
    h('div', { class: 'row wrap small' }, h('span', { class: `badge ${level.tone}`, title: level.hint }, level.label), h('span', { class: 'tiny muted' }, level.hint)),
    ...source.passages.map((passage) => {
      const where = [passage.page ? `trang ${passage.page}` : null, `đoạn ${passage.chunkIndex + 1}`].filter(Boolean).join(' · ');
      const href = sourceHref({ fileId: source.fileId, pageNumber: passage.page, chunkIndex: passage.chunkIndex });
      return h('div', { class: 'source-item mt-8' }, h('div', { class: 'row small' }, h('a', { href, class: 'bold truncate', title: 'Mở tài liệu tại đoạn này' }, source.fileName), h('span', { class: 'tiny muted' }, where)), passage.excerpt ? h('div', { class: 'tiny muted' }, `“${passage.excerpt}…”`) : null);
    })
  );
}

/**
 * Bộ câu hỏi của người khác (chia sẻ): không gắn task ôn vào bộ đó được => tạo task thường trong UniTask.
 * Người dùng xem/sửa tiêu đề + mô tả rồi mới lưu; sau đó có thể xếp giờ ôn theo lịch học.
 */
function openPlainReviewTask(quizSet, topic, onSaved) {
  const title = h('input', { class: 'input', value: `Ôn: ${topic.topic} – ${quizSet.title}`.slice(0, 255), maxlength: 255 });
  const lines = [`Chủ đề "${topic.topic}" – đúng ${result(topic.current)} ở bài vừa nộp.`];
  if (topic.wrongQuestions?.length) lines.push('', 'Câu làm sai:', ...topic.wrongQuestions.map((q) => `- ${q}`));
  const description = h('textarea', { class: 'textarea', rows: 6, maxlength: 10000, value: lines.join('\n') });
  modal({
    title: 'Tạo task ôn',
    icon: 'target',
    body: [
      h('p', { class: 'small muted mb-8' }, 'Bộ câu hỏi này do người khác chia sẻ nên task được tạo như việc thường trong UniTask. Chưa có gì được lưu cho tới khi bạn bấm Lưu.'),
      field('Tiêu đề task', title),
      field('Mô tả', description),
    ],
    footer: (close) => [
      btn('Hủy', { onClick: () => close() }),
      btn('Lưu task', {
        icon: 'check',
        variant: 'primary',
        onClick: (e) =>
          withLoading(e.currentTarget, async () => {
            if (!title.value.trim()) return toast.error('Vui lòng nhập tiêu đề');
            try {
              const task = await api.post('/tasks', { title: title.value.trim(), description: description.value, priority: 'MEDIUM' });
              close();
              toast('Đã tạo task ôn trong UniTask');
              onSaved?.(task);
            } catch (err) {
              showError(err);
            }
          }),
      }),
    ],
  });
}
const deltaText = (delta) => (delta === null || delta === undefined ? '' : `${delta > 0 ? '+' : ''}${delta} điểm %`);

export function mount(container, { params }) {
  const id = Number(params.id);
  let timer = null;
  let saveTimer = null;
  let data = null;
  const answers = new Map();
  container.append(loading());

  async function load() {
    try {
      data = await api.get(`/quiz/attempts/${id}`);
      if (data.attempt.status === 'SUBMITTED') renderReview();
      else renderPlay();
    } catch (e) {
      container.replaceChildren(errorState(e, load));
    }
  }

  function renderPlay() {
    const a = data.attempt;
    data.questions.forEach((q) => q.yourAnswer !== null && q.yourAnswer !== undefined && answers.set(q.id, q.yourAnswer));
    const progressBar = h('span', { style: { width: '0%' } });
    const counter = h('span', { class: 'small muted' });
    const clock = h('span', { class: 'badge info', hidden: !data.remainingSec });
    const updateProgress = () => {
      const done = a.mode === 'PRACTICE' ? data.questions.filter((q) => q.locked).length : answers.size;
      progressBar.style.width = `${(done / data.questions.length) * 100}%`;
      counter.textContent = `${done}/${data.questions.length} câu đã trả lời`;
    };
    const persist = () => {
      if (a.mode === 'PRACTICE') return;
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => api.put(`/quiz/attempts/${id}/answers`, { answers: [...answers].map(([questionId, answer]) => ({ questionId, answer })) }).catch(() => {}), 800);
    };

    const cards = data.questions.map((q, i) => questionCard(q, i));
    function questionCard(q, i) {
      const feedback = h('div');
      const card = h('div', { class: `card card-pad quiz-q ${q.locked ? (q.isCorrect ? 'correct' : 'wrong') : ''}`, id: `q-${q.id}` });
      const lock = (res) => {
        q.locked = true;
        q.isCorrect = res.isCorrect;
        q.correctAnswer = res.correctAnswer;
        q.explanation = res.explanation;
        q.source = res.source;
        card.replaceWith(questionCard(q, i));
        updateProgress();
      };
      const choose = (value) => {
        answers.set(q.id, value);
        persist();
        updateProgress();
      };
      let inputEl;
      const disabled = Boolean(q.locked);
      if (q.type === 'SINGLE' || q.type === 'MULTIPLE') {
        inputEl = h(
          'div',
          { class: 'col', style: { gap: '6px' } },
          q.options.map((o) => {
            const cur = answers.get(q.id);
            const checked = q.type === 'SINGLE' ? cur === o.id : Array.isArray(cur) && cur.includes(o.id);
            const correct = q.locked && (Array.isArray(q.correctAnswer) ? q.correctAnswer.includes(o.id) : q.correctAnswer === o.id);
            return h(
              'label',
              { class: `quiz-option ${checked ? 'selected' : ''} ${correct ? 'is-correct' : ''} ${q.locked && checked && !correct ? 'is-wrong' : ''}` },
              h('input', {
                type: q.type === 'SINGLE' ? 'radio' : 'checkbox',
                name: `q${q.id}`,
                checked,
                disabled,
                onchange: (e) => {
                  if (q.type === 'SINGLE') choose(o.id);
                  else {
                    const set = new Set(answers.get(q.id) || []);
                    e.target.checked ? set.add(o.id) : set.delete(o.id);
                    choose([...set]);
                  }
                  card.querySelectorAll('.quiz-option').forEach((l) => l.classList.toggle('selected', l.querySelector('input').checked));
                },
              }),
              h('span', { class: 'bold' }, `${o.id}.`),
              h('span', {}, o.text)
            );
          })
        );
      } else if (q.type === 'TRUE_FALSE') {
        inputEl = h(
          'div',
          { class: 'row' },
          [true, false].map((v) => {
            const checked = answers.get(q.id) === v;
            const correct = q.locked && q.correctAnswer === v;
            return h('label', { class: `quiz-option ${checked ? 'selected' : ''} ${correct ? 'is-correct' : ''} ${q.locked && checked && !correct ? 'is-wrong' : ''}`, style: { flex: 1 } }, h('input', { type: 'radio', name: `q${q.id}`, checked, disabled, onchange: () => (choose(v), card.querySelectorAll('.quiz-option').forEach((l) => l.classList.toggle('selected', l.querySelector('input').checked))) }), v ? 'Đúng' : 'Sai');
          })
        );
      } else {
        inputEl = h('input', { class: 'input', value: answers.get(q.id) || '', placeholder: 'Nhập câu trả lời...', disabled, oninput: (e) => (e.target.value.trim() ? choose(e.target.value) : (answers.delete(q.id), persist(), updateProgress())) });
      }
      if (q.locked) {
        // append của dom.js bỏ qua null (câu đúng không có ô nguồn)
        append(feedback, [
          h('div', { class: `alert ${q.isCorrect ? 'success' : 'danger'} mt-8` }, icon(q.isCorrect ? 'check-circle' : 'x'), h('div', { class: 'small' }, h('b', {}, q.isCorrect ? 'Chính xác!' : 'Chưa đúng.'), q.type === 'SHORT' ? ` Đáp án: ${(q.correctAnswer || []).join(' / ')}` : q.type === 'TRUE_FALSE' ? ` Đáp án: ${q.correctAnswer ? 'Đúng' : 'Sai'}` : '', q.explanation ? h('div', { class: 'mt-8' }, `💡 ${q.explanation}`) : null)),
          q.isCorrect ? null : questionSourceBox(q.source),
        ]);
      }
      // append của dom.js bỏ qua null (append gốc của trình duyệt sẽ in chữ "null" khi không có nút Kiểm tra)
      append(card, [
        h('div', { class: 'row mb-8' }, h('span', { class: 'badge primary' }, `Câu ${i + 1}`), h('span', { class: 'badge' }, TYPE_LABELS[q.type]), q.topic ? h('span', { class: 'badge violet' }, q.topic) : null),
        h('div', { class: 'quiz-content' }, q.content),
        inputEl,
        a.mode === 'PRACTICE' && !q.locked
          ? btn('Kiểm tra', {
              size: 'sm',
              variant: 'primary',
              icon: 'check',
              onClick: async (e) =>
                withLoading(e.currentTarget, async () => {
                  if (!answers.has(q.id)) return toast.error('Hãy chọn/nhập câu trả lời');
                  try {
                    lock(await api.post(`/quiz/attempts/${id}/answer`, { questionId: q.id, answer: answers.get(q.id) }));
                  } catch (err) {
                    showError(err);
                  }
                }),
            })
          : null,
        feedback,
      ]);
      return card;
    }

    const submitBtn = btn(a.mode === 'PRACTICE' ? 'Kết thúc & xem kết quả' : 'Nộp bài', { icon: 'check', variant: 'primary', size: 'lg' });
    submitBtn.addEventListener('click', () => submit(false));
    async function submit(auto) {
      const unanswered = a.mode === 'PRACTICE' ? data.questions.filter((q) => !q.locked).length : data.questions.length - answers.size;
      if (!auto && unanswered && !(await confirmDialog({ title: 'Nộp bài?', message: `Còn ${unanswered} câu chưa trả lời – các câu này sẽ tính là sai.`, confirmText: 'Nộp bài' }))) return;
      clearTimeout(saveTimer);
      await withLoading(submitBtn, async () => {
        try {
          data = await api.post(`/quiz/attempts/${id}/submit`, { answers: a.mode === 'PRACTICE' ? [] : [...answers].map(([questionId, answer]) => ({ questionId, answer })) });
          clearInterval(timer);
          toast(auto ? 'Hết giờ – bài đã được nộp tự động' : 'Đã nộp bài', auto ? 'warning' : 'success');
          renderReview();
        } catch (e) {
          showError(e);
        }
      });
    }

    if (data.remainingSec) {
      let left = data.remainingSec;
      const tick = () => {
        const m = Math.floor(left / 60);
        const s = left % 60;
        clock.replaceChildren(icon('clock'), ` ${m}:${String(s).padStart(2, '0')}`);
        clock.className = `badge ${left < 60 ? 'danger' : left < 300 ? 'warning' : 'info'}`;
        if (left <= 0) {
          clearInterval(timer);
          submit(true);
        }
        left--;
      };
      tick();
      timer = setInterval(tick, 1000);
    }

    container.replaceChildren(
      h('div', { class: 'quiz-play' }, h('div', { class: 'quiz-sticky card' }, h('div', { class: 'row' }, h('div', { class: 'grow' }, h('div', { class: 'bold' }, a.quizSet.title), h('div', { class: 'tiny muted' }, MODE_LABELS[a.mode])), clock, counter), h('div', { class: 'progress sm mt-8' }, progressBar)), h('div', { class: 'col gap-12 mt-16' }, cards), h('div', { class: 'import-actions' }, btn('Để sau', { onClick: () => navigate(backLink(a)) }), h('div', { class: 'spacer' }), submitBtn))
    );
    updateProgress();
  }

  function renderReview() {
    const a = data.attempt;
    const score = a.score ?? 0;
    const tone = score >= 8 ? 'success' : score >= 5 ? 'warning' : 'danger';
    const byTopic = new Map();
    for (const q of data.review) {
      const t = q.topic || 'Khác';
      const cur = byTopic.get(t) || { total: 0, correct: 0 };
      cur.total++;
      if (q.isCorrect) cur.correct++;
      byTopic.set(t, cur);
    }
    const fmtAns = (q, v) => {
      if (v === null || v === undefined || (Array.isArray(v) && !v.length)) return 'Không trả lời';
      if (q.type === 'TRUE_FALSE') return v ? 'Đúng' : 'Sai';
      if (q.type === 'SHORT') return Array.isArray(v) ? v.join(' / ') : String(v);
      const ids = Array.isArray(v) ? v : [v];
      return ids.map((x) => `${x}. ${q.options?.find((o) => o.id === x)?.text || ''}`).join('; ');
    };
    container.replaceChildren(
      h('div', { class: 'breadcrumb' }, h('a', { href: '/quiz' }, 'UniQuiz'), h('span', { class: 'sep' }, '/'), h('a', { href: backLink(a) }, a.quizSet.title), h('span', { class: 'sep' }, '/'), h('span', {}, 'Kết quả')),
      h(
        'div',
        { class: 'card card-pad result-hero' },
        h('div', { class: `score-ring ${tone}` }, h('div', { class: 'score' }, score), h('div', { class: 'tiny' }, '/ 10')),
        h(
          'div',
          { class: 'grow' },
          h('h2', {}, score >= 8 ? 'Xuất sắc! 🎉' : score >= 5 ? 'Khá tốt – tiếp tục cố gắng!' : 'Cần ôn tập thêm'),
          h('p', { class: 'muted' }, `${a.correctCount}/${a.totalCount} câu đúng · ${MODE_LABELS[a.mode]}`),
          // Chỉ hiện số câu; kết luận "cần ôn" nằm ở khung Chủ đề cần ôn bên dưới (theo quy tắc của server)
          h('div', { class: 'row wrap mt-8' }, [...byTopic].map(([t, v]) => h('span', { class: 'badge' }, `${t}: ${v.correct}/${v.total}`))),
          h('div', { class: 'row mt-16' }, btn('Làm lại', { icon: 'refresh', onClick: () => navigate(backLink(a)) }), a.canManage ? btn('Flashcards', { icon: 'layers', onClick: () => navigate(`/quiz/${a.quizSetId}/flashcards`) }) : null)
        )
      ),
      progressSection(a),
      h('div', { class: 'section-title mt-16' }, 'Xem lại câu trả lời'),
      h(
        'div',
        { class: 'col gap-12' },
        data.review.map((q, i) =>
          h(
            'div',
            { class: `card card-pad quiz-q ${q.isCorrect ? 'correct' : 'wrong'}` },
            h('div', { class: 'row mb-8' }, h('span', { class: `badge ${q.isCorrect ? 'success' : 'danger'}` }, icon(q.isCorrect ? 'check' : 'x'), `Câu ${i + 1}`), h('span', { class: 'badge' }, TYPE_LABELS[q.type]), q.topic ? h('span', { class: 'badge violet' }, q.topic) : null),
            h('div', { class: 'quiz-content' }, q.content),
            h('div', { class: 'small' }, h('b', {}, 'Bạn trả lời: '), h('span', { class: q.isCorrect ? 'success-text' : 'danger-text' }, fmtAns(q, q.yourAnswer))),
            !q.isCorrect ? h('div', { class: 'small' }, h('b', {}, 'Đáp án đúng: '), h('span', { class: 'success-text' }, fmtAns(q, q.correctAnswer))) : null,
            q.explanation ? h('div', { class: 'small muted mt-8' }, `💡 ${q.explanation}`) : null,
            questionSourceBox(q.source)
          )
        )
      )
    );
  }

  /**
   * Trang để quay lại sau khi làm bài. Bộ câu hỏi của người khác (chia sẻ qua UniShare) thì KHÔNG có
   * trang quản lý /quiz/:id cho mình – quay về bài chia sẻ, hoặc UniShare nếu bài đã bị gỡ.
   */
  function backLink(a) {
    if (a.canManage) return `/quiz/${a.quizSetId}`;
    return a.sharedPostId ? `/share/${a.sharedPostId}` : '/share';
  }

  /** Chủ đề cần ôn của bài vừa nộp + so sánh với lần làm trước (số liệu thật từ server, tải riêng) */
  function progressSection(a) {
    const alertBox = h('div', { class: 'card card-pad mt-16 weak-topics' }, skeleton(2));
    const box = h('div', { class: 'card card-pad mt-16' }, skeleton(2));
    const reload = () => loadProgress();
    async function loadProgress() {
      try {
        const p = await api.get(`/study/attempts/${a.id}/progress`);
        // append của dom.js bỏ qua null (vd. không có ghi chú "quá ít câu")
        alertBox.replaceChildren();
        append(alertBox, weakTopicsContent(p, reload));
        box.replaceChildren();
        append(box, progressContent(p, reload, a.canManage));
      } catch (e) {
        alertBox.replaceChildren(errorState(e, reload));
        box.replaceChildren();
      }
    }
    loadProgress();
    return h('div', {}, alertBox, box);
  }

  /** Cảnh báo chủ đề cần ôn dựa trên CHÍNH bài vừa nộp, kèm tài liệu nên đọc lại và nút tạo task ôn. */
  function weakTopicsContent(p, reload) {
    const weak = p.topics.filter((t) => t.weakNow);
    // Có câu sai nhưng quá ít câu để kết luận (vd. sai 1/1)
    const tooFew = p.topics.filter((t) => t.weakVerdict === 'TOO_FEW' && t.current.correct < t.current.total);
    const title = h('div', { class: 'section-title' }, icon('alert', { size: 14 }), weak.length ? `Chủ đề cần ôn (${weak.length})` : 'Chủ đề cần ôn');
    const rule = h('p', { class: 'tiny muted mt-8' }, `${p.rules.weakRule} Tính trên bài vừa nộp.`);
    const tooFewNote = tooFew.length ? h('p', { class: 'tiny muted mt-8' }, 'Có câu sai nhưng quá ít câu để kết luận: ', tooFew.map((t) => `${t.topic} (${t.current.correct}/${t.current.total})`).join(', ')) : null;
    if (!weak.length) {
      const text = p.topics.length ? 'Không có chủ đề nào cần ôn theo bài này.' : 'Các câu trong bài chưa gắn chủ đề nên chưa đánh giá được chủ đề cần ôn.';
      return [title, h('p', { class: 'small muted' }, text), tooFewNote, rule];
    }

    const actions = (t) => {
      if (t.openReviewTask) {
        return h('div', { class: 'row wrap', style: { gap: '6px' } }, h('a', { class: 'btn sm', href: `/tasks?open=${t.openReviewTask.id}` }, 'Mở task ôn'), h('a', { class: 'btn sm soft', href: `/tasks?open=${t.openReviewTask.id}&schedule=1` }, icon('calendar', { size: 13 }), 'Xếp giờ ôn'));
      }
      if (p.canCreateReviewTask) {
        return btn('Tạo task ôn', { size: 'sm', variant: 'primary', icon: 'plus', onClick: (e) => withLoading(e.currentTarget, () => openReviewDialog({ setId: p.quizSet.id, topic: t.topic, onDone: reload })) });
      }
      return btn('Tạo task ôn', {
        size: 'sm',
        variant: 'primary',
        icon: 'plus',
        onClick: () =>
          openPlainReviewTask(p.quizSet, t, (task) => {
            toast('Mở task để xếp giờ ôn theo lịch học');
            navigate(`/tasks?open=${task.id}&schedule=1`);
          }),
      });
    };

    return [
      title,
      ...weak.map((t) =>
        h(
          'div',
          { class: 'weak-topic mt-8' },
          h('div', { class: 'row wrap' }, h('span', { class: 'bold' }, t.topic), h('span', { class: 'badge danger' }, `Đúng ${t.current.correct}/${t.current.total} câu · ${t.current.accuracy}%`), h('div', { class: 'spacer' }), actions(t)),
          topicSourceBlock(t.source)
        )
      ),
      tooFewNote,
      rule,
    ];
  }

  function progressContent(p, reload, canManage) {
    const { rules, attempt, previousAttempt, overall } = p;
    const title = h('div', { class: 'section-title' }, icon('trending-up', { size: 14 }), 'Tiến bộ so với lần trước');
    let summary;
    if (overall.verdict === 'FIRST') summary = 'Lần đầu nộp bài bộ câu hỏi này – lần sau sẽ có so sánh.';
    else if (overall.verdict === 'NOT_COMPARABLE') summary = `Lần này có ${attempt.total} câu, khác số câu các lần trước (vd. luyện riêng một chủ đề) nên không so điểm toàn bài – xem theo từng chủ đề bên dưới.`;
    else summary = h('span', {}, `Toàn bài: ${result(previousAttempt)} lần làm ${fmtDateTime(previousAttempt.submittedAt)} → ${result(attempt)} lần này `, h('span', { class: `badge ${VERDICTS[overall.verdict].tone}` }, VERDICTS[overall.verdict].label), ` ${deltaText(overall.delta)}`);

    const markDone = async (e, task) =>
      withLoading(e.currentTarget, async () => {
        try {
          await api.patch(`/tasks/${task.id}`, { status: 'DONE' });
          toast('Đã đánh dấu hoàn thành task ôn');
          reload();
        } catch (err) {
          showError(err);
        }
      });
    const actions = (t) => {
      if (t.openReviewTask) return h('div', { class: 'row wrap', style: { gap: '4px' } }, h('a', { class: 'small', href: `/tasks?open=${t.openReviewTask.id}` }, 'Mở task ôn'), btn('Đánh dấu xong', { size: 'xs', variant: t.weakNow ? 'ghost' : 'soft', icon: 'check', onClick: (e) => markDone(e, t.openReviewTask) }));
      return null; // nút "Tạo task ôn" nằm ở khung Chủ đề cần ôn phía trên
    };

    const table = p.topics.length
      ? h(
          'div',
          { class: 'table-wrap mt-8' },
          h(
            'table',
            { class: 'table' },
            h('thead', {}, h('tr', {}, h('th', {}, 'Chủ đề'), h('th', {}, 'Lần này'), h('th', {}, 'Lần trước'), h('th', {}, 'Kết luận'), h('th', {}, ''))),
            h(
              'tbody',
              {},
              p.topics.map((t) =>
                h(
                  'tr',
                  {},
                  h('td', {}, t.topic, t.weakNow ? h('span', { class: 'badge danger', style: { marginLeft: '6px' } }, 'Cần ôn') : null),
                  h('td', {}, result(t.current)),
                  h('td', {}, t.previous ? result(t.previous) : '—'),
                  h('td', {}, h('span', { class: `badge ${VERDICTS[t.verdict].tone}` }, VERDICTS[t.verdict].label), t.delta !== null ? h('span', { class: 'tiny muted' }, ` ${deltaText(t.delta)}`) : null),
                  h('td', {}, actions(t))
                )
              )
            )
          )
        )
      : h('p', { class: 'small muted mt-8' }, 'Các câu trong bài chưa gắn chủ đề nên chưa so sánh theo chủ đề được. ', canManage ? h('a', { href: `/quiz/${attempt.quizSetId}?edit=1` }, 'Gắn chủ đề') : null);

    return [
      title,
      h('div', { class: 'small' }, summary),
      table,
      h('p', { class: 'tiny muted mt-8' }, `Chỉ kết luận "Tiến bộ"/"Giảm" khi mỗi lần có ít nhất ${rules.minQuestionsForVerdict} câu của chủ đề và chênh lệch từ ${rules.minDeltaForVerdict} điểm % trở lên.${p.untagged.total ? ` ${p.untagged.total} câu không có chủ đề không được tính theo chủ đề.` : ''}`),
    ];
  }

  const removeGuard = addLeaveGuard(async () => {
    if (data?.attempt?.status === 'IN_PROGRESS' && data.attempt.mode !== 'PRACTICE' && answers.size) {
      clearTimeout(saveTimer);
      await api.put(`/quiz/attempts/${id}/answers`, { answers: [...answers].map(([questionId, answer]) => ({ questionId, answer })) }).catch(() => {});
    }
    return true;
  });
  load();
  return () => {
    clearInterval(timer);
    removeGuard();
  };
}
