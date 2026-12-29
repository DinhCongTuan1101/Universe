/**
 * Hộp thoại "Xếp lịch làm" / "Xếp giờ ôn" cho MỌI công việc của UniTask (dùng cả ở UniSchedule):
 *   1. Người dùng nhập tổng thời lượng, độ dài mỗi phiên, khung giờ mỗi ngày (và hạn chót nếu việc chưa có)
 *   2. GET /tasks/:id/schedule-suggestions => các phiên đề xuất + lý do + giờ bận đã tránh (CHƯA lưu gì)
 *   3. Hoặc tự chọn ngày + giờ bắt đầu/kết thúc (giờ Việt Nam) – dùng khi không tìm được giờ trống tự động
 *   4. Người dùng bỏ bớt / đổi giờ từng phiên rồi bấm Lưu => POST /tasks/:id/work-sessions
 *      (server kiểm tra lại toàn bộ; một phiên không còn trống => không lưu phiên nào)
 * Phiên là việc con của công việc: công việc gốc GIỮ NGUYÊN hạn chót.
 * Không dùng AI: mọi đề xuất đều tính từ lịch học và công việc trong database.
 */
import { h, icon, btn, append } from '../core/dom.js';
import { api } from '../core/api.js';
import { toast, showError, modal, select, field, withLoading } from '../core/ui.js';
import { fmtDayLabel, fmtDateTime, toLocalInput, fromLocalInput } from '../core/format.js';

const WINDOWS = [
  { value: '19:00-22:00', label: 'Buổi tối (19:00–22:00)' },
  { value: '13:00-17:30', label: 'Buổi chiều (13:00–17:30)' },
  { value: '07:00-11:30', label: 'Buổi sáng (07:00–11:30)' },
  { value: '07:00-22:00', label: 'Cả ngày (07:00–22:00)' },
];
const STATUS_TONE = { OK: 'success', NOT_ENOUGH_TIME: 'warning', MISSING_PERIOD_TIMES: 'warning', DEADLINE_PASSED: 'danger' };
const MS_PER_MINUTE = 60 * 1000;

const minutesText = (minutes) => (minutes >= 60 ? `${Math.floor(minutes / 60)} giờ${minutes % 60 ? ` ${minutes % 60} phút` : ''}` : `${minutes} phút`);

/** Ngày hôm nay theo giờ Việt Nam (YYYY-MM-DD), không phụ thuộc múi giờ của máy */
export function todayVn() {
  return new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
}

/**
 * Ngày + giờ theo giờ Việt Nam => ISO. Giờ kết thúc "00:00" (hoặc trước giờ bắt đầu = 00:00) nghĩa là 24:00 cùng ngày.
 * @returns {{ startAt: string, endAt: string, minutes: number } | { error: string }}
 */
export function vnRange(date, start, end) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') || !/^\d{2}:\d{2}$/.test(start || '') || !/^\d{2}:\d{2}$/.test(end || '')) return { error: 'Chọn đủ ngày, giờ bắt đầu và giờ kết thúc' };
  const startAt = new Date(`${date}T${start}:00+07:00`);
  let endAt = new Date(`${date}T${end}:00+07:00`);
  if (end === '00:00') endAt = new Date(endAt.getTime() + 24 * 60 * MS_PER_MINUTE); // 24:00
  const minutes = Math.round((endAt - startAt) / MS_PER_MINUTE);
  if (minutes <= 0) return { error: 'Giờ kết thúc phải sau giờ bắt đầu (trong cùng ngày)' };
  if (minutes < 15 || minutes > 240) return { error: 'Mỗi phiên dài từ 15 phút đến 4 giờ' };
  if (startAt <= new Date()) return { error: 'Giờ bắt đầu đã qua' };
  return { startAt: startAt.toISOString(), endAt: endAt.toISOString(), minutes };
}

/**
 * @param {object} task  công việc (cần id, title, dueAt)
 * @param {object} [options]
 *   onSaved(result)  – gọi sau khi lưu thành công (result.created: các phiên vừa tạo)
 *   defaults         – { total, session, perDay } giá trị ban đầu (vd. phiên ôn 60 phút, 1 phiên/ngày)
 *   title            – tiêu đề hộp thoại
 */
