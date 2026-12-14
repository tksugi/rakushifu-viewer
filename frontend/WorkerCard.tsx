import type { Member } from './staffing';
import { Icon } from './ui';

interface Props extends Member {
  at?: number;
  select: (id: number) => void;
  prefetch?: (id: number) => void;
}

export function WorkerCard({ worker, event, at, select, prefetch }: Props) {
  const hourly = at !== undefined;
  const highlight = worker.is_me ? ' is-me' : worker.is_same_end ? ' same-end' : '';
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
        {worker.is_me ? <span className="badge-me">あなた</span> : worker.is_same_end &&
          <span className="same-end-badge">{!hourly && <Icon name="stars" />}Last</span>}
        {event && <span className="hour-event">{event}</span>}
      </div>
    </div>
    <div className="worker-time">{!hourly && <Icon name="clock" />}{worker.time}</div>
    {!!worker.rest_times?.length && <div className="worker-time">
      {!hourly && <Icon name="cup-hot" />}休憩 {worker.rest_times.join(', ')}
    </div>}
  </div>;
}
