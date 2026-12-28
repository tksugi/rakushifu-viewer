// React migration of the former DOM-script refresh regressions.
// All responses, identities and settings here are synthetic.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { AppData, calendarDescriptor, payDescriptor, searchDescriptor, staffDescriptor, defaultSettings, moveMonth, validDate } from '../frontend/data';
import { useView } from '../frontend/hooks';
import { PayPage, SearchPage } from '../frontend/pages';
import { SessionGate } from '../frontend/SessionGate';
import { App } from '../frontend/App';
import { readFileSync } from 'node:fs';

const month = { year: 2026, month: 11 };
const instances: AppData[] = [];
const pay = { user_id: 1, estimated_yen: 1300, shift_count: 1, scheduled_minutes: 90, break_minutes: 30, worked_minutes: 60, night_minutes: 0 };
beforeAll(() => { const style = document.createElement('style'); style.textContent = readFileSync('frontend/style.css', 'utf8'); document.head.appendChild(style); });
function fixture(initialSessionStatus = 200, prefix = '') {
  const state = { sessionStatus: initialSessionStatus, status: 200, scope: 'synthetic-session', remaining: 120, revision: 'r1', fetched: Date.now() / 1000, expires: 3600 as number | null };
  const requests: { url: string; options?: RequestInit }[] = [];
  const fetcher = vi.fn(async (url: RequestInfo | URL, options?: RequestInit) => {
    requests.push({ url: String(url), options });
    const session = String(url).endsWith('/api/session');
    const refresh = String(url).endsWith('/api/auth/refresh');
    const status = (session || refresh) ? state.sessionStatus : state.status;
    const data = session ? { scope: state.scope, user_id: 1, expires_in: state.expires } : String(url).includes('/staff') ? [] : String(url).includes('/shifts') ? { workers: [], has_my_shift: false, count: 0 } : pay;
    return new Response(JSON.stringify(status >= 400 ? { error: '架空の通信エラー' } : data), { status, headers: { 'Content-Type': 'application/json', 'X-App-Scope': state.scope, 'X-Shift-Revision': state.revision, 'X-Shift-Fetched-At': String(state.fetched), 'X-Shift-Remaining-Seconds': String(state.remaining) } });
  });
  const end = vi.fn();
  const app = new AppData(prefix, end, fetcher as typeof fetch);
  instances.push(app);
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={app.client}>{children}</QueryClientProvider>;
  return { app, state, requests, fetcher, end, wrapper, count: (part: string) => requests.filter(r => r.url.includes(part)).length };
}
async function advance(time = 10) { await act(async () => { await vi.advanceTimersByTimeAsync(time); }); }

