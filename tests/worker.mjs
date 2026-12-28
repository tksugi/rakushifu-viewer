import { createHmac, randomBytes } from 'node:crypto';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { Miniflare, Response } from 'miniflare';
import { resolve } from 'node:path';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

const root = resolve('.cloudflare/output/v1/workers/default/bundle');
let typedHandler;
let calls = 0,
  schedules = 0,
  delay,
  started,
  failure;
const config = JSON.parse(readFileSync(resolve(root, '../worker.config.json')));
config.assets.directory = resolve(root, '../assets');
config.assets.hasUserWorker = true;
// Test-only binding for seeding the legacy JSON representation.
config.env.TEST_SESSIONS = {
  type: 'durable-object',
  worker: config.name,
  exportName: 'SessionObject',
};
const { manifest } = config;
delete manifest.type;
manifest.modulesRoot = root;
manifest.modules[manifest.mainModule] = { type: 'esm' };
for (const [file, module] of Object.entries(manifest.modules))
  module.contents = readFileSync(resolve(root, file));
const options = {
  resourcePersistencePath: mkdtempSync(resolve(tmpdir(), 'viewer-')),
  cf: false,
  workers: [
    {
      config,
      dev: {
        rootPath: resolve(root, '..'),
        outboundService: {
          type: 'fetcher',
          handler: async (request) => {
            calls++;
            const url = new URL(request.url);
            if (url.pathname === '/sign_in_with_employee_code/browser') {
              const { employee_code } = await request.json();
              if (employee_code === 'denied')
                return Response.json(
                  { type: 'employee_code_account_unauthenticated' },
                  { status: 401 },
                );
              if (employee_code === 'rejected')
                return new Response('rejected', { status: 403 });
              return new Response('', {
                headers: { 'Set-Cookie': 'other=fixture; Path=/' },
              });
            }
            if (url.pathname === '/authenticated_users') {
              if (request.headers.has('cookie'))
                return new Response('', { status: 400 });
              const response = new Response('<div data-csrf-token="mock">');
              response.headers.append('Set-Cookie', '_Rakushifu_session=fixture; Path=/ajax');
              response.headers.append('Set-Cookie', '_Rakushifu_session=typed; Path=/typed');
              return response;
            }
            if (url.pathname.startsWith('/typed/api/staff/') && typedHandler) {
              if (request.headers.get('cookie') !== '_Rakushifu_session=typed')
                return new Response('', { status: 403 });
              return typedHandler(url, request);
            }
            if (request.headers.get('cookie') !== '_Rakushifu_session=fixture')
              return new Response('', { status: 403 });
            if (url.pathname === '/ajax/organizations')
              return Response.json({
                current_user: {
                  id: 1,
                  current_belong_store_id: 7,
                  current_belong_genre_id: 8,
                },
              });
            if (
              url.pathname !== '/ajax/admin/v2/schedules' ||
              request.headers.get('x-csrf-token') !== 'mock' ||
              url.searchParams.get('store_id') !== '7' ||
              url.searchParams.get('genre_ids[]') !== '8'
            )
              return new Response('', { status: 400 });
            schedules++;
            started?.();
            await delay;
            if (failure) return new Response('invalid', { status: failure });
            return Response.json({
              users: [
                { id: 1, name: '架空' },
                { id: 2, name: '対象外', belonging_store_id: 9 },
              ],
              shared: [
                {
                  date: url.searchParams.get('start_date'),
                  user_id: 1,
                  attending_store_id: 7,
                  start_time: { hour: 22, min: 0 },
                  end_time: { hour: 2, min: 0 },
                },
              ],
            });
          },
        },
      },
    },
  ],
};
let mf = new Miniflare(options);
async function restart() {
  await mf.dispose();
  mf = new Miniflare(options);
}
after(async () => {
  await mf.dispose();
  rmSync(options.resourcePersistencePath, { recursive: true });
});
const get = async (path, cookie = '', body, headers = {}) =>
  mf
    .dispatchFetch('https://example.test' + path, {
      method: body === undefined ? 'GET' : 'POST',
      redirect: 'manual',
      headers: { cookie, 'content-type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })
    .then(
      async (r) =>
        new Response(await r.arrayBuffer(), {
          status: r.status,
          headers: r.headers,
        }),
    );
const signIn = (employee_code = 'example', cookie = '') =>
  get('/login', cookie, { employee_code, password: 'fixture' });
const pair = (r) =>
  r.headers
    .getSetCookie()
    .slice(0, 2)
    .map((c) => c.split(';')[0])
    .join('; ');
const session = '/api/session',
  refresh = '/api/auth/refresh',
  month = '/api/calendar?year=2031&month=1';

test('public sample is isolated, consistent and private', async () => {
  const before = calls;
  const first = await get('/');
  assert.equal(first.status, 302);
  for (const path of ['/login', '/sample']) {
    const r = await get(path);
    const html = await r.text();
    assert.match(html, /startup-loading/);
    assert.match(html, /\/static\/react\/app.js/);
    assert.doesNotMatch(html, /action="\/logout"/);
    if (path === '/sample') assert.match(html, /すべて架空/);
  }
  const a = await get('/sample' + month);
  assert.equal(a.headers.get('cache-control'), 'no-store');
  assert.equal(a.headers.has('set-cookie'), false);
  const days = await a.json();
  assert.equal(Object.keys(days).length, 31);
  const date = Object.keys(days).find((d) => days[d].has_me);
  const b = await get('/sample/api/shifts?date=' + date);
  assert.equal(
    a.headers.get('x-shift-revision'),
    b.headers.get('x-shift-revision'),
  );
  assert.equal((await b.json()).count, days[date].total_count);
  assert.equal((await get('/sample/api/shifts?date=2026-02-29')).status, 400);
  assert.equal((await get('/sample/api/staff?year=2026&month=0')).status, 400);
  assert.equal(calls, before);
});
test('body limit, legacy cookie and refresh origin', async () => {
  assert.equal((await get(session, 'app_session=fixture')).status, 401);
  assert.equal((await get('/login', '', 'x'.repeat(8193))).status, 413);
  assert.equal(
    (await get(refresh, '', {}, { origin: 'https://foreign.test' })).status,
    403,
  );
  assert.equal(
    (await get(refresh, '', {}, { 'sec-fetch-site': 'cross-site' })).status,
    403,
  );
  assert.equal(
    (await get(refresh, '', {}, { 'content-type': 'text/plain' })).status,
    403,
  );
  assert.equal((await get(refresh, '', {})).status, 401);
});
test('authenticated session, two distinct JWTs, cache and logout', async () => {
  const r = await signIn();
  assert.equal(r.status, 200);
  for (const header of r.headers.getSetCookie())
    assert.match(header, /HttpOnly; Secure; SameSite=Lax/);
  const cookie = pair(r);
  const [access, renew] = cookie.split('; ');
  assert.equal((await get(session, renew)).status, 401);
  assert.equal(
    (await get(session, renew.replace('app_refresh', 'app_access'))).status,
    401,
  );
  assert.equal((await get(refresh, access, {})).status, 401);
  assert.equal((await get(refresh, renew, {})).status, 200);
  const info = await (await get(session, cookie)).json();
  assert.equal(info.user_id, 1);
  assert.ok(info.expires_in > 2591900);
  const previous = schedules;
  const [a, b] = await Promise.all([get(month, cookie), get(month, cookie)]);
  assert.equal(a.status, 200);
  assert.equal(
    a.headers.get('x-shift-revision'),
    b.headers.get('x-shift-revision'),
  );
  assert.equal(a.headers.get('x-app-scope'), info.scope);
  assert.equal(schedules, previous + 1);
  assert.equal(
    (await get('/api/staff/2?year=2031&month=1', cookie)).status,
    404,
  );
  const pay = await get('/api/pay/estimate', cookie, {
    year: 2031,
    month: 1,
    hourly_wage: 1000,
    night_bonus_percent: 25,
    store_id: 9,
  });
  assert.equal((await pay.json()).estimated_yen, 5000);
  assert.equal((await get('/logout', cookie, {})).status, 302);
  assert.equal((await get(session, cookie)).status, 401);
  assert.equal((await get(refresh, cookie, {})).status, 401);
});

test('invalid credentials, upstream rejection, per-user limit', async () => {
  assert.equal((await signIn('rejected')).status, 502);
  for (let i = 0; i < 5; i++)
    assert.equal((await signIn('denied')).status, 401);
  const before = calls;
  assert.equal((await signIn('denied')).status, 429);
  assert.equal(calls, before);
});
test('relogin revokes only the replaced session', async () => {
  const a = pair(await signIn('a')),
    b = pair(await signIn('b'));
  const scopes = await Promise.all(
    [a, b].map(async (c) => (await (await get(session, c)).json()).scope),
  );
  assert.notEqual(...scopes);
  const c = pair(await signIn('c', a));
  assert.equal((await get(session, a)).status, 401);
  for (const current of [b, c])
    assert.equal((await get(session, current)).status, 200);
});
test('login prefetch uses JST and bounded cache evicts the oldest month', async () => {
  const cookie = pair(await signIn('cache'));
  const d = new Date(Date.now() + 32400000);
  const current =
    '/api/calendar?year=' +
    d.getUTCFullYear() +
    '&month=' +
    (d.getUTCMonth() + 1);
  const before = schedules;
  const a = await get(current, cookie);
  assert.equal(schedules, before);
  for (const m of [1, 2, 3])
    await get('/api/calendar?year=1999&month=' + m, cookie);
  const b = await get(current, cookie);
  assert.notEqual(
    a.headers.get('x-shift-revision'),
    b.headers.get('x-shift-revision'),
  );
  assert.equal(schedules, before + 4);
});
test(
  'logout during a fetch prevents a late response and storage resurrection',
  { timeout: 5000 },
  async () => {
    const cookie = pair(await signIn('race'));
    let release;
    delay = new Promise((resolve) => (release = resolve));
    const pending = new Promise((resolve) => (started = resolve));
    const result = get(month, cookie);
    await pending;
    try {
      assert.equal((await get('/logout', cookie, {})).status, 302);
    } finally {
      release();
      delay = started = undefined;
    }
    assert.equal((await result).status, 401);
    assert.equal((await get(session, cookie)).status, 401);
  },
);
test('invalid upstream JSON fails closed, credentials expiry revokes session', async () => {
  const cookie = pair(await signIn('expiry'));
  try {
    failure = 200;
    assert.equal((await get(month, cookie)).status, 502);
    failure = 403;
    const expired = await get(month, cookie);
    assert.equal(expired.status, 401);
    assert.equal(expired.headers.getSetCookie().length, 3);
    assert.equal((await get(refresh, cookie, {})).status, 401);
  } finally {
    failure = undefined;
  }
});
test('SQLite session survives restart but the shift cache does not', async () => {
  const cookie = pair(await signIn('restore'));
  const a = await get(month, cookie);
  assert.equal(a.status, 200);
  await restart();
  const b = await get(month, cookie);
  assert.equal(b.status, 200);
  assert.equal(a.headers.get('x-app-scope'), b.headers.get('x-app-scope'));
  assert.notEqual(
    a.headers.get('x-shift-revision'),
    b.headers.get('x-shift-revision'),
  );
  assert.equal((await get('/logout', cookie, {})).status, 302);
  await restart();
  assert.equal((await get(session, cookie)).status, 401);
});
test('static assets and authenticated HTML shell', async () => {
  const r = await get('/static/react/app.js');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /javascript/);
  const cookie = pair(await signIn('page'));
  assert.match(await (await get('/', cookie)).text(), /action="\/logout"/);
  assert.equal((await get('/login', cookie)).status, 302);
});

test('legacy JSON session and independently signed HS256 claims survive the migration', async () => {
  const ns = await mf.getDurableObjectNamespace('TEST_SESSIONS');
  const sub = randomBytes(32).toString('base64url');
  const secret = randomBytes(48).toString('base64url');
  const t = Math.floor(Date.now() / 1000);
  const stub = ns.get(ns.idFromName(sub));
  await stub.create(
    {
      viewer: { account_id: 'mock', staff_id: 1, store_id: 7, genre_id: 8 },
      cookies: [
        {
          domain: 'skylark.enterprise.rakushifu.com',
          path: '/ajax',
          name: '_Rakushifu_session',
          value: 'fixture',
        },
      ],
      csrf_token: 'mock',
      jwt_key: secret,
      expires_at: t + 2592000,
      cache_seconds: 120,
      max_cached_months: 3,
    },
    { year: 2000, month: 1 },
    null,
  );
  await restart();
  function signed(changes = {}, typ = 'access+jwt') {
    const enc = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
    const body = {
      sub,
      iss: 'rakushifu-viewer',
      aud: 'rakushifu-viewer:access',
      iat: t,
      exp: t + 3600,
      jti: 'fixture',
      token_use: 'access',
      ...changes,
    };
    const data = enc({ alg: 'HS256', typ }) + '.' + enc(body);
    const key = createHmac('sha256', secret).update('jwt:access').digest();
    return (
      'app_access=' +
      data +
      '.' +
      createHmac('sha256', key).update(data).digest('base64url')
    );
  }
  assert.equal((await get(session, signed())).status, 200);
  assert.equal((await get(month, signed())).status, 200);
  for (const claims of [
    { iss: 'other' },
    { aud: 'other' },
    { iat: t + 300 },
    { exp: t + 3601 },
    { jti: undefined },
    { token_use: 'refresh' },
  ])
    assert.equal((await get(session, signed(claims))).status, 401);
  assert.equal((await get(session, signed({}, 'refresh+jwt'))).status, 401);
});

test('private daily overrides survive logout, replace payroll, and delete safely', async t => {
  t.after(() => { typedHandler = undefined; });
  typedHandler = url => Response.json({ results: url.pathname.endsWith('user_submit_terms')
    ? [term('2031-01-01', '2031-01-31')] : [{ ...work, date: '2031-01-01' }] });
  let cookie = pair(await signIn('manual-test'));
  let scope = (await (await get(session, cookie)).json()).scope;
  const date = '2031-01-01';
  const day = '/api/shifts?date=' + date;
  const data = { date, start: '09:00', end: '18:00', rests: [['12:00','13:00']] };
  async function write(method, body, token = scope) {
    const response = await mf.dispatchFetch('https://example.test/api/manual', {
      method, headers: { cookie, 'content-type': 'application/json', 'X-App-Scope': token },
      body: JSON.stringify(body),
    });
    await response.text();
    return response.status;
  }
  assert.equal(await write('PUT', data, 'wrong'), 403);
  assert.equal(await write('PUT', {...data, rests:[['08:00','10:00']]}), 400);
  assert.equal(await write('PUT', data), 200);
  assert.equal(await write('PUT', data), 409);
  await get('/logout', cookie, {});
  await restart();
  cookie = pair(await signIn('manual-test'));
  scope = (await (await get(session, cookie)).json()).scope;
  const rows = (await (await get(day, cookie)).json()).workers;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].time, '9:00 - 18:00');
  const version = rows[0].manual_version;
  assert.ok(version);
  assert.equal((await (await get(month, cookie)).json())[date].manual, true);
  const other = pair(await signIn('manual-other'));
  assert.equal((await (await get(day, other)).json()).workers[0].time, '22:00 - 2:00');
  const pay = await get('/api/pay/estimate', cookie, {
    year: 2031, month: 1, hourly_wage: 1000, night_bonus_percent: 25,
  });
  assert.equal((await pay.json()).estimated_yen, 8000);
  const combined = () => get('/api/pay/estimate', cookie, {
    year: 2031, month: 1, hourly_wage: 1000, night_bonus_percent: 25, include_requested: true,
  });
  const before = await combined();
  const dataBefore = await before.json();
  assert.equal(dataBefore.estimated_yen, 8000);
  assert.equal(dataBefore.requested.estimated_yen, 6000);
  assert.equal(await write('PUT', {date, start:'22:00', end:'02:00', rests:[['00:00','00:30']], version}), 200);
  const after = await combined();
  assert.notEqual(after.headers.get('x-shift-revision'), before.headers.get('x-shift-revision'));
  const dataAfter = await after.json();
  assert.equal(dataAfter.estimated_yen, 4375);
  assert.deepEqual(dataAfter.requested, dataBefore.requested);
  assert.equal(await write('DELETE', {date, version}), 409);
  const updated = (await (await get(day, cookie)).json()).workers[0];
  assert.equal(updated.time, '22:00 - 26:00');
  assert.equal(await write('DELETE', {date, version:updated.manual_version}), 200);
  assert.equal((await (await get(day, cookie)).json()).workers[0].time, '22:00 - 2:00');
});

