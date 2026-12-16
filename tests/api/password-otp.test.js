/**
 * Quên mật khẩu bằng mã OTP qua email (database thật, "bưu điện" giả – KHÔNG gửi email thật).
 * Kiểm tra: không lộ email có tài khoản hay không, chỉ lưu hash, hết hạn, dùng 1 lần, giới hạn nhập sai /
 * gửi lại / theo email / theo IP, mã mới hủy mã cũ, bắt buộc bước OTP, SMTP lỗi, tài khoản bị khóa.
 * Tự động BỎ QUA nếu chưa kết nối được MySQL.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { prisma, client, registeredUser, cleanup, dbAvailable, waitFor, RUN } from '../helpers.js';
import config from '../../config/index.js';
import { useTransport } from '../../utils/mailer.js';
import { PasswordResetModel, OTP_RULES } from '../../models/passwordResetModel.js';

let ok = false;
const sent = [];
const fakeMail = { sendMail: async (message) => sent.push(message) };

test.before(async () => {
  ok = await dbAvailable();
});
test.after(async () => {
  useTransport(null);
  if (ok) await cleanup();
  await prisma.$disconnect();
});
test.beforeEach(() => useTransport(fakeMail));

const need = (t) => {
  if (!ok) {
    t.skip('Chưa kết nối được MySQL – cấu hình DATABASE_URL và chạy "npm run db:deploy"');
    return false;
  }
  return true;
};

const FORGOT = '/api/v1/auth/forgot-password';
const RESET = '/api/v1/auth/forgot-password/reset';
const OLD_PASSWORD = 'Passw0rd!x';
const latestReset = (userId) => prisma.passwordReset.findFirst({ where: { userId }, orderBy: { id: 'desc' } });
const mailsTo = (email) => sent.filter((m) => m.to === email);
const otpOf = (mail) => mail.text.match(/\b(\d{6})\b/)[1];
const wrongOf = (otp) => String((Number(otp) + 1) % 10 ** 6).padStart(6, '0');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Gửi mã cho email và chờ email (giả) tới nơi. Trả về { res, otp }. */
async function requestOtp(guest, email, mailIndex = mailsTo(email).length) {
  const res = await guest.post(FORGOT, { email });
  const mail = await waitFor(() => mailsTo(email)[mailIndex]);
  return { res, otp: otpOf(mail) };
}

/** Chờ hàng OTP đã được đánh dấu gửi email xong. */
const emailedRow = (userId) =>
  waitFor(async () => {
    const r = await latestReset(userId);
    return r?.emailed ? r : null;
  });

async function canLogin(email, password) {
  return (await (await client()).post('/api/v1/auth/login', { email, password })).status === 200;
}

test('Gửi mã: email có/không có tài khoản trả cùng phản hồi; chỉ email có tài khoản nhận thư; chỉ lưu hash', async (t) => {
  if (!need(t)) return;
  const user = await registeredUser('otp-send');
  const locked = await registeredUser('otp-locked');
  await prisma.user.update({ where: { id: locked.user.id }, data: { isActive: false } });
  const ghostEmail = `${RUN}.khong-co@test.universe`;

  const unknown = await (await client()).post(FORGOT, { email: ghostEmail });
  const inactive = await (await client()).post(FORGOT, { email: locked.email });
  const { res: known, otp } = await requestOtp(await client(), user.email);

  for (const r of [unknown, inactive]) {
    assert.equal(r.status, known.status);
    assert.equal(r.body.message, known.body.message);
    assert.deepEqual(r.body.data, known.body.data);
  }
  assert.deepEqual(known.body.data, { expiresInSec: 300, resendAfterSec: 60, digits: 6 });
  assert.ok(!JSON.stringify(known.body).includes(otp), 'API không bao giờ trả mã OTP');
  assert.match(otp, /^\d{6}$/);

  // Email không tồn tại / tài khoản bị khóa => không gửi thư, không tạo yêu cầu
  await sleep(400);
  assert.equal(mailsTo(ghostEmail).length, 0);
  assert.equal(mailsTo(locked.email).length, 0);
  assert.equal(await prisma.passwordReset.count({ where: { userId: locked.user.id } }), 0);

  // Database chỉ lưu HMAC(muối + mã), không lưu mã gốc
  const row = await emailedRow(user.user.id);
  assert.equal(row.status, 'ISSUED');
  assert.equal(row.otpHash.length, 64);
  assert.equal(row.otpSalt.length, 32);
  assert.notEqual(row.otpHash, otp);
  const expected = crypto.createHmac('sha256', config.session.secret).update(`${row.otpSalt}:${otp}`).digest('hex');
  assert.equal(row.otpHash, expected);
  assert.equal(row.tokenHash, null);
  const ttl = row.expiresAt.getTime() - Date.now();
  assert.ok(ttl > 4 * 60 * 1000 && ttl <= 5 * 60 * 1000, 'mã hết hạn sau 5 phút');
});

