/**
 * Hộp thoại "Tạo task ôn" – nối UniQuiz → UniTask → lịch học:
 *   1. Lấy chủ đề còn yếu từ kết quả quiz THẬT (GET /study/review-suggestions)
 *   2. Người dùng chọn chủ đề, sửa tiêu đề / ưu tiên / mô tả (chỉ là bản xem trước, chưa lưu gì)
 *   3. Ba lựa chọn: xếp vào giờ trống theo lịch học (GET /study/free-slots, ưu tiên), tự chọn ngày + giờ,
 *      hoặc chưa xếp giờ (chỉ tạo task / đặt hạn ôn). Đã chọn xếp lịch => KHÔNG lưu task thiếu giờ.
 *   4. Bấm Lưu => POST /study/review-tasks (server kiểm tra quyền, khung giờ và chống tạo trùng)
 *   5. Báo kết quả: task đã xếp giờ (ngày giờ + "Xem trên UniSchedule"), chưa xếp giờ ("Xếp giờ ôn"), bị bỏ qua
 * Không dùng AI: mọi đề xuất đều tính từ dữ liệu trong database.
 */
import { h, icon, btn } from '../core/dom.js';
import { api } from '../core/api.js';
import { navigate } from '../core/router.js';
import { toast, showError, modal, select, field, withLoading, emptyState } from '../core/ui.js';
import { PRIORITY, fmtDayLabel, fmtDateTime, fromLocalInput } from '../core/format.js';
import { openWorkSessionDialog, todayVn, vnRange } from './task-schedule.js';

const MAX_ITEMS = 10; // API nhận tối đa 10 chủ đề mỗi lần lưu
const WINDOWS = [
  { value: '19:00-22:00', label: 'Buổi tối (19:00–22:00)' },
  { value: '13:00-17:30', label: 'Buổi chiều (13:00–17:30)' },
  { value: '07:00-11:30', label: 'Buổi sáng (07:00–11:30)' },
  { value: '07:00-22:00', label: 'Cả ngày (07:00–22:00)' },
];
const REMINDERS = [
  { value: '', label: 'Không nhắc' },
  { value: '15', label: 'Trước 15 phút' },
  { value: '60', label: 'Trước 1 giờ' },
  { value: '1440', label: 'Trước 1 ngày' },
];