test('wages persist by account, reject stale writes and select the latest month', async () => {
  const path = '/api/pay/settings';
  let cookie = pair(await signIn('rates-a'));
  const scope = async cookie => (await (await get(session, cookie)).json()).scope;
  const read = async cookie => get(path, cookie, undefined, { 'X-App-Scope': await scope(cookie) });
  const token = await scope(cookie);
  const write = async (rates, version = null, key = token) => {
    const response = await mf.dispatchFetch('https://example.test' + path, {
      method: 'PUT', headers: { cookie, 'content-type': 'application/json', 'X-App-Scope': key },
      body: JSON.stringify({ version, rates }),
    });
    await response.text();
    return response.status;
  };
  const base = { start: null, wage: 1000, bonus: 25, holiday: null };
  const raise = { start: '2031-01-01', wage: 1200, bonus: 25, holiday: { amount: 100, days: [], public: true } };
  assert.equal((await get(path)).status, 401);
  assert.equal((await get(path, cookie)).status, 403);
  assert.equal(await write([base], null, 'invalid'), 403);
  for (const rates of [[], [raise], [base, raise, raise], [base, {...raise, start:'2031-01-02'}],
    [base, {...raise, start:'2031-13-01'}], [{...base, wage: -1}], [{...base, wage:100001}],
    [{...base, bonus:501}], [{...base, holiday:{amount:100,days:[],public:false}}],
    [{...base, holiday:{amount:100,days:[7],public:true}}]]) {
    assert.equal(await write(rates), 400);
  }
  assert.equal(await write([base, raise, {...base, start:'2031-03-01', wage:1500}]), 200);
  assert.equal(await write([base]), 409);
  const estimate = async (year, month) => (await (await get('/api/pay/estimate', cookie, {
    year, month, saved:true, rates:[base],
  })).json());
  assert.equal((await estimate(2030,12)).estimated_yen, 5000);
  const january = await estimate(2031,1);
  assert.equal(january.holiday_minutes, 240);
  assert.equal(january.estimated_yen, 6500);
  assert.equal((await estimate(2031,2)).estimated_yen, 6000);
  assert.equal((await estimate(2031,3)).estimated_yen, 7500);
  const state = await read(cookie);
  assert.equal(state.headers.get('cache-control'), 'no-store');
  assert.equal(await write([base], (await state.json()).version), 200);
  assert.equal((await estimate(2031,1)).estimated_yen, 5000);
  await get('/logout', cookie, {});
  await restart();
  cookie = pair(await signIn('rates-a'));
  assert.deepEqual((await (await read(cookie)).json()).rates, [base]);
  const other = pair(await signIn('rates-b'));
  assert.deepEqual((await (await read(other)).json()).rates, []);
});

