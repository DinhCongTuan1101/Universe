/**
 * Xóa một buổi học – bước xác nhận ở frontend (logic thuần, không cần trình duyệt hay database).
 * Quy tắc: chỉ gọi API xóa khi người dùng bấm "Xóa buổi"; "Hủy" hoặc đóng hộp thoại thì không gọi gì.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { confirmAndDeleteMeeting, describeMeeting } from '../../public/js/pages/schedule-meeting-delete.js';

const meeting = { id: 42, subject: { name: 'Cơ sở dữ liệu' }, date: '2027-01-11', startPeriod: 1, endPeriod: 3 };

/** Giả lập API: ghi lại mọi lần được gọi. */
function fakeRemove() {
  const calls = [];
  const remove = async (id) => {
    calls.push(id);
    return { id, keptTaskCount: 0 };
  };
  return { calls, remove };
}

test('describeMeeting: hộp thoại có tên môn, thứ, ngày và tiết học', () => {
  assert.deepEqual(describeMeeting(meeting), {
    subjectName: 'Cơ sở dữ liệu',
    weekday: 'Thứ 2', // 11/01/2027 là Thứ 2
    date: '11/01/2027',
    periods: 'Tiết 1–3',
  });
});

test('Bấm "Hủy" => không gọi API xóa, trả về null', async () => {
  const api = fakeRemove();
  const result = await confirmAndDeleteMeeting(meeting, { confirm: async () => false, remove: api.remove });
  assert.equal(result, null);
  assert.deepEqual(api.calls, [], 'không được gọi API');
});

test('Đóng hộp thoại (Esc, bấm ra ngoài, nút X) => không gọi API xóa', async () => {
  const api = fakeRemove();
  const result = await confirmAndDeleteMeeting(meeting, { confirm: async () => undefined, remove: api.remove });
  assert.equal(result, null);
  assert.deepEqual(api.calls, []);
});

test('Bấm "Xóa buổi" => gọi API đúng một lần với đúng id buổi học', async () => {
  const api = fakeRemove();
  let shown = null;
  const result = await confirmAndDeleteMeeting(meeting, {
    confirm: async (info) => {
      shown = info;
      return true;
    },
    remove: api.remove,
  });
  assert.deepEqual(api.calls, [42]);
  assert.deepEqual(result, { id: 42, keptTaskCount: 0 });
  assert.equal(shown.subjectName, 'Cơ sở dữ liệu', 'hộp thoại được hiện TRƯỚC khi xóa');
});

test('Hộp thoại xác nhận chạy trước, API chỉ được gọi sau khi có câu trả lời', async () => {
  const order = [];
  await confirmAndDeleteMeeting(meeting, {
    confirm: async () => {
      order.push('confirm');
      return true;
    },
    remove: async () => {
      order.push('remove');
    },
  });
  assert.deepEqual(order, ['confirm', 'remove']);
});