/** Khóa so sánh chủ đề: không phân biệt hoa thường, dấu, khoảng trắng (giống phía server) */
export function topicKey(text) {
  return String(text ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
}

const slotLabel = (slot) => `${fmtDayLabel(slot.date)} · ${slot.start}–${slot.end}`;

/** Thay các <option> của một <select> có sẵn */
function fillSelect(selectEl, options, value) {
  selectEl.replaceChildren(...options.map((option) => h('option', { value: option.value, selected: String(option.value) === String(value) }, option.label)));
}

/** Ngày + giờ theo giờ Việt Nam của một thời điểm ISO (khớp với UniSchedule) */
function vnParts(iso) {
  const shifted = new Date(new Date(iso).getTime() + 7 * 3600 * 1000).toISOString();
  return { date: shifted.slice(0, 10), time: shifted.slice(11, 16) };
}
const scheduleHref = (date) => `/schedule?view=week&date=${date}`;
// Phiên ôn mặc định khi xếp giờ cho task chưa xếp giờ: 60 phút, 1 phiên/ngày
export const REVIEW_SESSION_DEFAULTS = { total: 60, session: 60, perDay: 1 };

/**
 * Mở hộp thoại xếp giờ cho một task ôn chưa xếp giờ (phiên là việc con – task giữ nguyên hạn chót).
 * onSaved(result, firstSession): mặc định chuyển tới tuần chứa phiên đầu tiên trên UniSchedule.
 */
export function scheduleReviewTask(task, { onSaved } = {}) {
  openWorkSessionDialog(task, {
    title: `Xếp giờ ôn: ${task.title}`,
    defaults: REVIEW_SESSION_DEFAULTS,
    onSaved: (r) => {
      const first = [...r.created].sort((a, b) => new Date(a.startAt) - new Date(b.startAt))[0];
      if (onSaved) return onSaved(r, first);
      if (first) navigate(scheduleHref(vnParts(first.startAt).date));
    },
  });
}

/**
 * Báo kết quả lưu: số task đã xếp giờ / chưa xếp giờ / bị bỏ qua (kèm lý do).
 * Task đã xếp giờ: ngày giờ ôn + "Xem trên UniSchedule". Task chưa xếp giờ: "Xếp giờ ôn".
 */
function report(result) {
  const { created, skipped } = result;
  const scheduled = created.filter((task) => task.startAt && task.dueAt);
  const unscheduled = created.filter((task) => !task.startAt);
  const summary = `Đã tạo ${created.length} task ôn: ${scheduled.length} đã xếp giờ, ${unscheduled.length} chưa xếp giờ, ${skipped.length} bị bỏ qua.`;
  if (created.length) toast(summary);
  else toast.warning(summary);

  const row = (task) => {
    if (task.startAt && task.dueAt) {
      const start = vnParts(task.startAt);
      const end = vnParts(task.dueAt);
      return h(
        'div',
        { class: 'card card-pad mb-8 row wrap' },
        icon('target', { size: 18 }),
        h('div', { class: 'grow' }, h('div', { class: 'small bold' }, task.title), h('div', { class: 'tiny' }, `Ôn lúc ${fmtDayLabel(start.date)} · ${start.time}–${end.time === '00:00' ? '24:00' : end.time} (giờ Việt Nam)`)),
        h('a', { class: 'btn sm soft', href: scheduleHref(start.date), onclick: () => dialog.close() }, icon('calendar'), 'Xem trên UniSchedule')
      );
    }
    return h(
      'div',
      { class: 'card card-pad mb-8 row wrap' },
      icon('task', { size: 18 }),
      h('div', { class: 'grow' }, h('div', { class: 'small bold' }, task.title), h('div', { class: 'tiny muted' }, task.dueAt ? `Chưa xếp giờ · hạn ôn ${fmtDateTime(task.dueAt)}` : 'Chưa xếp giờ · không có hạn chót – đang chờ trong "Task ôn chưa xếp giờ" trên UniSchedule')),
      btn('Xếp giờ ôn', { size: 'sm', variant: 'primary', icon: 'calendar', onClick: () => (dialog.close(), scheduleReviewTask(task)) }),
      h('a', { class: 'btn sm', href: `/tasks?open=${task.id}`, onclick: () => dialog.close() }, 'Mở task')
    );
  };
  const dialog = modal({
    title: 'Đã lưu task ôn',
    icon: 'check-circle',
    size: 'wide',
    body: [
      h('div', { class: `alert ${skipped.length ? 'warning' : 'success'} mb-16` }, icon(skipped.length ? 'alert' : 'check-circle'), h('div', { class: 'small' }, summary)),
      ...scheduled.map(row),
      ...unscheduled.map(row),
      skipped.length ? h('div', { class: 'section-title mt-16' }, `Bị bỏ qua (${skipped.length})`) : null,
      ...skipped.map((item) => h('div', { class: 'small mb-8' }, icon('alert', { size: 12 }), ` "${item.topic}": ${item.reason} `, item.taskId ? h('a', { href: `/tasks?open=${item.taskId}`, onclick: () => dialog.close() }, 'Mở task đang có') : null)),
    ],
    footer: (close) => [btn('Đóng', { onClick: () => close() })],
  });
}

/**
 * Mở hộp thoại. setId: chỉ xét một bộ câu hỏi; topic: chủ đề được chọn sẵn; onDone: gọi sau khi lưu.
 */
export async function openReviewDialog({ setId, topic, onDone } = {}) {
  let data;
  try {
    data = await api.get('/study/review-suggestions', { setId });
  } catch (e) {
    return showError(e);
  }
  const { suggestions, notEnoughData, untagged, rules } = data;
  const wanted = topic ? topicKey(topic) : null;
  let dialog = null;
  const closeAndGo = () => dialog?.close(); // link trong hộp thoại => đóng hộp thoại rồi router chuyển trang

  // ------------------------------------------------ Giải thích dữ liệu (không đủ / thiếu chủ đề)
  const explain = [];
  if (wanted && !suggestions.some((s) => topicKey(s.topic) === wanted)) {
    const few = notEnoughData.find((item) => topicKey(item.topic) === wanted);
    explain.push(
      h(
        'div',
        { class: 'alert info mb-16' },
        icon('info'),
        h('div', { class: 'small' }, few ? `Chủ đề "${topic}" mới có ${few.answers} câu trả lời gần đây – chưa đủ để kết luận là cần ôn.` : `Chủ đề "${topic}" hiện không cần ôn theo kết quả gần nhất (hoặc chủ đề không còn trong bộ câu hỏi).`)
      )
    );
  }
  if (notEnoughData.length) {
    explain.push(h('p', { class: 'tiny muted' }, 'Chưa đủ dữ liệu để kết luận: ', notEnoughData.map((item) => `${item.topic} (${item.answers} câu)`).join(', ')));
  }
  for (const item of untagged) {
    explain.push(h('p', { class: 'tiny muted' }, `Bộ "${item.quizSet.title}" có ${item.questions} câu chưa gắn chủ đề – không được tính vào thống kê. `, h('a', { href: `/quiz/${item.quizSet.id}?edit=1`, onclick: closeAndGo }, 'Gắn chủ đề')));
  }

  if (!suggestions.length) {
    dialog = modal({
      title: 'Tạo task ôn từ kết quả quiz',
      icon: 'target',
      body: [emptyState({ icon: 'check-circle', title: 'Chưa có chủ đề nào cần ôn', text: rules.weakRule, compact: true }), ...explain],
      footer: (close) => [btn('Đóng', { onClick: () => close() })],
    });
    return;
  }

  // ------------------------------------------------ Mỗi chủ đề: chọn + sửa trước khi lưu
  const priorityOptions = Object.entries(PRIORITY).map(([value, p]) => ({ value, label: p.label }));
  const items = suggestions.map((s) => {
    const preselect = !s.openTask && (wanted ? topicKey(s.topic) === wanted : true);
    return {
      s,
      check: h('input', { type: 'checkbox', checked: preselect, disabled: Boolean(s.openTask) }),
      title: h('input', { class: 'input sm', value: s.suggestedTitle, maxlength: 255 }),
      priority: select(priorityOptions, s.priority, { size: 'sm' }),
      description: h('textarea', { class: 'textarea', rows: 7, value: s.suggestedDescription, maxlength: 10000 }),
      slot: select([{ value: '', label: '— Đang tìm khung giờ —' }], '', { size: 'sm' }),
      // Tự chọn giờ (giờ Việt Nam)
      manual: {
        date: h('input', { class: 'input sm', type: 'date', min: todayVn(), value: todayVn() }),
        start: h('input', { class: 'input sm', type: 'time', value: '19:00', step: 300 }),
        end: h('input', { class: 'input sm', type: 'time', value: '20:00', step: 300 }),
      },
    };
  });
  // Mặc định chọn tối đa MAX_ITEMS chủ đề
  items.filter((item) => item.check.checked).slice(MAX_ITEMS).forEach((item) => (item.check.checked = false));

  function itemCard(item) {
    const { s } = item;
    const pages = s.passages.map((passage) => passage.page).filter(Boolean);
    const facts = [`Đúng ${s.recent.correct}/${s.recent.total} câu ở lần làm gần nhất (${s.recent.accuracy}%)`, s.subject ? `Môn ${s.subject.name}` : null].filter(Boolean).join(' · ');
    const slotField = field('Khung giờ', item.slot);
    item.slotField = slotField;
    item.manualBox = h('div', { class: 'form-grid mt-8', hidden: true }, field('Ngày ôn', item.manual.date), field('Bắt đầu', item.manual.start), field('Kết thúc', item.manual.end, { hint: '00:00 = hết ngày' }));
    return h(
      'div',
      { class: 'card card-pad mb-8' },
      h('label', { class: 'checkbox' }, item.check, h('span', { class: 'bold' }, s.topic), h('span', { class: 'small muted' }, `– ${s.quizSet.title}`)),
      h('div', { class: 'small muted mt-8' }, facts),
      s.sourceFile ? h('div', { class: 'small mt-8' }, 'Tài liệu nguồn: ', h('a', { href: `/drive?file=${s.sourceFile.id}`, target: '_blank', rel: 'noopener' }, s.sourceFile.originalName), pages.length ? ` – xem lại trang ${pages.join(', ')}` : '') : null,
      s.openTask
        ? h('div', { class: 'alert info mt-8' }, icon('info'), h('div', { class: 'small' }, 'Đã có task ôn chủ đề này đang mở: ', h('a', { href: `/tasks?open=${s.openTask.id}`, onclick: closeAndGo }, s.openTask.title)))
        : h(
            'div',
            {},
            h('div', { class: 'form-grid mt-8' }, field('Tiêu đề task', item.title, { className: 'span-2' }), field('Ưu tiên', item.priority), slotField),
            item.manualBox,
            h('details', { class: 'mt-8' }, h('summary', { class: 'small' }, 'Xem / sửa mô tả (Markdown)'), item.description)
          )
    );
  }

  // ------------------------------------------------ Lên lịch: 3 lựa chọn rõ ràng
  //   slots  – xếp vào giờ trống theo lịch học (ưu tiên; tự tìm ngay khi mở)
  //   manual – tự chọn ngày + giờ bắt đầu/kết thúc (giờ Việt Nam), server kiểm tra trùng lịch khi lưu
  //   none   – chưa xếp giờ: chỉ tạo task (có thể đặt hạn ôn) => hiện ở "Task ôn chưa xếp giờ" trên UniSchedule
  const radio = (value, checked) => h('input', { type: 'radio', name: 'review-plan', value, checked });
  const planSlots = radio('slots', true);
  const planManual = radio('manual', false);
  const planNone = radio('none', false);
  const plan = () => (planSlots.checked ? 'slots' : planManual.checked ? 'manual' : 'none');
  const setPlan = (value) => {
    planSlots.checked = value === 'slots';
    planManual.checked = value === 'manual';
    planNone.checked = value === 'none';
    syncPlan();
  };
  const due = h('input', { class: 'input', type: 'datetime-local' });
  const remind = select(REMINDERS, '60'); // nhắc trước hạn ôn
  const slotRemind = select(REMINDERS, '15'); // nhắc trước giờ bắt đầu phiên ôn (xếp vào giờ trống)
  const manualRemind = select(REMINDERS, '15'); // nhắc trước giờ bắt đầu phiên ôn (tự chọn giờ)
  const duration = select([30, 45, 60, 90, 120].map((n) => ({ value: n, label: `${n} phút` })), 60);
  const timeWindow = select(WINDOWS, WINDOWS[0].value);
  const days = select([3, 7, 14].map((n) => ({ value: n, label: `${n} ngày tới` })), 7);
  const slotInfo = h('div');
  const findButton = btn('Tìm khung giờ trống', { icon: 'search', size: 'sm', onClick: () => findSlots() });
  let slots = []; // khung trống server trả về
  let searched = false;

  const switchButtons = () =>
    h('div', { class: 'row wrap mt-8' }, btn('Tự chọn giờ', { size: 'xs', icon: 'edit', onClick: () => setPlan('manual') }), btn('Chưa xếp giờ, chỉ tạo task', { size: 'xs', icon: 'task', onClick: () => setPlan('none') }));
  const deadlineBox = h(
    'div',
    { hidden: true },
    h('div', { class: 'form-grid' }, field('Hạn ôn (không bắt buộc)', due, { hint: 'Bỏ trống = task không có hạn chót.' }), field('Nhắc nhở', remind)),
    h('p', { class: 'tiny muted mt-8' }, 'Task chưa xếp giờ sẽ hiện ở khu vực "Task ôn chưa xếp giờ" trên UniSchedule để bạn xếp giờ sau. UniVerse không tự gán giờ cho task chỉ có hạn ôn.')
  );
  const manualBox = h(
    'div',
    { hidden: true },
    h('div', { class: 'form-grid' }, field('Nhắc nhở', manualRemind)),
    h('p', { class: 'tiny muted mt-8' }, 'Chọn ngày và giờ cho từng chủ đề ở trên (giờ Việt Nam). Khi lưu, server kiểm tra lại trùng buổi học, phiên đã xếp và hạn chót; ngày có buổi học chưa cấu hình giờ tiết sẽ bị từ chối.')
  );
  const slotsBox = h(
    'div',
    {},
    h('div', { class: 'form-grid' }, field('Thời lượng mỗi phiên', duration), field('Khung giờ', timeWindow), field('Trong', days), field('Nhắc nhở', slotRemind)),
    h('div', { class: 'row mt-8' }, findButton, h('span', { class: 'tiny muted' }, 'Mỗi ngày tối đa 1 phiên; đã trừ buổi học (± 15 phút), phiên đã xếp, hạn chót và giờ đã qua. Không xếp vào ngày có buổi học chưa cấu hình giờ tiết.')),
    slotInfo
  );
  // Đổi thời lượng/khung giờ/số ngày => tìm lại; đổi chủ đề được chọn => chia lại khung
  for (const el of [duration, timeWindow, days]) el.addEventListener('change', () => findSlots());
  for (const item of items) item.check.addEventListener('change', () => searched && assignSlots());

  function syncPlan() {
    const mode = plan();
    deadlineBox.hidden = mode !== 'none';
    slotsBox.hidden = mode !== 'slots';
    manualBox.hidden = mode !== 'manual';
    for (const item of items) {
      if (item.slotField) item.slotField.hidden = mode !== 'slots';
      if (item.manualBox) item.manualBox.hidden = mode !== 'manual';
    }
    if (mode === 'slots' && !searched) findSlots();
  }
  for (const el of [planSlots, planManual, planNone]) el.addEventListener('change', syncPlan);

  async function findSlots() {
    const [windowStart, windowEnd] = timeWindow.value.split('-');
    await withLoading(findButton, async () => {
      try {
        const r = await api.get('/study/free-slots', { days: days.value, windowStart, windowEnd, duration: duration.value, perDay: 1 });
        searched = true;
        slots = r.slots;
        slotInfo.replaceChildren(slotMessage(r));
        assignSlots();
      } catch (e) {
        showError(e);
      }
    });
  }

  function slotMessage(r) {
    if (r.status === 'MISSING_PERIOD_TIMES') {
      return h(
        'div',
        { class: 'alert warning mt-8' },
        icon('alert'),
        h('div', { class: 'small' }, h('b', {}, 'Chưa tìm được giờ trống. '), ...r.notes.map((note) => h('div', {}, note)), h('div', { class: 'mt-8' }, 'Bạn có thể tự chọn giờ vào ngày không có buổi học thiếu giờ, hoặc tạo task chưa xếp giờ.'), switchButtons())
      );
    }
    if (r.status === 'NO_FREE_SLOT') {
      return h(
        'div',
        { class: 'alert warning mt-8' },
        icon('alert'),
        h('div', { class: 'small' }, `Không còn khung trống ${r.duration} phút trong khung ${r.window.start}–${r.window.end} của ${days.value} ngày tới. Thử khung giờ khác, thời lượng ngắn hơn hoặc chuyển phương án.`, ...r.notes.map((note) => h('div', { class: 'tiny muted mt-8' }, note)), switchButtons())
      );
    }
    const chosen = items.filter((item) => item.check.checked && !item.check.disabled).length;
    return h(
      'div',
      { class: 'alert info mt-8' },
      icon('calendar'),
      h(
        'div',
        { class: 'small' },
        `Tìm thấy ${r.slots.length} khung trống. Đã trừ ${r.meetingCount} buổi học, ${r.scheduledCount} phiên đã xếp giờ và ${r.deadlineCount} hạn chót.`,
        ...r.notes.map((note) => h('div', { class: 'tiny muted mt-8' }, note)),
        r.slots.length < chosen ? h('div', { class: 'mt-8' }, `Chỉ đủ khung cho ${r.slots.length}/${chosen} chủ đề – mở rộng khung giờ/số ngày hoặc chuyển phương án.`, switchButtons()) : null
      )
    );
  }

  /** Gán khung trống khác nhau cho các chủ đề đang chọn (theo thứ tự), người dùng đổi được từng mục */
  function assignSlots() {
    const options = [{ value: '', label: slots.length ? '— Chọn khung giờ —' : '— Chưa có khung trống —' }, ...slots.map((slot, index) => ({ value: index, label: slotLabel(slot) }))];
    let next = 0;
    for (const item of items) {
      const value = item.check.checked && !item.check.disabled && next < slots.length ? next++ : '';
      fillSelect(item.slot, options, value);
    }
  }

  // ------------------------------------------------ Lưu
  async function save(button, close) {
    const chosen = items.filter((item) => item.check.checked && !item.check.disabled);
    if (!chosen.length) return toast.error('Chọn ít nhất 1 chủ đề');
    if (chosen.length > MAX_ITEMS) return toast.error(`Mỗi lần lưu tối đa ${MAX_ITEMS} chủ đề`);
    const mode = plan();
    const offset = Number({ slots: slotRemind.value, manual: manualRemind.value, none: remind.value }[mode]) || 0;
    // Giờ nhắc = trước giờ bắt đầu/hạn chót; nếu thời điểm đó đã qua thì không đặt nhắc
    const remindBefore = (iso) => {
      if (!offset || !iso) return null;
      const at = new Date(iso).getTime() - offset * 60000;
      return at > Date.now() + 60000 ? new Date(at).toISOString() : null;
    };
    const usedStarts = new Set();
    const payload = [];
    for (const item of chosen) {
      const entry = { quizSetId: item.s.quizSet.id, topic: item.s.topic, title: item.title.value.trim() || item.s.suggestedTitle, priority: item.priority.value, description: item.description.value };
      if (mode === 'slots') {
        // Đã chọn xếp lịch => mỗi chủ đề PHẢI có khung giờ; không âm thầm lưu task thiếu giờ
        if (item.slot.value === '') {
          return toast.error(`"${item.s.topic}" chưa có khung giờ. Chọn khung khác, bỏ chọn chủ đề này, hoặc chuyển sang "Tự chọn giờ" / "Chưa xếp giờ".`);
        }
        const slot = slots[Number(item.slot.value)];
        if (usedStarts.has(slot.startAt)) return toast.error(`Hai chủ đề đang dùng cùng khung ${slotLabel(slot)}`);
        usedStarts.add(slot.startAt);
        Object.assign(entry, { plan: 'SLOT', startAt: slot.startAt, dueAt: slot.endAt, remindAt: remindBefore(slot.startAt) });
      } else if (mode === 'manual') {
        const range = vnRange(item.manual.date.value, item.manual.start.value, item.manual.end.value);
        if (range.error) return toast.error(`"${item.s.topic}": ${range.error}`);
        if (usedStarts.has(range.startAt)) return toast.error(`Hai chủ đề đang dùng cùng giờ bắt đầu – "${item.s.topic}"`);
        usedStarts.add(range.startAt);
        Object.assign(entry, { plan: 'MANUAL', startAt: range.startAt, dueAt: range.endAt, remindAt: remindBefore(range.startAt) });
      } else {
        entry.plan = 'NONE';
        if (due.value) {
          const dueAt = fromLocalInput(due.value);
          if (new Date(dueAt) <= new Date()) return toast.error('Hạn ôn phải ở tương lai');
          Object.assign(entry, { dueAt, remindAt: remindBefore(dueAt) });
        }
      }
      payload.push(entry);
    }
    await withLoading(button, async () => {
      try {
        const result = await api.post('/study/review-tasks', { items: payload });
        close();
        report(result);
        onDone?.(result);
      } catch (e) {
        showError(e);
      }
    });
  }

  dialog = modal({
    title: 'Tạo task ôn từ kết quả quiz',
    icon: 'target',
    size: 'wide',
    body: [
      h('p', { class: 'small muted mb-16' }, `${rules.weakRule} Xét lần làm gần nhất có chủ đề đó. Xem lại, chỉnh sửa rồi bấm Lưu – chưa có gì được tạo cho tới lúc đó.`),
      ...explain,
      ...items.map(itemCard),
      h('div', { class: 'section-title mt-16' }, icon('calendar', { size: 14 }), 'Lên lịch ôn'),
      h(
        'div',
        { class: 'review-plan mb-8', role: 'radiogroup', 'aria-label': 'Cách lên lịch ôn' },
        h('label', { class: 'review-plan-option' }, planSlots, h('span', {}, h('b', {}, 'Xếp vào giờ trống theo lịch học'), h('span', { class: 'tiny muted' }, 'Khuyên dùng – UniVerse tìm khung không trùng buổi học'))),
        h('label', { class: 'review-plan-option' }, planManual, h('span', {}, h('b', {}, 'Tự chọn ngày và giờ'), h('span', { class: 'tiny muted' }, 'Bạn chọn giờ bắt đầu, kết thúc cho từng chủ đề'))),
        h('label', { class: 'review-plan-option' }, planNone, h('span', {}, h('b', {}, 'Chưa xếp giờ'), h('span', { class: 'tiny muted' }, 'Chỉ tạo task hoặc đặt hạn ôn, xếp giờ sau trên UniSchedule')))
      ),
      slotsBox,
      manualBox,
      deadlineBox,
    ],
    footer: (close) => [btn('Hủy', { onClick: () => close() }), btn('Lưu task ôn đã chọn', { icon: 'check', variant: 'primary', onClick: (e) => save(e.currentTarget, close) })],
  });
  syncPlan();
}