const requested = '/api/requested-shifts?year=2027&month=2';
const term = (start_date, end_date, submitted = true) => ({
  start_date, end_date, submitted, user_id: 1, store_id: 7,
  submit_end_at: '2020-01-01T00:00:00+09:00',
});
const february = [
  term('2027-02-01', '2027-02-15'),
  term('2027-02-16', '2027-02-28'),
];
const work = {
  user_id: 1, belonging_store_id: 7, off: false, off_type: 0,
  start_hour: 18, start_minute: 30, end_hour: 24, end_minute: 0,
  memo_text: 'synthetic-private',
};

test('requested shifts use the exact submitted ranges and independent session caches', async (t) => {
  const paths = [];
  typedHandler = (url, req) => {
    paths.push(url.pathname + url.search);
    if (req.method !== 'GET' || req.headers.has('x-csrf-token') ||
        req.headers.get('accept') !== 'application/json, text/plain, */*' ||
        req.headers.get('referer') !== 'https://skylark.enterprise.rakushifu.com/staff/v2/schedules/multiple_stores_submit')
      return new Response('', { status: 400 });
    if (url.pathname.endsWith('/user_submit_terms'))
      return Response.json({ results: [
        ...february, term('2027-03-02', '2027-03-10', false),
        term('2027-06-01', '2027-06-13'),
        { ...term('2027-03-11', '2027-03-15'), user_id: 2 },
        { ...term('2027-03-16', '2027-03-31'), store_id: 8 },
      ] });
    const first = url.searchParams.get('start_date') === '2027-02-01';
    const results = Array.from({ length: first ? 15 : 13 }, (_, i) => ({
      ...work, date: '2027-02-' + String(i + (first ? 1 : 16)).padStart(2, '0'),
      off: i >= (first ? 11 : 7),
    }));
    return Response.json({ results });
  };
  t.after(() => { typedHandler = undefined; });
  assert.equal((await get(requested)).status, 401);
  const cookie = pair(await signIn('requests'));
  assert.equal((await get(requested, cookie, {})).status, 405);
  assert.equal((await get(requested.replace('month=2', 'month=13'), cookie)).status, 400);
  const confirmedPath = requested.replace('requested-shifts', 'calendar');
  const confirmed = await get(confirmedPath, cookie);
  assert.deepEqual(paths, []);
  const [a, b, march] = await Promise.all([
    get(requested + '&user_id=2&store_id=8', cookie), get(requested, cookie),
    get(requested.replace('month=2', 'month=3'), cookie),
  ]);
  assert.equal(a.status, 200);
  assert.equal(a.headers.get('cache-control'), 'no-store');
  const rev = r => r.headers.get('x-shift-revision');
  assert.equal(rev(a), rev(b));
  assert.notEqual(rev(a), rev(confirmed));
  assert.equal(rev(confirmed), rev(await get(confirmedPath, cookie)));
  assert.equal(rev(a), rev(await get(requested, cookie)));
  const days = Object.values(await a.json());
  assert.equal(days.length, 28);
  assert.equal(days.slice(0, 15).filter(d => d.status === 'off').length, 4);
  assert.equal(days.filter(d => d.status === 'work').length, 18);
  assert.deepEqual(days[0], { status: 'work', shifts: [{ start: '18:30', end: '24:00' }] });
  assert.doesNotMatch(JSON.stringify(days), /memo|private|user_id|store_id/);
  const next = await march.json();
  assert.equal(next['2027-03-02'].status, 'unsubmitted');
  assert.equal(next['2027-03-11'].status, 'unavailable');
  assert.deepEqual(paths, [
    '/typed/api/staff/user_submit_terms',
    '/typed/api/staff/desired_schedules?start_date=2027-02-01&end_date=2027-02-15',
    '/typed/api/staff/desired_schedules?start_date=2027-02-16&end_date=2027-02-28',
  ]);
  const pay = await get('/api/pay/estimate', cookie, {
    year: 2027, month: 2, hourly_wage: 1000, night_bonus_percent: 25,
  });
  assert.equal((await pay.json()).estimated_yen, 5000);
  const input = { year: 2027, month: 2, hourly_wage: 1000, night_bonus_percent: 25 };
  const both = await get('/api/pay/estimate', cookie, { ...input, include_requested: true, user_id: 2 });
  assert.equal(both.headers.get('x-requested-revision'), rev(a));
  assert.equal(rev(both), rev(confirmed));
  const { requested: desired, work_days, ...legacy } = await both.json();
  assert.deepEqual(legacy, await (await get('/api/pay/estimate', cookie, input)).json());
  assert.equal(work_days, 1);
  assert.deepEqual(desired, {
    status:'available', estimated_yen:108000, shift_count:18, work_days:18, scheduled_minutes:5940,
    worked_minutes:5940, night_minutes:2160, holiday_minutes:0, break_minutes:0,
  });
  assert.equal(paths.length, 3);
  const other = pair(await signIn('requests-other'));
  assert.notEqual(rev(a), rev(await get(requested, other)));
  assert.equal(paths.length, 6);
  await get('/logout', cookie, {});
  assert.equal((await get(requested, cookie)).status, 401);
});

