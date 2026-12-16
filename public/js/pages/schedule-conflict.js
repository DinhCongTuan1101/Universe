/**
 * Hộp thoại xác nhận khi lịch học mới bị trùng với môn đã có (dùng cho thêm môn, sửa môn, nhập thời khóa biểu).
 *
 * Luồng:
 *   1. Gọi API kiểm tra (không lưu gì). Không trùng => lưu luôn.
 *   2. Trùng => hiện hộp thoại liệt kê môn cũ + ngày/tiết/phòng + dữ liệu bị ảnh hưởng.
 *      - "Không thêm": đóng hộp thoại, KHÔNG gọi API lưu.
 *      - "Xóa môn cũ và thêm môn mới": gọi API lưu kèm danh sách id môn cũ đã hiển thị.
 *   3. Server tự kiểm tra lại. Nếu lịch đã đổi (409) => hiện lại hộp thoại với danh sách mới.
 */
import { h, icon, btn } from '../core/dom.js';
import { modal } from '../core/ui.js';
import { DAY_NAMES, fmtDate, isoWeekday, parseIsoDate } from '../core/format.js';

const MAX_CLASHES_SHOWN = 6;
const MAX_ROUNDS = 3; // tránh vòng lặp vô hạn nếu lịch liên tục thay đổi

function periodText(start, end, room) {
  const periods = start === end ? `tiết ${start}` : `tiết ${start}-${end}`;
  return room ? `${periods}, phòng ${room}` : `${periods}, chưa có phòng`;
}

function clashLine(clash) {
  const day = `${DAY_NAMES[isoWeekday(parseIsoDate(clash.date))]} ${fmtDate(clash.date)}`; // isoWeekday cần Date, không nhận chuỗi
  const newPart = `${clash.newSubjectName ? `"${clash.newSubjectName}"` : 'Môn mới'}: ${periodText(clash.newStartPeriod, clash.newEndPeriod, clash.newRoom)}`;
  const oldPart = `môn cũ: ${periodText(clash.oldStartPeriod, clash.oldEndPeriod, clash.oldRoom)}`;
  return h('li', { class: 'small' }, h('b', {}, day), ` – ${newPart} · ${oldPart}`);
}

/** Mô tả những gì mất và những gì được giữ lại nếu xóa môn cũ. */
function impactBox(impact) {
  const lost = [`toàn bộ ${impact.meetings} buổi học của môn này`];
  if (impact.subjectNote) lost.push('ghi chú của môn');
  if (impact.meetingNotes) lost.push(`ghi chú của ${impact.meetingNotes} buổi học`);

  const kept = [];
  if (impact.tasks) kept.push(`${impact.tasks} công việc`);
  if (impact.notes) kept.push(`${impact.notes} ghi chú UniNote`);
  if (impact.files) kept.push(`${impact.files} tài liệu UniDrive`);
  if (impact.quizSets) kept.push(`${impact.quizSets} bộ câu hỏi`);
  if (impact.workbooks) kept.push(`${impact.workbooks} bảng tính`);

  return h(
    'div',
    { class: 'tiny mt-8' },
    h('div', { class: 'danger-text' }, `Sẽ bị xóa: ${lost.join(', ')}.`),
    kept.length ? h('div', { class: 'muted' }, `Được giữ lại nhưng bỏ liên kết với môn: ${kept.join(', ')}.`) : null
  );
}

function subjectCard(conflict) {
  const shown = conflict.clashes.slice(0, MAX_CLASHES_SHOWN);
  const hidden = conflict.clashes.length - shown.length;
  return h(
    'div',
    { class: 'card card-pad' },
    h('div', { class: 'bold' }, conflict.subjectName, conflict.subjectCode ? h('span', { class: 'muted small' }, ` (${conflict.subjectCode})`) : null),
    h('div', { class: 'tiny muted mb-8' }, `Trùng ${conflict.clashes.length} buổi`),
    h('ul', { style: { margin: 0, paddingLeft: '18px' } }, shown.map(clashLine)),
    hidden > 0 ? h('div', { class: 'tiny muted' }, `… và ${hidden} buổi trùng khác`) : null,
    conflict.impact ? impactBox(conflict.impact) : null
  );
}

/**
 * Hiện hộp thoại trùng lịch.
 * @returns {Promise<boolean>} true = người dùng chọn xóa môn cũ; false = "Không thêm"/đóng hộp thoại
 */
export function showConflictDialog({ newName, conflicts, changed = false, confirmText = 'Xóa môn cũ và thêm môn mới', cancelText = 'Không thêm' }) {
  const intro = changed
    ? 'Lịch học đã thay đổi kể từ lần kiểm tra trước. Chưa có dữ liệu nào bị thay đổi. Danh sách môn trùng mới nhất:'
    : `${newName ? `"${newName}"` : 'Lịch mới'} bị trùng với ${conflicts.length} môn đã có:`;
  const m = modal({
    title: 'Lịch học bị trùng',
    icon: 'alert',
    size: 'wide',
    body: h(
      'div',
      { class: 'col gap-12' },
      h('div', { class: `alert ${changed ? 'warning' : 'danger'}` }, icon('alert'), h('div', { class: 'small' }, intro)),
      conflicts.map(subjectCard),
      h('p', { class: 'small muted' }, 'Chọn "', h('b', {}, cancelText), '" để giữ nguyên lịch cũ. Môn cũ chỉ bị xóa khi bạn bấm "', h('b', {}, confirmText), '".')
    ),
    footer: (close) => [btn(cancelText, { onClick: () => close(false) }), btn(confirmText, { variant: 'danger', icon: 'trash', onClick: () => close(true) })],
  });
  return m.promise.then((value) => value === true);
}

function isScheduleConflictError(err) {
  return err?.status === 409 && (err.code === 'SCHEDULE_CONFLICT' || err.code === 'SCHEDULE_CHANGED') && Array.isArray(err.details?.conflicts);
}

/**
 * Kiểm tra trùng rồi lưu.
 * @param {() => Promise<{conflicts}>} check gọi API kiểm tra (không lưu)
 * @param {(replaceSubjectIds: number[]) => Promise<any>} save gọi API lưu
 * @returns {Promise<any|null>} kết quả lưu, hoặc null nếu người dùng chọn không lưu
 */
export async function saveWithConflictCheck({ check, save, newName, confirmText, cancelText }) {
  const result = await check();
  let conflicts = result.conflicts;
  let changed = false;

  for (let round = 0; round < MAX_ROUNDS; round++) {
    let replaceSubjectIds = [];
    if (conflicts.length) {
      const accepted = await showConflictDialog({ newName, conflicts, changed, confirmText, cancelText });
      if (!accepted) return null; // "Không thêm": không gọi API lưu
      for (const item of conflicts) replaceSubjectIds.push(item.subjectId);
    }
    try {
      return await save(replaceSubjectIds);
    } catch (err) {
      if (!isScheduleConflictError(err)) throw err;
      // Server phát hiện lịch đã đổi => cho người dùng xem lại danh sách mới nhất
      conflicts = err.details.conflicts;
      changed = true;
    }
  }
  throw new Error('Lịch học thay đổi liên tục, hãy tải lại trang rồi thử lại.');
}
