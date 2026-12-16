/**
 * Tiến bộ học tập (GET /study/progress): chủ đề + tỉ lệ đúng, câu hay sai vs câu sai gần đây,
 * hạn chót liên quan, mức sẵn sàng theo mục tiêu (bộ câu hỏi + ngày thi) và việc nên làm tiếp.
 * Mục tiêu chỉ lưu trên trình duyệt này (localStorage); thiếu mục tiêu hoặc thiếu dữ liệu => nói rõ, không đưa ra % ảo.
 */
import { h, icon, btn } from '../core/dom.js';
import { api } from '../core/api.js';
import { pref, setPref } from '../core/store.js';
import { showError, emptyState, errorState, skeleton, select, field } from '../core/ui.js';
import { fmtDate, fmtDateTime, relativeTime } from '../core/format.js';

const GOAL_KEY = 'progress.goal';
const result = (r) => `${r.correct}/${r.total} (${r.accuracy}%)`;

function card(title, iconName, ...children) {
  return h('div', { class: 'card card-pad mt-16' }, h('div', { class: 'section-title' }, icon(iconName, { size: 14 }), ` ${title}`), ...children);
}

/** Nhãn trạng thái của một chủ đề theo quy tắc công khai (đủ dữ liệu / yếu / đạt) */
function topicBadge(topic, rules) {
  if (!topic.enough) return h('span', { class: 'badge', title: rules.weakRule }, `Chưa đủ dữ liệu (${topic.recent.total} câu)`);
  if (topic.weak) return h('span', { class: 'badge danger' }, 'Cần ôn');
  return h('span', { class: 'badge success' }, 'Đạt');
}

function nextActionCard(action) {
  if (!action) return card('Việc nên làm tiếp', 'target', h('p', { class: 'small muted' }, 'Chưa có gợi ý: không có chủ đề yếu, câu hay sai, hạn chót liên quan hay chủ đề thiếu dữ liệu.'));
  return card('Việc nên làm tiếp', 'target', h('a', { class: 'list-item', href: action.href }, h('div', { class: 'grow' }, h('div', { class: 'small bold' }, action.title), h('div', { class: 'tiny muted' }, action.reason)), h('span', { class: 'badge primary' }, action.action)));
}

function readinessCard(r) {
  const formula = h('details', { class: 'mt-8' }, h('summary', { class: 'tiny muted' }, 'Cách tính'), h('p', { class: 'tiny muted' }, r.formula));
  let body;
  if (r.status === 'OK') {
    body = [
      h('div', { class: 'row wrap' }, h('div', { style: { fontSize: '28px', fontWeight: 700 } }, `${r.score}%`), h('div', { class: 'small muted' }, `${r.passedCount}/${r.topicCount} chủ đề đạt · còn ${r.daysLeft} ngày tới ${fmtDate(r.examDate)} · bộ "${r.quizSet.title}"`)),
      h('ul', { class: 'small mt-8' }, r.topics.map((topic) => h('li', {}, `${topic.topic}: ${topic.accuracy}%${topic.passed ? '' : ' – chưa đạt'}`))),
    ];
  } else {
    body = [
      h('div', { class: `alert ${r.status === 'NO_GOAL' ? 'info' : 'warning'}` }, icon(r.status === 'NO_GOAL' ? 'info' : 'alert'), r.message),
      r.missing?.length ? h('ul', { class: 'small mt-8' }, r.missing.map((item) => h('li', {}, `${item.topic}: mới có ${item.answers}/${item.needed} lượt trả lời`))) : null,
    ];
  }
  return card('Mức sẵn sàng', 'award', ...body, formula);
}

function topicsCard(topics, rules) {
  if (!topics.length) return card('Chủ đề', 'layers', emptyState({ icon: 'quiz', title: 'Chưa có dữ liệu', text: 'Làm một bài quiz có câu hỏi gắn chủ đề để thấy tỉ lệ đúng theo chủ đề.', compact: true }));
  return card(
    'Chủ đề',
    'layers',
    h('p', { class: 'tiny muted' }, `"Gần đây" = lần làm gần nhất có chủ đề đó (gộp lần trước chỉ khi lần đó chưa đủ để kết luận). ${rules.weakRule}`),
    h('div', { class: 'list' }, topics.map((topic) => h('div', { class: 'list-item' }, h('div', { class: 'grow' }, h('div', { class: 'small bold' }, topic.topic), h('div', { class: 'tiny muted' }, `Bộ "${topic.quizSet.title}" · gần đây ${result(topic.recent)} · tất cả ${result(topic.overall)} · ${relativeTime(topic.lastAnsweredAt)}`)), topicBadge(topic, rules))))
  );
}

function questionList(items, describe, emptyText) {
  if (!items.length) return h('p', { class: 'small muted' }, emptyText);
  return h('div', { class: 'list' }, items.map((item) => h('a', { class: 'list-item', href: `/quiz/${item.quizSet.id}${item.topic ? `?practice=${encodeURIComponent(item.topic)}` : ''}` }, h('div', { class: 'grow', style: { minWidth: 0 } }, h('div', { class: 'small truncate' }, item.content), h('div', { class: 'tiny muted' }, describe(item))))));
}

