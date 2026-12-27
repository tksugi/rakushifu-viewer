import { WageSettings } from './WageSettings';
import { Manual } from './Manual';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CalendarPage, SearchPage, PayPage } from './pages';
import { Details } from './Details';
import type { Selection } from './Details';
import { dateParts, AppData, calendarDescriptor, searchDescriptor, payDescriptor, defaultSettings, moveMonth, validMonth } from './data';
import { Icon } from './ui';
import { publishSessionChange } from './session-events';
import type { Month, Settings } from './types';

const tabs = [
  ['calendar', 'calendar3', 'カレンダー', 'カレンダーを表示'],
  ['pay', 'cash-coin', '給与', '給与の概算を表示'],
  ['search', 'people', 'スタッフ', 'スタッフを表示'],
  ['account', 'person-circle', 'アカウント', 'アカウントを表示'],
] as const;
type Page = typeof tabs[number][0];

export function App({ app, visible = true }: { app: AppData; visible?: boolean }) {
  const [month, setMonth] = useState<Month>(() => { const now = new Date(); return { year: now.getFullYear(), month: now.getMonth() + 1 }; });
  const [page, setPage] = useState<Page>('calendar');
  const [requested, setRequested] = useState(false);
  const showingRequests = page === 'calendar' && requested;
  const [showWages, setShowWages] = useState(false);
  const [adding, setAdding] = useState(false);
  const now = new Date();
  const initialDay = [month.year, month.month, month.year === now.getFullYear() && month.month === now.getMonth()+1 ? now.getDate() : 1].map(n => String(n).padStart(2, '0')).join('-');
  const [search, setSearch] = useState('');
  const [settings, setSettings] = useState<Settings>(defaultSettings);
  useEffect(() => {
    if (!app.info) return;
    try { localStorage.removeItem(`${app.prefix ? 'sample-' : ''}pay-settings-${app.info.user_id}`); }
    catch { /* Browser storage may be disabled. */ }
  }, [app]);
  const [selection, setSelection] = useState<Selection | null>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const scroll = useRef<Record<Page, number>>({ calendar: 0, search: 0, pay: 0, account: 0 });
  const pendingScroll = useRef<number | null>(null);
  function select(next: Selection) { returnFocus.current = document.activeElement as HTMLElement; setSelection(next); }
  const swipe = useRef<{ x: number; y: number } | null>(null);
  function changePage(next: Page) {
    swipe.current = null;
    if (page === 'account' && showWages) {
      setShowWages(false);
      if (next === page) window.scrollTo({ top: 0 });
    }
    if (next === page) return;
    scroll.current[page] = page === 'account' ? 0 : window.scrollY;
    pendingScroll.current = scroll.current[next];
    setPage(next);
  }
  function openWages() {
    changePage('account');
    setShowWages(true);
  }
  useLayoutEffect(() => {
    if (pendingScroll.current != null) { window.scrollTo({ top: pendingScroll.current, behavior: 'instant' }); pendingScroll.current = null; }
    if (page === 'search' && window.matchMedia('(min-width: 760px)').matches) document.getElementById('staffSearchInput')?.focus({ preventScroll: true });
  }, [page]);
  // Wait for the selected calendar before warming adjacent months and sibling tabs.
  // Limit speculative upstream traffic to the existing three-month cache window.
  useEffect(() => {
    if (showingRequests) return;
    let canceled = false;
    const timer = setTimeout(async () => {
      try {
        if (!visible || document.hidden || app.ended) return;
        await app.client.fetchQuery(app.options(calendarDescriptor(month)));
        if (canceled || document.hidden || app.ended) return;
        await app.prefetch(searchDescriptor(month, ''));
        if (canceled || document.hidden || app.ended) return;
        await app.prefetch(payDescriptor(month, settings, !!app.prefix));
        for (const delta of [1, -1]) {
          if (canceled || document.hidden || app.ended) return;
          const adjacent = moveMonth(month, delta);
          if (validMonth(adjacent)) await app.prefetch(calendarDescriptor(adjacent));
        }
      } catch { /* Visible queries present errors; speculative loads are best effort. */ }
    }, 450);
    return () => { canceled = true; clearTimeout(timer); };
    // Settings changes are handled by the pay query, never by a full prefetch sweep.
  }, [app, month, visible, showingRequests]);
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const update = () => setScrolled(window.scrollY > 4);
    update(); window.addEventListener('scroll', update, { passive: true });
    return () => window.removeEventListener('scroll', update);
  }, []);
  return <>
    <header className={`app-header${scrolled ? ' scrolled' : ''}`} id="appHeader">
      <div className="header-inner">
        <div className="brand-lockup"><span className="brand-icon" aria-hidden="true"><Icon name="calendar2-week" /></span><span>シフトビューア</span></div>
        {!app.prefix && !showingRequests && <button className="add-shift" onClick={() => setAdding(true)}>＋ シフト登録</button>}
      </div>
    </header>
    <main className="page-shell"
      onTouchStart={event => {
        swipe.current = null;
        if (!visible || adding || selection || page === 'account' || event.touches.length !== 1) return;
        if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]')) return;
        const touch = event.touches[0];
        swipe.current = { x: touch.clientX, y: touch.clientY };
      }}
      onTouchCancel={() => { swipe.current = null; }}
      onTouchEnd={event => {
        const start = swipe.current;
        swipe.current = null;
        if (!start || !visible || adding || selection || event.touches.length) return;
        const touch = event.changedTouches[0];
        const dx = touch.clientX - start.x;
        const dy = touch.clientY - start.y;
        if (Math.abs(dx) < 60 || Math.abs(dx) < 2 * Math.abs(dy)) return;
        const next = moveMonth(month, dx < 0 ? 1 : -1);
        if (validMonth(next)) setMonth(next);
      }}
    >
      {app.prefix && <aside className="sample-notice" role="note"><strong>サンプル表示 · すべて架空のデータです</strong><span>60人のスタッフと月ごとのシフトで、カレンダー・検索・給与概算をお試しください。実際のらくしふへの通信は行いません。</span></aside>}
      <div hidden={page !== 'calendar'}><CalendarPage app={app} requested={requested} setRequested={setRequested} month={month} onMonthChange={setMonth} active={visible && page === 'calendar' && !selection} onDay={date => select({ kind: 'day', date })} /></div>
      <div hidden={page !== 'search'}><SearchPage app={app} month={month} onMonthChange={setMonth} active={visible && page === 'search' && !selection} search={search} setSearch={setSearch} onStaff={(id, staffMonth) => select({ kind: 'staff', id, month: staffMonth })} /></div>
      <div hidden={page !== 'pay'}><PayPage app={app} onOpenWages={openWages} month={month} onMonthChange={setMonth} active={visible && page === 'pay' && !selection} settings={settings} /></div>
      <section hidden={page !== 'account'} className="account-panel">
        <div hidden={showWages}>
          <h1>アカウント</h1>
          <button className="account-menu-item" onClick={openWages}>
            <Icon name="cash-coin" />時給設定<Icon name="chevron-right" />
          </button>
          {app.prefix ? <a className="logout-link" href="/login">サンプルを終了</a> : <form method="post" action="/logout" onSubmit={event => {
            event.preventDefault(); publishSessionChange(); app.end(false);
            const form = document.createElement('form'); form.method = 'post'; form.action = '/logout'; form.hidden = true; document.body.appendChild(form); form.submit();
          }}><button className="logout-link" type="submit" aria-label="ログアウト"><Icon name="box-arrow-right" /><span>ログアウト</span></button></form>}
        </div>
        <div hidden={!showWages}>
          <button className="account-back" onClick={() => setShowWages(false)}>
            <Icon name="chevron-left" />アカウントに戻る
          </button>
          <WageSettings app={app} active={page === 'account' && showWages} settings={settings} onSaved={setSettings} />
        </div>
      </section>
    </main>
    {adding && visible && <Manual app={app} date={initialDay} close={() => setAdding(false)} onSaved={iso => { setMonth(dateParts(iso)); setRequested(false); changePage('calendar'); }} />}
    <nav className="floating-nav" aria-label="画面の切り替え">
      {tabs.map(([value, icon, text, label]) => <button key={value} type="button" className={`dock-item dock-page${page === value ? ' is-active' : ''}`} aria-label={label} aria-current={page === value ? 'page' : undefined} title={label} onClick={() => changePage(value)}><Icon name={icon} /><span>{text}</span></button>)}
    </nav>
    <Details app={app} initial={selection} visible={visible} onClose={() => setSelection(null)} returnFocus={returnFocus.current} />
  </>;
}
