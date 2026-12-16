/**
 * Xóa một buổi học cụ thể (theo ngày) trên UniSchedule.
 *
 * Luồng:
 *   1. Hiện hộp thoại xác nhận: tên môn, thứ, ngày, tiết học. Nút "Hủy" và "Xóa buổi".
 *   2. "Hủy" hoặc đóng hộp thoại => KHÔNG gọi API, dữ liệu giữ nguyên.
 *   3. "Xóa buổi" => gọi API xóa đúng buổi đó. Lịch lặp, môn học và các buổi khác giữ nguyên.
 *
 * Phần quyết định (confirmAndDeleteMeeting) không đụng tới DOM nên kiểm thử được bằng node:test.
 */
import { DAY_NAMES, fmtDate, isoWeekday, parseIsoDate, periodLabel } from '../core/format.js';

/** Thông tin hiển thị trong hộp thoại xác nhận. */
export function describeMeeting(meeting) {
  return {
    subjectName: meeting.subject.name,
    weekday: DAY_NAMES[isoWeekday(parseIsoDate(meeting.date))], // isoWeekday cần Date, không nhận chuỗi
    date: fmtDate(meeting.date),
    periods: periodLabel(meeting.startPeriod, meeting.endPeriod),
  };
}

/**
 * Hỏi xác nhận rồi mới xóa.
 * @param {object} meeting  buổi học (từ GET /schedules/meetings/:id)
 * @param {{ confirm: (info) => Promise<boolean>, remove: (id) => Promise<any> }} actions
 * @returns kết quả API khi đã xóa; null khi người dùng hủy hoặc đóng hộp thoại
 */
export async function confirmAndDeleteMeeting(meeting, { confirm, remove }) {
  const confirmed = await confirm(describeMeeting(meeting));
  if (confirmed !== true) return null;
  return remove(meeting.id);
}
