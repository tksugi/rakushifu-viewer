import { useMemo, type ReactNode } from 'react';
import { clock, staffing } from './staffing';
import type { Worker } from './types';
import { Icon } from './ui';

export interface DayView { hourly: boolean; open: number[] }
interface Props {
  workers: Worker[];
  view: DayView;
  update: (view: DayView) => void;
  select: (id: number) => void;
  children: ReactNode;
}

export function DayTabs({ workers, view, update, select, children }: Props) {
  const { hourly, open } = view;
  const data = useMemo(() => hourly ? staffing(workers) : null, [workers, hourly]);
  return <>
    <div role="tablist" aria-label="日別シフトの表示" className="day-tabs">
      {['メンバー', '時間帯'].map((name, i) => {
        const active = Number(hourly) === i;
        return <button type="button" role="tab" key={name} id={`day-tab-${i}`} aria-selected={active}
          aria-controls="day-panel" tabIndex={active ? 0 : -1}
          onClick={() => update({ hourly: !!i, open })}
          onKeyDown={event => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : 1 - i;
            document.getElementById(`day-tab-${next}`)?.focus();
            update({ hourly: !!next, open });
          }}>{name}</button>;
      })}
    </div>
    <div id="day-panel" role="tabpanel" aria-labelledby={`day-tab-${Number(hourly)}`}>
      {!data || !workers.length ? children : <>
        <p className="hour-note">休憩を除いた同時稼働人数</p>
        {data.incomplete && <p>時刻が未定または不明な勤務・休憩は集計に含めていません。</p>}
        {data.hours.map(({ start, label, groups }) => {
          const expanded = open.includes(start);
          return <section className="hour-slot" key={start}>
            <button type="button" className="hour-toggle" aria-expanded={expanded}
              onClick={() => update({ hourly, open: expanded ? open.filter(t => t !== start) : [...open, start] })}>
              {clock(start)}–{clock(start + 60)}
              <span className="hour-count">{label}</span>
              <Icon name={expanded ? 'chevron-up' : 'chevron-down'} />
            </button>
            {expanded && <div className="hour-body">
              {groups.map(({ at, count, members }, index) => <div key={at} className="hour-group">
                {groups.length > 1 && <h6 className="hour-divider">
                  {clock(at)}〜（{index > 0 && `${groups[index - 1].count}名→`}{count}名）
                </h6>}
                {!members.length && <p>稼働中のメンバーはいません</p>}
                {members.map(({ worker, event }) => <button key={worker.user_id} type="button"
                  className="hour-member" data-focus-key={`hour:${at}:${worker.user_id}`} onClick={() => select(worker.user_id)}>
                  <span className="hour-name">{worker.name} {worker.is_me && <span className="badge-me">あなた</span>}</span>
                  {event && <span className="hour-event" data-event={event}>{event}</span>}
                </button>)}
              </div>)}
            </div>}
          </section>;
        })}
      </>}
    </div>
  </>;
}
