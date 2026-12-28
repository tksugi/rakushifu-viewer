import { QueryClient, queryOptions } from '@tanstack/react-query';
import '../static/data-cache.js';
import type { DataCache, Descriptor, Entry, Month, Session, Settings } from './types';

export class ApiError extends Error {
  constructor(message: string, public status = 0) { super(message); }
}

export const monthKey = ({ year, month }: Month) => `${year}-${month}`;
export const monthLabel = ({ year, month }: Month) => `${year}年${month}月`;
export function moveMonth(value: Month, delta: number): Month {
  const index = value.year * 12 + value.month - 1 + delta;
  return { year: Math.floor(index / 12), month: index % 12 + 1 };
}
export function validMonth(value: Month) { return value.year >= 1 && value.year <= 9999 && value.month >= 1 && value.month <= 12; }
export function dateParts(value: string): Month { return { year: Number(value.slice(0, 4)), month: Number(value.slice(5, 7)) }; }
export function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const { year, month } = dateParts(value), day = Number(value.slice(8));
  return validMonth({ year, month }) && day >= 1 && day <= new Date(year, month, 0).getDate();
}
export function duration(minutes: number) { return `${Math.floor(Math.max(0, minutes) / 60)}時間${String(Math.max(0, minutes) % 60).padStart(2, '0')}分`; }
export const calendarDescriptor = (m: Month): Descriptor => ({ key: `calendar:${monthKey(m)}`, month: monthKey(m), url: `/api/calendar?year=${m.year}&month=${m.month}` });
export const requestedDescriptor = (m: Month): Descriptor => ({ key: `requested:${monthKey(m)}`, month: monthKey(m), url: `/api/requested-shifts?year=${m.year}&month=${m.month}` });
export const searchDescriptor = (m: Month, q: string): Descriptor => ({ key: `search:${monthKey(m)}:${q}`, month: monthKey(m), url: `/api/staff?year=${m.year}&month=${m.month}&q=${encodeURIComponent(q)}` });
export const staffDescriptor = (m: Month, id: number): Descriptor => ({ key: `staff:${monthKey(m)}:${id}`, month: monthKey(m), url: `/api/staff/${id}?year=${m.year}&month=${m.month}` });
export const dayDescriptor = (date: string): Descriptor => ({ key: `day:${date}`, month: monthKey(dateParts(date)), url: `/api/shifts?date=${date}` });
export const defaultSettings: Settings = { version: null, rates: [] };
export function payDescriptor(m: Month, settings: Settings, sample = false): Descriptor {
  return {
    key: `pay:requested:${monthKey(m)}:${settings.version ?? 'initial'}`,
    month: monthKey(m), url: '/api/pay/estimate',
    options: {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...m, saved: true, include_requested: true, rates: sample ? settings.rates : undefined }),
    },
  };
}

export function annualPayDescriptor(year: number, settings: Settings, sample = false): Descriptor {
  return {
    key: `annual:${year}:${settings.version ?? 'initial'}`,
    month: `${year}:${settings.version ?? 'initial'}`, url: '/api/pay/estimate',
    options: {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ year, saved: true, annual: true, rates: sample ? settings.rates : undefined }),
    },
  };
}

/** The existing, regression-tested cache owns scope, revision, freshness and LRU limits.
 * TanStack Query observes the same entries to drive React views and deduplicate prefetches. */