test('invalid terms, partial failure, and expired upstream credentials stay distinct', async (t) => {
  const cookie = pair(await signIn('partial'));
  t.after(() => { typedHandler = undefined; });
  typedHandler = () => Response.json({ results: [term('2027-02-29', '2027-03-01')] });
  assert.equal((await get(requested, cookie)).status, 502);
  const combined = (month) => get('/api/pay/estimate', cookie, {
    year: 2027, month, hourly_wage: 1000, night_bonus_percent: 25, include_requested: true,
  });
  const failed = await (await combined(2)).json();
  assert.equal(failed.estimated_yen, 5000);
  assert.deepEqual(failed.requested, { status:'error', estimated_yen:null });
  typedHandler = url => {
    if (url.pathname.endsWith('/user_submit_terms'))
      return Response.json({ results: [...february, term('2027-03-01', '2027-03-02')] });
    const date = url.searchParams.get('start_date');
    if (date === '2027-02-01') return Response.json({ results: [{ ...work, date }] });
    return new Response('', { status: date === '2027-02-16' ? 503 : 403 });
  };
  const partial = await get(requested, cookie);
  assert.equal(partial.status, 200);
  const days = await partial.json();
  assert.equal(days['2027-02-01'].status, 'work');
  assert.equal(days['2027-02-02'].status, 'missing');
  assert.equal(days['2027-02-16'].status, 'error');
  assert.ok(Number(partial.headers.get('x-shift-remaining-seconds')) <= 30);
  const pay = await combined(2);
  assert.ok(Number(pay.headers.get('x-shift-remaining-seconds')) <= 30);
  const summary = (await pay.json()).requested;
  assert.equal(summary.status, 'partial');
  assert.equal(summary.estimated_yen, 6000);
  assert.equal((await combined(3)).status, 401);
  assert.equal((await get(requested.replace('month=2', 'month=3'), cookie)).status, 401);
  assert.equal((await get(session, cookie)).status, 401);
});

