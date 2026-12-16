/**
 * Hộp thoại "Xếp lịch làm" cho MỌI công việc của UniTask:
 *   1. Người dùng nhập tổng thời lượng, độ dài mỗi phiên, khung giờ mỗi ngày (và hạn chót nếu việc chưa có)
 *   2. GET /tasks/:id/schedule-suggestions => các phiên đề xuất + lý do + giờ bận đã tránh (CHƯA lưu gì)
 *   3. Người dùng bỏ bớt / đổi giờ từng phiên rồi bấm Lưu => POST /tasks/:id/work-sessions
 *      (server kiểm tra lại toàn bộ; một phiên không còn trống => không lưu phiên nào)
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

/**
 * @param {object} task  công việc (đã tải chi tiết)
 * @param {object} [options] { onSaved } – gọi sau khi lưu thành công
 */
export function openWorkSessionDialog(task, { onSaved } = {}) {
  const f = {
    total: h('input', { class: 'input', type: 'number', min: 15, max: 1440, step: 15, value: 120 }),
    session: h('input', { class: 'input', type: 'number', min: 15, max: 240, step: 15, value: 60 }),
    window: select(WINDOWS, WINDOWS[0].value),
    perDay: select([1, 2, 3, 4].map((n) => ({ value: n, label: `${n} phiên/ngày` })), 2),
    deadline: h('input', { class: 'input', type: 'datetime-local', value: toLocalInput(task.dueAt), disabled: Boolean(task.dueAt) }),
  };
  const deadlineHint = task.dueAt ? 'Hạn chót của công việc – mọi phiên phải kết thúc trước giờ này.' : 'Công việc chưa có hạn chót. Nhập để chỉ xếp trước hạn (hạn sẽ được lưu vào công việc khi bạn xác nhận); bỏ trống => tìm trong 14 ngày tới.';
  const out = h('div', { class: 'mt-16' });
  let rows = []; // các phiên đang xem trước: { session, cb, start }
  let deadlineSent = null;

  const m = modal({
    title: `Xếp lịch làm: ${task.title}`,
    icon: 'calendar',
    size: 'wide',
    body: [
      h('div', { class: 'form-grid' }, field('Tổng thời lượng cần làm (phút)', f.total), field('Mỗi phiên tối đa (phút)', f.session), field('Khung giờ mỗi ngày', f.window), field('Số phiên mỗi ngày', f.perDay), field('Hạn chót', f.deadline, { className: 'span-2', hint: deadlineHint })),
      out,
    ],
    footer: (close) => [btn('Đóng', { onClick: () => close() }), btn('Tìm giờ trống', { icon: 'search', variant: 'soft', onClick: (e) => withLoading(e.currentTarget, search) }), btn('Lưu các phiên đã chọn', { icon: 'check', variant: 'primary', onClick: (e) => withLoading(e.currentTarget, save) })],
  });

  async function search() {
    const [windowStart, windowEnd] = f.window.value.split('-');
    deadlineSent = !task.dueAt && f.deadline.value ? fromLocalInput(f.deadline.value) : null;
    const params = new URLSearchParams({ totalMinutes: f.total.value, sessionMinutes: f.session.value, windowStart, windowEnd, perDay: f.perDay.value });
    if (deadlineSent) params.set('deadline', deadlineSent);
    try {
      render(await api.get(`/tasks/${task.id}/schedule-suggestions?${params}`));
    } catch (err) {
      showError(err);
    }
  }

  function render(r) {
    rows = r.sessions.map((session) => ({
      session,
      cb: h('input', { type: 'checkbox', checked: true }),
      start: h('input', { class: 'input sm', type: 'datetime-local', value: toLocalInput(session.startAt), title: 'Đổi giờ bắt đầu (giữ nguyên thời lượng)' }),
    }));
    const deadlineText = r.deadline ? `Hạn chót ${fmtDateTime(r.deadline)}` : 'Không có hạn chót';
    // append của dom.js bỏ qua null (replaceChildren gốc sẽ in chữ "null")
    out.replaceChildren();
    append(out, [
      h('div', { class: 'row wrap mb-8' }, h('span', { class: `badge ${STATUS_TONE[r.status] || ''}` }, `Đã xếp ${minutesText(r.plannedMinutes)} / ${minutesText(r.input.totalMinutes)}`), h('span', { class: 'badge' }, deadlineText)),
      ...r.notes.map((note) => h('div', { class: `alert ${r.status === 'OK' ? 'info' : 'warning'} mb-8` }, icon(r.status === 'OK' ? 'info' : 'alert'), note)),
      h('details', { class: 'mb-8' }, h('summary', { class: 'small bold' }, 'Cách UniVerse chọn giờ'), h('ul', { class: 'small muted' }, r.rules.map((rule) => h('li', {}, rule)))),
      rows.length ? h('div', { class: 'section-title' }, `Phiên đề xuất (${rows.length}) – bỏ chọn hoặc đổi giờ trước khi lưu`) : null,
      ...rows.map(({ session, cb, start }) =>
        h(
          'div',
          { class: 'card card-pad mb-8 row', style: { alignItems: 'flex-start' } },
          cb,
          h('div', { class: 'grow' }, h('div', { class: 'small bold' }, `${fmtDayLabel(session.date)} · ${session.start}–${session.end} (${minutesText(session.minutes)})`), h('div', { class: 'tiny muted' }, session.reason)),
          start
        )
      ),
      r.earlierDeadlines.length
        ? h('div', { class: 'alert info mb-8' }, icon('info'), h('div', { class: 'small' }, h('b', {}, 'Việc có hạn sớm hơn: '), r.earlierDeadlines.map((item, i) => [i ? '; ' : '', h('a', { href: `/tasks?open=${item.id}` }, item.title), ` (${fmtDateTime(item.dueAt)}${item.hasSessions ? ', đã có phiên làm' : ', chưa xếp lịch'})`])))
        : null,
      r.excluded.length ? h('details', { class: 'mb-8' }, h('summary', { class: 'small bold' }, `Giờ bận đã tránh (${r.excluded.length})`), h('ul', { class: 'small muted' }, r.excluded.slice(0, 40).map((item) => h('li', {}, `${fmtDayLabel(item.date)} ${item.start}–${item.end}: ${item.label}`)))) : null,
      r.existingSessions.length ? h('details', {}, h('summary', { class: 'small bold' }, `Phiên đã xếp trước đó (${r.existingSessions.length})`), h('ul', { class: 'small muted' }, r.existingSessions.map((s) => h('li', {}, `${fmtDateTime(s.startAt)}–${fmtDateTime(s.dueAt).slice(-5)} · ${s.title}`)))) : null,
    ]);
  }

  async function save() {
    const chosen = rows.filter((row) => row.cb.checked);
    if (!chosen.length) return toast.error(rows.length ? 'Chọn ít nhất 1 phiên' : 'Bấm "Tìm giờ trống" để xem đề xuất trước');
    const sessions = [];
    for (const row of chosen) {
      const startAt = new Date(row.start.value);
      if (Number.isNaN(startAt.getTime())) return toast.error('Giờ bắt đầu không hợp lệ');
      sessions.push({ startAt: startAt.toISOString(), endAt: new Date(startAt.getTime() + row.session.minutes * MS_PER_MINUTE).toISOString() });
    }
    try {
      const body = { sessions };
      if (deadlineSent) body.deadline = deadlineSent;
      const r = await api.post(`/tasks/${task.id}/work-sessions`, body);
      toast(`Đã xếp ${r.created.length} phiên làm`);
      m.close();
      onSaved?.();
    } catch (err) {
      showError(err); // 409: một phiên không còn trống => không phiên nào được lưu, người dùng tìm lại
    }
  }
}