beforeEach(() => {
  document.body.classList.remove("session-checking");
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-02T12:00:00+09:00'));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 0));
  vi.stubGlobal('cancelAnimationFrame', clearTimeout);
  vi.stubGlobal('matchMedia', () => ({ matches: true, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  localStorage.clear();
});
afterEach(() => { cleanup(); instances.splice(0).forEach(app => app.end(false)); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('React refresh and cache integration', () => {
  it('shares one refresh across concurrent expired access requests and retries each once', async () => {
    const f = fixture(); await f.app.ensureSession();
    let refreshed = false;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    f.fetcher.mockImplementation(async (url) => {
      if (String(url).endsWith('/api/auth/refresh')) {
        await gate; refreshed = true;
        return new Response('{}', { status: 200 });
      }
      return new Response(JSON.stringify(pay), { status: refreshed ? 200 : 401 });
    });
    const pending = Promise.all([
      f.app.client.fetchQuery(f.app.options(calendarDescriptor(month))),
      f.app.client.fetchQuery(f.app.options(searchDescriptor(month, ''))),
    ]);
    await advance();
    expect(f.fetcher.mock.calls.filter(([url]) => String(url).endsWith('/api/auth/refresh'))).toHaveLength(1);
    release(); await pending;
    expect(f.app.ended).toBe(false);
    expect(f.fetcher.mock.calls.filter(([url]) => String(url).includes('/api/calendar'))).toHaveLength(2);
  });
  it('does not restore the session or retry data after logout during refresh', async () => {
    const f = fixture(); await f.app.ensureSession();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    f.fetcher.mockImplementation(async (url) => {
      if (String(url).endsWith('/api/auth/refresh')) { await gate; return new Response('{}'); }
      return new Response('{}', { status: 401 });
    });
    const pending = f.app.client.fetchQuery(f.app.options(calendarDescriptor(month))).catch(error => error);
    await advance(); f.app.end(false); release(); await pending;
    expect(f.app.info).toBeNull();
    expect(f.app.cache.entries.size).toBe(0);
    expect(f.fetcher.mock.calls.filter(([url]) => String(url).includes('/api/calendar'))).toHaveLength(1);
    const refreshRequest = f.fetcher.mock.calls.find(([url]) => String(url).endsWith('/api/auth/refresh'));
    expect(refreshRequest?.[1]?.signal?.aborted).toBe(true);
  });
  it('keeps a session on transient refresh failure and can recover on the next check', async () => {
    const f = fixture();
    let transient = true;
    f.fetcher.mockImplementation(async (url) => {
      if (String(url).endsWith('/api/auth/refresh')) {
        return new Response('{}', { status: transient ? 503 : 200 });
      }
      return new Response(JSON.stringify({ scope: 'synthetic-session', user_id: 1, expires_in: 2592000 }), { status: transient ? 401 : 200 });
    });
    await expect(f.app.ensureSession()).rejects.toThrow('更新');
    expect(f.app.ended).toBe(false);
    transient = false; await f.app.ensureSession();
    expect(f.app.info?.scope).toBe('synthetic-session');
  });
  it('ends the session if the retried API still rejects authentication without a refresh loop', async () => {
    const f = fixture();
    f.fetcher.mockImplementation(async url => new Response('{}', {
      status: String(url).endsWith('/api/auth/refresh') ? 200 : 401,
    }));
    await expect(f.app.ensureSession()).rejects.toThrow('ログイン');
    expect(f.app.ended).toBe(true);
    expect(f.fetcher.mock.calls.filter(([url]) => String(url).endsWith('/api/auth/refresh'))).toHaveLength(1);
    expect(f.fetcher.mock.calls.filter(([url]) => String(url).endsWith('/api/session'))).toHaveLength(2);
  });
  it('keeps a 30-day session past the browser timer limit and clears it at the fixed deadline', async () => {
    const f = fixture();
    const lifetime = 30 * 24 * 60 * 60 * 1000;
    f.state.expires = lifetime / 1000;
    await f.app.ensureSession();
    await advance(2147483647);
    expect(f.app.ended).toBe(false);
    await advance(lifetime - 2147483647 - 1);
    expect(f.app.ended).toBe(false);
    await advance(1);
    expect(f.app.ended).toBe(true);
    expect(f.end).toHaveBeenCalledOnce();
    expect(f.app.info).toBeNull();
  });
  it('keeps scheduled refresh when the active calendar is selected again', async () => {
    const f = fixture(); await f.app.ensureSession();
    const hook = renderHook(() => useView(f.app, calendarDescriptor(month), true), { wrapper: f.wrapper });
    await advance(); expect(f.count('/api/calendar')).toBe(1);
    hook.rerender(); await advance(120010);
    expect(f.count('/api/calendar')).toBe(2);
  });
  it('keeps stale data on transient failure and retries even after rerender', async () => {
    const f = fixture(); await f.app.ensureSession();
    const hook = renderHook(() => useView(f.app, calendarDescriptor(month), true), { wrapper: f.wrapper });
    await advance(); f.state.status = 503;
    await advance(120010); expect(hook.result.current.value).toEqual(pay); expect(hook.result.current.error).toBeTruthy();
    hook.rerender(); f.state.status = 200; await advance(30010);
    expect(f.count('/api/calendar')).toBe(3); expect(hook.result.current.error).toBeNull();
  });
  it('backs off repeated refresh failures from 30 to 60 to 120 seconds', async () => {
    const f = fixture(); await f.app.ensureSession();
    renderHook(() => useView(f.app, calendarDescriptor(month), true), { wrapper: f.wrapper });
    await advance(); f.state.status = 503;
    await advance(120001); expect(f.count('/api/calendar')).toBe(2);
    await advance(30010); expect(f.count('/api/calendar')).toBe(3);
    await advance(30000); expect(f.count('/api/calendar')).toBe(3);
    await advance(30010); expect(f.count('/api/calendar')).toBe(4);
    await advance(60000); expect(f.count('/api/calendar')).toBe(4);
    await advance(60010); expect(f.count('/api/calendar')).toBe(5);
  });
  it('recovers from initial session failure and removes legacy settings without importing them', async () => {
    const f = fixture(503);
    localStorage.setItem('pay-settings-1', JSON.stringify({ hourly_wage: '1300', night_bonus_percent: '30' }));
    render(<SessionGate app={f.app} />, { wrapper: f.wrapper }); await advance();
    expect(screen.getByRole('alert').textContent).toContain('認証状態'); expect(f.count('/api/pay/estimate')).toBe(0);
    f.state.sessionStatus = 200; await advance(31000); await advance(1000);
    expect(f.count('/api/pay/estimate')).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: '給与の概算を表示' }));
    await advance();
    const request = f.requests.find(r => r.url.endsWith('/api/pay/estimate'));
    expect(JSON.parse(String(request?.options?.body))).toEqual({ ...month, saved: true, include_requested: true });
    expect(localStorage.getItem('pay-settings-1')).toBeNull();
  });
  it('401 clears private queries, aborts initialization, and never retries', async () => {
    const f = fixture(401);
    render(<SessionGate app={f.app} />, { wrapper: f.wrapper }); await advance();
    expect(f.app.ended).toBe(true); expect(f.end).toHaveBeenCalledOnce();
    expect(f.app.client.getQueryCache().getAll()).toHaveLength(0);
    await advance(120010); expect(f.count('/api/pay/estimate')).toBe(0); expect(f.count('/api/session')).toBe(1);
  });
  it('reuses fresh pay across tabs and keys changed settings separately', async () => {
    const f = fixture(); await f.app.ensureSession();
    const options = f.app.options(payDescriptor(month, defaultSettings));
    await f.app.client.fetchQuery(options); await f.app.client.fetchQuery(options);
    expect(f.count('/api/pay/estimate')).toBe(1);
    await f.app.client.fetchQuery(f.app.options(payDescriptor(month, { ...defaultSettings, version: 'new' })));
    expect(f.count('/api/pay/estimate')).toBe(2);
  });
  it('prefetch deduplicates and makes the first tab visit synchronous', async () => {
    const f = fixture(); await f.app.ensureSession();
    await Promise.all([f.app.prefetch(searchDescriptor(month, '')), f.app.prefetch(searchDescriptor(month, ''))]);
    const hook = renderHook(() => useView(f.app, searchDescriptor(month, ''), true), { wrapper: f.wrapper });
    expect(hook.result.current.value).toEqual([]); await advance(); expect(f.count('/api/staff')).toBe(1);
  });
  it('does not evict a different query while its request is still in flight', async () => {
    const f = fixture(); await f.app.ensureSession();
    let finish!: (response: Response) => void;
    f.fetcher.mockImplementationOnce(() => new Promise(done => { finish = done; }));
    const options = f.app.options(searchDescriptor(month, ''));
    const pending = f.app.client.fetchQuery(options);
    await advance();
    await f.app.client.fetchQuery(f.app.options(calendarDescriptor(month)));
    expect(f.app.client.getQueryState(options.queryKey)?.fetchStatus).toBe('fetching');
    finish(new Response('[]', { headers: { 'X-App-Scope': f.state.scope, 'X-Shift-Revision': 'r1', 'X-Shift-Fetched-At': String(f.state.fetched), 'X-Shift-Remaining-Seconds': '120' } }));
    expect((await pending).data).toEqual([]);
  });
  it('does not carry data from another month or search condition while loading', async () => {
    const f = fixture(); await f.app.ensureSession();
    const hook = renderHook(({ q }) => useView(f.app, searchDescriptor(month, q), true), { wrapper: f.wrapper, initialProps: { q: '' } });
    await advance(); expect(hook.result.current.value).toEqual([]);
    f.fetcher.mockImplementationOnce(() => new Promise(() => {}));
    hook.rerender({ q: '架空' }); expect(hook.result.current.value).toBeUndefined();
  });
  it('removes a revoked staff record from the displayed result', async () => {
    const f = fixture(); await f.app.ensureSession();
    const hook = renderHook(() => useView(f.app, staffDescriptor(month, 2), true), { wrapper: f.wrapper });
    await advance(); f.state.status = 404;
    await advance(120010); expect(hook.result.current.revoked).toBe(true); expect(hook.result.current.value).toBeUndefined();
  });
  it('does not refresh a hidden tab', async () => {
    const f = fixture(); await f.app.ensureSession();
    const hook = renderHook(({ enabled }) => useView(f.app, calendarDescriptor(month), enabled), { wrapper: f.wrapper, initialProps: { enabled: true } });
    await advance(); hook.rerender({ enabled: false }); await advance(120010);
    expect(f.count('/api/calendar')).toBe(1);
  });
  it('uses upstream remaining freshness rather than extending it on a cache hit', async () => {
    const f = fixture(); f.state.remaining = 30; await f.app.ensureSession();
    const first = await f.app.client.fetchQuery(f.app.options(calendarDescriptor(month)));
    await advance(20000);
    expect(await f.app.client.fetchQuery(f.app.options(calendarDescriptor(month)))).toBe(first);
    await advance(10001); await f.app.client.fetchQuery(f.app.options(calendarDescriptor(month)));
    expect(f.count('/api/calendar')).toBe(2);
  });
  it('invalidates derived views when the monthly revision changes', async () => {
    const f = fixture(); await f.app.ensureSession();
    const old = await f.app.client.fetchQuery(f.app.options(payDescriptor(month, defaultSettings)));
    await advance(120001); f.state.revision = 'r2'; f.state.fetched = Date.now() / 1000;
    await f.app.client.fetchQuery(f.app.options(calendarDescriptor(month)));
    expect(old.invalid).toBe(true);
    expect(f.app.client.getQueryState(f.app.options(payDescriptor(month, defaultSettings)).queryKey)?.isInvalidated).toBe(true);
  });
  it('bounds both cache layers when browsing many months', async () => {
    const f = fixture(); await f.app.ensureSession();
    for (let n = 1; n <= 8; n++) await f.app.client.fetchQuery(f.app.options(calendarDescriptor({ year: 2026, month: n })));
    expect(f.app.cache.entries.size).toBeLessThanOrEqual(3);
    expect(f.app.client.getQueryCache().getAll().length).toBeLessThanOrEqual(3);
  });
});

describe('session and input boundaries', () => {
  it('tracks horizontal drags, previews cached months and cancels without navigating', async () => {
    const f = fixture(); await f.app.ensureSession();
    await f.app.client.fetchQuery(f.app.options(calendarDescriptor(moveMonth(month, 1))));
    render(<App app={f.app} />, { wrapper: f.wrapper }); await advance();
    const main = screen.getByRole('main');
    const calendar = main.querySelector('.calendar-wrapper')!;
    const start = () => fireEvent.touchStart(calendar, { touches: [{ clientX: 200, clientY: 200 }] });
    const move = (x: number, y = 200) => fireEvent.touchMove(calendar, { touches: [{ clientX: x, clientY: y }] });
    const end = (x: number) => fireEvent.touchEnd(calendar, { touches: [], changedTouches: [{ clientX: x, clientY: 200 }] });
    const requests = f.requests.length;
    start();
    move(100);
    const mode = screen.getByRole('group', { name: 'シフトの表示切り替え' });
    expect(mode.closest('.month-track')).toBeNull();
    expect(main.querySelectorAll('#calendarPage .calendar-mode')).toHaveLength(1);
    expect(main.querySelector('.month-preview .calendar-sidebar')).toBeNull();
    expect(main.querySelector('.month-preview .month-switch-btn')).toBeNull();
    expect(main.querySelector<HTMLElement>('.month-track')?.style.transform).toContain('-100px');
    expect(main.querySelector('.month-preview .calendar-wrapper')?.getAttribute('aria-label')).toBe('2026年12月のカレンダー');
    expect(main.querySelectorAll('.month-preview button.calendar-day')).toHaveLength(31);
    move(230);
    expect(main.querySelector('.month-preview .calendar-wrapper')?.getAttribute('aria-label')).toBe('2026年10月のカレンダー');
    fireEvent.touchCancel(calendar);
    expect(main.querySelector('.month-preview')).toBeNull();
    expect(main.querySelector<HTMLElement>('.month-track')?.style.transform).toBe('');
    start();
    move(195, 230);
    move(70);
    end(70);
    expect(main.querySelector('.calendar-wrapper')?.getAttribute('aria-label')).toBe('2026年11月のカレンダー');
    expect(f.requests).toHaveLength(requests);
  });

  it('distinguishes a short flick from a slow drag or a pause before release', async () => {
    const f = fixture(); await f.app.ensureSession();
    render(<App app={f.app} />, { wrapper: f.wrapper }); await advance();
    const main = screen.getByRole('main');
    const calendar = main.querySelector('.calendar-wrapper')!;
    function gesture(duration: number, pause: number) {
      const touch = (type: string, x: number, timeStamp: number) => {
        const event = new Event(type, { bubbles: true });
        const point = { clientX: x, clientY: 200 };
        Object.defineProperties(event, {
          timeStamp: { value: 1000 + timeStamp },
          touches: { value: type === 'touchend' ? [] : [point] },
          changedTouches: { value: [point] },
        });
        fireEvent(calendar, event);
      };
      touch('touchstart', 160, 0);
      touch('touchmove', 120, duration);
      touch('touchend', 120, duration + pause);
      return main.querySelector('.calendar-wrapper')?.getAttribute('aria-label');
    }
    expect(gesture(200, 0)).toBe('2026年11月のカレンダー');
    expect(gesture(40, 200)).toBe('2026年11月のカレンダー');
    expect(gesture(40, 0)).toBe('2026年12月のカレンダー');
  });

  it('changes the shared month by swiping without switching tabs', async () => {
    const f = fixture(); await f.app.ensureSession();
    render(<App app={f.app} />, { wrapper: f.wrapper }); await advance();
    const main = screen.getByRole('main');
    const tabs = screen.getByRole('navigation').querySelectorAll('button');
    expect(main.querySelector('.month-track .month-switch-btn')).toBeNull();
    expect(Array.from(tabs, tab => tab.textContent)).toEqual(['カレンダー', '給与', 'スタッフ', 'アカウント']);
    function swipe(dx: number, expected: string, dy = 0, target: Element = main.querySelector(':scope > :not([hidden]) .month-track, .account-panel:not([hidden])')!) {
      fireEvent.touchStart(target, { touches: [{ clientX: 160, clientY: 200 }] });
      fireEvent.touchEnd(target, { touches: [], changedTouches: [{ clientX: 160 + dx, clientY: 200 + dy }] });
      expect(main.querySelector('.calendar-wrapper')?.getAttribute('aria-label')).toBe(expected + 'のカレンダー');
    }
    swipe(-100, '2026年11月', 0, screen.getByRole('button', { name: '希望' }));
    swipe(-100, '2026年11月', 0, main.querySelector('.month-panel')!);
    swipe(-100, '2026年11月', 0, main.querySelector('#calendarPage .mobile-month-switcher button')!);
    swipe(-25, '2026年11月');
    swipe(-80, '2026年11月', 150);
    swipe(-100, '2026年12月');
    expect(tabs[0].getAttribute('aria-current')).toBe('page');
    fireEvent.click(tabs[1]);
    swipe(-100, '2026年12月', 0, main.querySelector('.pay-mode')!);
    swipe(-100, '2027年1月');
    expect(tabs[1].getAttribute('aria-current')).toBe('page');
    fireEvent.click(tabs[2]);
    swipe(100, '2027年1月', 0, main.querySelector('#staffSearchInput')!);
    swipe(100, '2026年12月');
    expect(tabs[2].getAttribute('aria-current')).toBe('page');
    fireEvent.click(tabs[3]);
    swipe(100, '2026年12月');
    expect(tabs[3].getAttribute('aria-current')).toBe('page');
  });

  it('clears private caches before submitting the existing POST logout', async () => {
    const f = fixture(); await f.app.ensureSession();
    const submit = vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(() => {});
    render(<App app={f.app} />, { wrapper: f.wrapper }); await advance();
    fireEvent.click(screen.getByRole("button", { name: "アカウントを表示" }));
    fireEvent.click(screen.getByRole('button', { name: 'ログアウト' }));
    expect(f.app.ended).toBe(true); expect(f.end).toHaveBeenCalledWith(false);
    expect(f.app.cache.entries.size).toBe(0); expect(submit).toHaveBeenCalledOnce();
    const form = submit.mock.instances[0] as HTMLFormElement;
    expect(form.method).toBe('post'); expect(new URL(form.action).pathname).toBe('/logout'); form.remove();
  });
  it('blocks late responses even if the transport ignores abort', async () => {
    const f = fixture(); await f.app.ensureSession();
    let finish!: (r: Response) => void;
    let signal: AbortSignal | null | undefined;
    f.fetcher.mockImplementationOnce((_url, options) => { signal = options?.signal; return new Promise(done => { finish = done; }); });
    const pending = f.app.client.fetchQuery(f.app.options(calendarDescriptor(month))).catch(e => e);
    await advance(); f.app.end(false); expect(signal?.aborted).toBe(true);
    finish(new Response(JSON.stringify({ private: 'synthetic' }))); await pending;
    expect(f.app.cache.entries.size).toBe(0); expect(f.app.client.getQueryCache().getAll()).toHaveLength(0);
  });
  it('clears data if the cookie now identifies another session', async () => {
    const f = fixture(); await f.app.ensureSession();
    await f.app.client.fetchQuery(f.app.options(calendarDescriptor(month)));
    f.state.scope = 'another-synthetic-session';
    await expect(f.app.ensureSession(true)).rejects.toThrow('Session changed');
    expect(f.app.cache.entries.size).toBe(0); expect(f.app.ended).toBe(true);
  });
  it('clears at the local expiry deadline without waiting for another API request', async () => {
    const f = fixture(); f.state.expires = 1; await f.app.ensureSession();
    await advance(1001); expect(f.app.ended).toBe(true); expect(f.end).toHaveBeenCalledOnce();
  });
  it('conceals private UI while a return-to-tab session check is failing', async () => {
    const f = fixture(); render(<SessionGate app={f.app} />, { wrapper: f.wrapper }); await advance();
    expect(screen.getByRole('region', { name: '2026年11月のカレンダー' })).toBeTruthy();
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    fireEvent(document, new Event('visibilitychange')); await advance();
    f.state.sessionStatus = 503;
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    fireEvent(document, new Event('visibilitychange')); await advance();
    expect(screen.queryByRole('region', { name: '2026年11月のカレンダー' })).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('認証状態');
    f.state.sessionStatus = 200; await advance(30010);
    expect(screen.getByRole('region', { name: '2026年11月のカレンダー' })).toBeTruthy();
  });
  it('conceals portaled detail dialogs too and restores them only after session verification', async () => {
    const f = fixture(); render(<SessionGate app={f.app} />, { wrapper: f.wrapper }); await advance();
    await advance(100);
    fireEvent.click(screen.getByRole('button', { name: '11月1日 出勤0人' })); await advance(300);
    expect(screen.getByRole('dialog')).toBeTruthy();
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    fireEvent(document, new Event('visibilitychange'));
    expect(document.body.classList.contains('session-checking')).toBe(true);
    await advance(300); expect(screen.queryByRole('dialog')).toBeNull();
    f.state.sessionStatus = 503;
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    fireEvent(document, new Event('visibilitychange')); await advance(300);
    expect(screen.queryByRole('dialog')).toBeNull();
    f.state.sessionStatus = 200; await advance(30010);
    expect(document.body.classList.contains('session-checking')).toBe(false);
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
  it('keeps sample wages in memory and defaults to the actual month even after navigation', async () => {
    const f = fixture(200, '/sample'); await f.app.ensureSession();
    render(<App app={f.app} />, { wrapper: f.wrapper });
    const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
    click('給与の概算を表示');
    await advance();
    expect(screen.queryByRole('spinbutton')).toBeNull();
    expect(screen.getByText('時給未設定')).toBeTruthy();
    expect(screen.queryByText('アカウントから時給を設定してください。')).toBeNull();
    click('時給を設定する');
    expect(screen.getByRole('button', { name: 'アカウントを表示' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('heading', { name: '時給設定' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: '＋ 基本給を設定' })).toBeTruthy();
    click('給与の概算を表示');
    click('次月');
    click('アカウントを表示');
    expect(screen.queryByRole('button', { name: '＋ 基本給を設定' })).toBeNull();
    click('時給設定');
    expect(screen.queryByRole('link', { name: 'サンプルを終了' })).toBeNull();
    click('＋ 基本給を設定');
    const wage = screen.getByLabelText('時給') as HTMLInputElement;
    for (const value of ['-1','100001','']) {
      fireEvent.change(wage, {target:{value}});
      expect(wage.checkValidity()).toBe(false);
    }
    fireEvent.change(wage, {target:{value:'1200'}});
    expect(screen.queryByLabelText('休日手当')).toBeNull();
    fireEvent.click(screen.getByRole('switch'));
    expect((screen.getByText('追加する') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('休日手当'), { target: { value: '100' } });
    click('土');
    click('追加する');
    click('アカウントに戻る');
    expect(screen.getByRole('link', { name: 'サンプルを終了' })).toBeTruthy();
    click('時給設定');
    click('＋ 時給を追加');
    expect((screen.getByLabelText('時給') as HTMLInputElement).value).toEqual('1200');
    click('期間 2026年11月1日以降のシフト');
    fireEvent.keyDown(screen.getByLabelText('適用開始月'), { key: 'ArrowDown' });
    click('完了');
    click('追加する');
    expect(screen.getByText('〜2026年11月30日')).toBeTruthy();
    expect(screen.queryByRole('button', {name:'保存する'})).toBeNull();
    click('給与の概算を表示');
    await advance();
    const req = f.requests.filter(r => r.url.endsWith('/api/pay/estimate')).at(-1);
    expect(JSON.parse(String(req?.options?.body)).rates[1]).toEqual({
      start:'2026-12-01', wage:1200, bonus:25, holiday:{amount:100, days:[5], public:false},
    });
    expect(f.count('/api/pay/settings')).toBe(0);
    expect(localStorage.getItem('sample-pay-settings-1')).toBeNull();
  });
  it('saves account changes explicitly, keeping existing settings until the write succeeds', async () => {
    const f = fixture(); await f.app.ensureSession();
    const base = { start: null, wage: 1200, bonus: 25, holiday: null };
    const initial = { version: 'original', rates: [base] };
    const respond = (value: object) => f.fetcher.mockResolvedValueOnce(Response.json(value));
    render(<App app={f.app} />, { wrapper:f.wrapper });
    await advance();
    respond(initial);
    fireEvent.click(screen.getByRole('button', { name: 'アカウントを表示' }));
    expect(f.count('/api/pay/settings')).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: '時給設定' }));
    await advance();
    fireEvent.click(screen.getByText('基本給'));
    fireEvent.change(screen.getByLabelText('時給'), { target: { value: '1450' } });
    const button = screen.getByText('変更する') as HTMLButtonElement;
    f.fetcher.mockResolvedValueOnce(Response.json({error:'保存できませんでした'}, {status:503}));
    fireEvent.click(button);
    expect(button.disabled).toBe(true);
    await advance();
    expect(screen.getByRole('alert').textContent).toContain('保存できませんでした');
    expect((screen.getByLabelText('時給') as HTMLInputElement).value).toBe('1450');
    expect(button.disabled).toBe(false);
    const rates = [{...base, wage:1450}];
    respond({version:'updated',rates});
    fireEvent.click(button);
    await advance();
    expect(screen.getByText('保存しました。')).toBeTruthy();
    expect(f.fetcher).toHaveBeenLastCalledWith('/api/pay/settings', expect.objectContaining({
      method:'PUT', headers:expect.objectContaining({'X-App-Scope':f.state.scope}),
      body:JSON.stringify({version:'original',rates}),
    }));
  });
  it('writes on add and reloads on closing a conflicted deletion', async () => {
    const f = fixture(); await f.app.ensureSession();
    render(<App app={f.app} />, {wrapper:f.wrapper});
    await advance();
    const click = (name: string) => fireEvent.click(screen.getByRole('button', {name}));
    click('アカウントを表示');
    const base = { start:null, wage:1200, bonus:25, holiday:null };
    const initial = {version:'a', rates:[base]};
    f.fetcher.mockResolvedValueOnce(Response.json(initial));
    click('時給設定');
    await advance();
    click('＋ 時給を追加');
    const rates = [base, {...base, start:'2026-11-01'}];
    f.fetcher.mockResolvedValueOnce(Response.json({version:'b', rates}));
    click('追加する');
    await advance();
    expect(f.fetcher).toHaveBeenLastCalledWith('/api/pay/settings', expect.objectContaining({
      method:'PUT', body:JSON.stringify({version:'a',rates}),
    }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByText('2026年11月1日〜'));
    vi.stubGlobal('confirm', () => true);
    f.fetcher.mockResolvedValueOnce(Response.json({error:'競合'}, {status:409}));
    click('この期間を削除');
    await advance();
    expect(f.fetcher).toHaveBeenLastCalledWith('/api/pay/settings', expect.objectContaining({
      method:'PUT', body:JSON.stringify({version:'b', rates:[base]}),
    }));
    expect(screen.getByRole('alert').textContent).toContain('別の画面');
    f.fetcher.mockResolvedValueOnce(Response.json(initial));
    click('閉じる');
    await advance();
    expect(screen.queryByText('2026年11月1日〜')).toBeNull();
  });
  it('shows only the calculated rate and hides old amounts when settings change', async () => {
    const f = fixture(); await f.app.ensureSession();
    const rate = { start:null, wage:1200, bonus:25, holiday:null };
    f.fetcher.mockResolvedValueOnce(Response.json({ ...pay, rate }, { headers: { 'X-App-Scope': f.state.scope, 'X-Shift-Revision': 'r1', 'X-Shift-Remaining-Seconds': '120', 'X-Shift-Fetched-At': String(f.state.fetched) } }));
    const view = render(<PayPage annual={false} setAnnual={vi.fn()} app={f.app} onOpenWages={vi.fn()} month={month} active settings={defaultSettings} />, { wrapper:f.wrapper });
    await advance();
    expect(screen.getByText('1,300円')).toBeTruthy();
    expect(screen.getByText('1,200円')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '時給を設定する' })).toBeNull();
    expect(screen.queryByRole('spinbutton')).toBeNull();
    view.rerender(<PayPage annual={false} setAnnual={vi.fn()} app={f.app} onOpenWages={vi.fn()} month={month} active settings={{version:'new',rates:[]}} />);
    expect(screen.queryByText('1,300円')).toBeNull();
    await advance();
    expect(screen.getByText('時給未設定')).toBeTruthy();
  });
  it('does not show a previous staff search while input is being debounced', async () => {
    const f = fixture(); await f.app.ensureSession();
    const view = render(<SearchPage app={f.app} month={month} active search="" setSearch={() => {}} onStaff={() => {}} />, { wrapper: f.wrapper }); await advance();
    view.rerender(<SearchPage app={f.app} month={month} active search="架空" setSearch={() => {}} onStaff={() => {}} />);
    expect(screen.getByRole('status', { name: '検索中' }).textContent).toBe('');
    await advance(260); expect(f.requests.at(-1)?.url).toContain('q=%E6%9E%B6%E7%A9%BA');
  });
  it('handles year and date boundaries without local timezone shifts', () => {
    expect(moveMonth({ year: 2026, month: 12 }, 1)).toEqual({ year: 2027, month: 1 });
    expect(moveMonth({ year: 2026, month: 1 }, -1)).toEqual({ year: 2025, month: 12 });
    expect(validDate('2028-02-29')).toBe(true); expect(validDate('2026-02-29')).toBe(false); expect(validDate('<script>')).toBe(false);
  });
});

it('keeps requested results isolated during rapid toggles, month changes and logout', async () => {
  const f = fixture();
  await f.app.ensureSession();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const original = f.fetcher.getMockImplementation()!;
  f.fetcher.mockImplementation(async (url, options) => {
    const response = await original(url, options);
    if (!String(url).includes('requested-shifts')) return response;
    await gate;
    response.headers.set('X-Shift-Revision', 'requested-only');
    return new Response(JSON.stringify({
      '2026-11-01': { status: 'work', shifts: [{ start: '18:30', end: '24:00' }] },
      '2026-11-02': { status: 'off', shifts: [] },
      '2026-11-03': { status: 'unsubmitted', shifts: [] },
      '2026-11-04': { status: 'unavailable', shifts: [] },
      '2026-11-05': { status: 'missing', shifts: [] },
      '2026-12-01': { status: 'work', shifts: [{ start: '09:00', end: '17:00' }] },
    }), { headers: response.headers });
  });
  const { container } = render(<App app={f.app} />, { wrapper: f.wrapper });
  await advance();
  const confirmed = screen.getByText('確定'), requested = screen.getByText('希望');
  expect(confirmed.getAttribute('aria-pressed')).toBe('true');
  expect(f.count('requested-shifts')).toBe(0);
  fireEvent.click(requested);
  await advance();
  fireEvent.click(confirmed);
  release();
  await advance();
  expect(screen.queryByText('18:30')).toBeNull();
  expect(container.querySelector('button.calendar-day')).toBeTruthy();
  fireEvent.click(requested);
  await advance();
  expect(container.querySelector('button.calendar-day')).toBeNull();
  expect(container.querySelector('.add-shift')).toBeNull();
  for (const text of ['18:30', '24:00', '休み', '対象外']) expect(screen.getByText(text)).toBeTruthy();
  expect(container.querySelector('.requested-day.unsubmitted')?.textContent).toBe('3');
  expect(container.querySelector('.requested-day.missing')?.textContent).toBe('5');
  expect(screen.getAllByText('取得失敗').length).toBeGreaterThan(0);
  expect(f.count('requested-shifts')).toBe(1);
  expect(f.app.cache.peek('calendar:2026-11')?.invalid).toBe(false);
  fireEvent.click(container.querySelector('#calendarPage [aria-label="次月"]')!);
  await advance(550);
  expect(requested.getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByText('09:00')).toBeTruthy();
  expect(screen.queryByText('18:30')).toBeNull();
  expect(f.count('calendar?year=2026&month=12')).toBe(0);
  expect(f.count('/api/shifts')).toBe(0);
  fireEvent.click(confirmed);
  await advance();
  expect(f.count('calendar?year=2026&month=12')).toBe(1);
  expect(f.app.requestedCache.entries.size).toBe(2);
  f.app.end(false);
  expect(f.app.requestedCache.entries.size).toBe(0);
});

it.each([
  ['error', '取得失敗'], ['unsubmitted', '未提出'], ['missing', 'データなし'],
  ['unavailable', '対象外'], ['partial', '0円'], ['available', '0円'],
])('keeps confirmed pay visible for requested status %s', async (status, label) => {
  const f = fixture();
  await f.app.ensureSession();
  const rate = { start:null, wage:1200, bonus:25, holiday:null };
  const requested = ['available','partial'].includes(status)
    ? { ...pay, work_days:0, shift_count:0, scheduled_minutes:0, worked_minutes:0, break_minutes:0, status, estimated_yen:0 }
    : { status, estimated_yen:null };
  f.fetcher.mockResolvedValueOnce(Response.json({ ...pay, work_days:1, rate, requested }, {
    headers: { 'X-App-Scope':f.state.scope, 'X-Shift-Revision':'r1', 'X-Shift-Remaining-Seconds':'120' },
  }));
  render(<PayPage annual={false} setAnnual={vi.fn()} app={f.app} month={month} active settings={defaultSettings} onOpenWages={vi.fn()} />, { wrapper:f.wrapper });
  await advance();
  expect(screen.getByText('1,300円')).toBeTruthy();
  expect(screen.getByText(label)).toBeTruthy();
  expect(!!screen.queryByText('0円')).toBe(requested.estimated_yen === 0);
  expect(screen.getByText('希望シフト')).toBeTruthy();
  expect(screen.getByRole('columnheader', { name: '希望' })).toBeTruthy();
  expect(screen.queryByText(/一部期間|希望（一部）|深夜割増率/)).toBeNull();
});

it('switches to confirmed annual totals, retries incomplete data and opens a month', async () => {
  const f = fixture(200, '/sample');
  await f.app.ensureSession();
  render(<App app={f.app} />, { wrapper:f.wrapper });
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  click('給与の概算を表示');
  await advance();
  expect(f.count('/api/pay/estimate')).toBe(1);
  const annual = (complete: boolean) => Response.json({
    estimated_yen:complete ? 12000 : null,
    months:Array.from({ length:12 }, (_, i) => !complete && i === 1
      ? { month:2, estimated_yen:null }
      : { month:i+1, estimated_yen:1000, work_days:1, worked_minutes:60 }),
  }, { headers:{ 'X-App-Scope':f.state.scope, 'X-Shift-Revision':'year',
    'X-Shift-Remaining-Seconds':'120', 'X-Shift-Fetched-At':String(f.state.fetched) } });
  f.fetcher.mockResolvedValueOnce(annual(false));
  click('年');
  await advance();
  expect(screen.getByText('集計未完了')).toBeTruthy();
  expect(screen.getByText('取得失敗')).toBeTruthy();
  expect(screen.queryByText('0円')).toBeNull();
  const request = f.fetcher.mock.calls.at(-1)!;
  expect(request[0]).toBe('/sample/api/pay/estimate');
  expect(JSON.parse(String(request[1]?.body))).toEqual({year:2026,annual:true,saved:true,rates:[]});
  f.fetcher.mockResolvedValueOnce(annual(true));
  click('再試行');
  await advance();
  expect(screen.getByText('12,000円')).toBeTruthy();
  expect(screen.getAllByRole('listitem')).toHaveLength(12);
  fireEvent.click(screen.getByText('3月'));
  await advance();
  expect(screen.getByRole('button',{name:'月'}).getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByRole('heading',{name:'2026年3月'})).toBeTruthy();
  click('年');
  await advance();
  expect(screen.getByText('12,000円')).toBeTruthy();
  const details = screen.getByText('12,000円');
  fireEvent.touchStart(details,{touches:[{clientX:200,clientY:100}]});
  fireEvent.touchEnd(details,{touches:[],changedTouches:[{clientX:50,clientY:100}]});
  expect(screen.getByRole('heading',{name:'2027年'})).toBeTruthy();
  expect(screen.queryByText('12,000円')).toBeNull();
  act(() => f.app.end(false));
  expect(f.app.annualCache.entries.size).toBe(0);
});

it('refreshes annual pay after setting a wage even if the source shifts predate the settings', async () => {
  const f = fixture(200, '/sample');
  await f.app.ensureSession();
  const props = { app:f.app, annual:true, setAnnual:vi.fn(), onOpenWages:vi.fn(), month, active:true };
  function answer(unset: boolean) {
    const months = unset ? [] : Array.from({length:12},(_,i) =>
      ({month:i+1,estimated_yen:1000,work_days:1,worked_minutes:60}));
    return Response.json({estimated_yen:unset ? null : 12000,months}, {headers:{
      'X-App-Scope':f.state.scope, 'X-Shift-Revision':unset ? 'unset':'saved',
      'X-Shift-Remaining-Seconds':'60', 'X-Shift-Fetched-At':String(f.state.fetched - (unset ? 0 : 30)),
    }});
  }
  f.fetcher.mockResolvedValueOnce(answer(true));
  const view = render(<PayPage {...props} settings={defaultSettings} />, {wrapper:f.wrapper});
  await advance();
  expect(screen.getByText('時給未設定')).toBeTruthy();
  f.fetcher.mockResolvedValueOnce(answer(false));
  view.rerender(<PayPage {...props} settings={{version:'saved',rates:[{start:null,wage:1000,bonus:25,holiday:null}]}} />);
  await advance();
  expect(screen.getByText('12,000円')).toBeTruthy();
});
