import { wageStore, validRates, applyRate } from './wages.js';
export { WageObject } from './wages.js';
import { manualStore, validate } from './manual.js';
export { ManualShiftObject } from './manual.js';
import { annual_pay, execute, issue, subject, query, japan_month, verify } from './core.js';
import { random, now, load } from './session.js';
import { login, Failure } from './upstream.js';
import index from '../templates/index.html?raw';
import signIn from '../templates/login.html?raw';
import styles from '../templates/_startup_styles.html?raw';
import loader from '../templates/_startup_loader.html?raw';
export { SessionObject, LoginLimitObject } from './session.js';

const sampleViewer = { staff_id: 9999990001, store_id: 999999 };
const error = (status, message) =>
  Response.json({ error: message }, { status });
const unauthorized = () => error(401, 'ログインが必要です');
const invalid = (status = 400) => error(status, 'リクエストが不正です');
const redirect = (location) =>
  new Response(null, { status: 302, headers: { location } });

function page(template, sample) {
  let html = template
    .replace('<!--styles-->', styles)
    .replace('<!--loader-->', loader)
    .replace(
      '<!--sample-->',
      sample ? 'サンプル表示 · すべて架空のデータです。' : '',
    )
    .replace('<!--prefix-->', sample ? '/sample' : '');
  if (sample) html = html.replace(/<!--logout-->.*?<!--end-->/, '');
  return new Response(html, {
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}

async function readBody(request) {
  const tooBig = () => new Failure(413, 'リクエストが大きすぎます');
  if (Number(request.headers.get('content-length')) > 8192) throw tooBig();
  if (!request.body) return null;
  const bytes = new Uint8Array(8192);
  let size = 0;
  for await (const part of request.body) {
    if (size + part.length > bytes.length) throw tooBig();
    bytes.set(part, size);
    size += part.length;
  }
  if (
    !/^application\/(?:[\w.+-]+\+)?json\s*(?:;|$)/i.test(
      request.headers.get('content-type') || '',
    )
  )
    return null;
  try {
    const value = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size)),
    );
    if (value && typeof value === 'object' && !Array.isArray(value))
      return value;
  } catch {}
  return null;
}

async function auth(request, objects, kind) {
  const prefix = 'app_' + kind + '=';
  const token = request.headers
    .get('cookie')
    ?.split(';')
    .map((x) => x.trim())
    .find((x) => x.startsWith(prefix))
    ?.slice(prefix.length);
  const sub = token && subject(token);
  if (!sub) return null;
  const stub = objects.SessionObject.getByName(sub);
  const context = await stub.context();
  if (
    !context?.secret ||
    !verify(token, context.secret, kind, now(), context.deadline)
  )
    return null;
  if (!context.scope) {
    const hash = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode('browser-cache:' + sub),
    );
    context.scope = Array.from(new Uint8Array(hash), (b) =>
      b.toString(16).padStart(2, '0'),
    ).join('');
  }
  return { ...context, stub, sub };
}

function cookie(response, name, value = '', age = 0) {
  response.headers.append(
    'set-cookie',
    'app_' +
      name +
      '=' +
      value +
      '; Max-Age=' +
      age +
      '; Path=/; HttpOnly; Secure; SameSite=Lax',
  );
}
function clear(response) {
  for (const name of ['access', 'refresh', 'session']) cookie(response, name);
  return response;
}
function issued(session, pair) {
  const t = Math.floor(now()),
    deadline = Math.floor(session.deadline);
  const response = Response.json({
    message: pair ? 'ログイン成功' : 'アクセストークンを更新しました',
  });
  for (const kind of pair ? ['access', 'refresh'] : ['access']) {
    const token = issue(
      session.secret,
      kind,
      session.sub,
      t,
      deadline,
      random(),
    );
    if (!token) return clear(unauthorized());
    cookie(
      response,
      kind,
      token,
      Math.min(deadline - t, kind === 'access' ? 3600 : 2592000),
    );
  }
  if (pair) cookie(response, 'session');
  return response;
}

