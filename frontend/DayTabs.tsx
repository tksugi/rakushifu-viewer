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
        {data.hours.map(({ start, label, trend, members }) => {
          const expanded = open.includes(start);
          return <section className="hour-slot" key={start}>
            <button type="button" className="hour-toggle" aria-expanded={expanded}
              onClick={() => update({ hourly, open: expanded ? open.filter(t => t !== start) : [...open, start] })}>
              {clock(start)}–{clock(start + 60)}
              <span className="hour-count">{label}</span>
              <Icon name={expanded ? 'chevron-up' : 'chevron-down'} />
            </button>
            {expanded && <div className="hour-body">
              {trend.length > 1 && <div className="hour-trend">
                {trend.map(part => <span key={part.start}>{clock(part.start)}–{clock(part.end)} <b>{part.count}人</b></span>)}
              </div>}
              {!members.length && <p>稼働中のメンバーはいません</p>}
              {members.map(({ worker, changes }) => <button key={worker.user_id} type="button"
                className="hour-member" data-focus-key={`hour:${start}:${worker.user_id}`} onClick={() => select(worker.user_id)}>
                <Icon name="person-fill" />
                <span className="hour-name">{worker.name} {worker.is_me && <span className="badge-me">あなた</span>}</span>
                {!!changes.length && <span className="hour-changes">
                  {changes.map(change => <span key={change.at} data-event={change.label}>{clock(change.at)} {change.label}</span>)}
                </span>}
                <Icon name="chevron-right" />
              </button>)}
            </div>}
          </section>;
        })}
      </>}
    </div>
  </>;
}
