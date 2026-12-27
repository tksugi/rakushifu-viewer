import { profile, submit_terms } from './core.js';
const enterprise = 'https://skylark.enterprise.rakushifu.com';
const accounts = 'https://accounts.rakushifu.com';
const api = 'https://api.accounts.rakushifu.com';
const agent =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export class Failure extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const failed = () => new Failure(502, 'らくしふへ接続できません');
const matches = (host, domain) =>
  host === domain || host.endsWith('.' + domain);

export function remember(jar, url, raw) {
  const [pair, ...parts] = raw.split(';');
  const i = pair.indexOf('=');
  if (i < 1) return;
  const name = pair.slice(0, i).trim(),
    value = pair.slice(i + 1).trim();
  const attrs = Object.fromEntries(
    parts.map((p) => {
      const [k, ...v] = p.trim().split('=');
      return [k.toLowerCase(), v.join('=')];
    }),
  );
  const domain = (attrs.domain || url.hostname)
    .toLowerCase()
    .replace(/^\./, '');
  if (!matches(domain, 'rakushifu.com') || !matches(url.hostname, domain))
    return;
  const path = attrs.path?.startsWith('/')
    ? attrs.path
    : url.pathname.slice(0, url.pathname.lastIndexOf('/')) || '/';
  const old = jar.findIndex(
    (c) => c.name === name && c.domain === domain && c.path === path,
  );
  if (old >= 0) jar.splice(old, 1);
  const expires =
    attrs['max-age'] != null
      ? Date.now() + Number(attrs['max-age']) * 1000
      : Date.parse(attrs.expires);
  if (value && !(expires <= Date.now()))
    jar.push({
      name,
      value,
      domain,
      path,
      hostOnly: !attrs.domain,
      expires: expires || null,
    });
}

export function cookies(jar, url) {
  return jar
    .filter(
      (c) =>
        (!c.expires || c.expires > Date.now()) &&
        (c.hostOnly
          ? url.hostname === c.domain
          : matches(url.hostname, c.domain)) &&
        (url.pathname === c.path ||
          url.pathname.startsWith(c.path.replace(/\/$/, '') + '/')),
    )
    .map((c) => c.name + '=' + c.value)
    .join('; ');
}

async function request(jar, target, headers = {}, body) {
  let url = new URL(target);
  for (let i = 0; i < 9; i++) {
    if (
      ![enterprise, accounts, api].includes(url.origin) ||
      url.username ||
      url.password
    )
      throw failed();
    const cookie = cookies(jar, url);
    const response = await fetch(url.href, {
      method: body ? 'POST' : 'GET',
      body,
      redirect: 'manual',
      headers: {
        'User-Agent': agent,
        ...headers,
        ...(cookie ? { cookie } : {}),
      },
      signal: AbortSignal.timeout(20000),
    });
    for (const raw of response.headers.getSetCookie()) remember(jar, url, raw);
    if (!body && [301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      if (!location) throw failed();
      await response.body?.cancel();
      url = new URL(location, url);
      continue;
    }
    return { status: response.status, url, text: await response.text() };
  }
  throw failed();
}

export async function login(employee_code, password) {
  const jar = [];
  const res = await request(
    jar,
    api + '/sign_in_with_employee_code/browser',
    {
      accept: 'application/json',
      'content-type': 'application/json',
      origin: accounts,
      referer: accounts + '/skylark/staff/sign-in',
    },
    JSON.stringify({ employee_code, password, enterprise_code: 'skylark' }),
  );
  if (
    res.status >= 400 &&
    JSON.parse(res.text)?.type === 'employee_code_account_unauthenticated'
  )
    throw new Failure(401, '従業員IDまたはパスワードが正しくありません');
  if (res.status < 200 || res.status >= 300) throw failed();
  const page = await request(
    jar,
    enterprise + '/authenticated_users?role=staff&enterprise_code=skylark',
  );
  if (
    page.status !== 200 ||
    page.url.origin !== enterprise ||
    !jar.some(
      (c) =>
        c.name === '_Rakushifu_session' && matches(page.url.hostname, c.domain),
    )
  )
    throw failed();
  const response = await request(jar, enterprise + '/ajax/organizations', {
    accept: 'application/json',
  });
  if (response.status !== 200) throw failed();
  const value = profile(employee_code, response.text);
  if (!value) throw failed();
  const viewer = JSON.parse(value);
  return {
    cookies: jar,
    viewer,
    csrf_token: page.text.match(/data-csrf-token=["']([^"']+)/)?.[1] || '',
  };
}

export function monthRange({ year, month }) {
  const prefix =
    String(year).padStart(4, '0') + '-' + String(month).padStart(2, '0') + '-';
  const end = new Date(0);
  end.setUTCFullYear(year, month, 0);
  return { start_date: prefix + '01', end_date: prefix + end.getUTCDate() };
}

export async function schedule(state, q) {
  const { viewer, cookies, csrf_token } = state;
  const params = new URLSearchParams({
    page_ctx_name: 'staff',
    store_id: viewer.store_id,
    'genre_ids[]': viewer.genre_id,
    ...monthRange(q),
    is_staff_print_page: 'false',
  });
  const headers = {
    accept: 'application/json, text/plain, */*',
    referer: enterprise + '/staff/v2/schedules/confirmed',
  };
  if (csrf_token) headers['x-csrf-token'] = csrf_token;
  const res = await request(
    cookies,
    enterprise + '/ajax/admin/v2/schedules?' + params,
    headers,
  );
  return checked(res);
}

function checked(res) {
  if ([401, 403].includes(res.status) || /sign[_-]in/.test(res.url.href))
    throw new Failure(401, 'ログインの有効期限が切れました');
  if (res.status !== 200 || !res.text) throw failed();
  return res.text;
}

async function staffGet(state, path) {
  return checked(await request(state.cookies, enterprise + '/typed/api/staff/' + path, {
    accept: 'application/json, text/plain, */*',
    referer: enterprise + '/staff/v2/schedules/multiple_stores_submit',
  }));
}

export async function getUserSubmitTerms(state) {
  const text = await staffGet(state, 'user_submit_terms');
  const terms = submit_terms(text, JSON.stringify(state.viewer));
  if (!terms) throw failed();
  return JSON.parse(terms);
}

export async function getDesiredSchedules(state, { start_date, end_date }) {
  const params = new URLSearchParams({ start_date, end_date });
  const text = await staffGet(state, 'desired_schedules?' + params);
  const results = JSON.parse(text)?.results;
  if (!Array.isArray(results)) throw failed();
  return results;
}