test('Bắt buộc bước OTP: không đổi được mật khẩu chỉ bằng email hay gọi thẳng API; phiên khác không dùng được mã', async (t) => {
  if (!need(t)) return;
  const user = await registeredUser('otp-direct');
  const owner = await client();
  const { otp } = await requestOtp(owner, user.email);

  // Gọi thẳng API (không qua bước gửi mã trên phiên này), kèm cả email lẫn mã đúng => vẫn bị từ chối
  const attacker = await client();
  const direct = await attacker.post(RESET, { email: user.email, otp, newPassword: 'HackerPass1' });
  assert.equal(direct.status, 400);
  assert.equal(direct.body.code, 'OTP_SESSION_MISSING');
  assert.equal((await attacker.post(RESET, { email: user.email, newPassword: 'HackerPass1' })).status, 422, 'thiếu mã => 422');
  assert.ok(await canLogin(user.email, OLD_PASSWORD), 'mật khẩu chưa đổi');

  // Mã sai định dạng => 422, không tính là một lần nhập sai
  assert.equal((await owner.post(RESET, { otp: '12ab56', newPassword: 'MoiDoiPass9' })).status, 422);
  // Mã đúng nhưng mật khẩu yếu => 422, mã vẫn còn dùng được
  assert.equal((await owner.post(RESET, { otp, newPassword: '123' })).status, 422);
  const row = await latestReset(user.user.id);
  assert.equal(row.status, 'ISSUED');
  assert.equal(row.otpAttempts, 0);
});

test('Nhập sai: đếm số lần, báo số lần còn lại, khóa mã sau 5 lần; mã đã khóa không dùng lại được', async (t) => {
  if (!need(t)) return;
  const user = await registeredUser('otp-wrong');
  const guest = await client();
  const { otp } = await requestOtp(guest, user.email);
  await emailedRow(user.user.id);
  const wrong = wrongOf(otp);

  for (let i = 1; i < OTP_RULES.maxAttempts; i += 1) {
    const r = await guest.post(RESET, { otp: wrong, newPassword: 'MoiDoiPass9' });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'OTP_INVALID');
    assert.match(r.body.message, new RegExp(`Còn ${OTP_RULES.maxAttempts - i} lần thử`));
    assert.equal((await latestReset(user.user.id)).otpAttempts, i);
  }
  const last = await guest.post(RESET, { otp: wrong, newPassword: 'MoiDoiPass9' });
  assert.equal(last.status, 429);
  assert.equal(last.body.code, 'OTP_LOCKED');
  const row = await latestReset(user.user.id);
  assert.equal(row.status, 'CANCELLED');
  assert.equal(row.otpHash, null);

  // Mã đúng cũng không dùng được nữa – trên phiên này...
  assert.equal((await guest.post(RESET, { otp, newPassword: 'MoiDoiPass9' })).body.code, 'OTP_LOCKED');
  // ...lẫn trên phiên khác (gửi lại ngay bị chặn vì chưa hết 60 giây => không có mã mới, mã cũ đã hủy)
  const other = await client();
  assert.equal((await other.post(FORGOT, { email: user.email })).status, 200);
  const retry = await other.post(RESET, { otp, newPassword: 'MoiDoiPass9' });
  assert.equal(retry.body.code, 'OTP_INVALID');
  assert.ok(await canLogin(user.email, OLD_PASSWORD), 'mật khẩu chưa đổi');
});