async function start(request, body, objects) {
  if (!body) return invalid();
  const { employee_code: code, password } = body;
  if (
    typeof code !== 'string' ||
    !code.trim() ||
    typeof password !== 'string' ||
    !password
  )
    return error(400, '従業員IDとパスワードを入力してください');
  if ([...code].length > 50 || [...password].length > 500)
    return error(400, '入力が長すぎます');
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const limits = objects.LoginLimitObject;
  if (
    !(await limits.getByName('ip:' + ip).allow(30)) ||
    !(await limits.getByName('employee:' + ip + ':' + code.trim()).allow(5))
  )
    return error(429, 'ログイン試行が多すぎます。しばらく待ってください');
  const q = JSON.parse(japan_month(now()));
  let state, initial;
  try {
    state = await login(code.trim(), password);
    initial = await load(state, q);
  } catch (e) {
    if (e instanceof Failure) throw e;
    return error(502, 'らくしふへ接続できません');
  }
  const sub = random(),
    secret = random(48),
    deadline = now() + 2592000;
  Object.assign(state, {
    jwt_key: secret,
    expires_at: deadline,
    cache_scope: crypto.randomUUID(),
    cache_seconds: 120,
    max_cached_months: 3,
  });
  const previous =
    (await auth(request, objects, 'refresh')) ||
    (await auth(request, objects, 'access'));
  await objects.SessionObject.getByName(sub).create(state, q, initial);
  if (previous) await previous.stub.remove();
  return issued({ sub, secret, deadline }, true);
}

async function annualEstimate(year, rates, readMonth, scope) {
  const months = [];
  const fetched = now();
  let expires = fetched + 120;
  // Read sequentially to limit upstream traffic and preserve session cookie updates.
  if (rates.length) {
    for (let month = 1; month <= 12; month++) {
      const q = { op: 'pay', year, month, annual: true };
      applyRate(q, rates);
      const result = await readMonth(q);
      if (result.status === 401) return clear(unauthorized());
      if (!result.body) {
        months.push({ month, estimated_yen: null });
        expires = Math.min(expires, now() + 30);
        continue;
      }
      const { estimated_yen, work_days, worked_minutes } = JSON.parse(result.body);
      months.push({ month, estimated_yen, work_days, worked_minutes });
      expires = Math.min(expires, result.fetched + 120);
    }
  }
  const body = rates.length ? annual_pay(JSON.stringify(months))
    : JSON.stringify({ estimated_yen: null, months: [] });
  if (!body) return error(502, '年間の給与を集計できません');
  return new Response(body, { headers: {
    'Content-Type': 'application/json',
    'X-App-Scope': scope,
    'X-Shift-Revision': crypto.randomUUID(),
    'X-Shift-Fetched-At': String(fetched),
    'X-Shift-Remaining-Seconds': String(Math.max(0, expires - now())),
  } });
}

