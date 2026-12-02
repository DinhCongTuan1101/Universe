/** Bảng giờ học theo tiết (Class Periods): tiết 1 học buổi nào, từ mấy giờ đến mấy giờ. */
import prisma from '../config/database.js';
import { badRequest } from '../utils/errors.js';

async function getAll() {
  return prisma.classPeriod.findMany({ orderBy: { periodNumber: 'asc' } });
}

/** Lưu lại toàn bộ bảng tiết học: thêm/sửa các tiết gửi lên, xóa các tiết không còn trong danh sách. */
async function replaceAll(periods) {
  const numbers = periods.map((p) => p.periodNumber);
  if (new Set(numbers).size !== numbers.length) throw badRequest('Số tiết bị trùng');
  for (const p of periods) {
    if (p.startTime && p.endTime && p.startTime >= p.endTime) {
      throw badRequest(`Tiết ${p.periodNumber}: giờ kết thúc phải sau giờ bắt đầu`);
    }
  }

  const saveCommands = periods.map((p) => {
    const data = { shift: p.shift, startTime: p.startTime ?? null, endTime: p.endTime ?? null };
    // upsert: có rồi thì cập nhật, chưa có thì tạo mới
    return prisma.classPeriod.upsert({
      where: { periodNumber: p.periodNumber },
      create: { periodNumber: p.periodNumber, ...data },
      update: data,
    });
  });
  // $transaction: hoặc tất cả lệnh thành công, hoặc không lệnh nào được lưu
  await prisma.$transaction([prisma.classPeriod.deleteMany({ where: { periodNumber: { notIn: numbers } } }), ...saveCommands]);
  return getAll();
}

export const ClassPeriodModel = { getAll, replaceAll };
