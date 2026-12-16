/** Kiểm tra số trích dẫn [n] của AI so với số đoạn tài liệu đã truy xuất thật. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanCitations, pickSources } from '../../utils/citations.js';

test('Trích dẫn: giữ số hợp lệ, bỏ số không có đoạn tương ứng', () => {
  const r = cleanCitations('OSPF dùng Dijkstra [1]. RIP dùng số bước nhảy [7]. Cả hai [2, 9].', 3);
  assert.equal(r.text, 'OSPF dùng Dijkstra [1]. RIP dùng số bước nhảy. Cả hai [2].');
  assert.deepEqual(r.citedRefs, [1, 2]);
  assert.deepEqual(r.removedRefs, [7, 9]);
});

test('Trích dẫn: nhận dạng [1][2] và số dính chữ, bỏ qua link Markdown và code', () => {
  const r = cleanCitations('Đúng[1][3]. [Xem](https://a.b) `arr[8]`\n```\nx = y[5];\n```', 3);
  assert.equal(r.text, 'Đúng[1][3]. [Xem](https://a.b) `arr[8]`\n```\nx = y[5];\n```');
  assert.deepEqual(r.citedRefs, [1, 3]);
  assert.deepEqual(r.removedRefs, []);
});

test('Trích dẫn: không có đoạn nào thì mọi số đều bị bỏ', () => {
  const r = cleanCitations('Câu trả lời [1].', 0);
  assert.equal(r.text, 'Câu trả lời.');
  assert.deepEqual(r.citedRefs, []);
});

test('Nguồn: chỉ giữ đoạn được trích; không trích số nào => giữ tất cả và đánh dấu uncited', () => {
  const items = [{ ref: 1 }, { ref: 2 }, { ref: 3 }];
  assert.deepEqual(pickSources(items, [3, 1]), { items: [{ ref: 1 }, { ref: 3 }], uncited: false });
  assert.deepEqual(pickSources(items, []), { items, uncited: true });
});
