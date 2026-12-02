/**
 * Kết nối MySQL qua Prisma. Các Model import prisma từ đây để đọc/ghi dữ liệu.
 * Chỉ tạo MỘT đối tượng PrismaClient dùng chung, tránh mở quá nhiều kết nối.
 */
import { PrismaClient } from '@prisma/client';
import config from './index.js';

const prisma = new PrismaClient({
  datasources: { db: { url: config.databaseUrl } },
  log: config.isProd ? ['error'] : ['warn', 'error'],
});

/** Gửi thử một câu lệnh SQL. Không kết nối được thì ném lỗi. */
export const checkDatabase = async () => {
  await prisma.$queryRaw`SELECT 1`;
};

export default prisma;