test('sample requests are synthetic and offline', async () => {
  const before = calls;
  const sample = await get('/sample' + requested);
  const days = await sample.json();
  assert.equal(days['2027-02-04'].status, 'work');
  for (const day of Object.values(days))
    assert.equal(day.shifts.length, day.status === 'work' ? 1 : 0);
  assert.equal(calls, before);
});

test('cross-year requests share a period, and a late response cannot restore logout', { timeout: 5000 }, async (t) => {
  const cookie = pair(await signIn('requests-boundary'));
  const december = '/api/requested-shifts?year=2026&month=12';
  const january = '/api/requested-shifts?year=2027&month=1';
  let count = 0;
  let notify, release;
  const fetching = new Promise(resolve => { notify = resolve; });
  const late = new Promise(resolve => { release = resolve; });
  t.after(() => { typedHandler = undefined; release(); });
  typedHandler = async url => {
    if (url.pathname.endsWith('/user_submit_terms'))
      return Response.json({ results: [term('2026-12-28', '2027-01-04'), ...february] });
    if (url.searchParams.get('start_date') === '2026-12-28') {
      count++;
      assert.equal(url.searchParams.get('end_date'), '2027-01-04');
      await new Promise(resolve => setTimeout(resolve, 50));
      return Response.json({ results: [
        { ...work, date: '2026-12-31', start_hour:22, start_minute:0, end_hour:2 },
        { ...work, date: '2027-01-01', off: true },
      ] });
    }
    notify();
    await late;
    return Response.json({ results: [] });
  };
  const [dec, jan] = await Promise.all([get(december, cookie), get(january, cookie)]);
  assert.equal((await dec.json())['2026-12-31'].status, 'work');
  assert.equal((await jan.json())['2027-01-01'].status, 'off');
  assert.equal(count, 1);
  const payMonth = (year,month) => get('/api/pay/estimate', cookie, {
    year, month, include_requested:true, hourly_wage:1000, night_bonus_percent:25,
  });
  assert.equal((await (await payMonth(2026,12)).json()).requested.estimated_yen,5000);
  assert.equal((await (await payMonth(2027,1)).json()).requested.estimated_yen,0);
  assert.equal(count, 1);
  const response = payMonth(2027,2);
  await fetching;
  const calendar = get(requested, cookie);
  await get('/logout', cookie, {});
  release();
  assert.equal((await response).status, 401);
  assert.equal((await calendar).status, 401);
  assert.equal((await get(january, cookie)).status, 401);
});