function wrongCard(data) {
  const repeated = questionList(data.repeatedWrong, (item) => `Sai ${item.wrongCount}/${item.answeredCount} lần · ${item.topic || 'chưa gắn chủ đề'}${item.latestCorrect ? ' · lần gần nhất đã đúng' : ''}`, `Chưa có câu nào sai từ ${data.rules.repeatedWrongMin} lần trở lên.`);
  const recent = questionList(data.recentWrong, (item) => `${fmtDateTime(item.answeredAt)} · ${item.topic || 'chưa gắn chủ đề'}${item.wrongCount > 1 ? ` · đã sai ${item.wrongCount} lần` : ''}`, 'Chưa có câu sai nào.');
  return card(
    'Câu trả lời sai',
    'x',
    h('p', { class: 'tiny muted' }, `"Hay sai" đếm mọi lần sai của cùng một câu (từ ${data.rules.repeatedWrongMin} lần). "Gần đây" là các câu sai mới nhất, kể cả mới sai một lần.`),
    h('div', { class: 'grid cols-2' }, h('div', {}, h('div', { class: 'small bold mb-8' }, 'Câu hay sai'), repeated), h('div', {}, h('div', { class: 'small bold mb-8' }, 'Sai gần đây'), recent))
  );
}

function deadlinesCard(deadlines, rules, hasSet) {
  const text = hasSet ? 'Việc gắn với bộ câu hỏi hoặc môn học của bộ này.' : 'Mọi công việc cá nhân còn mở.';
  if (!deadlines.length) return card(`Hạn chót ${rules.deadlineDays} ngày tới`, 'clock', h('p', { class: 'small muted' }, `Không có hạn chót nào. ${text}`));
  return card(
    `Hạn chót ${rules.deadlineDays} ngày tới`,
    'clock',
    h('p', { class: 'tiny muted' }, text),
    h('div', { class: 'list' }, deadlines.map((task) => h('a', { class: 'list-item', href: task.sessionCount ? `/tasks?open=${task.id}` : `/tasks?open=${task.id}&schedule=1` }, h('div', { class: 'grow' }, h('div', { class: 'small bold' }, task.title), h('div', { class: 'tiny muted' }, [fmtDateTime(task.dueAt), task.subject, task.reviewTopic ? `ôn "${task.reviewTopic}"` : null, task.sessionCount ? `${task.sessionCount} phiên làm` : 'chưa có phiên làm'].filter(Boolean).join(' · '))), h('span', { class: 'badge' }, task.sessionCount ? 'Mở' : 'Xếp lịch làm'))))
  );
}

export function mount(container) {
  const goal = pref(GOAL_KEY, { setId: '', examDate: '' });
  const setSelect = select([{ value: '', label: '— Tất cả bộ câu hỏi —' }], goal.setId);
  const examInput = h('input', { class: 'input', type: 'date', value: goal.examDate || '' });
  const body = h('div', {}, skeleton(6));

  container.append(
    h('div', { class: 'page-header' }, h('div', { class: 'titles' }, h('h1', {}, 'Tiến bộ học tập'), h('p', {}, 'Tỉ lệ đúng theo chủ đề, câu hay sai, hạn chót liên quan và mức sẵn sàng – tính từ kết quả quiz thật.'))),
    h(
      'div',
      { class: 'card card-pad' },
      h('div', { class: 'form-grid' }, field('Phạm vi ôn (bộ câu hỏi)', setSelect), field('Ngày thi', examInput, { hint: 'Chỉ lưu trên trình duyệt này. Cần cả bộ câu hỏi và ngày thi để tính mức sẵn sàng.' })),
      h('div', { class: 'row' }, btn('Áp dụng', { variant: 'primary', icon: 'check', onClick: apply }), btn('Xóa mục tiêu', { variant: 'ghost', onClick: () => ((setSelect.value = ''), (examInput.value = ''), apply()) }))
    ),
    body
  );

  function apply() {
    setPref(GOAL_KEY, { setId: setSelect.value, examDate: examInput.value });
    load();
  }

  async function loadSets() {
    try {
      const sets = await api.get('/quiz/sets');
      for (const set of sets) setSelect.append(h('option', { value: set.id, selected: String(set.id) === String(goal.setId) }, set.title));
    } catch (err) {
      showError(err);
    }
  }

  async function load() {
    body.replaceChildren(skeleton(6));
    const params = new URLSearchParams();
    if (setSelect.value) params.set('setId', setSelect.value);
    if (examInput.value) params.set('examDate', examInput.value);
    try {
      const data = await api.get(`/study/progress?${params}`);
      body.replaceChildren(
        h('p', { class: 'tiny muted mt-16' }, `Dữ liệu: ${data.totals.answers} lượt trả lời trong ${data.totals.attempts} bài đã nộp.`),
        nextActionCard(data.nextAction),
        readinessCard(data.readiness),
        topicsCard(data.topics, data.rules),
        wrongCard(data),
        deadlinesCard(data.deadlines, data.rules, Boolean(setSelect.value))
      );
    } catch (err) {
      // Bộ câu hỏi trong mục tiêu đã bị xóa => bỏ mục tiêu đó
      if (err.status === 404 && setSelect.value) {
        setSelect.value = '';
        setPref(GOAL_KEY, { setId: '', examDate: examInput.value });
        return load();
      }
      body.replaceChildren(errorState(err, load));
    }
  }

  loadSets().then(load);
}
