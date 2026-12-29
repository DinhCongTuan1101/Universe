/**
 * Kiểm thử thuần (không cần database): quy tắc "đã chọn xếp lịch thì phải có giờ" của API tạo task ôn,
 * và các mốc giờ Việt Nam (UTC+7) sát nửa đêm dùng để vẽ phiên lên UniSchedule.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateCreateReviewTasks } from '../../middlewares/validators/studyValidator.js';
import { validateUnscheduledReviews } from '../../middlewares/validators/scheduleValidator.js';
import { toVnParts, vnDateTime, addDays } from '../../utils/freeTime.js';

/** Chạy middleware validate với body/query cho trước => null nếu hợp lệ, ngược lại là lỗi zod */
function run(middleware, source, value) {
  const req = { [source]: value };
  let error = null;
  middleware(req, {}, (err) => (error = err || null));
  return { error, req };
}
const item = (extra) => ({ quizSetId: 1, topic: 'Định tuyến', ...extra });
const body = (...items) => ({ items });

test('plan SLOT/MANUAL bắt buộc có startAt + dueAt – không âm thầm lưu task "đã chọn xếp lịch" mà thiếu giờ', () => {
  for (const plan of ['SLOT', 'MANUAL']) {
    assert.ok(run(validateCreateReviewTasks, 'body', body(item({ plan }))).error, `${plan} thiếu cả hai giờ`);
    assert.ok(run(validateCreateReviewTasks, 'body', body(item({ plan, startAt: '2027-03-10T12:00:00Z' }))).error, `${plan} thiếu giờ kết thúc`);
    assert.equal(run(validateCreateReviewTasks, 'body', body(item({ plan, startAt: '2027-03-10T12:00:00Z', dueAt: '2027-03-10T13:00:00Z' }))).error, null);
  }
  // Chưa xếp giờ: được có hạn ôn, KHÔNG được kèm giờ bắt đầu
  assert.equal(run(validateCreateReviewTasks, 'body', body(item({ plan: 'NONE' }))).error, null);
  assert.equal(run(validateCreateReviewTasks, 'body', body(item({ plan: 'NONE', dueAt: '2027-03-10T13:00:00Z' }))).error, null);
  assert.ok(run(validateCreateReviewTasks, 'body', body(item({ plan: 'NONE', startAt: '2027-03-10T12:00:00Z', dueAt: '2027-03-10T13:00:00Z' }))).error);
  // Không gửi plan => giữ tương thích ngược với client cũ
  assert.equal(run(validateCreateReviewTasks, 'body', body(item({}))).error, null);
  assert.ok(run(validateCreateReviewTasks, 'body', body(item({ plan: 'LATER' }))).error, 'plan lạ');
  // plan chỉ để kiểm tra – vẫn giữ trong body đã làm sạch cho model đếm đúng
  assert.equal(run(validateCreateReviewTasks, 'body', body(item({ plan: 'NONE' }))).req.body.items[0].plan, 'NONE');
});

test('lọc task ôn chưa xếp giờ: học kỳ / môn là số dương hoặc bỏ trống', () => {
  assert.equal(run(validateUnscheduledReviews, 'query', {}).error, null);
  assert.equal(run(validateUnscheduledReviews, 'query', { semesterId: '', subjectId: '3' }).req.query.subjectId, 3);
  assert.ok(run(validateUnscheduledReviews, 'query', { subjectId: 'abc' }).error);
  assert.ok(run(validateUnscheduledReviews, 'query', { semesterId: '-1' }).error);
});

test('giờ Việt Nam sát nửa đêm: 23:59 và 00:00 thuộc đúng ngày; 24:00 = 00:00 hôm sau', () => {
  const date = '2027-03-10';
  // 23:59 VN = 16:59 UTC cùng ngày; 00:00 VN ngày 11 = 17:00 UTC ngày 10
  assert.equal(vnDateTime(date, 23 * 60 + 59).toISOString(), '2027-03-10T16:59:00.000Z');
  assert.deepEqual(toVnParts('2027-03-10T16:59:00.000Z'), { date: '2027-03-10', minutes: 23 * 60 + 59 });
  assert.deepEqual(toVnParts('2027-03-10T17:00:00.000Z'), { date: '2027-03-11', minutes: 0 });
  assert.equal(vnDateTime(date, 24 * 60).toISOString(), vnDateTime(addDays(date, 1), 0).toISOString());
  // 00:15 VN ngày 11 vẫn là ngày 10 theo UTC => phải đổi về giờ VN trước khi xếp vào ô ngày
  assert.equal(new Date('2027-03-10T17:15:00.000Z').getUTCDate(), 10);
  assert.equal(toVnParts('2027-03-10T17:15:00.000Z').date, '2027-03-11');
  // Cuối tháng / cuối năm
  assert.deepEqual(toVnParts('2026-12-31T17:30:00.000Z'), { date: '2027-01-01', minutes: 30 });
  assert.equal(addDays('2028-02-28', 1), '2028-02-29');
});
