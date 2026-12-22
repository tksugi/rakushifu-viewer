import { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { AppData, duration, validDate } from './data';
import type { Worker } from './types';

function pair(text: string) {
  return text.split(' - ').map(value => {
    const [hour, minute] = value.split(':');
    return minute ? String(Number(hour) % 24).padStart(2, '0') + ':' + minute : '';
  });
}
function minutes(value: string) {
  const [h, m] = value.split(':').map(Number);
  return h * 60 + m;
}
function span(a: string, b: string) {
  return (minutes(b) - minutes(a) + 1440) % 1440;
}

interface Props { app: AppData; date: string; worker?: Worker; onSaved?: (day: string) => void }

export function ShiftActions(props: Props) {
  const [editing, setEditing] = useState<{worker?: Worker; deleting: boolean} | null>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) {
      if (!menu.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  return <>
    <div ref={menu} className="shift-actions" onBlur={e => {
      if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
    }} onKeyDown={e => {
      if (open && e.key === 'Escape') { e.stopPropagation(); setOpen(false); e.currentTarget.querySelector('button')?.focus(); }
    }}>
      <button type="button" aria-label="シフトの操作" aria-expanded={open} onClick={() => setOpen(!open)}>⋮</button>
      {open && <div className="shift-options">
        <button type="button" onClick={() => { setOpen(false); setEditing({worker:props.worker, deleting:false}); }}>編集</button>
        {props.worker?.manual_version && <button type="button" className="remove" onClick={() => { setOpen(false); setEditing({worker:props.worker, deleting:true}); }}>削除</button>}
      </div>}
    </div>
    {editing && <Manual {...props} {...editing} close={() => setEditing(null)} />}
  </>;
}

export function Manual({app, date, worker, deleting, close, onSaved}: Props & {deleting?: boolean; close: () => void}) {
  const picker = useRef<HTMLInputElement>(null);
  const [day, setDay] = useState(date.replaceAll('-', '/'));
  const [times, setTimes] = useState(pair(worker?.time ?? '09:00 - 18:00'));
  const [rests, setRests] = useState(() => (worker?.rest_times ?? []).map(pair));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const titleRef = useRef<HTMLHeadingElement>(null);
  const alertRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error) alertRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [error]);
  const total = span(times[0], times[1] ?? '') - rests.reduce((sum, r) => sum + span(r[0], r[1]), 0);
  function fields(values: string[], update: (next: string[]) => void, rest = false) {
    return <div className="time-pair">{(rest ? ['休憩開始', '休憩終了'] : ['開始時刻', '退勤時刻']).map((label, i) =>
      <label key={label}><span>{label}</span><input type="time" required onInvalid={e => { const details = e.currentTarget.closest('details'); if (details) details.open = true; }} value={values[i] ?? ''} onChange={e => {
        const next = [...values]; next[i] = e.target.value; update(next);
      }} /></label>)}</div>;
  }
  const title = deleting ? '手動シフトを削除しますか？' : worker ? 'シフトを編集' : 'シフト登録';
  return <Dialog.Root open onOpenChange={v => { if (!v && !busy) close(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="manual-shade modal-backdrop show" />
      <Dialog.Content className={`manual-dialog react-detail-dialog${deleting ? ' manual-confirm' : ''}`}
        onOpenAutoFocus={event => { event.preventDefault(); titleRef.current?.focus(); }}>
        <header>
          <Dialog.Title ref={titleRef} tabIndex={-1}>{title}</Dialog.Title>
          <Dialog.Description>{deleting ? day + '　' + worker?.time : 'この日は手動のシフトを優先して表示・集計します。'}</Dialog.Description>
        </header>
        <form onChange={() => setError('')} onSubmit={async event => {
          event.preventDefault();
          const iso = day.replaceAll('/', '-');
          if (!validDate(iso)) return setError('日付を yyyy/mm/dd で入力してください');
          setBusy(true); setError('');
          try {
            await app.saveManual({ date: iso, start: times[0], end: times[1], rests, version: worker?.manual_version }, !!deleting);
            onSaved?.(iso); close();
          } catch (e) { setError(e instanceof Error ? e.message : '保存できませんでした'); setBusy(false); }
        }}>
          <div className="manual-scroll">
            {!deleting && <>
              <div className="manual-group">
                <div className="date-entry">
                  <label>日付<input required readOnly={!!worker} value={day} placeholder="yyyy/mm/dd" maxLength={10} onChange={e => setDay(e.target.value)} /></label>
                  {!worker && <>
                    <input ref={picker} className="date-picker" type="date" tabIndex={-1} aria-label="勤務日" value={validDate(day.replaceAll('/', '-')) ? day.replaceAll('/', '-') : ''} onChange={e => setDay(e.target.value.replaceAll('-', '/'))} />
                    <button type="button" aria-label="カレンダーから選択" onClick={() => picker.current?.showPicker?.()}>
                      <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                        <rect x="3" y="5" width="18" height="16" rx="4"/><path d="M7 3v4m10-4v4M3 10h18"/>
                      </svg>
                    </button>
                  </>}
                </div>
                {fields(times, setTimes)}
                {times[1] && times[1] < times[0] && <small>退勤は翌日です</small>}
              </div>
              <details className="manual-group" open={rests.length > 0}>
                <summary>休憩時間<span>{rests.length ? rests.length + '件' : '任意'}</span></summary>
                {rests.map((r, i) => <div className="manual-rest" key={i}>
                  {fields(r, next => setRests(rests.map((row, j) => i === j ? next : row)), true)}
                  <button type="button" onClick={() => { setError(''); setRests(rests.filter((_, j) => i !== j)); }}>休憩を外す</button>
                </div>)}
                {rests.length < 12 && <button type="button" onClick={event => {
                  setError('');
                  setRests([...rests, ['', '']]);
                  const details = event.currentTarget.closest('details');
                  requestAnimationFrame(() => details?.querySelector<HTMLInputElement>('.manual-rest:last-of-type input')?.focus());
                }}>＋ 休憩を追加</button>}
              </details>
            </>}
            {error && <div ref={alertRef} role="alert">{error}</div>}
          </div>
          <footer>
            {!deleting && <div className="manual-total">実働時間<strong aria-live="polite">{total > 0 ? duration(total) : '—'}</strong></div>}
            <div className="time-pair">
            <button type="button" disabled={busy} onClick={close}>キャンセル</button>
            <button type="submit" disabled={busy} className={deleting ? 'danger' : 'primary'}>{busy ? '処理中…' : deleting ? '削除する' : worker ? '保存する' : '登録する'}</button>
            </div>
          </footer>
        </form>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
