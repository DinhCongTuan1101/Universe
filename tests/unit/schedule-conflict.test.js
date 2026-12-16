/**
 * Kiểm tra trùng lịch (logic thuần, không cần database):
 * trùng = cùng NGÀY cụ thể + khoảng tiết chồng nhau; khác phòng vẫn trùng; khác ngày thì không.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { periodsOverlap, findSubjectConflicts, expandSubject } from '../../utils/scheduleLogic.js';

const oldMeeting = (fields) => ({ id: 1, subjectId: 10, subjectName: 'Môn cũ', subjectCode: 'OLD', room: 'P1', status: 'SCHEDULED', ...fields });
const newMeeting = (fields) => ({ subjectName: 'Môn mới', room: 'P2', ...fields });

test('periodsOverlap: chồng một phần, trùng khít, nằm trong, sát nhau', () => {
  assert.equal(periodsOverlap({ startPeriod: 1, endPeriod: 3 }, { startPeriod: 3, endPeriod: 5 }), true, 'chung tiết 3');
  assert.equal(periodsOverlap({ startPeriod: 1, endPeriod: 3 }, { startPeriod: 1, endPeriod: 3 }), true, 'trùng khít');
  assert.equal(periodsOverlap({ startPeriod: 1, endPeriod: 6 }, { startPeriod: 2, endPeriod: 3 }), true, 'nằm trong');
  assert.equal(periodsOverlap({ startPeriod: 1, endPeriod: 3 }, { startPeriod: 4, endPeriod: 6 }), false, 'sát nhau không trùng');
  assert.equal(periodsOverlap({ startPeriod: 7, endPeriod: 9 }, { startPeriod: 1, endPeriod: 3 }), false);
});

test('findSubjectConflicts: chỉ trùng khi cùng ngày cụ thể; khác phòng vẫn trùng', () => {
  const existing = [oldMeeting({ date: '2026-09-14', startPeriod: 1, endPeriod: 3, room: 'P1' })];

  const sameDayOtherRoom = findSubjectConflicts([newMeeting({ date: '2026-09-14', startPeriod: 3, endPeriod: 5, room: 'P9' })], existing);
  assert.equal(sameDayOtherRoom.length, 1);
  assert.equal(sameDayOtherRoom[0].subjectId, 10);
  assert.deepEqual(sameDayOtherRoom[0].clashes[0], {
    date: '2026-09-14',
    newSubjectName: 'Môn mới',
    newStartPeriod: 3,
    newEndPeriod: 5,
    newRoom: 'P9',
    oldMeetingId: 1,
    oldStartPeriod: 1,
    oldEndPeriod: 3,
    oldRoom: 'P1',
  });

  // Cùng thứ trong tuần nhưng KHÁC ngày (tuần sau) => không trùng
  assert.equal(findSubjectConflicts([newMeeting({ date: '2026-09-21', startPeriod: 1, endPeriod: 3 })], existing).length, 0);
  // Cùng ngày nhưng khác ca => không trùng
  assert.equal(findSubjectConflicts([newMeeting({ date: '2026-09-14', startPeriod: 4, endPeriod: 6 })], existing).length, 0);
});

test('findSubjectConflicts: bỏ buổi đã nghỉ, gom nhiều buổi trùng theo từng môn cũ', () => {
  const existing = [
    oldMeeting({ id: 1, date: '2026-09-14', startPeriod: 1, endPeriod: 3 }),
    oldMeeting({ id: 2, date: '2026-09-21', startPeriod: 1, endPeriod: 3, status: 'CANCELLED' }),
    oldMeeting({ id: 3, date: '2026-09-28', startPeriod: 1, endPeriod: 3 }),
    oldMeeting({ id: 4, subjectId: 5, subjectName: 'Môn khác', date: '2026-09-28', startPeriod: 2, endPeriod: 2 }),
  ];
  const incoming = [
    newMeeting({ date: '2026-09-14', startPeriod: 2, endPeriod: 4 }),
    newMeeting({ date: '2026-09-21', startPeriod: 2, endPeriod: 4 }),
    newMeeting({ date: '2026-09-28', startPeriod: 2, endPeriod: 4 }),
  ];
  const result = findSubjectConflicts(incoming, existing);
  assert.deepEqual(
    result.map((item) => item.subjectId),
    [5, 10],
    'sắp theo id môn'
  );
  const oldSubject = result.find((item) => item.subjectId === 10);
  assert.deepEqual(
    oldSubject.clashes.map((clash) => clash.date),
    ['2026-09-14', '2026-09-28'],
    'buổi 21/09 đã nghỉ nên không tính'
  );
});

test('findSubjectConflicts + expandSubject: môn có nhiều khoảng ngày chỉ trùng ở khoảng thực sự giao nhau', () => {
  // Môn mới: khoảng 1 học T2 (07–20/09), khoảng 2 học T4 (21/09–04/10)
  const subject = {
    name: 'Môn nhiều khoảng',
    periods: [
      { startDate: '2026-09-07', endDate: '2026-09-20', sessions: [{ dayOfWeek: 1, startPeriod: 1, endPeriod: 3, room: 'A' }] },
      { startDate: '2026-09-21', endDate: '2026-10-04', sessions: [{ dayOfWeek: 3, startPeriod: 7, endPeriod: 9, room: 'B' }] },
    ],
  };
  const { meetings } = expandSubject(subject);
  assert.deepEqual(
    meetings.map((m) => m.date),
    ['2026-09-07', '2026-09-14', '2026-09-23', '2026-09-30']
  );

  const existing = [
    oldMeeting({ date: '2026-09-21', startPeriod: 1, endPeriod: 3 }), // T2 nhưng ngoài khoảng 1 => không trùng
    oldMeeting({ id: 2, date: '2026-09-30', startPeriod: 9, endPeriod: 10 }), // T4 khoảng 2, chồng tiết 9 => trùng
  ];
  const result = findSubjectConflicts(meetings, existing);
  assert.equal(result.length, 1);
  assert.deepEqual(
    result[0].clashes.map((clash) => [clash.date, clash.newStartPeriod, clash.oldStartPeriod]),
    [['2026-09-30', 7, 9]]
  );
});
