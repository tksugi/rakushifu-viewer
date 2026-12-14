import { useState } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { WorkerCard } from '../frontend/WorkerCard';
import { DayTabs, type DayView } from '../frontend/DayTabs';

afterEach(cleanup);

it('groups changes by time and restores expanded hours across tab changes', () => {
  const select = vi.fn();
  const workers = Array.from({ length: 8 }, (_, id) => ({
    user_id: id, name: '架空' + id, time: id === 7 ? '11:00 - 11:30' : '11:00 - 13:00',
    rest_times: [], age: null, rank: null, is_me: id === 0, is_overlapping: false, is_same_end: false,
  }));
  function Example() {
    const [view, update] = useState<DayView>({ hourly: false, open: [] });
    return <DayTabs workers={workers} view={view} update={update} select={select}>従来の一覧</DayTabs>;
  }
  render(<Example />);
  expect(screen.getByText('従来の一覧')).toBeTruthy();
  fireEvent.click(screen.getByRole('tab', { name: '時間帯' }));
  expect(screen.queryByText('あなた')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /7〜8人/ }));
  expect(screen.queryByText('休憩を除いた同時稼働人数')).toBeNull();
  const initial = screen.getByText('11:00 出勤（0名→8名）').parentElement!;
  const change = screen.getByText('11:30〜（8名→7名）').parentElement!;
  expect(within(initial).getAllByRole('button')).toHaveLength(8);
  expect(within(change).getAllByRole('button')).toHaveLength(1);
  const card = change.querySelector('.shift-detail-card');
  expect(card?.getAttribute('data-event')).toBe('退勤');
  expect(card?.querySelector('.worker-time')).toBeNull();
  expect(card?.querySelector('i')).toBeNull();
  fireEvent.click(within(change).getByRole('button', { name: /架空7.*退勤/ }));
  expect(select).toHaveBeenCalledWith(7);
  fireEvent.click(screen.getByRole('tab', { name: 'メンバー' }));
  fireEvent.keyDown(screen.getByRole('tab', { name: 'メンバー' }), { key: 'ArrowRight' });
  expect(screen.getByText('退勤')).toBeTruthy();
});

it('shows breaks, shift hours and Last only in the member tab', () => {
  const worker = { user_id: 1, name: '架空', time: '09:00 - 17:00', rest_times: ['12:00 - 13:00'],
    age: null, rank: null, is_me: false, is_overlapping: true, is_same_end: true };
  const props = { worker, select: vi.fn() };
  const { rerender, container } = render(<WorkerCard {...props} />);
  expect(screen.getByText(worker.time)).toBeTruthy();
  expect(screen.getByText('Last')).toBeTruthy();
  expect(screen.getByText(/休憩 12:00/)).toBeTruthy();
  rerender(<WorkerCard {...props} at={0} />);
  expect(screen.queryByText(worker.time)).toBeNull();
  expect(screen.queryByText('Last')).toBeNull();
  expect(container.querySelector('.same-end')).toBeNull();
  expect(screen.queryByText(/休憩 12:00/)).toBeNull();
});

it('shows the 19:00 arrival first and the 22:00 departure last in the 21:00 slot', () => {
  const workers = [1, 2, 3].map(id => ({
    user_id: id, name: '架空' + id, time: id === 3 ? '19:00 - 22:00' : '18:00 - 23:00',
    rest_times: [], age: null, rank: null, is_me: false, is_overlapping: false, is_same_end: false,
  }));
  render(<DayTabs workers={workers} view={{ hourly: true, open: [19 * 60, 21 * 60] }}
    update={vi.fn()} select={vi.fn()}>一覧</DayTabs>);
  expect(screen.getAllByRole('heading').map(h => h.textContent)).toEqual([
    '19:00 出勤（2名→3名）', '継続勤務（2名）', '継続勤務（3名）', '22:00 退勤（3名→2名）',
  ]);
  expect(screen.getAllByText('架空3')).toHaveLength(3);
});
