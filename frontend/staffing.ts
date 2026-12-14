import type { Worker } from './types';

interface Span { start: number; end: number }
interface Shift extends Span { worker: Worker; breaks: Span[] }
type Status = Worker | '休憩' | '不在';
export interface Member { worker: Worker; event?: '出勤' | '退勤' | '休憩' | '復帰' }

export function clock(minutes: number) {
  return [Math.floor(minutes / 60), minutes % 60].map(n => String(n).padStart(2, '0')).join(':');
}

function parseSpan(value: string): Span | null {
  const match = /^(\d{1,2}):([0-5]\d) - (\d{1,2}):([0-5]\d)$/.exec(value);
  if (!match || +match[1] > 47 || +match[3] > 47) return null;
  const start = +match[1] * 60 + +match[2];
  let end = +match[3] * 60 + +match[4];
  if (end < start) end += 1440;
  return start < end ? { start, end } : null;
}

// Match the server's handling of 00:xx and 24:xx breaks on overnight shifts.
function alignBreak(rest: Span, shift: Span) {
  return [0, -1440, 1440].map(offset => ({
    start: Math.max(shift.start, rest.start + offset),
    end: Math.min(shift.end, rest.end + offset),
  })).sort((a, b) => (b.end - b.start) - (a.end - a.start))[0];
}

function status(shifts: Shift[], minute: number): Status {
  let result: Status = '不在';
  for (const shift of shifts) {
    if (minute < shift.start || minute >= shift.end) continue;
    if (!shift.breaks.some(b => b.start <= minute && minute < b.end)) return shift.worker;
    result = '休憩';
  }
  return result;
}

function summarize(start: number, points: number[], people: Map<number, Shift[]>) {
  const end = start + 60;
  const groups: { at: number; count: number; members: Member[]; heading: string }[] = [];
  const counts: number[] = [];
  for (const at of [...points, end]) {
    const members: Member[] = [];
    const continuing: Member[] = [];
    let beforeCount = 0;
    let count = 0;
    for (const shifts of people.values()) {
      const before = status(shifts, at - 1);
      const current = status(shifts, at);
      if (typeof before === 'object') beforeCount++;
      if (typeof current === 'object') {
        count++;
        if (typeof before === 'object') {
          if (at === start) continuing.push({ worker: current });
        } else if (at !== end) {
          members.push({ worker: current, event: before === '休憩' ? '復帰' : '出勤' });
        }
      } else if (typeof before === 'object' && at !== start) {
        members.push({ worker: before, event: current === '休憩' ? '休憩' : '退勤' });
      }
    }
    // Boundary cards belong to opposite hours, but both show the net change.
    // The end instant is outside this hour's staffing range.
    if (at !== end) counts.push(count);
    if (members.length) {
      const events = [...new Set(members.map(m => m.event))].join('・');
      const title = at === start || at === end ? ' ' + events : '〜';
      groups.push({ at, count, members, heading: `${clock(at)}${title}（${beforeCount}名→${count}名）` });
    }
    if (at === start && (continuing.length || !members.length)) {
      const heading = continuing.length ? `継続勤務（${continuing.length}名）` : `${clock(at)}〜（0名）`;
      groups.push({ at, count, members: continuing, heading });
    }
  }
  const min = Math.min(...counts);
  const max = Math.max(...counts);
  return { start, groups, label: min === max ? max + '人' : min + '〜' + max + '人' };
}

export function staffing(workers: Worker[]) {
  const people = new Map<number, Shift[]>();
  const boundaries = new Set<number>();
  let incomplete = false;
  for (const worker of workers) {
    const shift = parseSpan(worker.time);
    if (!shift) { incomplete = true; continue; }
    const breaks: Span[] = [];
    for (const value of worker.rest_times ?? []) {
      const rest = parseSpan(value);
      if (!rest) { incomplete = true; continue; }
      const aligned = alignBreak(rest, shift);
      if (aligned.start < aligned.end) breaks.push(aligned);
    }
    for (const span of [shift, ...breaks]) boundaries.add(span.start).add(span.end);
    const shifts = people.get(worker.user_id) ?? [];
    shifts.push({ ...shift, worker, breaks });
    people.set(worker.user_id, shifts);
  }
  const times = [...boundaries].sort((a, b) => a - b);
  const hours = [];
  if (times.length) {
    for (let start = Math.floor(times[0] / 60) * 60; start < times[times.length - 1]; start += 60) {
      const points = [start, ...times.filter(t => start < t && t < start + 60)];
      hours.push(summarize(start, points, people));
    }
  }
  return { hours, incomplete };
}
