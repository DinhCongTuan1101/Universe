/**
 * Hộp thoại "Tạo task ôn" – nối UniQuiz → UniTask → lịch học:
 *   1. Lấy chủ đề còn yếu từ kết quả quiz THẬT (GET /study/review-suggestions)
 *   2. Người dùng chọn chủ đề, sửa tiêu đề / ưu tiên / mô tả (chỉ là bản xem trước, chưa lưu gì)
 *   3. Tùy chọn: chỉ đặt hạn ôn, hoặc xếp vào khung giờ trống (GET /study/free-slots)
 *   4. Bấm Lưu => POST /study/review-tasks (server kiểm tra quyền và chống tạo trùng)
 * Không dùng AI: mọi đề xuất đều tính từ dữ liệu trong database.
 */
import { h, icon, btn } from '../core/dom.js';
import { api } from '../core/api.js';
import { toast, showError, modal, select, field, withLoading, emptyState } from '../core/ui.js';
import { PRIORITY, fmtDayLabel, fromLocalInput } from '../core/format.js';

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

/** Báo kết quả lưu: số task đã tạo + từng mục bị bỏ qua kèm lý do */
function report({ created, skipped }) {
  if (created.length) toast(`Đã tạo ${created.length} task ôn trong UniTask`);
  for (const item of skipped) toast.warning(`Bỏ qua "${item.topic}": ${item.reason}`);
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
      slot: select([{ value: '', label: '— Không xếp giờ —' }], '', { size: 'sm' }),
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
            h('details', { class: 'mt-8' }, h('summary', { class: 'small' }, 'Xem / sửa mô tả (Markdown)'), item.description)
          )
    );
  }

  // ------------------------------------------------ Lên lịch: chỉ đặt hạn hoặc xếp vào giờ trống
  const planDeadline = h('input', { type: 'radio', name: 'review-plan', value: 'deadline', checked: true });
  const planSlots = h('input', { type: 'radio', name: 'review-plan', value: 'slots' });
  const plan = () => (planSlots.checked ? 'slots' : 'deadline');
  const due = h('input', { class: 'input', type: 'datetime-local' });
  const remind = select(REMINDERS, '60'); // nhắc trước hạn ôn
  const slotRemind = select(REMINDERS, '15'); // nhắc trước giờ bắt đầu phiên ôn
  const duration = select([30, 45, 60, 90, 120].map((n) => ({ value: n, label: `${n} phút` })), 60);
  const timeWindow = select(WINDOWS, WINDOWS[0].value);
  const days = select([3, 7, 14].map((n) => ({ value: n, label: `${n} ngày tới` })), 7);
  const slotInfo = h('div');
  const findButton = btn('Tìm khung giờ trống', { icon: 'search', size: 'sm', onClick: () => findSlots() });
  let slots = []; // khung trống server trả về
  let searched = false;

  const deadlineBox = h('div', { class: 'form-grid' }, field('Hạn ôn (không bắt buộc)', due, { hint: 'Bỏ trống = task không có hạn chót.' }), field('Nhắc nhở', remind));
  const slotsBox = h(
    'div',
    { hidden: true },
    h('div', { class: 'form-grid' }, field('Thời lượng mỗi phiên', duration), field('Khung giờ', timeWindow), field('Trong', days), field('Nhắc nhở', slotRemind)),
    h('div', { class: 'row mt-8' }, findButton, h('span', { class: 'tiny muted' }, 'Mỗi ngày tối đa 1 phiên; đã trừ buổi học (± 15 phút), phiên ôn đã xếp, hạn chót và giờ đã qua.')),
    slotInfo
  );
  // Đổi thời lượng/khung giờ/số ngày => tìm lại; đổi chủ đề được chọn => chia lại khung
  for (const el of [duration, timeWindow, days]) el.addEventListener('change', () => findSlots());
  for (const item of items) item.check.addEventListener('change', () => searched && assignSlots());

  function syncPlan() {
    const slotsMode = plan() === 'slots';
    deadlineBox.hidden = slotsMode;
    slotsBox.hidden = !slotsMode;
    for (const item of items) if (item.slotField) item.slotField.hidden = !slotsMode;
    if (slotsMode && !searched) findSlots();
  }
  planDeadline.addEventListener('change', syncPlan);
  planSlots.addEventListener('change', syncPlan);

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
      return h('div', { class: 'alert warning mt-8' }, icon('alert'), h('div', { class: 'small' }, ...r.notes.map((note) => h('div', {}, note)), h('div', { class: 'mt-8' }, 'Bạn vẫn tạo được task ôn: chọn "Chỉ đặt hạn ôn".')));
    }
    if (r.status === 'NO_FREE_SLOT') {
      return h('div', { class: 'alert warning mt-8' }, icon('alert'), h('div', { class: 'small' }, `Không còn khung trống ${r.duration} phút trong khung ${r.window.start}–${r.window.end} của ${days.value} ngày tới. Thử khung giờ khác hoặc thời lượng ngắn hơn.`));
    }
    return h(
      'div',
      { class: 'alert info mt-8' },
      icon('calendar'),
      h('div', { class: 'small' }, `Tìm thấy ${r.slots.length} khung trống. Đã trừ ${r.meetingCount} buổi học, ${r.scheduledCount} phiên đã xếp giờ và ${r.deadlineCount} hạn chót.`, ...r.notes.map((note) => h('div', { class: 'tiny muted mt-8' }, note)))
    );
  }

  /** Gán khung trống khác nhau cho các chủ đề đang chọn (theo thứ tự), người dùng đổi được từng mục */
  function assignSlots() {
    const options = [{ value: '', label: '— Không xếp giờ —' }, ...slots.map((slot, index) => ({ value: index, label: slotLabel(slot) }))];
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
    const offset = Number(plan() === 'slots' ? slotRemind.value : remind.value) || 0;
    // Giờ nhắc = trước giờ bắt đầu/hạn chót; nếu thời điểm đó đã qua thì không đặt nhắc
    const remindBefore = (iso) => {
      if (!offset || !iso) return null;
      const at = new Date(iso).getTime() - offset * 60000;
      return at > Date.now() + 60000 ? new Date(at).toISOString() : null;
    };
    const usedSlots = new Set();
    const payload = [];
    for (const item of chosen) {
      const entry = { quizSetId: item.s.quizSet.id, topic: item.s.topic, title: item.title.value.trim() || item.s.suggestedTitle, priority: item.priority.value, description: item.description.value };
      if (plan() === 'slots' && item.slot.value !== '') {
        const slot = slots[Number(item.slot.value)];
        if (usedSlots.has(slot)) return toast.error(`Hai chủ đề đang dùng cùng khung ${slotLabel(slot)}`);
        usedSlots.add(slot);
        Object.assign(entry, { startAt: slot.startAt, dueAt: slot.endAt, remindAt: remindBefore(slot.startAt) });
      } else if (plan() === 'deadline' && due.value) {
        const dueAt = fromLocalInput(due.value);
        if (new Date(dueAt) <= new Date()) return toast.error('Hạn ôn phải ở tương lai');
        Object.assign(entry, { dueAt, remindAt: remindBefore(dueAt) });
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
      h('div', { class: 'row wrap mb-8' }, h('label', { class: 'checkbox small' }, planDeadline, 'Chỉ đặt hạn ôn'), h('label', { class: 'checkbox small' }, planSlots, 'Xếp vào giờ trống theo lịch học')),
      deadlineBox,
      slotsBox,
    ],
    footer: (close) => [btn('Hủy', { onClick: () => close() }), btn('Lưu task ôn đã chọn', { icon: 'check', variant: 'primary', onClick: (e) => save(e.currentTarget, close) })],
  });
  syncPlan();
}
