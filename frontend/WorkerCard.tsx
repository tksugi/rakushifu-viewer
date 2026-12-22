import type { Member } from './staffing';
import { Icon } from './ui';

interface Props extends Member {
  actions?: React.ReactNode;
  at?: number;
  select: (id: number) => void;
  prefetch?: (id: number) => void;
}

export function WorkerCard({ worker, event, at, select, prefetch, actions }: Props) {
  const hourly = at !== undefined;
  const showLast = !hourly && worker.is_same_end;
  const highlight = worker.is_me ? (worker.manual_version ? ' is-me manual-day' : ' is-me') : showLast ? ' same-end' : '';
  return <div className={`shift-detail-card${highlight}`} data-event={event}>
    <div className="worker-card-header">
      <div className="worker-identity">
        <button className="worker-name-link" type="button"
          data-focus-key={hourly ? `hour:${at}:${worker.user_id}` : `worker:${worker.user_id}`}
          aria-label={event ? `${worker.name} ${event}` : undefined}
          onClick={() => select(worker.user_id)} onPointerEnter={() => prefetch?.(worker.user_id)}>
          <span className="worker-name">{worker.name}</span>
        </button>
        {worker.age ? <span className="worker-age">{worker.age}歳</span> : null}
        {worker.rank && <span className="worker-rank">{worker.rank}</span>}
      </div>
      <div className="worker-badges">
        {worker.is_me ? <span className="badge-me">{worker.manual_version ? '手動' : 'あなた'}</span> : showLast &&
          <span className="same-end-badge"><Icon name="stars" />Last</span>}
        {actions}
        {event && <span className="hour-event">{event}</span>}
      </div>
    </div>
    {!hourly && <div className="worker-time"><Icon name="clock" />{worker.time}</div>}
    {!hourly && !!worker.rest_times?.length && <div className="worker-time">
      <Icon name="cup-hot" />休憩 {worker.rest_times.join(', ')}
    </div>}
  </div>;
}