export function openWorkSessionDialog(task, { onSaved, defaults = {}, title } = {}) {
  const f = {
    total: h('input', { class: 'input', type: 'number', min: 15, max: 1440, step: 15, value: defaults.total ?? 120 }),
    session: h('input', { class: 'input', type: 'number', min: 15, max: 240, step: 15, value: defaults.session ?? 60 }),
    window: select(WINDOWS, WINDOWS[0].value),
    perDay: select([1, 2, 3, 4].map((n) => ({ value: n, label: `${n} phiên/ngày` })), defaults.perDay ?? 2),
    deadline: h('input', { class: 'input', type: 'datetime-local', value: toLocalInput(task.dueAt), disabled: Boolean(task.dueAt) }),
  };
  // Tự chọn giờ (giờ Việt Nam – khớp với UniSchedule)
  const manual = {
    date: h('input', { class: 'input', type: 'date', min: todayVn(), value: todayVn() }),
    start: h('input', { class: 'input', type: 'time', value: '19:00', step: 300 }),
    end: h('input', { class: 'input', type: 'time', value: '20:00', step: 300 }),
  };
  const deadlineHint = task.dueAt ? 'Hạn chót của công việc – mọi phiên phải kết thúc trước giờ này (hạn chót không bị thay đổi).' : 'Công việc chưa có hạn chót. Nhập để chỉ xếp trước hạn (hạn sẽ được lưu vào công việc khi bạn xác nhận); bỏ trống => tìm trong 14 ngày tới.';
  const out = h('div', { class: 'mt-16' });
  const rowsBox = h('div');
  let suggestion = null; // kết quả tìm giờ trống gần nhất
  let rows = []; // các phiên đang xem trước: { session, cb, start, manual }
  let deadlineSent = null;

  const m = modal({
    title: title || `Xếp lịch làm: ${task.title}`,
    icon: 'calendar',
    size: 'wide',
    body: [
      h('div', { class: 'form-grid' }, field('Tổng thời lượng cần làm (phút)', f.total), field('Mỗi phiên tối đa (phút)', f.session), field('Khung giờ mỗi ngày', f.window), field('Số phiên mỗi ngày', f.perDay), field('Hạn chót', f.deadline, { className: 'span-2', hint: deadlineHint })),
      out,
      h(
        'details',
        { class: 'card card-pad mt-16 manual-slot' },
        h('summary', { class: 'small bold' }, icon('edit', { size: 14 }), ' Tự chọn ngày và giờ (giờ Việt Nam)'),
        h('div', { class: 'form-grid mt-8' }, field('Ngày', manual.date), field('Bắt đầu', manual.start), field('Kết thúc', manual.end, { hint: '00:00 = hết ngày (24:00).' })),
        h('div', { class: 'row mt-8' }, btn('Thêm phiên này', { icon: 'plus', size: 'sm', onClick: addManual }), h('span', { class: 'tiny muted' }, 'Khi lưu, server kiểm tra lại trùng buổi học, phiên đã xếp và hạn chót. Ngày có buổi học chưa cấu hình giờ tiết sẽ bị từ chối.'))
      ),
      rowsBox,
    ],
    footer: (close) => [btn('Đóng', { onClick: () => close() }), btn('Tìm giờ trống', { icon: 'search', variant: 'soft', onClick: (e) => withLoading(e.currentTarget, search) }), btn('Lưu các phiên đã chọn', { icon: 'check', variant: 'primary', onClick: (e) => withLoading(e.currentTarget, save) })],
  });

  async function search() {
    const [windowStart, windowEnd] = f.window.value.split('-');
    deadlineSent = !task.dueAt && f.deadline.value ? fromLocalInput(f.deadline.value) : null;
    const params = new URLSearchParams({ totalMinutes: f.total.value, sessionMinutes: f.session.value, windowStart, windowEnd, perDay: f.perDay.value });
    if (deadlineSent) params.set('deadline', deadlineSent);
    try {
      suggestion = await api.get(`/tasks/${task.id}/schedule-suggestions?${params}`);
      // Kết quả mới thay các phiên đề xuất cũ; phiên tự chọn vẫn giữ
      rows = [
        ...rows.filter((row) => row.manual),
        ...suggestion.sessions.map((session) => ({
          session,
          cb: h('input', { type: 'checkbox', checked: true }),
          start: h('input', { class: 'input sm', type: 'datetime-local', value: toLocalInput(session.startAt), title: 'Đổi giờ bắt đầu (giữ nguyên thời lượng)' }),
        })),
      ];
      renderSuggestion();
      renderRows();
    } catch (err) {
      showError(err);
    }
  }

  function addManual() {
    const range = vnRange(manual.date.value, manual.start.value, manual.end.value);
    if (range.error) return toast.error(range.error);
    if (task.dueAt && new Date(range.endAt) > new Date(task.dueAt)) return toast.error(`Phiên phải kết thúc trước hạn chót ${fmtDateTime(task.dueAt)}`);
    const endLabel = manual.end.value === '00:00' ? '24:00' : manual.end.value;
    rows.unshift({ manual: true, session: { date: manual.date.value, start: manual.start.value, end: endLabel, startAt: range.startAt, endAt: range.endAt, minutes: range.minutes, reason: 'Bạn tự chọn – server kiểm tra trùng lịch khi lưu' }, cb: h('input', { type: 'checkbox', checked: true }), start: null });
    renderRows();
  }

  function renderSuggestion() {
    const r = suggestion;
    const deadlineText = r.deadline ? `Hạn chót ${fmtDateTime(r.deadline)}` : 'Không có hạn chót';
    // append của dom.js bỏ qua null (replaceChildren gốc sẽ in chữ "null")
    out.replaceChildren();
    append(out, [
      h('div', { class: 'row wrap mb-8' }, h('span', { class: `badge ${STATUS_TONE[r.status] || ''}` }, `Đã xếp ${minutesText(r.plannedMinutes)} / ${minutesText(r.input.totalMinutes)}`), h('span', { class: 'badge' }, deadlineText)),
      ...r.notes.map((note) => h('div', { class: `alert ${r.status === 'OK' ? 'info' : 'warning'} mb-8` }, icon(r.status === 'OK' ? 'info' : 'alert'), note)),
      !r.sessions.length && r.status !== 'DEADLINE_PASSED' ? h('div', { class: 'alert info mb-8' }, icon('info'), h('div', { class: 'small' }, 'Không có đề xuất tự động. Bạn có thể mở "Tự chọn ngày và giờ" bên dưới để chọn giờ vào ngày kiểm tra được trùng lịch, hoặc đóng hộp thoại để giữ task ở trạng thái chưa xếp giờ.')) : null,
      h('details', { class: 'mb-8' }, h('summary', { class: 'small bold' }, 'Cách UniVerse chọn giờ'), h('ul', { class: 'small muted' }, r.rules.map((rule) => h('li', {}, rule)))),
      r.earlierDeadlines.length
        ? h('div', { class: 'alert info mb-8' }, icon('info'), h('div', { class: 'small' }, h('b', {}, 'Việc có hạn sớm hơn: '), r.earlierDeadlines.map((item, i) => [i ? '; ' : '', h('a', { href: `/tasks?open=${item.id}` }, item.title), ` (${fmtDateTime(item.dueAt)}${item.hasSessions ? ', đã có phiên làm' : ', chưa xếp lịch'})`])))
        : null,
      r.excluded.length ? h('details', { class: 'mb-8' }, h('summary', { class: 'small bold' }, `Giờ bận đã tránh (${r.excluded.length})`), h('ul', { class: 'small muted' }, r.excluded.slice(0, 40).map((item) => h('li', {}, `${fmtDayLabel(item.date)} ${item.start}–${item.end}: ${item.label}`)))) : null,
      r.existingSessions.length ? h('details', {}, h('summary', { class: 'small bold' }, `Phiên đã xếp trước đó (${r.existingSessions.length})`), h('ul', { class: 'small muted' }, r.existingSessions.map((s) => h('li', {}, `${fmtDateTime(s.startAt)}–${fmtDateTime(s.dueAt).slice(-5)} · ${s.title}`)))) : null,
    ]);
  }

  function renderRows() {
    rowsBox.replaceChildren();
    append(rowsBox, [
      rows.length ? h('div', { class: 'section-title mt-16' }, `Phiên sẽ lưu (${rows.length}) – bỏ chọn hoặc đổi giờ trước khi lưu`) : null,
      ...rows.map(({ session, cb, start, manual: isManual }) =>
        h(
          'div',
          { class: 'card card-pad mb-8 row', style: { alignItems: 'flex-start' } },
          cb,
          h('div', { class: 'grow' }, h('div', { class: 'small bold' }, `${fmtDayLabel(session.date)} · ${session.start}–${session.end} (${minutesText(session.minutes)})`, isManual ? h('span', { class: 'badge info', style: { marginLeft: '6px' } }, 'Tự chọn') : null), h('div', { class: 'tiny muted' }, session.reason)),
          start
        )
      ),
    ]);
  }

  async function save() {
    const chosen = rows.filter((row) => row.cb.checked);
    if (!chosen.length) return toast.error(rows.length ? 'Chọn ít nhất 1 phiên' : 'Bấm "Tìm giờ trống" hoặc tự chọn giờ để có phiên trước khi lưu');
    const sessions = [];
    for (const row of chosen) {
      if (row.manual) {
        sessions.push({ startAt: row.session.startAt, endAt: row.session.endAt });
        continue;
      }
      const startAt = new Date(row.start.value);
      if (Number.isNaN(startAt.getTime())) return toast.error('Giờ bắt đầu không hợp lệ');
      sessions.push({ startAt: startAt.toISOString(), endAt: new Date(startAt.getTime() + row.session.minutes * MS_PER_MINUTE).toISOString() });
    }
    try {
      const body = { sessions };
      if (deadlineSent) body.deadline = deadlineSent;
      const r = await api.post(`/tasks/${task.id}/work-sessions`, body);
      toast(`Đã xếp ${r.created.length} phiên`);
      m.close();
      onSaved?.(r);
    } catch (err) {
      showError(err); // 409: một phiên không còn trống => không phiên nào được lưu, người dùng tìm lại
    }
  }
}
