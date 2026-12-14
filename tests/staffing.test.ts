import { expect, it } from 'vitest';
import { staffing } from '../frontend/staffing';
import type { Worker } from '../frontend/types';

function worker(id: number, time: string, ...rest_times: string[]): Worker {
  return { user_id: id, name: '架空' + id, time, rest_times, age: null, rank: null,
    is_me: id === 1, is_overlapping: false, is_same_end: false };
}

it('shows the eight initial workers and only the departure at 11:30', () => {
  const { hours } = staffing(Array.from({ length: 8 }, (_, i) => worker(i, i === 7 ? '11:00 - 11:30' : '11:00 - 12:00')));
  expect(hours).toHaveLength(1);
  expect(hours[0].label).toBe('7〜8人');
  expect(hours[0].groups).toMatchObject([
    { at: 660, count: 8 },
    { at: 690, count: 7, members: [{ worker: { user_id: 7 }, event: '退勤' }] },
    { at: 720, count: 0, members: Array.from({ length: 7 }, () => ({ event: '退勤' })) },
  ]);
  expect(hours[0].groups[0].members).toHaveLength(8);
});

it('handles a simultaneous handoff with no momentary dip', () => {
  const [hour] = staffing([worker(1, '9:00 - 9:15'), worker(2, '9:15 - 10:00')]).hours;
  expect(hour.label).toBe('1人');
  expect(hour.groups).toMatchObject([
    { at: 540, count: 1, members: [{ worker: { user_id: 1 } }] },
    { at: 555, count: 1, members: [{ event: '退勤' }, { event: '出勤' }] },
    { at: 600, count: 0, members: [{ event: '退勤' }] },
  ]);
});

it('merges overlapping breaks and supports both midnight formats', () => {
  const shifts = ['23:00 - 1:00', '23:00 - 25:00'];
  for (const time of shifts) {
    const { hours } = staffing([worker(1, time, '23:45 - 0:15', '24:10 - 24:30', '0:40 - 0:50')]);
    expect(hours.map(h => h.label)).toEqual(['0〜1人', '0〜1人']);
    expect(hours[1].groups.slice(1).map(g => ({ at: g.at, label: g.members[0].event }))).toEqual([
      { at: 1470, label: '復帰' }, { at: 1480, label: '休憩' }, { at: 1490, label: '復帰' }, { at: 1500, label: '退勤' },
    ]);
  }
});

it('preserves empty hours, partial hours and excludes full-hour breaks', () => {
  const { hours } = staffing([worker(1, '8:15 - 10:00', '9:00 - 10:00'), worker(2, '11:00 - 11:45')]);
  expect(hours.map(h => h.label)).toEqual(['0〜1人', '0人', '0人', '0〜1人']);
  expect(hours[1].groups[0].members).toEqual([]);
});

it('counts a staff ID once across multiple shifts', () => {
  const [hour] = staffing([worker(1, '8:00 - 8:40'), worker(1, '8:30 - 9:00')]).hours;
  expect(hour.label).toBe('1人');
  expect(hour.groups[0].members).toHaveLength(1);
  expect(hour.groups).toHaveLength(2);
  expect(hour.groups[1].members).toMatchObject([{ event: '退勤' }]);
});

it('distinguishes unknown and invalid hours from an empty day', () => {
  expect(staffing([])).toEqual({ hours: [], incomplete: false });
  expect(staffing([worker(1, '未定'), worker(2, '7:70 - 8:00')])).toEqual({ hours: [], incomplete: true });
});

it('shows the relevant shift on each card for split shifts', () => {
  const first = worker(1, '8:00 - 8:15');
  const second = worker(1, '8:30 - 8:45');
  const [hour] = staffing([first, second]).hours;
  expect(hour.groups.map(g => g.members[0].worker.time)).toEqual([first.time, first.time, second.time, second.time]);
});

it('splits a midnight handoff across hours without changing either hourly count', () => {
  const { hours } = staffing([
    worker(1, '23:00 - 24:00'), worker(2, '24:00 - 25:00'), worker(3, '23:00 - 25:00'),
  ]);
  expect(hours.map(h => h.label)).toEqual(['2人', '2人']);
  expect(hours[0].groups.at(-1)).toMatchObject({
    heading: '24:00 退勤（2名→2名）', members: [{ worker: { user_id: 1 }, event: '退勤' }],
  });
  expect(hours[1].groups).toMatchObject([
    { heading: '24:00 出勤（2名→2名）', members: [{ worker: { user_id: 2 }, event: '出勤' }] },
    { heading: '継続勤務（1名）', members: [{ worker: { user_id: 3 } }] },
    { heading: '25:00 退勤（2名→0名）' },
  ]);
});

it('puts a full-hour break on the two adjacent working hours', () => {
  const { hours } = staffing([worker(1, '18:00 - 21:00', '19:00 - 20:00')]);
  expect(hours.map(h => h.label)).toEqual(['1人', '0人', '1人']);
  expect(hours[0].groups.at(-1)?.heading).toBe('19:00 休憩（1名→0名）');
  expect(hours[1].groups).toMatchObject([{ members: [] }]);
  expect(hours[2].groups[0].heading).toBe('20:00 復帰（0名→1名）');
});