test('Mã đúng: đổi mật khẩu, đăng xuất mọi phiên, mã chỉ dùng 1 lần; tài khoản bị khóa thì không đổi được', async (t) => {
  if (!need(t)) return;
  const user = await registeredUser('otp-ok');
  assert.ok((await prisma.userSession.count({ where: { userId: user.user.id } })) > 0);
  const guest = await client();
  const { otp } = await requestOtp(guest, user.email);
  await emailedRow(user.user.id);

  const done = await guest.post(RESET, { otp, newPassword: 'MoiDoiPass9' });
  assert.equal(done.status, 200);
  assert.ok(String(done.headers['set-cookie'] || '').includes(`${config.session.cookieName}=;`), 'xóa cookie phiên');
  const row = await latestReset(user.user.id);
  assert.equal(row.status, 'USED');
  assert.equal(row.otpHash, null);
  assert.ok(row.usedAt);
  // Khi test, session lưu trong RAM nên kiểm tra bảng UserSession (khi chạy thật, bảng sessions cũng bị xóa)
  assert.equal(await prisma.userSession.count({ where: { userId: user.user.id } }), 0, 'mọi phiên đăng nhập bị thu hồi');
  assert.ok(await canLogin(user.email, 'MoiDoiPass9'));
  assert.ok(!(await canLogin(user.email, OLD_PASSWORD)));

  // Dùng lại mã: phiên cũ đã bị hủy; phiên khác cũng không dùng được
  assert.notEqual((await guest.post(RESET, { otp, newPassword: 'KhacNua123' })).status, 200);
  assert.equal((await (await client()).post(RESET, { otp, newPassword: 'KhacNua123' })).body.code, 'OTP_SESSION_MISSING');
  const again = await client();
  await again.post(FORGOT, { email: user.email }); // bị chặn 60 giây => không có mã mới
  assert.equal((await again.post(RESET, { otp, newPassword: 'KhacNua123' })).body.code, 'OTP_INVALID');
  assert.ok(await canLogin(user.email, 'MoiDoiPass9'));

  // Tài khoản bị khóa sau khi nhận mã => mã không còn dùng được
  const lockedUser = await registeredUser('otp-ok-locked');
  const g2 = await client();
  const { otp: otp2 } = await requestOtp(g2, lockedUser.email);
  await prisma.user.update({ where: { id: lockedUser.user.id }, data: { isActive: false } });
  assert.equal((await g2.post(RESET, { otp: otp2, newPassword: 'MoiDoiPass9' })).body.code, 'OTP_INVALID');
  assert.equal((await latestReset(lockedUser.user.id)).status, 'ISSUED');
});

test('Gửi lại: phải chờ 60 giây (phản hồi giống nhau mọi email); mã mới vô hiệu hóa mã cũ', async (t) => {
  if (!need(t)) return;
  const user = await registeredUser('otp-resend');
  const guest = await client();
  const { otp: first } = await requestOtp(guest, user.email);
  const row1 = await emailedRow(user.user.id);

  // Gửi lại ngay trên cùng phiên => 429 kèm số giây phải chờ; email không tồn tại cũng y hệt
  const wait = await guest.post(FORGOT, { email: user.email });
  assert.equal(wait.status, 429);
  assert.equal(wait.body.code, 'OTP_RESEND_WAIT');
  assert.ok(wait.body.data.resendAfterSec > 0 && wait.body.data.resendAfterSec <= 60);
  const ghost = await client();
  const ghostEmail = `${RUN}.ghost-resend@test.universe`;
  await ghost.post(FORGOT, { email: ghostEmail });
  const ghostWait = await ghost.post(FORGOT, { email: ghostEmail });
  assert.equal(ghostWait.status, wait.status);
  assert.equal(ghostWait.body.code, wait.body.code);
  assert.equal(await prisma.passwordReset.count({ where: { userId: user.user.id } }), 1);

  // Hết 60 giây (giả lập bằng cách lùi thời điểm tạo) => gửi mã mới, mã cũ bị hủy
  await prisma.passwordReset.update({ where: { id: row1.id }, data: { createdAt: new Date(Date.now() - 61 * 1000) } });
  const fresh = await client();
  const { otp: second } = await requestOtp(fresh, user.email, 1);
  assert.equal((await prisma.passwordReset.findUnique({ where: { id: row1.id } })).status, 'CANCELLED');
  if (second !== first) {
    assert.equal((await guest.post(RESET, { otp: first, newPassword: 'MoiDoiPass9' })).body.code, 'OTP_INVALID');
    assert.equal((await fresh.post(RESET, { otp: first, newPassword: 'MoiDoiPass9' })).body.code, 'OTP_INVALID');
  }
  await emailedRow(user.user.id);
  assert.equal((await fresh.post(RESET, { otp: second, newPassword: 'MoiDoiPass9' })).status, 200);
});

