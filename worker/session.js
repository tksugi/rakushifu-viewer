import { DurableObject } from 'cloudflare:workers';
import { execute } from './core.js';
import { Failure, schedule, monthRange, getUserSubmitTerms, getDesiredSchedules } from './upstream.js';

export const now = () => Date.now() / 1000;
export const random = (size = 32) =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(size))))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');

export class LoginLimitObject extends DurableObject {
  async allow(limit) {
    const db = this.ctx.storage;
    const attempts = JSON.parse((await db.get('attempts')) || '[]').filter(
      (t) => t > now() - 300,
    );
    if (attempts.length >= limit) return false;
    attempts.push(now());
    await db.put('attempts', JSON.stringify(attempts));
    await db.setAlarm(Date.now() + 300000);
    return true;
  }
  async alarm() {
    await this.ctx.storage.deleteAll();
  }
}

export async function load(state, q) {
  const data = await schedule(state, q);
  if (
    !execute(
      JSON.stringify({ ...q, op: 'validate' }),
      data,
      JSON.stringify(state.viewer),
    )
  )
    throw new Failure(502, 'らくしふのシフトデータの形式が不正です');
  return { data, fetched: now(), revision: crypto.randomUUID() };
}

const requested = (q) => q.op === 'requested-shifts';
const key = (q) => (requested(q) ? 'requested:' : '') + q.year + '-' + q.month;

export class SessionObject extends DurableObject {
  #cache = new Map();
  #pending = new Map();
  #requested = new Map();
  #annualMonths = new Map();
  #terms = null;

  async create(state, q, initial) {
    const db = this.ctx.storage;
    if (await db.get('session')) throw new Error('session exists');
    await db.put('session', JSON.stringify(state));
    await db.setAlarm(Math.ceil(state.expires_at * 1000));
    this.#cache.set(key(q), initial);
  }
  async #read() {
    const value = await this.ctx.storage.get('session');
    if (!value) return null;
    const state = JSON.parse(value);
    if (state.expires_at > now()) return state;
    await this.remove();
    return null;
  }
  async context() {
    const s = await this.#read();
    return (
      s && {
        secret: s.jwt_key,
        deadline: s.expires_at,
        scope: s.cache_scope,
        user_id: s.viewer.staff_id,
        viewer: s.viewer,
      }
    );
  }
  async remove() {
    this.#cache.clear();
    this.#requested.clear();
    this.#annualMonths.clear();
    this.#terms = null;
    this.#pending.clear();
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }
  async alarm() {
    const state = await this.#read();
    if (state)
      await this.ctx.storage.setAlarm(Math.ceil(state.expires_at * 1000));
  }
  async #loadRequested(state, q) {
    // Share the terms request across months, including concurrent first loads.
    if (!this.#terms || this.#terms.expires <= now()) {
      this.#terms = {
        expires: now() + 120,
        promise: getUserSubmitTerms(state),
        pending: new Map(),
      };
    }
    const cached = this.#terms;
    let terms;
    try {
      terms = await cached.promise;
    } catch (error) {
      if (this.#terms === cached) this.#terms = null;
      throw error;
    }
    const range = monthRange(q);
    const periods = [];
    let expires = cached.expires;
    for (const term of terms) {
      if (term.end_date < range.start_date || term.start_date > range.end_date) continue;
      const period = { ...term };
      periods.push(period);
      if (!term.submitted) continue;
      if (!(await this.#read())) throw new Failure(401);
      try {
        // A single API period can overlap two concurrently requested months.
        if (!cached.pending.has(term)) {
          cached.pending.set(term, getDesiredSchedules(state, term)
            .finally(() => cached.pending.delete(term)));
        }
        period.results = await cached.pending.get(term);
      } catch (error) {
        if (error instanceof Failure && error.status === 401) throw error;
        // An absent results array marks only this submitted period as failed.
        expires = Math.min(expires, now() + 30);
      }
    }
    const data = execute(JSON.stringify(q), JSON.stringify(periods), JSON.stringify(state.viewer));
    if (!data) throw new Failure(502);
    return { data, fetched: now(), expires, revision: crypto.randomUUID() };
  }
  async #fetch(state, q, cache) {
    let entry;
    try {
      entry = requested(q) ? await this.#loadRequested(state, q) : await load(state, q);
    } catch (error) {
      if (error instanceof Failure && error.status === 401) {
        await this.remove();
        return { status: 401 };
      }
      return { status: await this.#read() ? 502 : 401 };
    }
    // Logout or expiry may have interleaved with the upstream fetch.
    const current = await this.#read();
    if (!current || current.jwt_key !== state.jwt_key) return { status: 401 };
    current.cookies = state.cookies;
    await this.ctx.storage.put('session', JSON.stringify(current));
    // Year navigation must not displace the three calendar months with raw staff data.
    if (q.annual) return entry;
    if (!requested(q)) this.#annualMonths.delete(key(q));
    for (const [k, v] of cache)
      if ((v.expires ?? v.fetched + 120) <= now()) cache.delete(k);
    if (cache.size >= 3) cache.delete(cache.keys().next().value);
    cache.set(key(q), entry);
    return entry;
  }
  async query(q) {
    const state = await this.#read();
    if (!state) return { status: 401 };
    const k = key(q);
    const cache = requested(q) ? this.#requested : this.#cache;
    const signature = q.annual
      ? JSON.stringify([q.rate, Object.values(q.manual).map(row => row.version)])
      : null;
    if (q.annual) {
      const saved = this.#annualMonths.get(k);
      if (saved && saved.signature === signature && saved.result.fetched + 120 > now())
        return saved.result;
    }
    let entry = cache.get(k);
    if (!entry || (entry.expires ?? entry.fetched + 120) <= now()) {
      if (!this.#pending.has(k))
        this.#pending.set(
          k,
          this.#fetch(state, q, cache).finally(() => this.#pending.delete(k)),
        );
      entry = await this.#pending.get(k);
      if (entry.status) return entry;
      if (!(await this.#read())) return { status: 401 };
    }
    const body = requested(q) ? entry.data : execute(
      JSON.stringify(q),
      entry.data,
      JSON.stringify(state.viewer),
    );
    const result = { body, fetched: entry.fetched, expires: entry.expires, revision: entry.revision };
    if (q.annual && body) {
      this.#annualMonths.delete(k);
      if (this.#annualMonths.size >= 12)
        this.#annualMonths.delete(this.#annualMonths.keys().next().value);
      this.#annualMonths.set(k, { signature, result });
    }
    return result;
  }
}