test('pay and calendar share submitted periods and distinguish no work from no data', async t => {
  const cookie = pair(await signIn('pay-days'));
  let requests = 0;
  t.after(() => { typedHandler = undefined; });
  typedHandler = url => {
    requests++;
    if (url.pathname.endsWith('user_submit_terms')) return Response.json({ results: [
      term('2027-01-01','2027-01-31',false), ...february, term('2027-03-01','2027-03-31'),
    ] });
    const date = url.searchParams.get('start_date');
    return Response.json({ results: date.startsWith('2027-02') ? [{ ...work, date, off:true }] : [] });
  };
  const pay = month => get('/api/pay/estimate', cookie, {
    year:2027, month, hourly_wage:1000, night_bonus_percent:25, include_requested:true,
  });
  const [a,b,calendar] = await Promise.all([pay(2),pay(2),get(requested,cookie)]);
  for (const r of [a,b]) {
    assert.equal(r.headers.get('x-requested-revision'),calendar.headers.get('x-shift-revision'));
    assert.equal((await r.json()).requested.estimated_yen,0);
  }
  assert.equal(requests,3);
  for (const [month,status] of [[1,'unsubmitted'],[3,'missing'],[4,'unavailable']]) {
    assert.deepEqual((await (await pay(month)).json()).requested,{status,estimated_yen:null});
  }
  assert.equal(requests,4);
});

