import { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { ApiError, AppData, dateParts, monthLabel, moveMonth } from './data';
import type { Rate, Settings } from './types';
import { Icon } from './ui';

function currentStart() {
  const now = new Date();
  return startOf(now.getFullYear(), now.getMonth() + 1);
}
function startOf(year: number, month: number) {
  return String(year).padStart(4, '0') + '-' + String(month).padStart(2, '0') + '-01';
}
function periodLabel(start: string) {
  return monthLabel(dateParts(start)) + '1日以降のシフト';
}
function endLabel(next: string) {
  const previous = moveMonth(dateParts(next), -1);
  const date = new Date(0);
  date.setUTCFullYear(previous.year, previous.month, 0);
  return monthLabel(previous) + date.getUTCDate() + '日';
}

// Keep only nearby options mounted, even for years far away from today.
const rowHeight = 44;
const lastMonth = 9999 * 12 - 1;
function MonthWheel({ start, select }: { start: string; select: (date: string) => void }) {
  const { year, month } = dateParts(start);
  const initial = (year - 1) * 12 + month - 1;
  const [index, setIndex] = useState(initial);
  const list = useRef<HTMLDivElement>(null);
  const dateAt = (i: number) => startOf(Math.floor(i / 12) + 1, i % 12 + 1);
  const clamp = (i: number) => Math.min(lastMonth, Math.max(i, 0));
  function go(i: number) {
    if (list.current) list.current.scrollTop = clamp(i) * rowHeight;
    setIndex(clamp(i));
  }
  const first = clamp(index - 8);
  return <Dialog.Portal>
    <Dialog.Overlay className="modal-backdrop show wage-dim" />
    <Dialog.Content className="react-detail-dialog wage-picker" aria-describedby={undefined}
      onOpenAutoFocus={event => {
        event.preventDefault();
        // The scroll container is mounted by the portal after the parent layout effect.
        go(initial);
        list.current?.focus({ preventScroll: true });
      }}>
      <header><Dialog.Title>期間</Dialog.Title><button type="button" onClick={() => select(dateAt(index))}>完了</button></header>
      <div className="wage-wheel" ref={list} tabIndex={0} role="spinbutton" aria-label="適用開始月"
        aria-valuemin={0} aria-valuemax={lastMonth} aria-valuenow={index} aria-valuetext={periodLabel(dateAt(index))}
        onKeyDown={event => {
          const delta = { ArrowUp: -1, ArrowDown: 1, PageUp: -12, PageDown: 12 }[event.key];
          if (delta) { event.preventDefault(); go(index + delta); }
          if (event.key === 'Enter') select(dateAt(index));
        }}
        onScroll={event => setIndex(clamp(Math.round(event.currentTarget.scrollTop / rowHeight)))}>
        <div style={{ height: (lastMonth + 5) * rowHeight }}>
          {Array.from({ length: clamp(index + 8) - first + 1 }, (_, n) => {
            const i = first + n;
            return <div key={i} aria-hidden="true" className={index === i ? 'chosen' : ''}
              style={{ top: (i + 2) * rowHeight, height: rowHeight }} onClick={() => go(i)}>{periodLabel(dateAt(i))}</div>;
          })}
        </div>
      </div>
    </Dialog.Content>
  </Dialog.Portal>;
}

interface EditorProps {
  rates: Rate[];
  index: number;
  close: (reload: boolean) => void;
  update: (rates: Rate[]) => Promise<void>;
}

function RateEditor({ rates, index, close, update }: EditorProps) {
  const original = rates[index];
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState('');
  const [conflict, setConflict] = useState(false);
  async function submit(next: Rate[]) {
    if (saving || conflict) return;
    setSaving(true);
    setFailure('');
    try {
      await update(next);
    } catch (e) {
      setSaving(false);
      if (e instanceof ApiError && e.status === 409) {
        setConflict(true);
        setFailure('別の画面で変更されました。閉じると最新の設定を読み込みます。');
      } else {
        setFailure(e instanceof ApiError ? e.message : '保存できませんでした。もう一度お試しください。');
      }
    }
  }
  const [start, setStart] = useState(() => index === 0 ? null : original?.start ?? currentStart());
  const previous = original ?? rates.filter(r => !r.start || (start && r.start < start)).at(-1);
  const [wage, setWage] = useState(() => String(previous?.wage ?? ''));
  const [bonus, setBonus] = useState(() => String(previous?.bonus ?? 25));
  const [enabled, setEnabled] = useState(() => !!previous?.holiday);
  const [amount, setAmount] = useState(() => String(previous?.holiday?.amount ?? ''));
  const [days, setDays] = useState(() => previous?.holiday?.days ?? []);
  const [includePublic, setPublic] = useState(() => previous?.holiday?.public ?? false);
  const [wheel, setWheel] = useState(false);
  const [edited, setEdited] = useState(false);
  const duplicate = rates.some((r, i) => i !== index && r.start === start);
  const error = duplicate ? 'この開始月は登録済みです。別の月を選んでください。'
    : enabled && !days.length && !includePublic ? '対象曜日か祝日を選んでください。' : '';
  function changeMonth(date: string) {
    const prior = rates.filter(r => !r.start || r.start < date).at(-1);
    if (!original && !edited && prior) {
      setWage(String(prior.wage));
      setBonus(String(prior.bonus));
      setEnabled(!!prior.holiday);
      setDays(prior.holiday?.days ?? []);
      setPublic(prior.holiday?.public ?? false);
      setAmount(String(prior.holiday?.amount ?? ''));
    }
    setStart(date);
    setWheel(false);
  }
  const others = rates.filter((_, i) => i !== index);
  function field(label: string, value: string, set: (s: string) => void, unit = '円') {
    return <label className="wage-line">{label}<input type="number" aria-label={label} required min="0"
      max={unit === '円' ? 100000 : 500} step="1" inputMode="numeric" value={value}
      onChange={e => set(e.target.value)} />{unit}</label>;
  }
  return <Dialog.Root open onOpenChange={open => { if (!open && !saving) close(conflict); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="manual-shade modal-backdrop show" />
      <Dialog.Content className="manual-dialog react-detail-dialog wage-dialog" aria-describedby={undefined}>
        <header><Dialog.Close disabled={saving} aria-label="閉じる">×</Dialog.Close>
          <Dialog.Title>{index === 0 ? '基本給の設定' : original ? '時給の編集' : '新しい時給の追加'}</Dialog.Title></header>
        <form onChange={() => setEdited(true)} onSubmit={e => {
          e.preventDefault();
          if (error) return;
          const holiday = enabled ? { amount: Number(amount), days, public: includePublic } : null;
          const rate = { start, wage: Number(wage), bonus: Number(bonus), holiday };
          void submit([...others, rate].sort((a, b) => (a.start ?? '').localeCompare(b.start ?? '')));
        }}>
          <div className="manual-scroll" inert={saving || conflict}>
            {start && <Dialog.Root open={wheel} onOpenChange={setWheel}>
              <Dialog.Trigger type="button" className="wage-period">期間 <strong>{periodLabel(start)}</strong></Dialog.Trigger>
              {wheel && <MonthWheel start={start} select={changeMonth} />}
            </Dialog.Root>}
            <div className="manual-group">
              {field('時給', wage, setWage)}
              {field('深夜割増率', bonus, setBonus, '%')}
            </div>
            <div className="manual-group">
              <label className="wage-line">休日給料<input type="checkbox" role="switch" checked={enabled} onChange={e => setEnabled(e.target.checked)} /></label>
              {enabled && <>
                {field('休日手当', amount, setAmount)}
                <div className="wage-days" role="group" aria-label="対象曜日">対象曜日
                  <div>{Array.from('月火水木金土日', (day, i) =>
                    <button key={day} type="button" aria-pressed={days.includes(i)} onClick={() => {
                      setEdited(true);
                      setDays(days.includes(i) ? days.filter(d => d !== i) : [...days, i]);
                    }}>{day}</button>)}</div>
                  <label><input type="checkbox" checked={includePublic} onChange={e => setPublic(e.target.checked)} />祝日を含む</label>
                </div>
              </>}
            </div>
            {original && index > 0 && <button type="button" className="wage-delete" onClick={() => {
              if (window.confirm('この期間の時給を削除しますか？ 削除すると直前の設定が適用されます。')) void submit(others);
            }}>この期間を削除</button>}
          </div>
          <footer>{(failure || error) && <div role="alert">{failure || error}</div>}
            <button type="submit" className="primary" disabled={saving || conflict || !!error}>{saving ? '保存中…' : original ? '変更する' : '追加する'}</button>
          </footer>
        </form>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

export function WageSettings({ app, active, settings, onSaved }: {
  app: AppData; active: boolean; settings: Settings; onSaved: (settings: Settings) => void;
}) {
  const [loaded, setLoaded] = useState(false);
  const [editing, edit] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (!active) return;
    setSaved(false);
    if (app.prefix) return;
    let ignore = false;
    setLoaded(false);
    setError('');
    app.wages().then(value => {
      if (!ignore && !app.ended) { setLoaded(true); onSaved(value); }
    }).catch(() => { if (!ignore) setError('時給設定を読み込めませんでした。'); });
    return () => { ignore = true; };
  }, [active, app, attempt, onSaved]);
  const current = app.prefix || loaded ? settings : null;
  const rates = current?.rates ?? [];
  async function save(nextRates: Rate[]) {
    const next = app.prefix ? { rates: nextRates, version: crypto.randomUUID() }
      : await app.wages({ version: settings.version, rates: nextRates });
    if (app.ended) return;
    onSaved(next);
    edit(null);
    setSaved(true);
  }
  function openEditor(index: number) {
    setSaved(false);
    edit(index);
  }
  return <section className="wage-settings">
    <h1>時給設定</h1>
    {current ? <>
      <div className="wage-list">
        {rates.map((rate, i) => <button key={rate.start ?? 'base'} onClick={() => openEditor(i)}>
          <span>{rate.start ? monthLabel(dateParts(rate.start)) + '1日〜' : '基本給'}
            {rates[i+1] && <small>{i === 0 && '〜'}{endLabel(rates[i+1].start!)}</small>}</span>
          <strong>時給 {rate.wage.toLocaleString('ja-JP')}円</strong><Icon name="chevron-right" />
        </button>)}
        <button className="wage-add" onClick={() => openEditor(rates.length)}>
          ＋ {rates.length ? '時給を追加' : '基本給を設定'}
        </button>
      </div>
      {editing !== null && <RateEditor rates={rates} index={editing} update={save} close={reload => {
        edit(null);
        if (reload) retry(n => n + 1);
      }} />}
      <p role="status">{saved && '保存しました。'}
        {app.prefix && 'サンプルの設定は再読み込みで消えます。'}</p>
    </> : !error && <p>読み込み中…</p>}
    {error && <div role="alert">{error}<button onClick={() => retry(n => n + 1)}>再読み込み</button></div>}
  </section>;
}
