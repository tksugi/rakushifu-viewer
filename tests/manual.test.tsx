import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Manual, ShiftActions } from '../frontend/Manual';
import { AppData } from '../frontend/data';

afterEach(cleanup);
const worker = {
  user_id: 1, name: '架空', age: null, rank: null, time: '22:00 - 26:00',
  rest_times: ['24:00 - 24:30'], is_me: true, is_overlapping: false, is_same_end: false,
};
const date = '2031-01-01';
function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
}
it('offers editing only on the original, preserving next-day hours and breaks', async () => {
  const app = new AppData('', vi.fn());
  const save = vi.spyOn(app, 'saveManual').mockResolvedValue();
  render(<ShiftActions app={app} worker={worker} date={date} />);
  click('シフトの操作');
  expect(screen.queryByText('削除')).toBeNull();
  click('編集');
  click('保存する');
  await waitFor(() => expect(save).toHaveBeenCalledWith({
    date, start:'22:00', end:'02:00', rests:[['00:00','00:30']], version:undefined,
  }, false));
});
it('requires confirmation before removing a manual shift', async () => {
  const app = new AppData('', vi.fn());
  const save = vi.spyOn(app, 'saveManual').mockResolvedValue();
  render(<ShiftActions app={app} worker={{...worker,manual_version:'a'}} date={date} />);
  click('シフトの操作');
  click('削除');
  click('キャンセル');
  expect(save).not.toHaveBeenCalled();
  click('シフトの操作');
  click('削除');
  click('削除する');
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({date,version:'a'}), true));
});

it.each([
  ['', '', []], ['12', '', []], ['', '13', []], ['13', '12', []],
  ['12', '12', []], ['08', '10', []], ['09', '18', []],
  ['12', '13', [['12:00','13:00']]],
] as const)('ignores invalid breaks and keeps valid ones (%s to %s)', async (start, end, expected) => {
  const app = new AppData('', vi.fn());
  const save = vi.spyOn(app, 'saveManual').mockResolvedValue();
  render(<Manual app={app} date={date} close={vi.fn()} />);
  fireEvent.click(screen.getByText('休憩時間'));
  click('＋ 休憩を追加');
  if (start) fireEvent.change(screen.getByLabelText('休憩開始の時'), {target: {value: start}});
  if (end) fireEvent.change(screen.getByLabelText('休憩終了の時'), {target: {value: end}});
  click('＋ 休憩を追加');
  expect(screen.getByText(expected.length ? '8時間00分' : '9時間00分')).toBeTruthy();
  click('登録する');
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({rests:expected}), false));
});