test('sample pay uses both schedules and the selected month rate without external calls', async () => {
  const before = calls;
  const base = { start:null, wage:1200, bonus:25, holiday:null };
  const estimate = async rates => (await (await get('/sample/api/pay/estimate','',{
    year:2027,month:2,saved:true,include_requested:true,rates,
  })).json());
  const unset = await estimate([]);
  assert.equal(unset.rate,null);
  assert.equal(unset.requested.estimated_yen,null);
  const first = await estimate([base]);
  const second = await estimate([base,{...base,start:'2027-02-01',wage:2400}]);
  assert.equal(first.estimated_yen,88350);
  assert.equal(first.requested.estimated_yen,137400);
  assert.equal(second.estimated_yen,first.estimated_yen*2);
  assert.equal(second.requested.estimated_yen,first.requested.estimated_yen*2);
  assert.equal(calls,before);
});

test('annual sample sums confirmed monthly estimates at the applicable rates', async () => {
  const before = calls;
  const path = '/sample/api/pay/estimate';
  const base = { start:null, wage:1001, bonus:25, holiday:null };
  const raise = { start:'2027-07-01', wage:1350, bonus:30, holiday:{ amount:100, days:[6], public:true } };
  const input = { year:2027, saved:true, rates:[base,raise] };
  const annual = { ...input, annual:true };
  for (const bad of [{year:0},{saved:false},{include_requested:true}])
    assert.equal((await get(path,'',{...annual,...bad})).status,400);
  const unset = await get(path,'',{...annual,rates:[]});
  assert.deepEqual(await unset.json(),{ estimated_yen:null,months:[] });
  const result = await get(path,'',annual);
  assert.equal(result.headers.get('cache-control'),'no-store');
  assert.equal(result.headers.has('x-requested-revision'),false);
  assert.ok(Number(result.headers.get('x-shift-fetched-at')) >= Number(unset.headers.get('x-shift-fetched-at')));
  const year = await result.json();
  assert.equal(year.months.length,12);
  let total = 0;
  for (const [i,row] of year.months.entries()) {
    const month = i + 1;
    const { estimated_yen, worked_minutes, work_days } = await (await get(path,'',{
      ...input,month,include_requested:true,
    })).json();
    assert.deepEqual(row,{month,estimated_yen,worked_minutes,work_days});
    total += estimated_yen;
  }
  assert.equal(year.estimated_yen,total);
  assert.equal(calls,before);
});

