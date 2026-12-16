/**
 * Tìm khoảng thời gian trống trong ngày – các hàm thuần (không đọc database) để dễ kiểm thử.
 *
 * Quy ước: thời gian trong ngày tính bằng PHÚT kể từ 00:00 theo giờ Việt Nam
 * (UTC+7, Việt Nam không đổi giờ theo mùa). Ví dụ 19:30 => 1170.
 */
const VN_OFFSET_MINUTES = 7 * 60;
const MS_PER_MINUTE = 60 * 1000;

/** 'HH:MM' => số phút. Sai định dạng hoặc để trống => null. */
export function timeToMinutes(text) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text || '');
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

/** Số phút => 'HH:MM' */
export function minutesToTime(minutes) {
  const hours = String(Math.floor(minutes / 60)).padStart(2, '0');
  const mins = String(minutes % 60).padStart(2, '0');
  return `${hours}:${mins}`;
}

/** Cộng n ngày vào ngày dạng 'YYYY-MM-DD' */
export function addDays(isoDate, n) {
  const date = new Date(`${isoDate}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + n);
  return date.toISOString().slice(0, 10);
}

/** Ngày 'YYYY-MM-DD' + số phút (giờ Việt Nam) => đối tượng Date */
export function vnDateTime(isoDate, minutes) {
  const midnightUtc = new Date(`${isoDate}T00:00:00.000Z`).getTime();
  return new Date(midnightUtc + (minutes - VN_OFFSET_MINUTES) * MS_PER_MINUTE);
}

/** Date => { date: 'YYYY-MM-DD', minutes } theo giờ Việt Nam */
export function toVnParts(dateValue) {
  const shifted = new Date(new Date(dateValue).getTime() + VN_OFFSET_MINUTES * MS_PER_MINUTE);
  return {
    date: shifted.toISOString().slice(0, 10),
    minutes: shifted.getUTCHours() * 60 + shifted.getUTCMinutes(),
  };
}

/** Hai khoảng [aStart, aEnd) và [bStart, bEnd) có chồng lên nhau không? */
export function overlaps(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd && bStart < aEnd;
}

/** Làm tròn LÊN tới bội số của step, ví dụ roundUp(1147, 15) = 1155 (19:07 => 19:15). */
export function roundUp(minutes, step) {
  return Math.ceil(minutes / step) * step;
}

/**
 * Tìm các khung trống trong MỘT ngày.
 * @param {object} options
 * @param {Array<{start:number,end:number,label?:string}>} options.busy  khoảng bận (phút), đã cộng thời gian đệm nếu cần
 * @param {number} options.windowStart   đầu khung giờ người dùng chọn (phút)
 * @param {number} options.windowEnd     cuối khung giờ (phút)
 * @param {number} options.duration      thời lượng phiên ôn (phút)
 * @param {number} [options.earliest=0] giờ sớm nhất được bắt đầu (hôm nay: sau giờ hiện tại)
 * @param {number} [options.step=15]    bước dời giờ bắt đầu khi bị trùng
 * @param {number} [options.max=2]      số khung tối đa trả về trong ngày
 * @returns {Array<{start:number,end:number}>}
 */
export function freeSlotsInDay({ busy, windowStart, windowEnd, duration, earliest = 0, step = 15, max = 2 }) {
  const slots = [];
  let start = roundUp(Math.max(windowStart, earliest), step);

  while (start + duration <= windowEnd && slots.length < max) {
    const end = start + duration;
    const blocker = busy.find((item) => overlaps(start, end, item.start, item.end));
    if (blocker) {
      // Trùng => thử lại ngay sau khoảng bận
      start = roundUp(Math.max(start + step, blocker.end), step);
    } else {
      slots.push({ start, end });
      start = end; // khung tiếp theo bắt đầu sau khung vừa chọn, không chồng nhau
    }
  }
  return slots;
}