async function route(request, env, objects) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method === 'HEAD' ? 'GET' : request.method;
  const body = await readBody(request);
  if (path.startsWith('/static/') && method === 'GET')
    return env.ASSETS.fetch(request);
  if (path === '/login' && method === 'POST')
    return start(request, body, objects);
  if (path === '/logout' && method === 'POST') {
    const session =
      (await auth(request, objects, 'refresh')) ||
      (await auth(request, objects, 'access'));
    if (session) await session.stub.remove();
    return clear(redirect('/login'));
  }
  if (path === '/api/auth/refresh' && method === 'POST') {
    const origin = request.headers.get('origin');
    if (
      !body ||
      request.headers.get('sec-fetch-site') === 'cross-site' ||
      (origin !== null && origin !== url.origin)
    )
      return invalid(403);
    const session = await auth(request, objects, 'refresh');
    return session ? issued(session, false) : clear(unauthorized());
  }
  if (method === 'GET' && (path === '/' || path === '/login')) {
    const session =
      (await auth(request, objects, 'access')) ||
      (await auth(request, objects, 'refresh'));
    if (path === '/') return session ? page(index, false) : redirect('/login');
    return session ? redirect('/') : page(signIn, false);
  }
  if (method === 'GET' && path === '/sample') return page(index, true);
  if (path === '/api/pay/settings') {
    if (!['GET', 'PUT'].includes(method)) return invalid(405);
    const session = await auth(request, objects, 'access');
    if (!session) return unauthorized();
    if (request.headers.get('X-App-Scope') !== session.scope) return error(403, '再ログインしてください');
    const store = await wageStore(objects, session.viewer);
    if (method === 'GET') return Response.json(await store.read());
    if (!validRates(body?.rates)) return error(400, '時給設定を確認してください');
    const saved = await store.save(body.version, body.rates);
    return saved ? Response.json(saved) : error(409, '別の画面で変更されました。最新の設定を読み込んでください');
  }
  if (path === '/api/manual') {
    if (!['PUT', 'DELETE'].includes(method)) return error(405, 'Method not allowed');
    const session = await auth(request, objects, 'access');
    if (!session) return unauthorized();
    if (request.headers.get('X-App-Scope') !== session.scope) return error(403, '再ログインしてください');
    if (!body) return invalid();
    const q = JSON.parse(query('shifts', JSON.stringify({ date: body.date })));
    if (q.error) return invalid();
    const value = method === 'PUT' ? validate(body) : null;
    if (method === 'PUT' && !value) return error(400, '勤務時間と休憩の範囲・重複を確認してください');
    if (method === 'DELETE' && !body.version) return invalid();
    const store = await manualStore(objects, session.viewer, q);
    if (!await store.change(q.date, body.version ?? null, value))
      return error(409, '登録済み、または変更されたシフトです。再読み込みして日別画面から操作してください。');
    return Response.json({ ok: true });
  }
  const match = path.match(
    /^(\/sample)?\/api\/(session|calendar|requested-shifts|shifts|staff(?:\/\d+)?|pay\/estimate)$/,
  );
  if (!match)
    return error(
      ['/', '/sample', '/login', '/logout', '/api/auth/refresh'].includes(path)
        ? 405
        : 404,
      'Not found',
    );
  const [, sample, endpoint] = match;
  const pay = endpoint === 'pay/estimate';
  if (method !== (pay ? 'POST' : 'GET'))
    return error(405, 'Method not allowed');
  const session = sample
    ? { scope: 'sample', user_id: sampleViewer.staff_id }
    : await auth(request, objects, 'access');
  if (!session) return unauthorized();
  const { scope, user_id } = session;
  if (endpoint === 'session')
    return Response.json({
      scope,
      user_id,
      expires_in: sample ? null : Math.max(0, session.deadline - now()),
    });
  const params = url.searchParams;
  if (pay && !body) return invalid();
  // Preserve the original explicit-rate API for older clients.
  const saved = pay && body.saved === true;
  const annual = pay && body.annual === true;
  if (annual && (!saved || body.include_requested === true)) return invalid();
  const input = pay
    ? (annual ? { year: body.year, month: 1, saved: true } : body)
    : {
        year: params.get('year'),
        month: params.get('month'),
        date: params.get('date'),
        q: params.get('q'),
      };
  const q = JSON.parse(query(endpoint, JSON.stringify(input)));
  if (q.error) return error(400, q.error);
  const window = Math.floor(now() / 120) * 120;
  async function readMonth(query) {
    if (sample) return {
      body: execute(JSON.stringify(query), '', JSON.stringify(sampleViewer)),
      fetched: window,
      revision: [query.op === 'requested-shifts' ? 'sample-requested' : 'sample', query.year, query.month, window].join('-'),
    };
    if (query.op !== 'requested-shifts') {
      const store = await manualStore(objects, session.viewer, query);
      query.manual = await store.read();
    }
    return session.stub.query(query);
  }
  if (saved) {
    let rates;
    if (sample) {
      if (!Array.isArray(body.rates) || (body.rates.length && !validRates(body.rates))) return invalid();
      rates = body.rates;
    } else {
      const store = await wageStore(objects, session.viewer);
      rates = (await store.read()).rates;
    }
    if (annual) return annualEstimate(q.year, rates, readMonth, scope);
    applyRate(q, rates);
  }
  const result = await readMonth(q);
  if (result.status === 401) return clear(unauthorized());
  if (!result.body) return error(502, 'らくしふからシフトを取得できません');

  const dependencies = {};
  if (q.include_requested) {
    const days = await readMonth({ op: 'requested-shifts', year: q.year, month: q.month });
    if (days.status === 401) return clear(unauthorized());
    const estimate = days.body && execute(
      JSON.stringify({ ...q, op: 'requested-pay', manual: undefined }),
      days.body,
      JSON.stringify(sample ? sampleViewer : session.viewer),
    );
    result.body = JSON.stringify({
      ...JSON.parse(result.body),
      requested: estimate ? JSON.parse(estimate) : { status: 'error', estimated_yen: null },
    });
    result.expires = Math.min(result.fetched + 120, estimate ? days.expires ?? days.fetched + 120 : now() + 30);
    if (estimate) {
      dependencies['X-Requested-Revision'] = days.revision;
      dependencies['X-Requested-Fetched-At'] = String(days.fetched);
    }
  }
  return new Response(result.body, {
    status: q.op === 'detail' && JSON.parse(result.body).error ? 404 : 200,
    headers: {
      'Content-Type': 'application/json',
      ...dependencies,
      'X-App-Scope': scope,
      'X-Shift-Revision': [result.revision, ...Object.values(q.manual ?? {}).map(row => row.version)].join('-'),
      'X-Shift-Fetched-At': String(result.fetched),
      'X-Shift-Remaining-Seconds': String(
        Math.max(0, (result.expires ?? result.fetched + 120) - now()),
      ),
    },
  });
}

export default {
  async fetch(request, env, ctx) {
    let response;
    try {
      response = await route(request, env, ctx.exports);
    } catch (e) {
      response =
        e instanceof Failure
          ? error(e.status, e.message)
          : error(503, 'セッションの保存先に接続できません');
    }
    const out = new Response(
      request.method === 'HEAD' ? null : response.body,
      response,
    );
    out.headers.set('Cache-Control', 'no-store');
    return out;
  },
};