test('annual pay reuses session data, accounts for manual changes and retries missing months', async t => {
  const cookie = pair(await signIn('annual-pay'));
  const scope = (await (await get(session,cookie)).json()).scope;
  const path = '/api/pay/estimate';
  const input = { year:2031, saved:true, annual:true, user_id:2 };
  const annual = () => get(path,cookie,input);
  assert.equal((await get(path,'',input)).status,401);
  const headers = { cookie, 'content-type':'application/json', 'X-App-Scope':scope };
  const write = async (endpoint,body) => {
    const response = await mf.dispatchFetch('https://example.test'+endpoint,{
      method:'PUT',headers,body:JSON.stringify(body),
    });
    assert.equal(response.status,200);
    await response.text();
  };
  await write('/api/pay/settings',{version:null,rates:[{start:null,wage:1000,bonus:25,holiday:null}]});
  let desired = 0;
  typedHandler = () => { desired++; return Response.json({ results: [] }); };
  t.after(() => { typedHandler = failure = undefined; });
  await get(month,cookie);
  const previous = schedules;
  failure = 503;
  const partial = await (await annual()).json();
  assert.equal(partial.estimated_yen,null);
  assert.equal(partial.months[0].estimated_yen,5000);
  assert.equal(partial.months[1].estimated_yen,null);
  failure = undefined;
  const both = await Promise.all([annual(),annual()]);
  for (const response of both) assert.equal((await response.json()).estimated_yen,60000);
  assert.equal(schedules,previous+22);
  await get(month,cookie);
  await write('/api/manual',{date:'2031-01-01',start:'09:00',end:'18:00',rests:[['12:00','13:00']]});
  const updated = await (await annual()).json();
  assert.equal(updated.estimated_yen,63000);
  assert.equal(updated.months[0].estimated_yen,8000);
  assert.equal(schedules,previous+22);
  assert.equal(desired,0);
  failure = 403;
  assert.equal((await get(path,cookie,{...input,year:2032})).status,401);
  assert.equal((await annual()).status,401);
});
