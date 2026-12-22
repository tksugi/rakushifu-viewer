import { DurableObject } from 'cloudflare:workers';
import { execute } from './core.js';
import { Failure, schedule } from './upstream.js';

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

const key = (q) => q.year + '-' + q.month;

export class SessionObject extends DurableObject {
  #cache = new Map();
  #pending = new Map();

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
    this.#pending.clear();
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }
  async alarm() {
    const state = await this.#read();
    if (state)
      await this.ctx.storage.setAlarm(Math.ceil(state.expires_at * 1000));
  }
  async #fetch(state, q) {
    let entry;
    try {
      entry = await load(state, q);
    } catch (error) {
      if (error instanceof Failure && error.status === 401) {
        await this.remove();
        return { status: 401 };
      }
      return { status: 502 };
    }
    // Logout or expiry may have interleaved with the upstream fetch.
    const current = await this.#read();
    if (!current || current.jwt_key !== state.jwt_key) return { status: 401 };
    current.cookies = state.cookies;
    await this.ctx.storage.put('session', JSON.stringify(current));
    for (const [k, v] of this.#cache)
      if (v.fetched + 120 <= now()) this.#cache.delete(k);
    if (this.#cache.size >= 3)
      this.#cache.delete(this.#cache.keys().next().value);
    this.#cache.set(key(q), entry);
    return entry;
  }
  async query(q) {
    const state = await this.#read();
    if (!state) return { status: 401 };
    const k = key(q);
    let entry = this.#cache.get(k);
    if (!entry || entry.fetched + 120 <= now()) {
      if (!this.#pending.has(k))
        this.#pending.set(
          k,
          this.#fetch(state, q).finally(() => this.#pending.delete(k)),
        );
      entry = await this.#pending.get(k);
      if (entry.status) return entry;
      if (!(await this.#read())) return { status: 401 };
    }
    const body = execute(
      JSON.stringify(q),
      entry.data,
      JSON.stringify(state.viewer),
    );
    return { body, fetched: entry.fetched, revision: entry.revision };
  }
}