test('Giới hạn gửi mã theo email (5 mã/giờ) và theo IP (20 yêu cầu/giờ)', async (t) => {
  if (!need(t)) return;
  const user = await registeredUser('otp-hourly');
  const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000);
  await prisma.passwordReset.createMany({
    data: Array.from({ length: OTP_RULES.maxSendsPerHour }, () => ({ userId: user.user.id, status: 'CANCELLED', createdAt: tenMinutesAgo })),
  });
  const r = await (await client()).post(FORGOT, { email: user.email });
  assert.equal(r.status, 200, 'vẫn trả thông báo chung');
  await sleep(500);
  assert.equal(mailsTo(user.email).length, 0, 'vượt giới hạn theo email => không gửi thư');
  assert.equal(await prisma.passwordReset.count({ where: { userId: user.user.id } }), OTP_RULES.maxSendsPerHour);

  // Theo IP (gọi Model trực tiếp với một IP giả để không ảnh hưởng các test khác)
  const ip = `198.51.100.${Math.floor(Math.random() * 200) + 20}`;
  const filler = await registeredUser('otp-ip-filler');
  await prisma.passwordReset.createMany({
    data: Array.from({ length: OTP_RULES.maxSendsPerIpPerHour }, () => ({ userId: filler.user.id, status: 'CANCELLED', requestIp: ip, createdAt: tenMinutesAgo })),
  });
  const target = await registeredUser('otp-ip-target');
  assert.equal(await PasswordResetModel.request(target.email, ip), 'throttled');
  assert.equal(mailsTo(target.email).length, 0);
  assert.equal(await PasswordResetModel.request(target.email, '198.51.100.250'), 'emailed', 'IP khác vẫn gửi được');
});

test('Mã hết hạn: hết hạn trong database hoặc quá 5 phút trên phiên => không đổi được mật khẩu', async (t) => {
  if (!need(t)) return;
  const user = await registeredUser('otp-expired');
  const guest = await client();
  const { otp } = await requestOtp(guest, user.email);
  const row = await emailedRow(user.user.id);

  await prisma.passwordReset.update({ where: { id: row.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
  assert.equal((await guest.post(RESET, { otp, newPassword: 'MoiDoiPass9' })).body.code, 'OTP_INVALID');
  await prisma.passwordReset.update({ where: { id: row.id }, data: { expiresAt: new Date(Date.now() + 60 * 1000) } });

  // Đồng hồ nhảy tới 6 phút sau => phiên báo hết hạn rõ ràng
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 6 * 60 * 1000 });
  const expired = await guest.post(RESET, { otp, newPassword: 'MoiDoiPass9' });
  t.mock.timers.reset();
  assert.equal(expired.status, 400);
  assert.equal(expired.body.code, 'OTP_EXPIRED');
  assert.ok(await canLogin(user.email, OLD_PASSWORD));
});

test('SMTP lỗi: phản hồi chung, không lộ mã ở API/log, yêu cầu chuyển cho Admin; danh sách Admin không có hash', async (t) => {
  if (!need(t)) return;
  const admin = await registeredUser('otp-admin');
  await prisma.user.update({ where: { id: admin.user.id }, data: { role: 'ADMIN' } });
  const user = await registeredUser('otp-smtp');
  const tried = [];
  useTransport({
    sendMail: async (message) => {
      tried.push(message);
      throw new Error('Kết nối SMTP thất bại (giả lập)');
    },
  });
  const logs = [];
  const capture = (...args) => logs.push(args.join(' '));
  t.mock.method(console, 'error', capture);
  t.mock.method(console, 'warn', capture);

  const res = await (await client()).post(FORGOT, { email: user.email });
  assert.equal(res.status, 200);
  assert.match(res.body.message, /Nếu email đã được đăng ký/);
  const pending = await waitFor(async () => {
    const r = await latestReset(user.user.id);
    return r?.status === 'PENDING' ? r : null;
  });
  const otp = otpOf(tried[0]);
  assert.ok(!JSON.stringify(res.body).includes(otp));
  assert.equal(pending.otpHash, null, 'mã đã gửi lỗi bị hủy');
  assert.ok(logs.some((l) => l.includes('Không gửi được email mã OTP')), 'ghi lỗi ở server');
  assert.ok(logs.every((l) => !l.includes(otp)), 'log không chứa mã OTP');

  const notes = await waitFor(async () => {
    const items = (await admin.get('/api/v1/notifications')).body.data.items;
    return items.some((n) => n.type === 'admin.password_reset') ? items : null;
  });
  assert.ok(notes.length);

  // Danh sách của Admin: không bao giờ trả hash/muối; hàng OTP còn hiệu lực ghi rõ method
  useTransport(fakeMail);
  const okUser = await registeredUser('otp-admin-list');
  await requestOtp(await client(), okUser.email);
  await emailedRow(okUser.user.id);
  const list = (await admin.get('/api/v1/admin/password-resets?pageSize=100')).body.data.items;
  assert.ok(list.length);
  for (const item of list) {
    assert.equal(item.otpHash, undefined);
    assert.equal(item.otpSalt, undefined);
    assert.equal(item.tokenHash, undefined);
  }
  assert.equal(list.find((i) => i.user.id === okUser.user.id).method, 'OTP');
});
