import { expect, it } from 'vitest';
import { staffing } from '../frontend/staffing';
import type { Worker } from '../frontend/types';

function worker(id: number, time: string, ...rest_times: string[]): Worker {
  return { user_id: id, name: '架空' + id, time, rest_times, age: null, rank: null,
    is_me: id === 1, is_overlapping: false, is_same_end: false };
}

it('lists eight workers only once when one leaves at 11:30', () => {
  const { hours } = staffing(Array.from({ length: 8 }, (_, i) => worker(i, i === 7 ? '11:00 - 11:30' : '11:00 - 12:00')));
  expect(hours).toHaveLength(1);
  expect(hours[0].label).toBe('7〜8人');
  expect(hours[0].trend).toEqual([{ start: 660, end: 690, count: 8 }, { start: 690, end: 720, count: 7 }]);
  expect(hours[0].members).toHaveLength(8);
  expect(hours[0].members[7].changes).toEqual([{ at: 690, label: '退勤' }]);
});

it('handles a simultaneous handoff with no momentary dip', () => {
  const [hour] = staffing([worker(1, '9:00 - 9:15'), worker(2, '9:15 - 10:00')]).hours;
  expect(hour.label).toBe('1人');
  expect(hour.trend).toHaveLength(1);
  expect(hour.members.flatMap(m => m.changes)).toEqual([{ at: 555, label: '退勤' }, { at: 555, label: '出勤' }]);
});

it('merges overlapping breaks and supports both midnight formats', () => {
  const shifts = ['23:00 - 1:00', '23:00 - 25:00'];
  for (const time of shifts) {
    const { hours } = staffing([worker(1, time, '23:45 - 0:15', '24:10 - 24:30', '0:40 - 0:50')]);
    expect(hours.map(h => h.label)).toEqual(['0〜1人', '0〜1人']);
    expect(hours[1].members[0].changes).toEqual([
      { at: 1470, label: '復帰' }, { at: 1480, label: '休憩' }, { at: 1490, label: '復帰' },
    ]);
  }
});

it('preserves empty hours, partial hours and excludes full-hour breaks', () => {
  const { hours } = staffing([worker(1, '8:15 - 10:00', '9:00 - 10:00'), worker(2, '11:00 - 11:45')]);
  expect(hours.map(h => h.label)).toEqual(['0〜1人', '0人', '0人', '0〜1人']);
  expect(hours[1].members).toEqual([]);
});

it('counts a staff ID once across multiple shifts', () => {
  const [hour] = staffing([worker(1, '8:00 - 8:40'), worker(1, '8:30 - 9:00')]).hours;
  expect(hour.label).toBe('1人');
  expect(hour.members).toHaveLength(1);
  expect(hour.members[0].changes).toEqual([]);
});

it('distinguishes unknown and invalid hours from an empty day', () => {
  expect(staffing([])).toEqual({ hours: [], incomplete: false });
  expect(staffing([worker(1, '未定'), worker(2, '7:70 - 8:00')])).toEqual({ hours: [], incomplete: true });
});