export class AppData {
  readonly client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false, gcTime: 300000 } } });
  readonly cache: DataCache;
  readonly requestedCache: DataCache;
  readonly annualCache: DataCache;
  readonly failures = new Map<string, number>();
  info: Session | null = null;
  ended = false;
  deadline = Infinity;
  private check: Promise<Session> | null = null;
  private sessionController: AbortController | null = null;
  private expiryTimer: ReturnType<typeof setTimeout> | undefined;
  private refresh: Promise<void> | null = null;
  private refreshController: AbortController | null = null;
  constructor(readonly prefix: string, private onEnd: (redirect: boolean) => void, private fetcher: typeof fetch = (...args) => fetch(...args)) {
    const createCache = (requestedCache?: DataCache) => new globalThis.ViewDataCache(
      (url, options) => this.request(url, options),
      { onSessionChanged: () => this.end(), requestedCache },
    );
    this.annualCache = createCache();
    this.requestedCache = createCache();
    this.cache = createCache(this.requestedCache);
    this.client.getQueryCache().subscribe(event => {
      if (event.type === 'removed') this.failures.delete(String(event.query.queryKey[1]));
    });
  }
  private async request(url: string, options?: RequestInit) {
    if (this.ended || Date.now() >= this.deadline) { this.end(); throw new ApiError('ログインの有効期限が切れました', 401); }
    let response = await this.fetcher(this.prefix + url, { ...options, cache: 'no-store', credentials: 'same-origin' });
    if (response.status === 401 && !this.prefix && !this.ended) {
      await this.refreshAccess();
      if (this.ended) throw new ApiError('Session ended');
      response = await this.fetcher(url, { ...options, cache: 'no-store', credentials: 'same-origin' });
    }
    if (response.status === 401) { this.end(); throw new ApiError('ログインが必要です', 401); }
    return response;
  }
  async saveManual(payload: object, deleting: boolean) {
    const scope = this.info?.scope;
    if (!scope || this.prefix) throw new ApiError('ログインが必要です');
    const response = await this.request('/api/manual', {
      method: deleting ? 'DELETE' : 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-App-Scope': scope },
      body: JSON.stringify(payload),
    });
    if (!response.ok) throw new ApiError((await response.json()).error || '保存できませんでした');
    const confirmed = { predicate: (query: { queryKey: readonly unknown[] }) =>
      this.cacheFor(String(query.queryKey[1])) !== this.requestedCache };
    await this.client.cancelQueries(confirmed);
    if (this.ended) return;
    this.cache.clear();
    this.annualCache.clear();
    this.cache.scope = this.annualCache.scope = scope;
    await this.client.invalidateQueries(confirmed);
  }
  private async refreshAccess() {
    if (this.refresh) return this.refresh;
    this.refreshController = new AbortController();
    this.refresh = (async () => {
      const response = await this.fetcher('/api/auth/refresh', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
        credentials: 'same-origin', cache: 'no-store', signal: this.refreshController!.signal,
      });
      if (this.ended) throw new ApiError('Session ended');
      if (!response.ok) {
        if ([400, 401, 403].includes(response.status)) this.end();
        throw new ApiError('ログイン状態を更新できませんでした', response.status);
      }
    })();
    try { await this.refresh; } finally { this.refresh = null; }
  }
  async ensureSession(force = false): Promise<Session> {
    if (this.ended || Date.now() >= this.deadline) { this.end(); throw new ApiError('ログインの有効期限が切れました', 401); }
    if (this.check) return this.check;
    if (this.info && !force) return this.info;
    const epoch = this.cache.epoch, started = Date.now();
    this.sessionController = new AbortController();
    this.check = (async () => {
      const response = await this.request('/api/session', { signal: this.sessionController!.signal });
      if (!response.ok) throw new ApiError('認証状態を確認できませんでした', response.status);
      const info: Session = await response.json();
      if (this.ended || epoch !== this.cache.epoch) throw new ApiError('Session ended');
      if (typeof info.scope !== 'string' || !info.scope || !Number.isSafeInteger(info.user_id) || !(info.expires_in === null || Number.isFinite(info.expires_in))) throw new ApiError('認証情報の形式が不正です');
      if (this.info && info.scope !== this.info.scope) { this.end(); throw new ApiError('Session changed'); }
      this.info = info;
      this.cache.scope = this.annualCache.scope = this.requestedCache.scope = info.scope;
      if (info.expires_in !== null) {
        this.deadline = started + Math.max(0, info.expires_in * 1000);
        this.scheduleExpiry();
      }
      return info;
    })();
    try { return await this.check; } finally { this.check = null; }
  }
  private scheduleExpiry() {
    clearTimeout(this.expiryTimer);
    if (this.ended) return;
    const remaining = this.deadline - Date.now();
    if (remaining <= 0) { this.end(); return; }
    this.expiryTimer = setTimeout(() => this.scheduleExpiry(), Math.min(2147483647, remaining));
  }
  async wages(settings?: Settings): Promise<Settings> {
    const scope = this.info?.scope;
    if (!scope || this.prefix) throw new ApiError('ログインが必要です');
    const response = await this.request('/api/pay/settings', {
      method: settings ? 'PUT' : 'GET',
      headers: { 'Content-Type': 'application/json', 'X-App-Scope': scope },
      body: settings ? JSON.stringify(settings) : undefined,
    });
    if (this.ended || scope !== this.info?.scope) throw new ApiError('Session ended');
    if (response.status === 413) throw new ApiError('時給設定のデータ量が上限を超えています');
    const result = await response.json();
    if (!response.ok || !Array.isArray(result.rates)) throw new ApiError(result.error || '時給設定を取得できませんでした', response.status);
    return result;
  }
  end(redirect = true) {
    if (this.ended) return;
    this.ended = true;
    clearTimeout(this.expiryTimer);
    this.sessionController?.abort();
    this.refreshController?.abort();
    this.cache.clear();
    this.requestedCache.clear();
    this.annualCache.clear();
    this.failures.clear();
    this.client.clear();
    this.info = null;
    this.onEnd(redirect);
  }
  private cacheFor(key: string) {
    if (key.startsWith('annual:')) return this.annualCache;
    return key.startsWith('requested:') ? this.requestedCache : this.cache;
  }
  options<T>(descriptor: Descriptor) {
    return queryOptions({
      queryKey: [this.info?.scope ?? 'pending', descriptor.key],
      queryFn: async () => {
        await this.ensureSession();
        let entry: Entry;
        try {
          entry = await this.cacheFor(descriptor.key).get(descriptor);
          this.failures.delete(descriptor.key);
        } catch (error) {
          if (!this.ended) this.failures.set(descriptor.key, (this.failures.get(descriptor.key) ?? 0) + 1);
          throw error;
        }
        if (this.ended) throw new ApiError('Session ended');
        for (const query of this.client.getQueryCache().getAll()) {
          const key = String(query.queryKey[1]);
          const saved = query.state.data as Entry | undefined;
          if (saved?.invalid) void this.client.invalidateQueries({ queryKey: query.queryKey, exact: true, refetchType: 'none' });
          if (saved && query.state.fetchStatus !== 'fetching' && key !== descriptor.key && !this.cacheFor(key).entries.has(key)) this.client.removeQueries({ queryKey: query.queryKey, exact: true });
        }
        return entry as Entry<T>;
      },
      staleTime: query => {
        const entry = query.state.data;
        return entry && !entry.invalid ? Math.max(0, entry.expiresAt - query.state.dataUpdatedAt) : 0;
      },
    });
  }
  prefetch<T>(descriptor: Descriptor) {
    if (this.ended || !this.info) return Promise.resolve();
    return this.client.prefetchQuery(this.options<T>(descriptor));
  }
}
