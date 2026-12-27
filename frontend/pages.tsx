import { AppData, calendarDescriptor, requestedDescriptor, searchDescriptor, payDescriptor, staffDescriptor, dayDescriptor, monthLabel } from './data';
import { useDebounced, useView } from './hooks';
import { Empty, Icon, Loading, MonthSwitcher, Result } from './ui';
import type { CalendarData, RequestedData, Month, Person, PayData, PayTotals, Settings } from './types';

interface MonthProps { month: Month; onMonthChange?: (month: Month) => void }
const requestLabels = { off: '休み', unavailable: '対象外', error: '取得失敗' };

export function CalendarPage({ app, requested, setRequested, month, onMonthChange = () => {}, active, onDay }: MonthProps & { app: AppData; requested: boolean; setRequested: (value: boolean) => void; active: boolean; onDay: (date: string) => void }) {
  const confirmed = useView<CalendarData>(app, calendarDescriptor(month), active && !requested);
  const desired = useView<RequestedData>(app, requestedDescriptor(month), active && requested);
  const query = requested ? desired : confirmed;
  const requestedDays = Object.values(desired.value ?? {});
  const requestedSummary = requestedDays.some(day => day.status === 'error')
    ? '取得失敗の日があります。自動で再試行します。'
    : `出勤希望日数：${requestedDays.filter(day => day.status === 'work').length}日`;
  const summary = requested ? requestedSummary
    : `自分の勤務日：${Object.values(confirmed.value ?? {}).filter(day => day.has_me).length}日`;
  const today = new Date();
  const todayString = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  const first = new Date(0); first.setFullYear(month.year, month.month - 1, 1); first.setHours(0, 0, 0, 0);
  const days = new Date(month.year, month.month, 0).getDate();
  return <div className="calendar-layout" id="calendarPage">
    <div className="calendar-sidebar">
      <div className="calendar-mode" role="group" aria-label="シフトの表示切り替え">
        <button type="button" aria-pressed={!requested} onClick={() => setRequested(false)}>確定</button>
        <button type="button" aria-pressed={requested} onClick={() => setRequested(true)}>希望</button>
      </div>
      <section className="month-panel" aria-label="表示中の月">
        <div className="month-panel-content"><p className="month-eyebrow">SHIFT CALENDAR</p><h1 className="month-display"><span className="month-num">{month.month}</span><span className="month-label">月</span><span className="month-year">{month.year}年</span></h1><p className="month-caption">{requested ? desired.value && summary : 'シフトをひと目で。'}</p></div>
        <MonthSwitcher value={month} onChange={onMonthChange} label="カレンダーの表示月" variant="desktop" />
      </section>
    </div>
    <section className="calendar-wrapper" aria-label={monthLabel(month) + 'のカレンダー'}>
      <div className="mobile-calendar-overview"><MonthSwitcher value={month} onChange={onMonthChange} label="カレンダーの表示月" /><p className="mobile-shift-summary" aria-live="polite">{query.value && summary}</p></div>
      <div className="calendar-header-row">{'日月火水木金土'.split('').map((day, i) => <div key={day} className={`calendar-header${i === 0 ? ' sun' : i === 6 ? ' sat' : ''}`}>{day}</div>)}</div>
      <Result state={query}>
        {query.value && <div className="calendar-grid">{Array.from({ length: first.getDay() + days }, (_, index) => {
          const day = index - first.getDay() + 1;
          if (day < 1) return <div className="calendar-day empty" key={index} aria-hidden="true" />;
          const date = `${String(month.year).padStart(4, '0')}-${String(month.month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
          const dayClass = `${date === todayString ? ' is-today' : ''}${index % 7 === 0 ? ' day-sun' : index % 7 === 6 ? ' day-sat' : ''}`;
          if (requested) {
            const { status, shifts } = desired.value?.[date] ?? { status: 'error', shifts: [] };
            return <div key={date} className={`calendar-day requested-day ${status}${dayClass}`} aria-current={date === todayString ? 'date' : undefined}>
              <span className="date-num">{day}</span>
              {status === 'work' ? (
                <span className="shift-badge mine">
                  <span className="shift-t">{shifts[0].start}</span><span className="shift-sep">〜</span><span className="shift-t">{shifts[0].end}</span>
                </span>
              ) : status === 'unsubmitted' || status === 'missing' ? null : (
                <span className="request-label">{requestLabels[status]}</span>
              )}
            </div>;
          }
          const entry = confirmed.value?.[date] ?? { has_me: false, total_count: 0 };
          const otherCount = entry.total_count - (entry.has_me ? 1 : 0);
          return <button type="button" key={date} className={`calendar-day${entry.manual ? ' manual-day' : ''}${entry.has_me ? ' has-my-shift' : ''}${dayClass}`} aria-label={`${month.month}月${day}日${entry.has_me ? ` ${entry.manual ? '手動' : ''}自分のシフト ${entry.my_shift_time || '未定'}〜${entry.my_shift_end_time || '未定'}` : ` 出勤${otherCount}人`}`} aria-current={date === todayString ? 'date' : undefined} onClick={() => onDay(date)} onFocus={() => void app.prefetch(dayDescriptor(date))} onPointerEnter={() => void app.prefetch(dayDescriptor(date))}>
            <span className="date-num">{day}</span>{entry.has_me ? <span className="shift-badge mine"><span className="shift-t">{entry.my_shift_time || ''}</span><span className="shift-sep">~</span><span className="shift-t">{entry.my_shift_end_time || ''}</span></span> : otherCount > 0 ? <span className="shift-badge other">{otherCount}人</span> : null}
          </button>;
        })}</div>}
      </Result>
    </section>
  </div>;
}

export function SearchPage({ app, month, onMonthChange = () => {}, active, search, setSearch, onStaff }: MonthProps & { app: AppData; active: boolean; search: string; setSearch: (value: string) => void; onStaff: (id: number, month: Month) => void }) {
  const debounced = useDebounced(search.trim());
  const query = useView<Person[]>(app, searchDescriptor(month, debounced), active);
  const current = debounced === search.trim();
  return <section className="search-page" aria-label="スタッフ">
    <div className="mobile-calendar-overview page-month-overview"><MonthSwitcher value={month} onChange={onMonthChange} label="スタッフの表示月" /></div>
    <div className="search-page-content">
      <label className="field-label" htmlFor="staffSearchInput">名前・従業員コード</label><input className="form-control" id="staffSearchInput" type="search" maxLength={100} autoComplete="off" placeholder="スタッフを検索" value={search} onChange={e => setSearch(e.target.value)} />
      <div className="search-results" aria-live="polite">{current ? <Result state={query} label="検索中…">{query.value && (query.value.length ? query.value.map(person => <button key={person.user_id} type="button" className="search-person" onClick={() => onStaff(person.user_id, month)} onFocus={() => void app.prefetch(staffDescriptor(month, person.user_id))} onPointerEnter={() => void app.prefetch(staffDescriptor(month, person.user_id))}><span><strong>{person.name}</strong><small>{person.employee_code || 'コード未設定'}</small></span><Icon name="chevron-right" /></button>) : <Empty>該当するスタッフはいません</Empty>)}</Result> : <Loading label="検索中" />}</div>
    </div>
  </section>;
}

const payStatus = { ...requestLabels, unsubmitted: '未提出', missing: 'データなし' };
const yen = (amount: number) => amount.toLocaleString('ja-JP') + '円';
const hours = (minutes: number) => Math.floor(minutes / 60) + '時間' + (minutes % 60 ? minutes % 60 + '分' : '');

function PaySummary({ data, onOpenWages }: { data: PayData; onOpenWages: () => void }) {
  const { rate, requested } = data;
  const desired = requested && 'work_days' in requested ? requested : null;
  const partial = desired?.status === 'partial';
  const confirmedAmount = rate ? yen(data.estimated_yen) : '時給未設定';
  const requestedAmount = !requested ? '—' : !('work_days' in requested) ? payStatus[requested.status]
    : rate && requested.estimated_yen !== null ? yen(requested.estimated_yen) : '時給未設定';
  const longest = Math.max(confirmedAmount.length, requestedAmount.length);
  const row = (label: string, format: (totals: PayTotals) => string) =>
    <tr><th scope="row">{label}</th><td>{format(data)}</td><td>{desired ? format(desired) : '—'}</td></tr>;

  return <div aria-live="polite" className="pay-summary">
    <div className="pay-total" style={{ fontSize: `min(2rem, ${Math.min(7.8, 67 / longest)}cqi)` }}>
      <div><span>確定シフト</span><strong className={rate ? '' : 'pay-status'}>{confirmedAmount}</strong></div>
      <div><span>希望シフト{partial && <small>一部期間</small>}</span>
        <strong className={rate && desired ? '' : 'pay-status'}>{requestedAmount}</strong></div>
    </div>
    <h2 id="pay-details">勤務内訳</h2>
    <table aria-labelledby="pay-details">
      <thead><tr><th scope="col">項目</th><th scope="col">確定</th><th scope="col">{partial ? '希望（一部）' : '希望'}</th></tr></thead>
      <tbody>
        {row('出勤日数', t => t.work_days == null ? '—' : t.work_days + '日')}
        {data.shift_count !== data.work_days && row('シフト件数', t => t.shift_count + '件')}
        {row('予定時間', t => hours(t.scheduled_minutes))}
        {row('休憩時間', t => hours(t.break_minutes))}
        {row('実働時間', t => hours(t.worked_minutes))}
        {row('深夜時間', t => hours(t.night_minutes))}
        {rate?.holiday && row('休日勤務', t => hours(t.holiday_minutes))}
      </tbody>
    </table>
    <button type="button" className="pay-settings" onClick={onOpenWages}>
      <span>{rate ? '時給設定' : '時給を設定する'}</span>
      {rate && <strong>{yen(rate.wage)}</strong>}<Icon name="chevron-right" />
    </button>
    {rate && <p className="pay-rate">深夜割増率 {rate.bonus}%{rate.holiday && <>　休日時給 {yen(rate.wage + rate.holiday.amount)}</>}</p>}
  </div>;
}

export function PayPage({ app, month, onMonthChange = () => {}, active, settings, onOpenWages }: MonthProps & { app: AppData; active: boolean; settings: Settings; onOpenWages: () => void }) {
  const query = useView<PayData>(app, payDescriptor(month, settings, !!app.prefix), active);
  return <section className="pay-page" aria-label="勤務時間と給与の概算">
    <div className="mobile-calendar-overview page-month-overview"><MonthSwitcher value={month} onChange={onMonthChange} label="給与の対象月" /></div>
    <div className="pay-page-content">
      <Result state={query} label="計算中…">{query.value && <PaySummary data={query.value} onOpenWages={onOpenWages} />}</Result>
      <div className="pay-note">
        <p>希望分は予定が6時間超〜8時間未満なら45分、8時間以上なら60分の休憩を仮定します。勤務の中央に置き、22時までに終わるよう前倒しします。収まらない場合は中央に置き、深夜の休憩分も控除します。</p>
        <p>{app.prefix && '架空の'}予定に基づく概算で、実際の支給額とは異なる場合があります。深夜帯は22:00〜翌5:00。残業割増、交通費、税金は含みません。</p>
      </div>
    </div>
  </section>;
}
