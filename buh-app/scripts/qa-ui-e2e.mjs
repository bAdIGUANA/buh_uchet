#!/usr/bin/env node
// qa-ui-e2e.mjs — независимый UI E2E production-сборки buh-app против stateful mock Supabase через CDP Fetch interception.
// Запуск: VITE_SUPABASE_URL=https://demo.supabase.co VITE_SUPABASE_ANON_KEY=... npm run build
//         node scripts/qa-ui-e2e.mjs            (нужен запущенный `npm run preview -- --port 4174 --strictPort`)
// Env: ORIGIN (http://localhost:4174), CDP_PORT (9335), QA_UI_WORK, QA_UI_SKIP_SHOTS=1, QA_UI_SKIP_DESKTOP=1
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..');
const ORIGIN = process.env.ORIGIN || 'http://localhost:4174';
const CDP_PORT = Number(process.env.CDP_PORT || 9335);
const WORK = process.env.QA_UI_WORK || '/private/var/folders/g1/f5nbbd5s44n3jfsmx36m5jbw0000gn/T/opencode/qa-ui';
const SHOTS = process.env.QA_UI_SHOTS || path.join(APP_ROOT, 'docs/screenshots');
const SKIP_SHOTS = process.env.QA_UI_SKIP_SHOTS === '1';
const SKIP_DESKTOP = process.env.QA_UI_SKIP_DESKTOP === '1';
const DOWNLOADS = path.join(WORK, 'downloads');
const FILES = path.join(WORK, 'files');
const PROFILE = path.join(WORK, 'profile-e2e');
for (const d of [WORK, DOWNLOADS, FILES, SHOTS]) mkdirSync(d, { recursive: true });
for (const d of [DOWNLOADS, PROFILE]) rmSync(d, { recursive: true, force: true });
mkdirSync(DOWNLOADS, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const norm = (t) => String(t ?? '').replace(/\s+/g, ' ').trim();

// ============================================================ MOCK SUPABASE (stateful)
const U = {
  anna: '11111111-1111-4111-8111-111111111111',
  ivan: '22222222-2222-4222-8222-222222222222',
  petya: '33333333-3333-4333-8333-333333333333',
  olga: '44444444-4444-4444-8444-444444444444',
};
const FAM = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const iso = (d, t = '06:00:00Z') => `${d}T${t}`;
const SEED_USERS = [
  { id: U.anna, email: 'anna@example.com', password: 'secret123' },
  { id: U.ivan, email: 'ivan@example.com', password: 'secret123' },
  { id: U.petya, email: 'petya@example.com', password: 'secret123' },
  { id: U.olga, email: 'olga@example.com', password: 'secret123' },
];
const SEED_CATS = [
  ['c-housing', 'Жильё', 'expense', '#ef4444', 10],
  ['c-food', 'Продукты', 'expense', '#f97316', 20],
  ['c-transport', 'Транспорт', 'expense', '#eab308', 30],
  ['c-health', 'Здоровье', 'expense', '#22c55e', 40],
  ['c-kids', 'Дети', 'expense', '#14b8a6', 50],
  ['c-fun', 'Развлечения', 'expense', '#3b82f6', 60],
  ['c-clothes', 'Одежда', 'expense', '#ec4899', 70],
  ['c-comm', 'Связь и интернет', 'expense', '#8b5cf6', 80],
  ['c-cafe', 'Кафе и рестораны', 'expense', '#f43f5e', 90],
  ['c-gifts', 'Подарки', 'expense', '#d946ef', 100],
  ['c-other', 'Прочее', 'expense', '#64748b', 110],
  ['c-salary', 'Зарплата', 'income', '#16a34a', 10],
  ['c-bonus', 'Премия', 'income', '#22c55e', 20],
  ['c-gift-in', 'Подарки', 'income', '#0ea5e9', 30],
  ['c-interest', 'Проценты', 'income', '#84cc16', 40],
  ['c-other-in', 'Прочее', 'income', '#0ea5e9', 50],
];
// [id, date, type, amountMinor, category, account, paidBy, description, extra]
const SEED_TX = [
  ['t01', '2026-12-01', 'expense', 245030, 'c-food', 'acc-card', U.anna, 'Пятёрочка'],
  ['t02', '2026-12-02', 'expense', 4500000, 'c-housing', 'acc-card', U.anna, 'Аренда квартиры'],
  ['t03', '2026-12-03', 'expense', 120000, 'c-transport', 'acc-cash', U.ivan, 'Метро', { source: 'csv_import', external_id: 'bank-2026-1203' }],
  ['t04', '2026-12-04', 'expense', 328050, 'c-food', 'acc-card', U.ivan, 'ВкусВилл'],
  ['t05', '2026-12-05', 'income', 8500000, 'c-salary', 'acc-card', U.anna, 'Зарплата за ноябрь'],
  ['t06', '2026-12-05', 'expense', 115000, 'c-cafe', 'acc-cash', U.anna, 'Кофейня'],
  ['t07', '2026-12-06', 'expense', 456000, 'c-health', 'acc-card', U.anna, 'Аптека', { source: 'csv_import', external_id: 'bank-2026-1206' }],
  ['t08', '2026-12-07', 'expense', 390000, 'c-kids', 'acc-card', U.ivan, 'Секция плавания'],
  ['t09', '2026-12-08', 'expense', 90000, 'c-comm', 'acc-card', U.anna, 'Мобильная связь'],
  ['t10', '2026-12-09', 'expense', 160000, 'c-fun', 'acc-cash', U.ivan, 'Кино'],
  ['t11', '2026-12-10', 'income', 7200000, 'c-salary', 'acc-card', U.ivan, 'Зарплата за ноябрь'],
  ['t12', '2026-12-10', 'expense', 575000, 'c-clothes', 'acc-card', U.anna, 'Зимняя куртка'],
  ['t13', '2026-12-12', 'expense', 412075, 'c-food', 'acc-card', U.anna, 'Ашан', { source: 'csv_import', external_id: 'bank-2026-1212' }],
  ['t14', '2026-12-13', 'expense', 234000, 'c-cafe', 'acc-cash', U.ivan, 'Бургерная'],
  ['t15', '2026-12-14', 'expense', 200000, 'c-gifts', 'acc-card', U.anna, 'Подарок Маше'],
  ['t16', '2026-12-15', 'expense', 150000, 'c-transport', 'acc-card', U.ivan, 'Бензин'],
  ['t17', '2026-12-16', 'expense', 185000, 'c-health', 'acc-card', U.anna, 'Стоматология'],
  ['t18', '2026-12-17', 'expense', 230000, 'c-kids', 'acc-card', U.ivan, 'Детский сад'],
  ['t19', '2026-12-18', 'expense', 70000, 'c-other', 'acc-cash', U.anna, 'Хозтовары'],
  ['t20', '2026-12-19', 'expense', 189040, 'c-food', 'acc-card', U.ivan, 'Магнит'],
  ['t21', '2026-12-20', 'expense', 270000, 'c-fun', 'acc-card', U.anna, 'Концерт'],
  ['t22', '2026-12-21', 'expense', 198000, 'c-cafe', 'acc-card', U.anna, 'Ресторан', { source: 'csv_import', external_id: 'bank-2026-1221' }],
  ['t23', '2026-12-22', 'expense', 65000, 'c-transport', 'acc-cash', U.anna, 'Такси'],
  ['t24', '2026-12-23', 'expense', 249000, 'c-clothes', 'acc-card', U.ivan, 'Обувь'],
  ['t25', '2026-12-24', 'expense', 364020, 'c-food', 'acc-card', U.anna, 'Пятёрочка'],
  ['t26', '2026-12-25', 'income', 1500000, 'c-bonus', 'acc-card', U.anna, 'Новогодняя премия'],
  ['t27', '2026-12-25', 'expense', 150000, 'c-gifts', 'acc-cash', U.ivan, 'Новогодние подарки'],
  ['t28', '2026-12-26', 'expense', 210000, 'c-health', 'acc-card', U.ivan, 'Анализы'],
  ['t29', '2026-12-27', 'expense', 285000, 'c-cafe', 'acc-card', U.anna, 'Семейный ужин'],
  ['t30', '2026-12-28', 'income', 124050, 'c-interest', 'acc-dep', U.anna, 'Проценты по вкладу'],
  ['t31', '2026-12-28', 'expense', 175000, 'c-kids', 'acc-card', U.anna, 'Канцтовары'],
  ['t32', '2026-12-29', 'expense', 532060, 'c-food', 'acc-card', U.ivan, 'Лента'],
  ['t33', '2026-12-30', 'expense', 120000, 'c-fun', 'acc-cash', U.anna, 'Ёлка'],
  ['t34', '2026-12-31', 'expense', 145000, 'c-cafe', 'acc-card', U.ivan, 'Кофейня'],
  ['t35', '2026-12-31', 'expense', 89900, null, 'acc-card', null, 'Аптека 36,6', { source: 'csv_import', external_id: 'bank-2026-1231', needs_review: true, created_at: '2026-12-31T05:00:00Z' }],
  ['t36', '2026-11-15', 'expense', 310000, 'c-food', 'acc-card', U.anna, 'Продукты на неделю'],
  ['t37', '2026-11-20', 'income', 7200000, 'c-salary', 'acc-card', U.ivan, 'Зарплата за октябрь'],
  ['t38', '2026-11-25', 'expense', 4500000, 'c-housing', 'acc-card', U.anna, 'Аренда квартиры'],
  ['t39', '2025-12-31', 'expense', 50000, 'c-other', 'acc-card', U.anna, 'Старая операция'],
];

function createMock() {
  const db = { users: [], families: [], members: [], accounts: [], categories: [], transactions: [], seq: 100 };
  const log = [];
  const fail = { authNetwork: false, fetchCtx: false, postTx: false, patchTx: false, deleteTx: false };
  const mkTx = ([id, date, type, amount, category_id, account_id, paid_by, description, extra = {}]) => ({
    id, family_id: FAM, account_id, category_id, type, amount_minor: amount, currency: 'RUB', occurred_on: date,
    description, paid_by, source: 'manual', external_id: null, raw_text: null, needs_review: false,
    created_by: U.anna, created_at: iso(date), updated_at: iso(date), _seq: ++db.seq, ...extra,
  });
  function seedDemo() {
    db.users = SEED_USERS.map((u) => ({ ...u }));
    db.families = [{ id: FAM, name: 'Семья Ивановых', currency: 'RUB', invite_code: 'A1B2C3D4', created_by: U.anna, created_at: iso('2026-01-01') }];
    db.members = [
      { family_id: FAM, user_id: U.anna, display_name: 'Анна', role: 'owner', created_at: iso('2026-01-01') },
      { family_id: FAM, user_id: U.ivan, display_name: 'Иван', role: 'member', created_at: iso('2026-01-02') },
    ];
    db.accounts = [
      { id: 'acc-card', family_id: FAM, name: 'Карта', kind: 'card', archived: false, created_at: iso('2026-01-01') },
      { id: 'acc-cash', family_id: FAM, name: 'Наличные', kind: 'cash', archived: false, created_at: iso('2026-01-01') },
      { id: 'acc-dep', family_id: FAM, name: 'Вклад', kind: 'bank', archived: true, created_at: iso('2026-02-01') },
    ];
    db.categories = SEED_CATS.map(([id, name, kind, color, sort_order]) => ({ id, family_id: FAM, name, kind, color, sort_order }));
    db.transactions = SEED_TX.map(mkTx);
    db.seq = 100;
  }
  const publicUser = (u) => ({
    id: u.id, aud: 'authenticated', role: 'authenticated', email: u.email, user_metadata: {}, app_metadata: { provider: 'email', providers: ['email'] }, created_at: '2026-01-01T00:00:00Z',
  });
  const makeSession = (u) => ({
    access_token: `mock-access-${u.id}`, token_type: 'bearer', expires_in: 31536000,
    expires_at: Math.floor(Date.now() / 1000) + 31536000, refresh_token: `mock-refresh-${u.id}`, user: publicUser(u),
  });
  const userFromAuth = (headers) => {
    const a = headers.authorization || '';
    const m = /^Bearer mock-access-(.+)$/.exec(a);
    return m ? db.users.find((u) => u.id === m[1]) : null;
  };
  const randCode = () => {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code;
    do { code = Array.from({ length: 8 }, () => chars[Math.floor(Math.random() * chars.length)]).join(''); }
    while (db.families.some((f) => f.invite_code === code));
    return code;
  };
  const sortTxs = (rows) => [...rows].sort((a, b) => (a.occurred_on < b.occurred_on ? 1 : a.occurred_on > b.occurred_on ? -1 : a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : (b._seq || 0) - (a._seq || 0)));
  const strip = (row) => { const { _seq, ...rest } = row; return rest; };
  const b64 = (v) => Buffer.from(JSON.stringify(v), 'utf8').toString('base64');

  function respond(method, url, rawHeaders, postData) {
    const u = new URL(url);
    const p = u.pathname;
    const q = u.searchParams;
    const h = {};
    for (const [k, v] of Object.entries(rawHeaders || {})) h[k.toLowerCase()] = v;
    const origin = h.origin || '*';
    const CORS = {
      'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Allow-Headers': h['access-control-request-headers'] || 'authorization,apikey,content-type,x-client-info,prefer,accept,accept-profile,content-profile,x-supabase-api-version',
      'Access-Control-Allow-Methods': 'GET,POST,PATCH,PUT,DELETE,OPTIONS', 'Access-Control-Expose-Headers': 'Content-Range,Content-Location',
    };
    const json = (code, obj, extra = {}) => ({ code, headers: { ...CORS, 'Content-Type': 'application/json', ...extra }, body: obj === undefined ? '' : b64(obj) });
    if (method === 'OPTIONS') return { code: 204, headers: CORS, body: '' };

    // ---------------- AUTH
    if (p.startsWith('/auth/v1/')) {
      log.push({ kind: 'auth', method, path: p + u.search, body: postData ? safeJson(postData) : undefined });
      if (fail.authNetwork && (p === '/auth/v1/token' || p === '/auth/v1/signup')) return { fail: 'Failed' };
      const body = postData ? safeJson(postData) : {};
      if (p === '/auth/v1/token') {
        const grant = q.get('grant_type');
        if (grant === 'refresh_token') {
          const m = /^mock-refresh-(.+)$/.exec(body.refresh_token || '');
          const usr = m ? db.users.find((x) => x.id === m[1]) : null;
          return usr ? json(200, makeSession(usr)) : json(400, { error: 'invalid_grant', error_description: 'Invalid Refresh Token' });
        }
        const usr = db.users.find((x) => x.email.toLowerCase() === String(body.email || '').toLowerCase());
        if (!usr || usr.password !== body.password) {
          return json(400, { error: 'invalid_grant', error_description: 'Invalid login credentials', msg: 'Invalid login credentials', error_code: 'invalid_credentials' });
        }
        return json(200, makeSession(usr));
      }
      if (p === '/auth/v1/signup') {
        const email = String(body.email || '').toLowerCase();
        if (db.users.some((x) => x.email.toLowerCase() === email)) {
          return json(422, { code: 422, error_code: 'user_already_exists', msg: 'User already registered', message: 'User already registered' });
        }
        const usr = { id: `u-${++db.seq}`, email, password: body.password || '' };
        db.users.push(usr);
        if (email.startsWith('confirm')) return json(200, { ...publicUser(usr), confirmation_sent_at: new Date().toISOString() });
        return json(200, makeSession(usr));
      }
      if (p === '/auth/v1/logout') return { code: 204, headers: CORS, body: '' };
      if (p === '/auth/v1/user') {
        const usr = userFromAuth(h);
        return usr ? json(200, publicUser(usr)) : json(401, { message: 'Invalid JWT' });
      }
      return json(200, {});
    }
    if (!p.startsWith('/rest/v1/')) return json(404, { message: 'not found' });

    const accept = h.accept || '';
    const prefer = h.prefer || '';
    const single = accept.includes('vnd.pgrst.object');
    const wantsBody = single || prefer.includes('return=representation') || accept.includes('vnd.pgrst.object');
    const body = postData ? safeJson(postData) : undefined;

    // ---------------- RPC
    if (p.startsWith('/rest/v1/rpc/')) {
      const name = p.split('/').pop();
      const usr = userFromAuth(h);
      log.push({ kind: 'rpc', name, body, userId: usr?.id });
      if (name === 'create_family') {
        if (!usr) return json(401, { message: 'Unauthorized' });
        const pName = String(body?.p_name ?? '').trim();
        const dName = String(body?.p_display_name ?? '').trim();
        if (!pName || !dName) return json(400, { code: 'P0001', message: 'Название семьи и имя не могут быть пустыми' });
        const fam = { id: `fam-${++db.seq}`, name: pName, currency: 'RUB', invite_code: randCode(), created_by: usr.id, created_at: new Date().toISOString() };
        db.families.push(fam);
        db.members.push({ family_id: fam.id, user_id: usr.id, display_name: dName, role: 'owner', created_at: new Date().toISOString() });
        db.accounts.push({ id: `acc-${++db.seq}`, family_id: fam.id, name: 'Карта', kind: 'card', archived: false, created_at: new Date().toISOString() });
        db.accounts.push({ id: `acc-${++db.seq}`, family_id: fam.id, name: 'Наличные', kind: 'cash', archived: false, created_at: new Date().toISOString() });
        for (const [id, cname, kind, color, sort] of SEED_CATS) {
          db.categories.push({ id: `${fam.id}-${id}`, family_id: fam.id, name: cname, kind, color, sort_order: sort });
        }
        return json(200, fam);
      }
      if (name === 'join_family') {
        if (!usr) return json(401, { message: 'Unauthorized' });
        const code = String(body?.p_code ?? '').trim().toUpperCase();
        const dName = String(body?.p_display_name ?? '').trim();
        const fam = db.families.find((f) => f.invite_code.toUpperCase() === code);
        if (!fam) return json(400, { code: 'P0001', message: 'Семья с таким кодом не найдена', details: null, hint: null });
        if (!dName) return json(400, { code: 'P0001', message: 'Укажите имя' });
        if (!db.members.some((m) => m.family_id === fam.id && m.user_id === usr.id)) {
          db.members.push({ family_id: fam.id, user_id: usr.id, display_name: dName, role: 'member', created_at: new Date().toISOString() });
        }
        return json(200, fam);
      }
      if (name === 'regenerate_invite_code') {
        if (!usr) return json(401, { message: 'Unauthorized' });
        const fam = db.families.find((f) => f.created_by === usr.id);
        if (!fam) return json(400, { code: 'P0001', message: 'Только владелец может обновить код приглашения' });
        fam.invite_code = randCode();
        return json(200, fam.invite_code);
      }
      if (name === 'update_my_display_name') {
        if (usr) for (const m of db.members.filter((x) => x.user_id === usr.id)) m.display_name = String(body?.p_name ?? m.display_name);
        return { code: 204, headers: CORS, body: '' };
      }
      return json(404, { message: 'unknown rpc ' + name });
    }

    // ---------------- TABLES
    const table = p.replace('/rest/v1/', '').split('/')[0];
    const eq = (key) => { const raw = q.get(key); return raw && raw.startsWith('eq.') ? raw.slice(3) : null; };

    if (method === 'GET') {
      log.push({ kind: 'get', table, query: u.search });
      if (table === 'family_members') {
        let rows = db.members.slice();
        if (eq('user_id')) rows = rows.filter((m) => m.user_id === eq('user_id'));
        if (eq('family_id')) rows = rows.filter((m) => m.family_id === eq('family_id'));
        rows.sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
        if (q.get('limit')) rows = rows.slice(0, Number(q.get('limit')));
        const embed = (q.get('select') || '').includes('families');
        const out = rows.map((m) => (embed ? { ...m, families: db.families.find((f) => f.id === m.family_id) || null } : m));
        if (single) return json(200, out[0] ?? null);
        return json(200, out);
      }
      if (table === 'transactions') {
        if (fail.fetchCtx) return json(500, { code: 'XX000', message: 'simulated outage' });
        let rows = db.transactions.filter((t) => !eq('family_id') || t.family_id === eq('family_id'));
        rows = sortTxs(rows);
        if (q.get('limit')) rows = rows.slice(0, Number(q.get('limit')));
        return json(200, rows.map(strip));
      }
      if (table === 'accounts') {
        let rows = db.accounts.filter((a) => !eq('family_id') || a.family_id === eq('family_id'));
        rows.sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
        return json(200, rows);
      }
      if (table === 'categories') {
        let rows = db.categories.filter((c) => !eq('family_id') || c.family_id === eq('family_id'));
        rows.sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name, 'ru'));
        return json(200, rows);
      }
      if (table === 'families') {
        let rows = db.families.filter((f) => !eq('id') || f.id === eq('id'));
        return json(200, single ? rows[0] ?? null : rows);
      }
      return json(200, []);
    }

    if (method === 'POST') {
      const rowsIn = Array.isArray(body) ? body : [body];
      if (table === 'transactions') {
        log.push({ kind: 'post', table, query: u.search, prefer, rows: rowsIn });
        if (fail.postTx) return json(500, { message: 'simulated insert failure' });
        const isUpsert = !!q.get('on_conflict') || prefer.includes('resolution=ignore-duplicates');
        if (isUpsert) {
          const inserted = [];
          for (const row of rowsIn) {
            const dup = row.external_id != null && db.transactions.some((t) => t.family_id === row.family_id && t.source === row.source && t.external_id === row.external_id);
            if (dup) continue;
            const now = new Date().toISOString();
            const rec = { id: `imp-${++db.seq}`, created_at: now, updated_at: now, raw_text: null, currency: 'RUB', needs_review: false, ...row, _seq: ++db.seq };
            db.transactions.push(rec);
            inserted.push(rec);
          }
          const sel = q.get('select') || '';
          const out = inserted.map((r) => (sel && sel !== '*' && !sel.includes('*') ? Object.fromEntries(sel.split(',').map((k) => [k.trim(), r[k.trim()]])) : strip(r)));
          return json(201, out);
        }
        const now = new Date().toISOString();
        const rec = { id: `new-${++db.seq}`, created_at: now, updated_at: now, raw_text: null, currency: 'RUB', needs_review: false, _seq: ++db.seq, ...rowsIn[0] };
        delete rec._seq; rec._seq = db.seq;
        db.transactions.push(rec);
        return json(201, single ? strip(rec) : [strip(rec)]);
      }
      if (table === 'accounts') {
        log.push({ kind: 'post', table, rows: rowsIn });
        const out = rowsIn.map((r) => ({ id: `acc-${++db.seq}`, archived: false, created_at: new Date().toISOString(), ...r }));
        db.accounts.push(...out);
        return wantsBody ? json(201, single ? out[0] : out) : { code: 201, headers: CORS, body: '' };
      }
      if (table === 'categories') {
        log.push({ kind: 'post', table, rows: rowsIn });
        const out = [];
        for (const r of rowsIn) {
          const clash = db.categories.some((c) => c.family_id === r.family_id && c.kind === r.kind && c.name.trim().toLowerCase() === String(r.name || '').trim().toLowerCase());
          if (clash) return json(409, { code: '23505', message: 'duplicate key value violates unique constraint "categories_family_id_kind_name_key"', details: null, hint: null });
          out.push({ id: `cat-${++db.seq}`, kind: 'expense', color: '#64748b', sort_order: 0, ...r });
        }
        db.categories.push(...out);
        return wantsBody ? json(201, single ? out[0] : out) : { code: 201, headers: CORS, body: '' };
      }
      return json(201, []);
    }

    if (method === 'PATCH') {
      const id = eq('id');
      if (table === 'transactions') {
        log.push({ kind: 'patch', table, query: u.search, body });
        if (fail.patchTx) return json(500, { message: 'simulated update failure' });
        const rec = db.transactions.find((t) => t.id === id);
        if (!rec) return json(404, { message: 'not found' });
        Object.assign(rec, body);
        return json(200, single ? strip(rec) : [strip(rec)]);
      }
      if (table === 'accounts' || table === 'categories') {
        log.push({ kind: 'patch', table, query: u.search, body });
        const list = table === 'accounts' ? db.accounts : db.categories;
        const rec = list.find((x) => x.id === id);
        if (!rec) return json(404, { message: 'not found' });
        Object.assign(rec, body);
        return wantsBody ? json(200, single ? rec : [rec]) : { code: 204, headers: CORS, body: '' };
      }
      return json(204, {});
    }

    if (method === 'DELETE') {
      const id = eq('id');
      log.push({ kind: 'delete', table, id });
      if (table === 'transactions') {
        if (fail.deleteTx) return json(500, { message: 'simulated delete failure' });
        db.transactions = db.transactions.filter((t) => t.id !== id);
        return { code: 204, headers: CORS, body: '' };
      }
      if (table === 'accounts') {
        db.accounts = db.accounts.filter((a) => a.id !== id);
        for (const t of db.transactions) if (t.account_id === id) t.account_id = null;
        return { code: 204, headers: CORS, body: '' };
      }
      if (table === 'categories') {
        db.categories = db.categories.filter((c) => c.id !== id);
        for (const t of db.transactions) if (t.category_id === id) t.category_id = null;
        return { code: 204, headers: CORS, body: '' };
      }
      return { code: 204, headers: CORS, body: '' };
    }
    return json(200, {});
  }

  seedDemo();
  return { db, log, fail, respond, seedDemo, sortTxs, strip };
}
function safeJson(s) { try { return JSON.parse(s); } catch { return s; } }

const mock = createMock();

// ---------- helpers to compute expectations from mock DB
function monthTx(month, familyId = FAM) {
  return mock.sortTxs(mock.db.transactions.filter((t) => t.family_id === familyId && t.occurred_on.startsWith(month)));
}
function summary(month, familyId = FAM) {
  const txs = monthTx(month, familyId);
  let expenses = 0, income = 0;
  const byCat = new Map(); const byMember = new Map(); const byDay = new Map();
  for (const t of txs) {
    if (t.type === 'expense') {
      expenses += t.amount_minor;
      byCat.set(t.category_id, (byCat.get(t.category_id) || 0) + t.amount_minor);
      byMember.set(t.paid_by, (byMember.get(t.paid_by) || 0) + t.amount_minor);
      const d = Number(t.occurred_on.slice(8, 10));
      byDay.set(d, (byDay.get(d) || 0) + t.amount_minor);
    } else income += t.amount_minor;
  }
  return { txs, expenses, income, balance: income - expenses, byCat, byMember, byDay };
}
function fmt(minor) {
  const v = Math.abs(minor) / 100;
  let s = v.toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/[\u00A0\u202F]/g, ' ');
  return (minor < 0 ? '-' : '') + s + ' ₽';
}
function signed(t) { return (t.type === 'expense' ? '−' : '+') + fmt(t.amount_minor); }
function pluralOps(n) { const a = Math.abs(n) % 100, l = a % 10; if (a > 10 && a < 20) return 'операций'; if (l > 1 && l < 5) return 'операции'; if (l === 1) return 'операция'; return 'операций'; }
function found(n) { return 'Найдено: ' + n + ' ' + pluralOps(n); }
function pct(part, total) { return total === 0 ? 0 : Math.round((part / total) * 1000) / 10; }

// ============================================================ CDP
const cdp = {
  ws: null, id: 0, pending: new Map(), handlers: new Map(),
  send(method, params = {}) {
    return new Promise((res, rej) => {
      const id = ++this.id;
      this.pending.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  },
  on(method, fn) { this.handlers.set(method, fn); },
};
const errors = [];        // unexpected console/page errors
const bugs = [];          // confirmed product findings (documented, not harness failures)
const httpErrorLogs = []; // browser "Failed to load resource" for mocked supabase 4xx/5xx (intentional error-path tests)
function bug(name, details = '') { bugs.push({ step: currentStep, name, details }); console.log(`  BUG  ${name}${details ? ' :: ' + details : ''}`); }
const expectedErrors = [];
const warnings = [];
const requests = [];
const localBad = [];
const localNetFail = [];
let allowedOrigins = [ORIGIN];

const QA_LIB = `(() => {
  const norm = (t) => String(t == null ? '' : t).replace(/\\s+/g, ' ').trim();
  const isVisible = (el) => { if (!el) return false; const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; };
  const setVal = (el, val) => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, val);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
    if (!(el instanceof HTMLSelectElement)) el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const find = (sel, opts) => {
    opts = opts || {};
    const root = opts.root ? document.querySelector(opts.root) : document;
    if (!root) return [];
    let els = [...root.querySelectorAll(sel)];
    if (opts.text !== undefined) { const want = norm(opts.text); els = els.filter((e) => { const t = norm(e.textContent); return opts.exact === false ? t.includes(want) : t === want; }); }
    if (opts.visible !== false) els = els.filter(isVisible);
    return els;
  };
  window.__qa = { norm, isVisible, setVal, find };
})();`;

function b64(obj) { return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64'); }

async function launch() {
  const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--disable-background-networking', '--disable-component-update', '--disable-sync', '--metrics-recording-only', '--mute-audio',
    '--hide-scrollbars', '--window-size=1280,900', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${PROFILE}`, 'about:blank',
  ], { stdio: 'ignore' });
  let page = null;
  for (let i = 0; i < 60 && !page; i++) {
    try { const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json(); page = list.find((t) => t.type === 'page'); } catch {}
    if (!page) await sleep(200);
  }
  if (!page) throw new Error('no CDP page target');
  cdp.ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { cdp.ws.onopen = res; cdp.ws.onerror = rej; });
  cdp.ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.id && cdp.pending.has(msg.id)) {
      const { res, rej } = cdp.pending.get(msg.id); cdp.pending.delete(msg.id);
      msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
      return;
    }
    if (msg.method === 'Fetch.requestPaused') {
      const { requestId, request } = msg.params;
      let out;
      try { out = mock.respond(request.method, request.url, request.headers, request.postData); }
      catch (err) { console.log('MOCK ERROR', request.method, request.url, err.message); out = { code: 500, headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }, body: b64({ message: String(err) }) }; }
      if (out && out.fail) { cdp.send('Fetch.failRequest', { requestId, errorReason: out.fail }).catch(() => {}); return; }
      const headers = Object.entries(out.headers).map(([name, value]) => ({ name, value }));
      if (out.body) headers.push({ name: 'Content-Length', value: String(Buffer.from(out.body, 'base64').length) });
      cdp.send('Fetch.fulfillRequest', { requestId, responseCode: out.code, responseHeaders: headers, body: out.body || undefined }).catch((err) => console.log('fulfill fail', err.message));
      return;
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      errors.push('EXCEPTION: ' + (msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text));
    } else if (msg.method === 'Runtime.consoleAPICalled') {
      const text = msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ');
      if (msg.params.type === 'error') errors.push('CONSOLE.ERROR: ' + text);
      else if (msg.params.type === 'warning') warnings.push('CONSOLE.WARN: ' + text);
    } else if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
      const en = msg.params.entry;
      const u = en.url || '';
      if (en.source === 'network' && u.startsWith('https://demo.supabase.co/')) httpErrorLogs.push(en.text + ' ' + u);
      else errors.push('LOG.ERROR: ' + en.text + ' ' + u);
    } else if (msg.method === 'Network.requestWillBeSent') {
      requests.push(msg.params.request.url);
    } else if (msg.method === 'Network.responseReceived') {
      const { url, status } = msg.params.response;
      try { const o = new URL(url).origin; if (allowedOrigins.includes(o) && status >= 400) localBad.push(`${status} ${url}`); } catch {}
    } else if (msg.method === 'Network.loadingFailed') {
      const r = msg.params; const url = requests[requests.length - 1] || '';
      if (r.errorText !== 'net::ERR_ABORTED' && !(msg.params.requestId && r.blockedReason)) { /* tracked below via request map */ }
    }
    const h = cdp.handlers.get(msg.method); if (h) h(msg.params);
  };
  await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Log.enable'); await cdp.send('DOM.enable'); await cdp.send('Network.enable');
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: QA_LIB });
  try { await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }); } catch (e) { console.log('focus emulation unavailable:', e.message); }
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: 'https://demo.supabase.co/*', requestStage: 'Request' }] });
  try { await cdp.send('Browser.grantPermissions', { origin: ORIGIN, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] }); } catch (e) { console.log('grantPermissions via page failed:', e.message); }
  try { await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOADS }); } catch (e) { console.log('setDownloadBehavior failed:', e.message); }
  return chrome;
}

async function ev(expr) {
  const expression = typeof expr === 'function' ? '(' + expr.toString() + ')()' : expr;
  const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
  if (r.exceptionDetails) throw new Error('eval exception: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text) + ' :: ' + expression.slice(0, 160));
  return r.result.value;
}

const page = {
  async click(sel, opts = {}) {
    const o = { text: opts.text, exact: opts.exact, root: opts.root, visible: opts.visible };
    const idx = opts.index ?? 0;
    const r = await ev(`(() => { const els = __qa.find(${JSON.stringify(sel)}, ${JSON.stringify(o)}); const el = els[${idx}]; if (!el) return { ok: false, found: els.length, all: [...document.querySelectorAll(${JSON.stringify(sel)})].slice(0, 10).map((e) => ({ t: __qa.norm(e.textContent).slice(0, 50), vis: __qa.isVisible(e) })) }; el.click(); return { ok: true }; })()`);
    if (!r.ok) throw new Error(`click failed: ${sel} ${JSON.stringify(o)} :: found=${r.found} ${JSON.stringify(r.all)}`);
  },
  async setVal(sel, value, index = 0) {
    const r = await ev(`(() => { const el = __qa.find(${JSON.stringify(sel)}, { visible: false })[${index}]; if (!el) return false; __qa.setVal(el, ${JSON.stringify(String(value))}); return true; })()`);
    if (!r) throw new Error('setVal: not found ' + sel);
  },
  async value(sel, index = 0) { return ev(`(() => { const el = __qa.find(${JSON.stringify(sel)}, { visible: false })[${index}]; return el ? el.value : null; })()`); },
  async texts(sel, opts = {}) {
    return ev(`__qa.find(${JSON.stringify(sel)}, ${JSON.stringify({ root: opts.root, visible: opts.visible === true })}).map((e) => __qa.norm(${opts.textContent ? 'e.textContent' : 'e.innerText || e.textContent'}))`);
  },
  async body() { return ev(`__qa.norm(document.body.innerText)`); },
  async selectedText(sel) { return ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); return el && el.selectedOptions && el.selectedOptions[0] ? __qa.norm(el.selectedOptions[0].textContent) : null; })()`); },
  async options(sel) { return ev(`[...document.querySelector(${JSON.stringify(sel)}).options].map((o) => __qa.norm(o.textContent))`); },
  async selectByText(sel, label) {
    const r = await ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return { ok: false }; const opt = [...el.options].find((o) => __qa.norm(o.textContent) === ${JSON.stringify(label)}); if (!opt) return { ok: false, opts: [...el.options].map((o) => o.textContent) }; __qa.setVal(el, opt.value); return { ok: true, value: opt.value }; })()`);
    if (!r.ok) throw new Error(`selectByText ${sel} "${label}": ${JSON.stringify(r.opts)}`);
    return r.value;
  },
  async wait(fnOrString, desc, timeout = 8000) {
    const expr = typeof fnOrString === 'function' ? '(' + fnOrString.toString() + ')()' : fnOrString;
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      try { const v = await ev(expr); if (v) return v; } catch {}
      await sleep(70);
    }
    let snippet = ''; try { snippet = String(await ev('document.body.innerText')).replace(/\s+/g, ' ').slice(0, 500); } catch {}
    throw new Error('waitFor timeout: ' + desc + ' | body: ' + snippet);
  },
  waitText(text, timeout) { return this.wait(`__qa.norm(document.body.innerText).includes(${JSON.stringify(text)})`, 'text "' + text + '"', timeout); },
  waitGone(sel, timeout) { return this.wait(`__qa.find(${JSON.stringify(sel)}, { visible: false }).length === 0`, 'gone ' + sel, timeout); },
  waitVisible(sel, timeout) { return this.wait(`__qa.find(${JSON.stringify(sel)}).length > 0`, 'visible ' + sel, timeout); },
};

// ============================================================ ASSERTIONS
const results = [];
let currentStep = '';
function record(name, ok, details = '') { results.push({ step: currentStep, name, ok: !!ok, details: ok ? '' : String(details) }); if (!ok) console.log(`  FAIL ${name} :: ${details}`); return !!ok; }
function check(name, cond, details = '') { return record(name, cond, details); }
function eq(name, actual, expected) { return record(name, JSON.stringify(actual) === JSON.stringify(expected), `expected ${JSON.stringify(expected)} got ${JSON.stringify(actual)}`); }
function includes(name, haystack, needle) { return record(name, String(haystack).includes(needle), `expected to include ${JSON.stringify(needle)} in ${JSON.stringify(String(haystack).slice(0, 300))}`); }
async function step(name, fn) {
  currentStep = name;
  const before = results.length;
  try { await fn(); } catch (e) { record('step completed', false, (e.stack || e.message || String(e)).split('\n').slice(0, 3).join(' | ')); }
  const bad = results.slice(before).filter((r) => !r.ok).length;
  console.log(`${bad ? 'FAIL' : 'PASS'} [${name}] (${results.length - before} checks${bad ? ', ' + bad + ' failed' : ''})`);
}
function moveExpectedErrors(since, label) {
  if (errors.length > since) { expectedErrors.push({ label, errors: errors.splice(since) }); }
}

// ============================================================ UI FLOW HELPERS
async function nav(tab) {
  await ev(`(() => { const els = [...document.querySelectorAll('.bottom-nav__btn, .desktop-nav__btn')].filter(__qa.isVisible); const el = els.find((e) => __qa.norm(e.textContent) === ${JSON.stringify(tab)}); if (!el) throw new Error('nav not found ' + ${JSON.stringify(tab)}); el.click(); return true; })()`);
  await sleep(120);
}
async function waitAuth() { await page.waitVisible('#auth-email'); }
async function signIn(email, password = 'secret123') {
  await waitAuth();
  await page.setVal('#auth-email', email);
  await page.setVal('#auth-password', password);
  await page.click('.auth-card button[type="submit"]');
}
async function waitDashboard() { await page.waitVisible('.stat__value'); await sleep(80); }
async function waitToast(text, timeout = 6000) {
  try { await page.wait(`(() => { const t = document.querySelector('.toast'); return t && __qa.norm(t.textContent).includes(${JSON.stringify(text)}); })()`, 'toast "' + text + '"', timeout); }
  catch (e) { const t = await ev(`document.querySelector('.toast') ? __qa.norm(document.querySelector('.toast').textContent) : '<no toast>'`); throw new Error('toast mismatch: wanted "' + text + '", actual toast: ' + t); }
}
async function waitToastGone() { await page.wait(`!document.querySelector('.toast')`, 'toast gone', 7000); }
async function reload() { await cdp.send('Page.reload', { ignoreCache: true }); await sleep(250); }
async function logout(confirm = true) {
  await nav('Настройки');
  await page.waitVisible('.page__title');
  await page.click('button', { text: 'Выйти из аккаунта' });
  await page.waitVisible('.modal');
  if (confirm) {
    await page.click('.modal__foot .btn--danger', { text: 'Выйти' });
    await waitAuth();
  }
}
async function clearSessionAndReload() {
  await ev(`localStorage.clear()`);
  await reload();
  await sleep(200);
}
async function openAdd() {
  const hasModal = await ev(`!!document.querySelector('.modal')`);
  if (hasModal) return;
  if (await ev(`__qa.find('.bottom-nav__add').length > 0`)) await page.click('.bottom-nav__add');
  else await page.click('.desktop-nav__add');
  await page.wait(`document.querySelector('.modal__title') && __qa.norm(document.querySelector('.modal__title').textContent) === 'Новая операция'`, 'add modal');
}
async function closeModalByCancel() {
  if (await ev(`!!document.querySelector('.modal')`)) {
    const btns = await ev(`[...document.querySelectorAll('.modal__foot .btn')].filter(__qa.isVisible).map((b) => __qa.norm(b.textContent))`);
    if (btns.includes('Отмена')) await page.click('.modal__foot .btn', { text: 'Отмена' });
    else await page.click('.modal__head .icon-btn');
    await page.waitGone('.modal');
  }
}
async function uploadFile(absPath) {
  const doc = await cdp.send('DOM.getDocument', { depth: 0 });
  const node = await cdp.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#import-file' });
  if (!node.nodeId) throw new Error('#import-file not found');
  await cdp.send('DOM.setFileInputFiles', { files: [absPath], nodeId: node.nodeId });
}
async function txRow(desc, what = 'open') {
  const r = await ev(`(() => { const rows = [...document.querySelectorAll('.tx-row')]; const row = rows.find((x) => { const d = x.querySelector('.tx-row__desc'); return d && __qa.norm(d.textContent) === ${JSON.stringify(desc)}; }); if (!row) return { ok: false, all: rows.slice(0, 60).map((x) => __qa.norm(x.querySelector('.tx-row__desc')?.textContent)) }; (row.querySelector(${JSON.stringify(what === 'delete' ? '.tx-row__delete' : '.tx-row__main')})).click(); return { ok: true }; })()`);
  if (!r.ok) throw new Error(`txRow "${desc}" not found; have: ${JSON.stringify(r.all)}`);
}
async function rowBtn(sectionHeadingSel, rowName, btnText) {
  const r = await ev(`(() => { const heads = [...document.querySelectorAll(${JSON.stringify(sectionHeadingSel)})]; for (const hd of heads) { const sec = hd.closest('section'); if (!sec) continue; for (const row of sec.querySelectorAll('.manage-row')) { const nm = __qa.norm(row.querySelector('.manage-row__name')?.textContent); if (nm === ${JSON.stringify(rowName)} || nm.startsWith(${JSON.stringify(rowName)})) { const b = [...row.querySelectorAll('button')].find((x) => __qa.norm(x.textContent) === ${JSON.stringify(btnText)}); if (b) { b.click(); return { ok: true }; } } } } return { ok: false }; })()`);
  if (!r.ok) throw new Error(`rowBtn not found: ${sectionHeadingSel} / ${rowName} / ${btnText}`);
}
async function manageRowTexts(sectionHeadingSel) {
  return ev(`(() => { const hd = document.querySelector(${JSON.stringify(sectionHeadingSel)}); const sec = hd && hd.closest('section'); if (!sec) return []; return [...sec.querySelectorAll('.manage-row')].map((r) => __qa.norm(r.innerText || r.textContent)); })()`);
}
function lastLog(pred) { return [...mock.log].reverse().find(pred); }
function clearLog() { mock.log.length = 0; }
async function downloadAction(clickFn, prefix) {
  for (const f of readdirSync(DOWNLOADS)) rmSync(path.join(DOWNLOADS, f), { force: true });
  await clickFn();
  const t0 = Date.now(); let file = null;
  while (Date.now() - t0 < 6000) {
    const fs = readdirSync(DOWNLOADS).filter((f) => f.startsWith(prefix) && !f.endsWith('.crdownload'));
    if (fs.length) { file = fs[0]; break; }
    await sleep(80);
  }
  if (!file) throw new Error('download not found for prefix ' + prefix + ' in ' + JSON.stringify(readdirSync(DOWNLOADS)));
  await sleep(120);
  const buf = readFileSync(path.join(DOWNLOADS, file));
  return { name: file, buf, text: buf.toString('utf8') };
}
function parseCsvLine(line, delim = ';') {
  const out = []; let cur = ''; let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) { if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true; else if (ch === delim) { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur); return out;
}
function parseCsvText(text) {
  const clean = text.replace(/^\uFEFF/, '');
  const lines = clean.split(/\r\n|\n|\r/);
  if (lines[lines.length - 1] === '') lines.pop();
  return { rows: lines.map((l) => parseCsvLine(l)), raw: clean };
}

// ============================================================ TEST FILES
const STMT_HEADER = 'Дата операции;Сумма;Описание платежа;Категория;ID операции;Баланс';
const STMT_CLEAN = [
  STMT_HEADER,
  '02.12.2026 09:14;−2 490,00;Пятёрочка №123;Продукты;OP-2001;97 510,00',
  '03.12.2026 18:40;−1 150,00;Кофейня «Шоколадница»;Кафе и рестораны;OP-2002;96 360,00',
  '04.12.2026 12:05;−4 560,00;Аптека «Ригла»;Здоровье;OP-2003;91 800,00',
  '05.12.2026 10:00;85 000,00;Зарплата за ноябрь;Зарплата;OP-2004;176 800,00',
  '06.12.2026 20:15;−1 600,00;Кино «Октябрь»;Развлечения;OP-2005;175 200,00',
  '07.12.2026 11:30;−3 280,50;ВкусВилл;продукты;OP-2006;171 919,50',
  '08.12.2026 16:45;−900,00;Мобильная связь;Связь и интернет;OP-2007;171 019,50',
  '09.12.2026 13:20;−1 200,00;Подарок коллеге;Сувениры;OP-2008;169 819,50',
  '10.12.2026 08:05;0,00;Проверка счёта;Прочее;OP-2009;169 819,50',
  '11.12.2026 21:10;−2 340,00;Бургерная «Фарш»;Кафе и рестораны;OP-2010;167 479,50',
];
const STMT_FULL = [
  STMT_HEADER,
  '02.12.2026 09:14;−2 490,00;Пятёрочка №123;Продукты;OP-2001;97 510,00',
  '03.12.2026 18:40;−1 150,00;Кофейня «Шоколадница»;Кафе и рестораны;OP-2002;96 360,00',
  '04.12.2026 12:05;−4 560,00;Аптека «Ригла»;Здоровье;OP-2003;91 800,00',
  '05.12.2026 10:00;85 000,00;Зарплата за ноябрь;Зарплата;OP-2004;176 800,00',
  '06.12.2026 20:15;−1 600,00;Кино «Октябрь»;Развлечения;OP-2005;175 200,00',
  '07.12.2026 11:30;−3 280,50;ВкусВилл;продукты;OP-2006;171 919,50',
  '08.12.2026 16:45;−900,00;Мобильная связь;Связь и интернет;OP-2007;171 019,50',
  '09.12.2026 13:20;−1 200,00;Подарок коллеге;Сувениры;OP-2008;169 819,50',
  '10.12.2026 08:05;0,00;Проверка счёта;Прочее;OP-2009;169 819,50',
  '11.12.2026 21:10;−2 340,00;Бургерная «Фарш»;Кафе и рестораны;OP-2010;167 479,50',
  '',
  '12.12.2026 14:20;500,00;Возврат за доставку;;OP-2011;167 979,50',
  '13.12.2026 19:05;−1 000,00;Хозтовары;;OP-2012;166 979,50',
  '14.12.2026 09:40;−3 000,00;Подарок Маше;Подарки;OP-2013;163 979,50',
  '31.02.2026;−100,00;Плохая дата;Прочее;OP-2014;163 879,50',
  '15.12.2026;abc;Плохая сумма;Прочее;OP-2015;',
  ';100,00;Без даты;Прочее;OP-2016;',
  '16.12.2026;;Без суммы;Прочее;OP-2017;',
];
const fStatement = path.join(FILES, 'statement.csv');
const fStatementClean = path.join(FILES, 'sber_statement_2026-12.csv');
const fNoHeader = path.join(FILES, 'noheader.tsv');
const fEmpty = path.join(FILES, 'empty.csv');
const fBig = path.join(FILES, 'big.csv');
const fCp1251 = path.join(FILES, 'cp1251.csv');
const fPartial = path.join(FILES, 'partial.csv');
function writeTestFiles() {
  writeFileSync(fStatement, '\uFEFF' + STMT_FULL.join('\n') + '\n', 'utf8');
  writeFileSync(fStatementClean, '\uFEFF' + STMT_CLEAN.join('\r\n') + '\r\n', 'utf8');
  writeFileSync(fNoHeader, '01.12.2026\t−1 250,00\tПятёрочка №5\n02.12.2026\t−640,50\tКофейня\n', 'utf8');
  writeFileSync(fEmpty, '', 'utf8');
  writeFileSync(fBig, Buffer.alloc(11 * 1024 * 1024, 0x61));
  const cp = spawnSync('iconv', ['-f', 'UTF-8', '-t', 'CP1251'], { input: 'Дата;Сумма;Описание\n05.12.2026;-250,00;Пятёрочка\n' });
  if (cp.status === 0) writeFileSync(fCp1251, cp.stdout); else console.log('iconv unavailable, cp1251 file skipped');
  writeFileSync(fPartial, '\uFEFF' + [STMT_HEADER, '09.12.2026 13:20;−1 200,00;Подарок коллеге;Сувениры;OP-2008;169 819,50', '16.12.2026;−2 100,00;Аптека;Здоровье;OP-3002;'].join('\n') + '\n', 'utf8');
}

// ============================================================ SCREENSHOTS
const shotFiles = [];
async function setViewport(width, height, dsf, mobile) {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: dsf, mobile });
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: !!mobile });
  await sleep(120);
}
async function setScheme(scheme) {
  await cdp.send('Emulation.setEmulatedMedia', { features: scheme ? [{ name: 'prefers-color-scheme', value: scheme }] : [] });
  await sleep(100);
}
function pngSize(buf) { return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) }; }
async function shot(name, opts = {}) {
  if (SKIP_SHOTS) return;
  await ev(`(() => { ${opts.keepScroll ? '' : 'window.scrollTo(0, 0);'} let st = document.getElementById('qa-shot-style'); if (!st) { st = document.createElement('style'); st.id = 'qa-shot-style'; st.textContent = '*,*::before,*::after{transition:none!important;animation:none!important;caret-color:transparent!important} html{scroll-behavior:auto!important}'; document.head.appendChild(st); } return true; })()`);
  await sleep(opts.wait ?? 220);
  const params = { format: 'png' };
  if (opts.full) {
    const m = await cdp.send('Page.getLayoutMetrics');
    const cs = m.cssContentSize;
    params.captureBeyondViewport = true;
    params.clip = { x: 0, y: 0, width: Math.ceil(cs.width), height: Math.ceil(cs.height), scale: 1 };
  }
  const s = await cdp.send('Page.captureScreenshot', params);
  const buf = Buffer.from(s.data, 'base64');
  const file = path.join(SHOTS, name + '.png');
  writeFileSync(file, buf);
  const { w, h } = pngSize(buf);
  shotFiles.push({ name: name + '.png', bytes: buf.length, w, h });
  console.log(`  shot ${name}.png ${w}x${h} ${(buf.length / 1024).toFixed(0)}KB`);
  await ev(`document.getElementById('qa-shot-style')?.remove()`);
}

// ============================================================ MAIN
let chrome;
const runStart = Date.now();
try {
  writeTestFiles();
  chrome = await launch();

  // ---------------------------------------------------------- 0. AUTH SCREEN
  await step('0. Auth screen renders (clean load)', async () => {
    await setViewport(390, 844, 2, true);
    await setScheme('light');
    await cdp.send('Page.navigate', { url: ORIGIN + '/' });
    await waitAuth();
    eq('title', await ev('document.title'), 'Семейный бюджет');
    eq('auth h1', (await page.texts('.auth-title'))[0], 'Семейный бюджет');
    eq('tabs', await page.texts('.auth-card .segmented__btn'), ['Вход', 'Регистрация']);
    eq('submit label', await ev(`__qa.norm(document.querySelector('.auth-card button[type=submit]').textContent)`), 'Войти');
    check('login tab active', await ev(`document.querySelectorAll('.auth-card .segmented__btn')[0].classList.contains('is-active')`));
    eq('errors so far', errors.length, 0);
  });

  // ---------------------------------------------------------- 1. AUTH
  await step('1. Auth validation, signup notice, errors, sign-in, persistence', async () => {
    await page.click('.auth-card button[type="submit"]');
    await page.waitText('Введите email');
    await page.setVal('#auth-email', 'not-an-email'); await page.setVal('#auth-password', 'x');
    await page.click('.auth-card button[type="submit"]');
    await page.waitText('Введите корректный email, например name@example.com');
    await page.setVal('#auth-email', 'anna@example.com'); await page.setVal('#auth-password', '');
    await page.click('.auth-card button[type="submit"]');
    await page.waitText('Введите пароль');
    await page.click('.auth-card .segmented__btn', { text: 'Регистрация' });
    eq('signup submit label', await ev(`__qa.norm(document.querySelector('.auth-card button[type=submit]').textContent)`), 'Зарегистрироваться');
    await page.setVal('#auth-email', 'new@example.com'); await page.setVal('#auth-password', '123');
    await page.click('.auth-card button[type="submit"]');
    await page.waitText('Пароль должен быть не короче 6 символов');
    // signup requiring email confirmation
    await page.setVal('#auth-email', 'confirm@example.com'); await page.setVal('#auth-password', 'secret123');
    await page.click('.auth-card button[type="submit"]');
    await page.waitText('Проверьте почту и подтвердите регистрацию');
    includes('signup notice mentions email', await page.body(), 'confirm@example.com');
    eq('mode switched to login', await ev(`__qa.norm(document.querySelector('.auth-card button[type=submit]').textContent)`), 'Войти');
    eq('password cleared after signup notice', await page.value('#auth-password'), '');
    // already registered
    await page.click('.auth-card .segmented__btn', { text: 'Регистрация' });
    await page.setVal('#auth-email', 'anna@example.com'); await page.setVal('#auth-password', 'secret123');
    await page.click('.auth-card button[type="submit"]');
    await page.waitText('Пользователь с таким email уже зарегистрирован. Войдите.');
    // wrong password
    await page.click('.auth-card .segmented__btn', { text: 'Вход' });
    await page.setVal('#auth-email', 'anna@example.com'); await page.setVal('#auth-password', 'wrongpass');
    await page.click('.auth-card button[type="submit"]');
    await page.waitText('Неверный email или пароль');
    // network failure on sign-in (intentional console errors)
    const before = errors.length;
    mock.fail.authNetwork = true;
    await page.setVal('#auth-password', 'secret123');
    await page.click('.auth-card button[type="submit"]');
    await page.waitText('Нет связи с сервером. Проверьте подключение к интернету и повторите.');
    mock.fail.authNetwork = false;
    await sleep(200); moveExpectedErrors(before, 'auth network failure');
    // successful sign-in
    await page.click('.auth-card button[type="submit"]');
    await waitDashboard();
    eq('dashboard title after login', (await page.texts('.page__title'))[0], 'Обзор');
    includes('family name in topbar', (await page.texts('.topbar__family'))[0] || '', 'Семья Ивановых');
    // reload keeps session
    await reload();
    await waitDashboard();
    check('session persists after reload (no auth screen)', await ev(`!document.querySelector('#auth-email')`));
    eq('errors in auth phase', errors.length, 0);
  });

  // ---------------------------------------------------------- 2. DASHBOARD
  await step('2. Dashboard: totals, top categories, recent, month switching', async () => {
    const s = summary('2026-12');
    eq('stat labels', await page.texts('.stat__label'), ['Расходы', 'Доходы', 'Баланс']);
    eq('stat values Dec', await page.texts('.stat__value'), [fmt(s.expenses), fmt(s.income), fmt(s.balance)]);
    const top = await ev(`(() => { const m = new Map(); for (const t of ${JSON.stringify(s.txs)}) { if (t.type !== 'expense') continue; const c = ${JSON.stringify(SEED_CATS)}.find((x) => x[0] === t.category_id); const name = c ? c[1] : 'Без категории'; m.set(name, (m.get(name) || 0) + t.amount_minor); } return [...m.entries()].sort((a, b) => b[1] - a[1]); })()`);
    const top5 = top.slice(0, 5); const otherSum = top.slice(5).reduce((a, r) => a + r[1], 0);
    const expectedBars = top5.map((r) => ({ name: r[0], amount: fmt(r[1]), share: pct(r[1], s.expenses) }));
    if (otherSum > 0) expectedBars.push({ name: 'Прочее', amount: fmt(otherSum), share: pct(otherSum, s.expenses) });
    const bars = await ev(`[...document.querySelectorAll('.bars .bars__item')].map((li) => ({ name: __qa.norm(li.querySelector('.bars__name').textContent), value: __qa.norm(li.querySelector('.bars__value').textContent) }))`);
    eq('top category names', bars.map((b) => b.name), expectedBars.map((b) => b.name));
    check('top category amounts & shares', bars.every((b, i) => b.value === `${expectedBars[i].amount} · ${String(expectedBars[i].share).replace('.', ',')}%`), JSON.stringify(bars));
    const shareSum = expectedBars.reduce((a, b) => a + b.share, 0);
    check('shares sum to ~100%', Math.abs(shareSum - 100) < 0.25, 'sum=' + shareSum);
    const recent = s.txs.slice(0, 5);
    eq('recent titles', await page.texts('.tx-mini__title'), recent.map((t) => { const c = SEED_CATS.find((x) => x[0] === t.category_id); return c ? c[1] : 'Без категории'; }));
    eq('recent amounts', await page.texts('.tx-mini__amount'), recent.map(signed));
    includes('recent meta has description/account/member/date', (await page.texts('.tx-mini__meta'))[0], 'Кофейня · Карта · Иван · 31.12.2026');
    check('recent meta for no-category tx', (await page.texts('.tx-mini__meta'))[1].includes('Аптека 36,6 · Карта · 31.12.2026'), (await page.texts('.tx-mini__meta'))[1]);
    includes('action button add', (await page.texts('.actions-row .btn')).join('|'), 'Добавить трату');
    includes('action button import', (await page.texts('.actions-row .btn')).join('|'), 'Импорт выписки');
    // month switching
    await page.click('button[aria-label="Предыдущий месяц"]');
    await page.waitText('Ноябрь 2026');
    const n = summary('2026-11');
    eq('Nov stat values', await page.texts('.stat__value'), [fmt(n.expenses), fmt(n.income), fmt(n.balance)]);
    eq('Nov top bars', await page.texts('.bars__name'), ['Жильё', 'Продукты']);
    eq('Nov recent count', (await page.texts('.tx-mini')).length, 3);
    await page.click('button[aria-label="Предыдущий месяц"]');
    await page.waitText('Октябрь 2026');
    eq('Oct stat values', await page.texts('.stat__value'), ['0,00 ₽', '0,00 ₽', '0,00 ₽']);
    includes('Oct empty top categories', await page.body(), 'В этом месяце расходов пока нет.');
    includes('Oct empty recent', await page.body(), 'В этом месяце операций нет');
    await page.click('button[aria-label="Следующий месяц"]');
    await page.click('button[aria-label="Следующий месяц"]');
    await page.waitText('Декабрь 2026');
    eq('Dec restored', (await page.texts('.stat__value'))[0], fmt(s.expenses));
    await page.click('.link-btn', { text: 'Все операции' });
    await page.waitText('Найдено: 35 операций');
    eq('link "Все операции" opens transactions tab', (await page.texts('.page__title'))[0], 'Операции');
    await nav('Обзор');
    await waitDashboard();
  });

  // ---------------------------------------------------------- 3. TRANSACTIONS: FILTERS / SEARCH
  await step('3. Transactions: grouping, filters, search, period', async () => {
    await nav('Операции');
    await page.waitText(found(35));
    eq('first group title', (await page.texts('.tx-group__title'))[0].replace(/\s*\d+$/, '').trim(), '31 декабря 2026, четверг');
    eq('31 Dec group has 2 rows', await ev(`__qa.find('.tx-group')[0].querySelectorAll('.tx-row').length`), 2);
    const firstRow = await ev(`(() => { const r = document.querySelector('.tx-row'); return { title: __qa.norm(r.querySelector('.tx-row__title').textContent), desc: __qa.norm(r.querySelector('.tx-row__desc').textContent), meta: __qa.norm(r.querySelector('.tx-row__meta').textContent), amount: __qa.norm(r.querySelector('.tx-row__amount').textContent) }; })()`);
    eq('newest row content', firstRow, { title: 'Кафе и рестораны', desc: 'Кофейня', meta: 'Карта · Иван', amount: '−1 450,00 ₽' });
    const importedRow = await ev(`(() => { const rows = [...document.querySelectorAll('.tx-row')]; const r = rows.find((x) => __qa.norm(x.querySelector('.tx-row__desc')?.textContent) === 'Аптека 36,6'); return r ? { title: __qa.norm(r.querySelector('.tx-row__title').textContent), badges: [...r.querySelectorAll('.badge')].map((b) => __qa.norm(b.textContent)), meta: __qa.norm(r.querySelector('.tx-row__meta')?.textContent || '') } : null; })()`);
    eq('imported review row badges', importedRow, { title: 'Без категорииИмпортПроверить', badges: ['Импорт', 'Проверить'], meta: 'Карта' });
    includes('delete button aria-label', await ev(`document.querySelector('.tx-row__delete').getAttribute('aria-label')`), 'Удалить операцию');
    // type filter -> category options
    await page.selectByText('#flt-type', 'Расходы');
    const decExp = summary('2026-12'); const expCount = decExp.txs.filter((t) => t.type === 'expense').length;
    await page.waitText(found(expCount));
    const expCats = ['Все категории', 'Без категории', ...SEED_CATS.filter((c) => c[2] === 'expense').map((c) => c[1])];
    eq('category options for expense filter', await page.options('#flt-category'), expCats);
    await page.selectByText('#flt-category', 'Продукты');
    const foodCount = decExp.txs.filter((t) => t.type === 'expense' && t.category_id === 'c-food').length;
    await page.waitText(found(foodCount));
    await page.selectByText('#flt-type', 'Доходы');
    eq('category filter resets when switching to income', await page.value('#flt-category'), 'all');
    eq('category options for income filter', await page.options('#flt-category'), ['Все категории', 'Без категории', ...SEED_CATS.filter((c) => c[2] === 'income').map((c) => c[1])]);
    const incCount = decExp.txs.filter((t) => t.type === 'income').length;
    await page.waitText(found(incCount));
    await page.click('button', { text: 'Сбросить фильтры' });
    await page.waitText(found(35));
    // category none / member none
    await page.selectByText('#flt-category', 'Без категории');
    await page.waitText(found(1));
    includes('none-category row shown', await page.body(), 'Аптека 36,6');
    await page.click('button', { text: 'Сбросить фильтры' });
    await page.selectByText('#flt-member', 'Не указано');
    await page.waitText(found(1));
    includes('none-member row shown', await page.body(), 'Аптека 36,6');
    await page.selectByText('#flt-member', 'Иван');
    const ivanCount = decExp.txs.filter((t) => t.paid_by === U.ivan).length;
    await page.waitText(found(ivanCount));
    const metas = await page.texts('.tx-row__meta');
    check('all filtered rows belong to Иван', metas.every((m) => m.includes('Иван')), JSON.stringify(metas.slice(0, 5)));
    // combined filter + search
    await page.selectByText('#flt-type', 'Расходы');
    const ivanExp = decExp.txs.filter((t) => t.type === 'expense' && t.paid_by === U.ivan).length;
    await page.waitText(found(ivanExp));
    await page.setVal('#flt-search', 'пятёр');
    const ivanP = decExp.txs.filter((t) => t.type === 'expense' && t.paid_by === U.ivan && t.description.toLowerCase().includes('пятёр'));
    await page.waitText(found(ivanP.length));
    eq('search rows descriptions', await page.texts('.tx-row__desc'), ivanP.map((t) => t.description));
    await page.click('button', { text: 'Сбросить фильтры' });
    await page.setVal('#flt-search', 'ПЯТЁР');
    const pAll = decExp.txs.filter((t) => t.description.toLowerCase().includes('пятёр'));
    await page.waitText(found(pAll.length));
    await page.setVal('#flt-search', 'кофе');
    const kAll = decExp.txs.filter((t) => t.description.toLowerCase().includes('кофе'));
    await page.waitText(found(kAll.length));
    eq('search "кофе" rows', await page.texts('.tx-row__desc'), kAll.map((t) => t.description));
    await page.setVal('#flt-search', 'zzz');
    await page.waitText('Ничего не найдено');
    includes('empty-filter hint', await page.body(), 'Попробуйте изменить фильтры');
    await page.click('button', { text: 'Сбросить фильтры' });
    await page.waitText(found(35));
    // period all + search + month switcher hidden
    await page.setVal('#flt-search', 'аренда');
    await page.waitText(found(1));
    await page.click('.segmented--compact .segmented__btn', { text: 'Все' });
    await page.waitText(found(2));
    check('month switcher hidden in period "all"', await ev(`!document.querySelector('.filters .month-switch')`));
    includes('all-period export hint', await page.body(), 'Экспорт — текущий отфильтрованный список');
    await page.setVal('#flt-search', 'старая');
    await page.waitText(found(1));
    includes('2025 tx found in all period', await page.body(), '31 декабря 2025, среда');
    await page.click('button', { text: 'Сбросить фильтры' });
    await page.setVal('#flt-search', '');
    const allCount = mock.db.transactions.filter((t) => t.family_id === FAM).length;
    await page.waitText(found(allCount));
    await page.click('.segmented--compact .segmented__btn', { text: 'Месяц' });
    await page.waitText(found(35));
    check('month switcher visible again', await ev(`!!document.querySelector('.filters .month-switch')`));
    // empty month -> "Показать все операции" switches to period all
    await page.click('.filters button[aria-label="Предыдущий месяц"]');
    await page.click('.filters button[aria-label="Предыдущий месяц"]');
    await page.waitText('Ничего не найдено');
    includes('empty month hint mentions all period', await page.body(), 'В выбранном месяце нет операций по этим фильтрам.');
    await page.click('.empty .btn', { text: 'Показать все операции' });
    await page.waitText(found(allCount));
    eq('period switched to all', await page.texts('.segmented--compact .segmented__btn.is-active'), ['Все']);
    await page.click('.segmented--compact .segmented__btn', { text: 'Месяц' });
    await page.click('.filters button[aria-label="Следующий месяц"]');
    await page.click('.filters button[aria-label="Следующий месяц"]');
    await page.waitText('Декабрь 2026');
    await page.waitText(found(35));
  });

  // ---------------------------------------------------------- 4. ADD / EDIT / DELETE
  let newTxId = null; let addedExpenseMinor = 123456;
  await step('4a. Add expense: defaults, type/category reset, validation, decimal-comma amount', async () => {
    clearLog();
    await openAdd();
    eq('add modal title', (await page.texts('.modal__title'))[0], 'Новая операция');
    eq('default type active', await page.texts('.modal .segmented__btn.is-active'), ['Расход']);
    eq('default date = today', await page.value('#tx-date'), '2026-12-31');
    eq('default account', await page.selectedText('#tx-account'), 'Карта');
    eq('default paid_by', await page.selectedText('#tx-paid-by'), 'Анна (вы)');
    eq('default category empty', await page.value('#tx-category'), '');
    eq('default amount empty', await page.value('#tx-amount'), '');
    eq('amount inputmode', await ev(`document.querySelector('#tx-amount').getAttribute('inputmode')`), 'decimal');
    eq('category options (expense)', await page.options('#tx-category'), ['Без категории', ...SEED_CATS.filter((c) => c[2] === 'expense').map((c) => c[1])]);
    eq('account options', await page.options('#tx-account'), ['Без счёта', 'Карта', 'Наличные']);
    check('archived account not offered for new tx', !(await page.options('#tx-account')).some((o) => o.includes('Вклад')));
    eq('paid_by options', await page.options('#tx-paid-by'), ['Анна (вы)', 'Иван']);
    // type switch resets category
    await page.selectByText('#tx-category', 'Продукты');
    await page.click('.modal .segmented__btn', { text: 'Доход' });
    eq('category reset after switching to income', await page.value('#tx-category'), '');
    eq('income category options', await page.options('#tx-category'), ['Без категории', ...SEED_CATS.filter((c) => c[2] === 'income').map((c) => c[1])]);
    await page.selectByText('#tx-category', 'Зарплата');
    await page.click('.modal .segmented__btn', { text: 'Расход' });
    eq('category reset after switching back to expense', await page.value('#tx-category'), '');
    eq('expense category options restored', await page.options('#tx-category'), ['Без категории', ...SEED_CATS.filter((c) => c[2] === 'expense').map((c) => c[1])]);
    await page.selectByText('#tx-category', 'Продукты');
    // validation
    const submit = () => page.click('.modal__foot .btn--primary');
    await submit(); await page.waitText('Введите сумму');
    await page.setVal('#tx-amount', 'abc'); await submit(); await page.waitText('Не удалось распознать сумму. Пример: 1234,56');
    await page.setVal('#tx-amount', '0'); await submit(); await page.waitText('Сумма должна быть больше нуля');
    await page.setVal('#tx-amount', '-100'); await submit(); await page.waitText('Сумма должна быть больше нуля');
    await page.setVal('#tx-amount', '100'); await page.setVal('#tx-date', ''); await submit(); await page.waitText('Укажите корректную дату');
    check('no POST attempted while validation fails', !mock.log.some((l) => l.kind === 'post' && l.table === 'transactions'));
    // valid submit
    await page.setVal('#tx-amount', '1 234,56');
    await page.setVal('#tx-date', '2026-12-31');
    await page.selectByText('#tx-account', 'Карта');
    await page.selectByText('#tx-paid-by', 'Иван');
    await page.setVal('#tx-description', 'Тестовая покупка');
    await submit();
    await waitToast('Расход добавлен');
    await page.waitGone('.modal');
    const post = lastLog((l) => l.kind === 'post' && l.table === 'transactions');
    const row = post.rows[0];
    newTxId = mock.db.transactions[mock.db.transactions.length - 1].id;
    eq('POST tx payload', { type: row.type, amount_minor: row.amount_minor, category_id: row.category_id, account_id: row.account_id, paid_by: row.paid_by, occurred_on: row.occurred_on, description: row.description, source: row.source, external_id: row.external_id, needs_review: row.needs_review, currency: row.currency, created_by: row.created_by, family_id: row.family_id }, { type: 'expense', amount_minor: 123456, category_id: 'c-food', account_id: 'acc-card', paid_by: U.ivan, occurred_on: '2026-12-31', description: 'Тестовая покупка', source: 'manual', external_id: null, needs_review: false, currency: 'RUB', created_by: U.anna, family_id: FAM });
    await page.waitText(found(36));
    await page.wait(`(() => { const r = [...document.querySelectorAll('.tx-row')].find((x) => __qa.norm(x.querySelector('.tx-row__desc')?.textContent) === 'Тестовая покупка'); return r && __qa.norm(r.querySelector('.tx-row__title').textContent) === 'Продукты' && __qa.norm(r.querySelector('.tx-row__meta').textContent) === 'Карта · Иван' && __qa.norm(r.querySelector('.tx-row__amount').textContent) === '−1 234,56 ₽'; })()`, 'new tx row');
    check('new tx appears above older 31 Dec rows', await ev(`(() => { const descs = [...document.querySelectorAll('.tx-row__desc')].map((d) => __qa.norm(d.textContent)); return descs.indexOf('Тестовая покупка') < descs.indexOf('Кофейня'); })()`));
  });

  await step('4b. Add second expense: space+dot amount, account last-used default', async () => {
    await page.click('.page__head .btn--primary', { text: 'Добавить' });
    await page.wait(`document.querySelector('.modal__title') && __qa.norm(document.querySelector('.modal__title').textContent) === 'Новая операция'`, 'add modal 2');
    await page.setVal('#tx-amount', '2 000.50');
    await page.selectByText('#tx-category', 'Кафе и рестораны');
    await page.selectByText('#tx-account', 'Наличные');
    await page.setVal('#tx-description', 'Кофейня с друзьями');
    await page.click('.modal__foot .btn--primary');
    await waitToast('Расход добавлен');
    await page.waitGone('.modal');
    await page.waitText(found(37));
    const post = lastLog((l) => l.kind === 'post' && l.table === 'transactions');
    eq('space+dot amount parsed', [post.rows[0].amount_minor, post.rows[0].account_id, post.rows[0].category_id], [200050, 'acc-cash', 'c-cafe']);
    // next add defaults to last-used active account (Наличные)
    await page.click('.page__head .btn--primary', { text: 'Добавить' });
    await page.wait(`document.querySelector('.modal__title') && __qa.norm(document.querySelector('.modal__title').textContent) === 'Новая операция'`, 'add modal 3');
    eq('default account = last used (Наличные)', await page.selectedText('#tx-account'), 'Наличные');
    await page.click('.modal__foot .btn--ghost', { text: 'Отмена' });
    await page.waitGone('.modal');
  });

  await step('4c. Add income with category', async () => {
    await openAdd();
    await page.click('.modal .segmented__btn', { text: 'Доход' });
    await page.setVal('#tx-amount', '75 000');
    await page.selectByText('#tx-category', 'Премия');
    await page.selectByText('#tx-account', 'Карта');
    await page.setVal('#tx-description', 'Годовая премия');
    eq('paid_by default current user', await page.selectedText('#tx-paid-by'), 'Анна (вы)');
    await page.click('.modal__foot .btn--primary');
    await waitToast('Доход добавлен');
    await page.waitGone('.modal');
    await page.waitText(found(38));
    const post = lastLog((l) => l.kind === 'post' && l.table === 'transactions');
    eq('income POST payload', [post.rows[0].type, post.rows[0].amount_minor, post.rows[0].category_id, post.rows[0].account_id, post.rows[0].paid_by, post.rows[0].description], ['income', 7500000, 'c-bonus', 'acc-card', U.anna, 'Годовая премия']);
    await page.waitText('+75 000,00 ₽');
  });

  await step('4d. Edit manual transaction: prefilled, type switch, PATCH payload', async () => {
    await nav('Обзор');
    await waitDashboard();
    const s = summary('2026-12');
    eq('dashboard totals include new ops', await page.texts('.stat__value'), [fmt(s.expenses), fmt(s.income), fmt(s.balance)]);
    await page.click('.tx-mini', { text: 'Годовая премия', exact: false });
    await page.wait(`__qa.norm(document.querySelector('.modal__title')?.textContent) === 'Редактирование операции'`, 'edit modal');
    eq('edit prefilled amount (minorToInput)', await page.value('#tx-amount'), '75000,00');
    eq('edit prefilled type', await page.texts('.modal .segmented__btn.is-active'), ['Доход']);
    eq('edit prefilled category', await page.selectedText('#tx-category'), 'Премия');
    eq('edit prefilled account', await page.selectedText('#tx-account'), 'Карта');
    eq('edit prefilled paid_by', await page.selectedText('#tx-paid-by'), 'Анна (вы)');
    eq('edit prefilled date', await page.value('#tx-date'), '2026-12-31');
    eq('edit prefilled description', await page.value('#tx-description'), 'Годовая премия');
    check('no import hint for manual tx', await ev(`!document.querySelector('.modal .hint-box')`));
    await page.setVal('#tx-amount', '80 000,50');
    await page.click('.modal .segmented__btn', { text: 'Расход' });
    eq('category reset on edit type switch', await page.value('#tx-category'), '');
    await page.selectByText('#tx-category', 'Подарки');
    await page.selectByText('#tx-account', 'Наличные');
    await page.selectByText('#tx-paid-by', 'Иван');
    await page.setVal('#tx-description', 'Подарок на Новый год');
    clearLog();
    await page.click('.modal__foot .btn--primary', { text: 'Сохранить' });
    await waitToast('Изменения сохранены');
    await page.waitGone('.modal');
    const patch = lastLog((l) => l.kind === 'patch' && l.table === 'transactions');
    eq('PATCH payload fields', { type: patch.body.type, amount_minor: patch.body.amount_minor, category_id: patch.body.category_id, account_id: patch.body.account_id, paid_by: patch.body.paid_by, occurred_on: patch.body.occurred_on, description: patch.body.description, needs_review: patch.body.needs_review }, { type: 'expense', amount_minor: 8000050, category_id: 'c-gifts', account_id: 'acc-cash', paid_by: U.ivan, occurred_on: '2026-12-31', description: 'Подарок на Новый год', needs_review: false });
    check('PATCH has updated_at', typeof patch.body.updated_at === 'string' && patch.body.updated_at.length > 10);
    check('PATCH does not send source/external_id/family_id/created_by', !['source', 'external_id', 'family_id', 'created_by'].some((k) => k in patch.body), JSON.stringify(Object.keys(patch.body)));
    await page.wait('document.querySelector(".tx-mini")?.textContent.includes("Подарок на Новый год")', 'dashboard recent updated');
    const s2 = summary('2026-12');
    eq('dashboard totals after edit', await page.texts('.stat__value'), [fmt(s2.expenses), fmt(s2.income), fmt(s2.balance)]);
  });

  await step('4e. Edit imported transaction with needs_review: hint, badges, source/external_id kept', async () => {
    await nav('Операции');
    await page.waitText(found(38));
    await txRow('Аптека 36,6', 'open');
    await page.wait(`__qa.norm(document.querySelector('.modal__title')?.textContent) === 'Редактирование операции'`, 'edit imported modal');
    includes('imported hint box', await ev(`__qa.norm(document.querySelector('.modal .hint-box')?.textContent || '')`), 'Операция импортирована из выписки');
    eq('imported tx category empty', await page.selectedText('#tx-category'), 'Без категории');
    eq('imported tx paid_by not set', await page.selectedText('#tx-paid-by'), 'Не указано');
    await page.selectByText('#tx-category', 'Здоровье');
    clearLog();
    await page.click('.modal__foot .btn--primary', { text: 'Сохранить' });
    await waitToast('Изменения сохранены');
    await page.waitGone('.modal');
    const patch = lastLog((l) => l.kind === 'patch' && l.table === 'transactions');
    eq('PATCH imported tx', { category_id: patch.body.category_id, needs_review: patch.body.needs_review, paid_by: patch.body.paid_by, amount_minor: patch.body.amount_minor }, { category_id: 'c-health', needs_review: false, paid_by: null, amount_minor: 89900 });
    check('PATCH imported keeps source/external_id untouched', !('source' in patch.body) && !('external_id' in patch.body));
    const t35 = mock.db.transactions.find((t) => t.id === 't35');
    eq('DB source/external_id preserved', [t35.source, t35.external_id, t35.needs_review, t35.category_id], ['csv_import', 'bank-2026-1231', false, 'c-health']);
    await page.wait(`(() => { const r = [...document.querySelectorAll('.tx-row')].find((x) => __qa.norm(x.querySelector('.tx-row__desc')?.textContent) === 'Аптека 36,6'); return r && __qa.norm(r.querySelector('.tx-row__title').textContent) === 'ЗдоровьеИмпорт' && ![...r.querySelectorAll('.badge')].some((b) => __qa.norm(b.textContent) === 'Проверить') && __qa.norm(r.querySelector('.tx-row__meta').textContent) === 'Карта'; })()`, 'row updated: review badge gone, import badge kept');
  });

  await step('4f. Edit tx on archived account: archived option shown only for its own tx', async () => {
    clearLog();
    await txRow('Проценты по вкладу', 'open');
    await page.wait(`__qa.norm(document.querySelector('.modal__title')?.textContent) === 'Редактирование операции'`, 'edit modal archived');
    eq('archived account selected', await page.selectedText('#tx-account'), 'Вклад (в архиве)');
    eq('archived tx account options', await page.options('#tx-account'), ['Без счёта', 'Карта', 'Наличные', 'Вклад (в архиве)']);
    eq('archived tx type', await page.texts('.modal .segmented__btn.is-active'), ['Доход']);
    await page.click('.modal__foot .btn--ghost', { text: 'Отмена' });
    await page.waitGone('.modal');
    check('cancel edit made no PATCH', !mock.log.some((l) => l.kind === 'patch'));
  });

  await step('4g. Delete: cancel, confirm, failure keeps dialog, edit failure keeps modal', async () => {
    // cancel
    clearLog();
    await txRow('Подарок на Новый год', 'delete');
    await page.wait(`__qa.norm(document.querySelector('.modal__title')?.textContent) === 'Удалить операцию?'`, 'delete confirm');
    includes('delete dialog text', await ev(`__qa.norm(document.querySelector('.modal .confirm-text').innerText)`), 'Расход на −80 000,50 ₽ от 31 декабря 2026, четверг.');
    await page.click('.modal__foot .btn--ghost', { text: 'Отмена' });
    await page.waitGone('.modal');
    check('cancel delete made no DELETE', !mock.log.some((l) => l.kind === 'delete'));
    await page.waitText(found(38));
    // confirm
    await txRow('Подарок на Новый год', 'delete');
    await page.click('.modal__foot .btn--danger', { text: 'Удалить' });
    await waitToast('Операция удалена');
    await page.waitGone('.modal');
    const del = lastLog((l) => l.kind === 'delete' && l.table === 'transactions');
    check('DELETE called', !!del);
    await page.waitText(found(37));
    check('deleted row gone', !(await page.body()).includes('Подарок на Новый год'));
    // delete failure
    mock.fail.deleteTx = true;
    await txRow('Кофейня с друзьями', 'delete');
    await page.click('.modal__foot .btn--danger', { text: 'Удалить' });
    await waitToast('Не удалось удалить операцию. Попробуйте ещё раз.');
    eq('delete dialog stays open on failure', (await page.texts('.modal__title'))[0], 'Удалить операцию?');
    check('row still present after failed delete', (await page.body()).includes('Кофейня с друзьями'));
    mock.fail.deleteTx = false;
    await page.click('.modal__foot .btn--danger', { text: 'Удалить' });
    await waitToast('Операция удалена');
    await page.waitGone('.modal');
    await page.waitText(found(36));
    await waitToastGone();
    // edit failure then retry
    await txRow('Тестовая покупка', 'open');
    await page.setVal('#tx-description', 'Тестовая покупка 2');
    mock.fail.patchTx = true;
    await page.click('.modal__foot .btn--primary', { text: 'Сохранить' });
    await page.waitText('Не удалось сохранить операцию. Попробуйте ещё раз.');
    check('edit modal stays open on failure', await ev(`!!document.querySelector('.modal')`));
    mock.fail.patchTx = false;
    await page.click('.modal__foot .btn--primary', { text: 'Сохранить' });
    await waitToast('Изменения сохранены');
    await page.waitGone('.modal');
    await page.wait(`[...document.querySelectorAll('.tx-row__desc')].some((d) => __qa.norm(d.textContent) === 'Тестовая покупка 2')`, 'edited desc visible');
    eq('transactions count 36', (await page.body()).includes(found(36)), true);
    await waitToastGone();
    eq('errors after CRUD phase', errors.length, 0);
  });

  // ---------------------------------------------------------- 5. REPORTS
  await step('5. Reports: totals, categories, members, daily chart, empty month', async () => {
    await nav('Отчёты');
    await page.waitText('Декабрь 2026');
    const s = summary('2026-12');
    eq('report stats = dashboard', await page.texts('.stat__value'), [fmt(s.expenses), fmt(s.income), fmt(s.balance)]);
    const catName = (id) => { const c = mock.db.categories.find((x) => x.id === id); return c ? c.name : 'Без категории'; };
    const catTotals = new Map();
    for (const t of s.txs) if (t.type === 'expense') { const n = catName(t.category_id); catTotals.set(n, (catTotals.get(n) || 0) + t.amount_minor); }
    const catRows = [...catTotals.entries()].sort((a, b) => b[1] - a[1]);
    const tableRows = await ev(`[...document.querySelectorAll('#rep-cat-title ~ .table-wrap tbody tr, section[aria-labelledby="rep-cat-title"] tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => __qa.norm(td.innerText)))`);
    eq('category table names', tableRows.map((r) => r[0]), catRows.map((r) => r[0]));
    eq('category table amounts', tableRows.map((r) => r[1]), catRows.map((r) => fmt(r[1])));
    check('category shares match', tableRows.every((r, i) => r[2] === `${String(pct(catRows[i][1], s.expenses)).replace('.', ',')}%`), JSON.stringify(tableRows));
    check('category amounts sum to expenses', catRows.reduce((a, r) => a + r[1], 0) === s.expenses);
    check('shares sum ~100%', Math.abs(catRows.reduce((a, r) => a + pct(r[1], s.expenses), 0) - 100) < 0.5);
    const memberTotals = new Map();
    for (const t of s.txs) if (t.type === 'expense') { const m = mock.db.members.find((x) => x.user_id === t.paid_by); const n = m ? m.display_name : 'Не указано'; memberTotals.set(n, (memberTotals.get(n) || 0) + t.amount_minor); }
    const memberRows = [...memberTotals.entries()].sort((a, b) => b[1] - a[1]);
    const memSection = await ev(`[...document.querySelectorAll('section[aria-labelledby="rep-members-title"] .bars__item')].map((li) => ({ name: __qa.norm(li.querySelector('.bars__name').textContent), value: __qa.norm(li.querySelector('.bars__value').textContent) }))`);
    eq('member names', memSection.map((m) => m.name), memberRows.map((m) => m[0]));
    check('member amounts+shares', memSection.every((m, i) => m.value === `${fmt(memberRows[i][1])} · ${String(pct(memberRows[i][1], s.expenses)).replace('.', ',')}%`), JSON.stringify(memSection));
    check('member totals equal expenses', memberRows.reduce((a, m) => a + m[1], 0) === s.expenses);
    // daily chart
    const days = [...s.byDay.keys()].sort((a, b) => a - b);
    const maxDaily = Math.max(...s.byDay.values());
    const chart = await ev(`(() => { const svg = document.querySelector('svg.chart'); if (!svg) return null; return { rects: svg.querySelectorAll('rect').length, titles: [...svg.querySelectorAll('rect title')].map((t) => __qa.norm(t.textContent)), labels: [...svg.querySelectorAll('text')].map((t) => __qa.norm(t.textContent)), aria: svg.getAttribute('aria-label') }; })()`);
    eq('daily chart bars = distinct expense days', chart.rects, days.length);
    eq('daily chart labels', chart.labels, ['1', '5', '10', '15', '20', '25', '30', '31']);
    includes('daily chart aria-label has max', chart.aria, fmt(maxDaily));
    includes('chart bar title has amount', chart.titles[0], `— ${fmt(s.byDay.get(days[0]))}`);
    check('chart bar tooltip month in nominative ("1 декабрь")', chart.titles[0].startsWith(`${days[0]} декабрь `), chart.titles[0]);
    if (chart.titles[0].startsWith(`${days[0]} декабрь `)) bug('Reports: подсказка графика по дням использует именительный падеж месяца («1 декабрь» вместо «1 декабря»)', 'title="' + chart.titles[0] + '"; Reports.tsx:190 использует monthLabel(month).split(\' \')[0].toLowerCase()');
    // Nov
    await page.click('.page__head button[aria-label="Предыдущий месяц"]');
    await page.waitText('Ноябрь 2026');
    const n = summary('2026-11');
    eq('Nov report stats', await page.texts('.stat__value'), [fmt(n.expenses), fmt(n.income), fmt(n.balance)]);
    eq('Nov category rows', await ev(`[...document.querySelectorAll('section[aria-labelledby="rep-cat-title"] tbody tr')].map((tr) => __qa.norm(tr.querySelector('td').innerText))`), ['Жильё', 'Продукты']);
    eq('Nov members', await ev(`[...document.querySelectorAll('section[aria-labelledby="rep-members-title"] .bars__name')].map((e) => __qa.norm(e.textContent))`), ['Анна']);
    eq('Nov chart bars', await ev(`document.querySelectorAll('svg.chart rect').length`), 2);
    // Oct empty
    await page.click('.page__head button[aria-label="Предыдущий месяц"]');
    await page.waitText('Октябрь 2026');
    eq('Oct report stats zero', await page.texts('.stat__value'), ['0,00 ₽', '0,00 ₽', '0,00 ₽']);
    includes('Oct empty categories', await page.body(), 'Расходов за этот месяц нет');
    includes('Oct empty chart', await page.body(), 'Нет расходов — график появится после первой траты.');
    includes('Oct empty members', await page.body(), 'За этот месяц расходов нет.');
    check('Oct export button disabled', await ev(`document.querySelector('.page__head .btn--ghost').disabled === true`));
    check('Oct chart svg absent', await ev(`!document.querySelector('svg.chart')`));
    await page.click('.page__head button[aria-label="Следующий месяц"]');
    await page.click('.page__head button[aria-label="Следующий месяц"]');
    await page.waitText('Декабрь 2026');
    eq('Dec categories restored', (await ev(`document.querySelectorAll('section[aria-labelledby="rep-cat-title"] tbody tr').length`)), catRows.length);
  });

  // ---------------------------------------------------------- 6. SETTINGS
  await step('6a. Settings (owner): family, invite code copy/regenerate, members', async () => {
    await nav('Настройки');
    await page.waitText('Семья Ивановых');
    eq('settings title', (await page.texts('.page__title'))[0], 'Настройки');
    const kv = await ev(`[...document.querySelectorAll('section[aria-labelledby="set-family-title"] .kv__row')].map((r) => [__qa.norm(r.querySelector('.kv__key').textContent), __qa.norm(r.querySelector('.kv__value').textContent)])`);
    eq('family kv', kv, [['Название', 'Семья Ивановых']]);
    eq('invite code', (await page.texts('.invite-code'))[0], 'A1B2C3D4');
    check('owner sees Обновить код', await ev(`__qa.find('.invite-box .btn', { text: 'Обновить код' }).length === 1`));
    includes('owner hint', await page.body(), 'Передайте код другому участнику');
    const members = await ev(`[...document.querySelectorAll('.member-row')].map((r) => ({ name: __qa.norm(r.querySelector('.member-row__name').textContent), role: __qa.norm(r.querySelector('.badge').textContent) }))`);
    eq('members list', members, [{ name: 'Анна — это вы', role: 'Владелец' }, { name: 'Иван', role: 'Участник' }]);
    // copy invite code
    await page.click('.invite-box .btn', { text: 'Скопировать' });
    await sleep(600);
    const copyToast = await ev(`document.querySelector('.toast') ? __qa.norm(document.querySelector('.toast').textContent) : '<no toast>'`);
    const clip = await ev(`Promise.race([navigator.clipboard.readText().then((t) => t, (e) => 'ERR:' + e.name + ':' + e.message), new Promise((r) => setTimeout(() => r('<timeout>'), 1200))])`);
    console.log('  copy toast:', JSON.stringify(copyToast), 'clipboard:', JSON.stringify(clip));
    includes('copy invite code toast', copyToast, 'Код приглашения скопирован');
    eq('clipboard content', clip, 'A1B2C3D4');
    await waitToastGone();
    // regenerate: cancel first
    clearLog();
    await page.click('.invite-box .btn', { text: 'Обновить код' });
    await page.wait(`__qa.norm(document.querySelector('.modal__title')?.textContent) === 'Обновить код приглашения?'`, 'regen confirm');
    includes('regen dialog warns', await ev(`__qa.norm(document.querySelector('.modal .confirm-text').innerText)`), 'Старый код сразу перестанет работать');
    await page.click('.modal__foot .btn--ghost', { text: 'Отмена' });
    await page.waitGone('.modal');
    check('cancel regen made no RPC', !mock.log.some((l) => l.kind === 'rpc'));
    eq('code unchanged after cancel', (await page.texts('.invite-code'))[0], 'A1B2C3D4');
    // regenerate: confirm
    await page.click('.invite-box .btn', { text: 'Обновить код' });
    await page.click('.modal__foot .btn--primary', { text: 'Обновить код' });
    await sleep(1200);
    await page.wait(`(() => { const t = document.querySelector('.toast'); return t && __qa.norm(t.textContent).includes('Новый код приглашения:'); })()`, 'regen toast');
    const rpc = lastLog((l) => l.kind === 'rpc' && l.name === 'regenerate_invite_code');
    check('regenerate_invite_code RPC called', !!rpc);
    const newCode = mock.db.families[0].invite_code;
    eq('new code shown in UI', (await page.texts('.invite-code'))[0], newCode);
    includes('regen toast contains new code', await ev(`__qa.norm(document.querySelector('.toast').textContent)`), newCode);
    check('new code 8 chars A-Z0-9 and differs', /^[A-Z0-9]{8}$/.test(newCode) && newCode !== 'A1B2C3D4', newCode);
    await page.waitGone('.modal');
    await waitToastGone();
  });

  await step('6b. Settings (owner): accounts add/rename/validate/archive/delete', async () => {
    clearLog();
    // empty add
    await page.click('#set-accounts-title ~ * .add-form .btn--primary, section[aria-labelledby="set-accounts-title"] .add-form .btn--primary');
    await waitToast('Введите название счёта');
    await waitToastGone();
    check('no POST for empty account', !mock.log.some((l) => l.kind === 'post' && l.table === 'accounts'));
    // add
    await page.setVal('#new-account-name', 'Сбер Вклад');
    await page.selectByText('#new-account-kind', 'Банк');
    await page.click('section[aria-labelledby="set-accounts-title"] .add-form .btn--primary');
    await waitToast('Счёт добавлен');
    const post = lastLog((l) => l.kind === 'post' && l.table === 'accounts');
    eq('POST account payload', post.rows[0], { family_id: FAM, name: 'Сбер Вклад', kind: 'bank' });
    await page.wait(`[...document.querySelectorAll('section[aria-labelledby="set-accounts-title"] .manage-row')].some((r) => __qa.norm(r.querySelector('.manage-row__name').textContent) === 'Сбер Вклад')`, 'account row added');
    eq('account name input cleared', await page.value('#new-account-name'), '');
    eq('accounts count', await ev(`document.querySelectorAll('section[aria-labelledby="set-accounts-title"] .manage-row').length`), 4);
    // rename
    await rowBtn('#set-accounts-title', 'Сбер Вклад', 'Переименовать');
    await page.waitVisible('.edit-row input');
    eq('rename input prefilled', await page.value('.edit-row input'), 'Сбер Вклад');
    eq('rename input aria-label', await ev(`document.querySelector('.edit-row input').getAttribute('aria-label')`), 'Новое название счёта');
    await page.setVal('.edit-row input', '   ');
    await page.click('.edit-row .btn--primary');
    await waitToast('Название не может быть пустым');
    await waitToastGone();
    await page.setVal('.edit-row input', 'Сбер Вклад Плюс');
    await page.click('.edit-row .btn--primary');
    await waitToast('Название сохранено');
    const patch = lastLog((l) => l.kind === 'patch' && l.table === 'accounts');
    eq('rename PATCH body', patch.body, { name: 'Сбер Вклад Плюс' });
    await page.wait(`[...document.querySelectorAll('section[aria-labelledby="set-accounts-title"] .manage-row')].some((r) => __qa.norm(r.querySelector('.manage-row__name').textContent) === 'Сбер Вклад Плюс')`, 'renamed row');
    await waitToastGone();
    // archive
    await rowBtn('#set-accounts-title', 'Сбер Вклад Плюс', 'В архив');
    await waitToast('Счёт перенесён в архив');
    await page.wait(`[...document.querySelectorAll('section[aria-labelledby="set-accounts-title"] .manage-row')].some((r) => __qa.norm(r.querySelector('.manage-row__name').textContent) === 'Сбер Вклад ПлюсВ архиве')`, 'archived badge');
    const arch = lastLog((l) => l.kind === 'patch' && l.table === 'accounts');
    eq('archive PATCH', arch.body, { archived: true });
    await waitToastGone();
    // archived account not offered in add modal
    await openAdd();
    check('archived new account excluded from add modal', !(await page.options('#tx-account')).includes('Сбер Вклад Плюс'));
    await closeModalByCancel();
    // unarchive
    await rowBtn('#set-accounts-title', 'Сбер Вклад Плюс', 'Вернуть');
    await waitToast('Счёт возвращён из архива');
    await page.wait(`[...document.querySelectorAll('section[aria-labelledby="set-accounts-title"] .manage-row')].some((r) => __qa.norm(r.querySelector('.manage-row__name').textContent) === 'Сбер Вклад Плюс')`, 'unarchived');
    await waitToastGone();
    // delete cancel + confirm
    await rowBtn('#set-accounts-title', 'Сбер Вклад Плюс', 'Удалить');
    await page.wait(`__qa.norm(document.querySelector('.modal__title')?.textContent) === 'Удалить счёт?'`, 'delete account dialog');
    includes('delete account dialog text', await ev(`__qa.norm(document.querySelector('.modal .confirm-text').innerText)`), 'Операции по этому счёту останутся в истории');
    await page.click('.modal__foot .btn--ghost', { text: 'Отмена' });
    await page.waitGone('.modal');
    check('account still there after cancel', (await page.body()).includes('Сбер Вклад Плюс'));
    await rowBtn('#set-accounts-title', 'Сбер Вклад Плюс', 'Удалить');
    await page.click('.modal__foot .btn--danger', { text: 'Удалить счёт' });
    await waitToast('Счёт удалён');
    await page.waitGone('.modal');
    await page.wait(`![...document.querySelectorAll('section[aria-labelledby="set-accounts-title"] .manage-row')].some((r) => __qa.norm(r.querySelector('.manage-row__name').textContent).includes('Сбер Вклад Плюс'))`, 'account deleted');
    eq('accounts count after delete', await ev(`document.querySelectorAll('section[aria-labelledby="set-accounts-title"] .manage-row').length`), 3);
    await waitToastGone();
  });

  await step('6c. Settings (owner): categories add/duplicate/rename/delete, delete used category', async () => {
    clearLog();
    // add income category with color
    await page.selectByText('#new-category-kind', 'Доход');
    await page.click('.palette .swatch[aria-label="Цвет #14b8a6"]');
    await page.setVal('#new-category-name', 'Алименты');
    await page.click('section[aria-labelledby="set-cats-title"] .add-form .btn--primary');
    await waitToast('Категория добавлена');
    const post = lastLog((l) => l.kind === 'post' && l.table === 'categories');
    eq('POST category payload', { family_id: post.rows[0].family_id, name: post.rows[0].name, kind: post.rows[0].kind, color: post.rows[0].color, sort_order: post.rows[0].sort_order }, { family_id: FAM, name: 'Алименты', kind: 'income', color: '#14b8a6', sort_order: 60 });
    await page.wait(`[...document.querySelectorAll('.cat-group')].some((g) => __qa.norm(g.querySelector('.cat-group__title').textContent) === 'Доходы' && [...g.querySelectorAll('.manage-row__name')].some((n) => __qa.norm(n.textContent) === 'Алименты'))`, 'income category added');
    eq('category name input cleared', await page.value('#new-category-name'), '');
    await waitToastGone();
    // duplicate name -> server 409 -> friendly message
    await page.selectByText('#new-category-kind', 'Расход');
    await page.setVal('#new-category-name', 'Продукты');
    await page.click('section[aria-labelledby="set-cats-title"] .add-form .btn--primary');
    await waitToast('Такая запись уже существует');
    check('duplicate category input kept for correction', (await page.value('#new-category-name')) === 'Продукты');
    eq('categories count unchanged after duplicate', mock.db.categories.length, 17);
    await waitToastGone();
    await page.setVal('#new-category-name', '');
    // new category available in add modal (income)
    await openAdd();
    await page.click('.modal .segmented__btn', { text: 'Доход' });
    eq('new income category in modal', (await page.options('#tx-category')).includes('Алименты'), true);
    await closeModalByCancel();
    await waitToastGone();
    // rename category
    await rowBtn('#set-cats-title', 'Алименты', 'Переименовать');
    await page.waitVisible('.edit-row input');
    eq('category rename aria-label', await ev(`document.querySelector('.edit-row input').getAttribute('aria-label')`), 'Новое название категории');
    await page.setVal('.edit-row input', 'Алименты на детей');
    await page.click('.edit-row .btn--primary');
    await waitToast('Название сохранено');
    const patch = lastLog((l) => l.kind === 'patch' && l.table === 'categories');
    eq('rename category PATCH', patch.body, { name: 'Алименты на детей' });
    await page.wait(`[...document.querySelectorAll('.manage-row__name')].some((n) => __qa.norm(n.textContent) === 'Алименты на детей')`, 'category renamed');
    await waitToastGone();
    // delete category (unused)
    await rowBtn('#set-cats-title', 'Алименты на детей', 'Удалить');
    await page.wait(`__qa.norm(document.querySelector('.modal__title')?.textContent) === 'Удалить категорию?'`, 'delete category dialog');
    includes('delete category dialog text', await ev(`__qa.norm(document.querySelector('.modal .confirm-text').innerText)`), 'Операции останутся в истории, но станут «Без категории»');
    await page.click('.modal__foot .btn--danger', { text: 'Удалить категорию' });
    await waitToast('Категория удалена');
    await page.waitGone('.modal');
    await page.wait(`![...document.querySelectorAll('.manage-row__name')].some((n) => __qa.norm(n.textContent) === 'Алименты на детей')`, 'category deleted');
    await waitToastGone();
    // delete used category 'Прочее' (expense, first match in Расходы group)
    eq('c-other used by tx before delete', mock.db.transactions.filter((t) => t.category_id === 'c-other').length > 0, true);
    await rowBtn('#set-cats-title', 'Прочее', 'Удалить');
    await page.click('.modal__foot .btn--danger', { text: 'Удалить категорию' });
    await waitToast('Категория удалена');
    await page.waitGone('.modal');
    check('delete category clears category_id in DB', mock.db.transactions.filter((t) => t.category_id === 'c-other').length === 0);
    const orphan = mock.db.transactions.find((t) => t.description === 'Хозтовары');
    eq('orphan tx category_id null', orphan.category_id, null);
    await waitToastGone();
    await nav('Операции');
    await page.waitVisible('.tx-row');
    const orphanRow = await ev(`(() => { const r = [...document.querySelectorAll('.tx-row')].find((x) => __qa.norm(x.querySelector('.tx-row__desc')?.textContent) === 'Хозтовары'); return r ? __qa.norm(r.querySelector('.tx-row__title').textContent) : null; })()`);
    eq('tx of deleted category shows Без категории', orphanRow, 'Без категории');
    await nav('Настройки');
    await page.waitVisible('.page__title');
  });

  await step('6d. Settings: export all CSV, logout confirm', async () => {
    clearLog();
    const dl = await downloadAction(() => page.click('button', { text: 'Экспорт всех операций в CSV' }), 'buh-');
    eq('export-all filename', dl.name, 'buh-2026-12-31.csv');
    check('CSV has UTF-8 BOM', dl.buf[0] === 0xef && dl.buf[1] === 0xbb && dl.buf[2] === 0xbf);
    check('CSV uses CRLF', dl.text.includes('\r\n'));
    const parsed = parseCsvText(dl.text);
    eq('CSV header', parsed.rows[0], ['Дата', 'Тип', 'Сумма', 'Валюта', 'Категория', 'Счёт', 'Кто', 'Описание', 'Источник']);
    const allTx = mock.sortTxs(mock.db.transactions.filter((t) => t.family_id === FAM));
    eq('CSV row count = tx count + header', parsed.rows.length, allTx.length + 1);
    check('every CSV row has 9 columns', parsed.rows.every((r) => r.length === 9), JSON.stringify(parsed.rows.find((r) => r.length !== 9)));
    check('CSV contains t34 row', parsed.rows.some((r) => JSON.stringify(r) === JSON.stringify(['2026-12-31', 'Расход', '-1450,00', 'RUB', 'Кафе и рестораны', 'Карта', 'Иван', 'Кофейня', 'manual'])), JSON.stringify(parsed.rows.slice(0, 3)));
    check('CSV first data row = newest tx (desc содержит «Тестовая покупка 2»)', parsed.rows[1][7] === 'Тестовая покупка 2', JSON.stringify(parsed.rows[1]));
    const incRow = parsed.rows.find((r) => r[7] === 'Проценты по вкладу');
    eq('CSV income row', incRow, ['2026-12-28', 'Доход', '1240,50', 'RUB', 'Проценты', 'Вклад', 'Анна', 'Проценты по вкладу', 'manual']);
    const impRow = parsed.rows.find((r) => r[7] === 'Метро');
    eq('CSV imported row source', impRow.slice(0, 3).concat(impRow.slice(8)), ['2026-12-03', 'Расход', '-1200,00', 'csv_import']);
    await waitToast(`Экспортировано: ${allTx.length} ${pluralOps(allTx.length)}`);
    await waitToastGone();
    // logout cancel then confirm
    await page.click('button', { text: 'Выйти из аккаунта' });
    await page.wait(`__qa.norm(document.querySelector('.modal__title')?.textContent) === 'Выйти из аккаунта?'`, 'logout dialog');
    includes('logout dialog text', await ev(`__qa.norm(document.querySelector('.modal .confirm-text').innerText)`), 'Данные семьи останутся в облаке');
    await page.click('.modal__foot .btn--ghost', { text: 'Отмена' });
    await page.waitGone('.modal');
    await page.click('button', { text: 'Выйти из аккаунта' });
    await page.click('.modal__foot .btn--danger', { text: 'Выйти' });
    await waitAuth();
    check('logout endpoint called', mock.log.some((l) => l.kind === 'auth' && l.path.startsWith('/auth/v1/logout')));
    check('session cleared from localStorage', await ev(`!Object.keys(localStorage).some((k) => k.includes('auth-token'))`));
    check('no auth screen error banner', await ev(`!document.querySelector('.auth-card .banner--error')`));
    eq('errors after settings phase', errors.length, 0);
  });

  // ---------------------------------------------------------- 7. CSV IMPORT
  await step('7a. Import wizard: no-header file, manual mapping, same-column conflict', async () => {
    await signIn('anna@example.com');
    await waitDashboard();
    mock.seedDemo(); await reload(); await waitDashboard(); // clean demo state for deterministic import
    await nav('Операции');
    await page.waitText(found(35));
    await page.click('.page__head .btn', { text: 'Импорт CSV' });
    await page.wait(`__qa.norm(document.querySelector('.modal__title')?.textContent) === 'Импорт выписки CSV'`, 'import modal');
    check('preview step absent before file', await ev(`!document.querySelector('#imp-preview-title')`));
    eq('import footer buttons before file', await page.texts('.modal__foot .btn'), ['Закрыть']);
    await uploadFile(fNoHeader);
    await page.waitText('заголовок не распознан');
    includes('no-header hint shown', await page.body(), 'В первой строке не найдено названий колонок');
    includes('file info delimiter tab', await page.body(), 'Разделитель: табуляция');
    eq('mapping selects empty without header', await ev(`['date','amount','description','category','externalId','balance','type'].map((k) => document.querySelector('#imp-map-' + k).value)`), ['', '', '', '', '', '', '']);
    eq('no-header column options', await page.options('#imp-map-date'), ['— выберите колонку —', 'Колонка 1', 'Колонка 2', 'Колонка 3']);
    includes('mapping error asks for date', await page.body(), 'Выберите колонку с датой');
    includes('preview empty placeholder', await page.body(), 'Выберите обязательные колонки');
    check('import button disabled with 0 rows', await ev(`document.querySelector('.modal__foot .btn--primary').disabled === true && __qa.norm(document.querySelector('.modal__foot .btn--primary').textContent) === 'Импортировать 0'`));
    // same column conflict: amount=2 (index 1) clears date if date was 2
    await page.setVal('#imp-map-date', '1');
    eq('date set to col 2', await page.value('#imp-map-date'), '1');
    await page.setVal('#imp-map-amount', '1');
    eq('choosing same column for amount clears date', await page.value('#imp-map-date'), '');
    includes('mapping error after conflict', await page.body(), 'Выберите колонку с датой');
    await page.setVal('#imp-map-date', '0');
    await page.setVal('#imp-map-description', '2');
    await page.waitVisible('#imp-preview-title');
    await page.wait(`!!document.querySelector('.table--preview tbody tr')`, 'preview table');
    eq('preview pills (no default)', await page.texts('.import-summary .pill'), ['К импорту: 2', 'Ошибок: 0', 'Требуют проверки: 2']);
    const prev = await ev(`[...document.querySelectorAll('.table--preview tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => __qa.norm(td.innerText)))`);
    eq('no-header preview rows', prev.map((r) => [r[1], r[2], r[3], r[4], r[5]]), [['01.12.2026', 'Расход', '1 250,00 ₽', 'Пятёрочка №5', 'Без категорииПроверить'], ['02.12.2026', 'Расход', '640,50 ₽', 'Кофейня', 'Без категорииПроверить']]);
    eq('import button count 2', await ev(`__qa.norm(document.querySelector('.modal__foot .btn--primary').textContent)`), 'Импортировать 2');
    await page.click('.modal__foot .btn--ghost', { text: 'Закрыть' });
    await page.waitGone('.modal');
    check('closing wizard without import posts nothing', !mock.log.some((l) => l.kind === 'post' && l.table === 'transactions'));
    await page.waitText(found(35));
  });

  await step('7b. Import wizard: empty file, oversize file, cp1251 decoding', async () => {
    await page.click('.page__head .btn', { text: 'Импорт CSV' });
    await page.wait(`__qa.norm(document.querySelector('.modal__title')?.textContent) === 'Импорт выписки CSV'`, 'import modal 2');
    await uploadFile(fEmpty);
    await page.waitText('Файл пуст или не содержит данных');
    check('no preview on empty file', await ev(`!document.querySelector('#imp-preview-title')`));
    await uploadFile(fBig);
    await page.waitText('Файл слишком большой (больше 10 МБ). Разделите выписку на части.');
    if (existsSync(fCp1251)) {
      await uploadFile(fCp1251);
      await page.waitText('заголовок распознан');
      await page.wait(`!!document.querySelector('.table--preview tbody tr')`, 'cp1251 preview');
      const row = await ev(`[...document.querySelectorAll('.table--preview tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => __qa.norm(td.innerText)))`);
      eq('cp1251 row decoded', row.map((r) => [r[0], r[1], r[2], r[3], r[4], r[5]]), [['2', '05.12.2026', 'Расход', '250,00 ₽', 'Пятёрочка', 'Без категорииПроверить']]);
      eq('cp1251 auto-mapping', await ev(`['date','amount','description','category','externalId','balance','type'].map((k) => document.querySelector('#imp-map-' + k).value)`), ['0', '1', '2', '', '', '', '']);
    }
    await page.click('.modal__foot .btn--ghost', { text: 'Закрыть' });
    await page.waitGone('.modal');
  });

  await step('7c. Import wizard: auto-mapping, preview, errors, default category, type rule toggle', async () => {
    clearLog();
    await page.click('.page__head .btn', { text: 'Импорт CSV' });
    await page.wait(`__qa.norm(document.querySelector('.modal__title')?.textContent) === 'Импорт выписки CSV'`, 'import modal 3');
    await uploadFile(fStatement);
    await page.waitText('заголовок распознан');
    await page.wait(`!!document.querySelector('.table--preview tbody tr')`, 'preview table');
    includes('file info name', await page.body(), 'statement.csv · 18 строк');
    includes('delimiter detected', await page.body(), 'Разделитель: «;»');
    eq('auto mapping values', await ev(`['date','amount','description','category','externalId','balance','type'].map((k) => document.querySelector('#imp-map-' + k).value)`), ['0', '1', '2', '3', '4', '5', '']);
    eq('file column labels', await page.options('#imp-map-date'), ['— выберите колонку —', '1. Дата операции', '2. Сумма', '3. Описание платежа', '4. Категория', '5. ID операции', '6. Баланс']);
    eq('account default = last used active', await page.selectedText('#imp-account'), 'Карта');
    eq('account options exclude archived', await page.options('#imp-account'), ['Без счёта', 'Карта', 'Наличные']);
    eq('pills (no default category)', await page.texts('.import-summary .pill'), ['К импорту: 12', 'Ошибок: 5', 'Пустых строк: 1', 'Требуют проверки: 3']);
    const preview = await ev(`[...document.querySelectorAll('.table--preview tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => __qa.norm(td.innerText)))`);
    eq('preview rows count', preview.length, 12);
    eq('preview row numbers follow file lines', preview.map((r) => r[0]), ['2', '3', '4', '5', '6', '7', '8', '9', '11', '13', '14', '15']);
    eq('preview row OP-2001', preview[0], ['2', '02.12.2026', 'Расход', '2 490,00 ₽', 'Пятёрочка №123', 'Продукты']);
    eq('preview income OP-2004', preview[3], ['5', '05.12.2026', 'Доход', '85 000,00 ₽', 'Зарплата за ноябрь', 'Зарплата']);
    eq('preview unknown category OP-2008', preview[7], ['9', '09.12.2026', 'Расход', '1 200,00 ₽', 'Подарок коллеге', 'Без категорииПроверить']);
    eq('preview no-category income OP-2011', preview[9], ['13', '12.12.2026', 'Доход', '500,00 ₽', 'Возврат за доставку', 'Без категорииПроверить']);
    eq('preview case-insensitive category OP-2006', preview[5][5], 'Продукты');
    const errTexts = await page.texts('.import-errors .error-list li');
    eq('error list', errTexts, ['Строка 10: Сумма равна нулю', 'Строка 16: Не удалось распознать дату: «31.02.2026»', 'Строка 17: Не удалось распознать сумму: «abc»', 'Строка 18: Не указана дата', 'Строка 19: Не указана сумма']);
    eq('import button count 12', await ev(`__qa.norm(document.querySelector('.modal__foot .btn--primary').textContent)`), 'Импортировать 12');
    // default category Прочее (expense)
    await page.selectByText('#imp-default-category', 'Прочее');
    await page.wait(`__qa.norm(document.querySelector('.import-summary')?.innerText).includes('Требуют проверки: 2')`, 'review pill 2');
    const prev2 = await ev(`[...document.querySelectorAll('.table--preview tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => __qa.norm(td.innerText)))`);
    eq('default category applied to unknown-category row (still review)', prev2[7][5], 'ПрочееПроверить');
    eq('default category applied to empty-category expense (no review)', prev2[10][5], 'Прочее');
    eq('default category not applied to income (kind mismatch)', prev2[9][5], 'Без категорииПроверить');
    // type rule: all expenses
    await page.click('.radio', { text: 'Все суммы — расходы', exact: false });
    await page.wait(`(() => { const tr = [...document.querySelectorAll('.table--preview tbody tr')][3]; return tr && __qa.norm(tr.innerText).includes('Расход') && __qa.norm(tr.innerText).includes('ПрочееПроверить'); })()`, 'all-expenses rule applied to OP-2004');
    eq('all-expenses keeps 12 valid', await page.texts('.import-summary .pill'), ['К импорту: 12', 'Ошибок: 5', 'Пустых строк: 1', 'Требуют проверки: 2']);
    const prev3 = await ev(`[...document.querySelectorAll('.table--preview tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => __qa.norm(td.innerText)))`);
    eq('all-expenses: income row becomes expense with mismatched category', [prev3[3][2], prev3[3][5]], ['Расход', 'ПрочееПроверить']);
    eq('all-expenses: positive no-category row gets default category w/o review', [prev3[9][2], prev3[9][5]], ['Расход', 'Прочее']);
    // back to sign rule
    await page.click('.radio', { text: 'По знаку суммы', exact: false });
    await page.wait(`(() => { const tr = [...document.querySelectorAll('.table--preview tbody tr')][3]; return tr && __qa.norm(tr.innerText).includes('Доход') && __qa.norm(tr.innerText).includes('Зарплата'); })()`, 'sign rule restored');
    eq('sign rule restored pills', await page.texts('.import-summary .pill'), ['К импорту: 12', 'Ошибок: 5', 'Пустых строк: 1', 'Требуют проверки: 2']);
  });

  await step('7d. Import wizard: import result, payload, duplicate re-import, partial duplicate review count', async () => {
    await page.click('.modal__foot .btn--primary');
    await waitToast('Импорт завершён: добавлено 12, пропущено 0');
    await page.wait(`__qa.norm(document.querySelector('.import-result__title')?.textContent) === 'Импорт завершён'`, 'import result');
    eq('result stats', await ev(`[...document.querySelectorAll('.import-result .stat')].map((s) => [__qa.norm(s.querySelector('.stat__label').textContent), __qa.norm(s.querySelector('.stat__value').textContent)])`), [['Добавлено', '12'], ['Пропущено дублей', '0'], ['Ошибок в файле', '5']]);
    includes('result review hint', await ev(`__qa.norm(document.querySelector('.import-result .hint-box')?.textContent || '')`), 'Из добавленных операций 2 требуют проверки');
    includes('result explains dupes', await ev(`__qa.norm(document.querySelector('.import-result').innerText)`), 'Повторный импорт того же файла не создаст дублей');
    const post = lastLog((l) => l.kind === 'post' && l.table === 'transactions');
    const upQ = new URLSearchParams(post.query);
    eq('upsert on_conflict + select', [upQ.get('on_conflict'), upQ.get('select')], ['family_id,source,external_id', 'id']);
    includes('upsert prefer ignore-duplicates', post.prefer, 'ignore-duplicates');
    eq('upsert rows count', post.rows.length, 12);
    const byExt = Object.fromEntries(post.rows.map((r) => [r.external_id, r]));
    eq('upsert row OP-2001 payload', (({ family_id, account_id, category_id, type, amount_minor, currency, occurred_on, description, paid_by, source, needs_review, created_by }) => ({ family_id, account_id, category_id, type, amount_minor, currency, occurred_on, description, paid_by, source, needs_review, created_by }))(byExt['OP-2001']), { family_id: FAM, account_id: 'acc-card', category_id: 'c-food', type: 'expense', amount_minor: 249000, currency: 'RUB', occurred_on: '2026-12-02', description: 'Пятёрочка №123', paid_by: U.anna, source: 'csv_import', needs_review: false, created_by: U.anna });
    eq('OP-2008 needs_review + fallback category', [byExt['OP-2008'].needs_review, byExt['OP-2008'].category_id, byExt['OP-2008'].type], [true, 'c-other', 'expense']);
    eq('OP-2009 (income, empty cat) needs_review + null category', [byExt['OP-2009']?.needs_review, byExt['OP-2009']?.category_id], [undefined, undefined]); // sanity: OP-2009 is error row
    eq('OP-2011 (income, empty cat) needs_review + null category', [byExt['OP-2011'].needs_review, byExt['OP-2011'].category_id, byExt['OP-2011'].type, byExt['OP-2011'].amount_minor, byExt['OP-2011'].occurred_on], [true, null, 'income', 50000, '2026-12-12']);
    eq('OP-2012 (expense, empty cat) default category no review', [byExt['OP-2012'].needs_review, byExt['OP-2012'].category_id], [false, 'c-other']);
    eq('OP-2013 matched Подарки expense', [byExt['OP-2013'].category_id, byExt['OP-2013'].needs_review], ['c-gifts', false]);
    eq('OP-2010 auto date/amount', [byExt['OP-2010'].occurred_on, byExt['OP-2010'].amount_minor, byExt['OP-2010'].category_id], ['2026-12-11', 234000, 'c-cafe']);
    eq('DB tx count after import', mock.db.transactions.filter((t) => t.family_id === FAM).length, 39 + 12);
    await page.click('.modal__foot .btn--primary', { text: 'Готово' });
    await page.waitGone('.modal');
    await page.waitText(found(47));
    const reviewBadges = await ev(`[...document.querySelectorAll('.tx-row')].filter((r) => [...r.querySelectorAll('.badge')].some((b) => __qa.norm(b.textContent) === 'Проверить')).map((r) => __qa.norm(r.querySelector('.tx-row__desc').textContent))`);
    eq('rows marked Проверить after import (2 new + 1 seed)', reviewBadges.sort(), ['Аптека 36,6', 'Возврат за доставку', 'Подарок коллеге'].sort());
    includes('imported row shows Импорт badge', await ev(`(() => { const r = [...document.querySelectorAll('.tx-row')].find((x) => __qa.norm(x.querySelector('.tx-row__desc')?.textContent) === 'Пятёрочка №123'); return r ? __qa.norm(r.querySelector('.tx-row__title').textContent) : ''; })()`), 'Импорт');
    await waitToastGone();
    // ---- re-import same file: all duplicates
    await page.click('.page__head .btn', { text: 'Импорт CSV' });
    await page.wait(`__qa.norm(document.querySelector('.modal__title')?.textContent) === 'Импорт выписки CSV'`, 'import modal 4');
    await uploadFile(fStatement);
    await page.wait(`!!document.querySelector('.table--preview tbody tr')`, 'preview table 4');
    await page.selectByText('#imp-default-category', 'Прочее');
    clearLog();
    await page.click('.modal__foot .btn--primary');
    await waitToast('Импорт завершён: добавлено 0, пропущено 12');
    await page.wait(`__qa.norm(document.querySelector('.import-result__title')?.textContent) === 'Импорт завершён'`, 'import result 2');
    eq('re-import result stats', await ev(`[...document.querySelectorAll('.import-result .stat')].map((s) => [__qa.norm(s.querySelector('.stat__label').textContent), __qa.norm(s.querySelector('.stat__value').textContent)])`), [['Добавлено', '0'], ['Пропущено дублей', '12'], ['Ошибок в файле', '5']]);
    eq('DB tx count unchanged after duplicate import', mock.db.transactions.filter((t) => t.family_id === FAM).length, 51);
    const dupHint = await ev(`__qa.norm(document.querySelector('.import-result .hint-box')?.textContent || '')`);
    includes('duplicate-only result hint mentions review rows that were NOT added (copy issue)', dupHint, 'Они появятся в списке со значком «Проверить»');
    check('duplicate-only import shows generic review hint', dupHint.includes('Они появятся в списке со значком «Проверить»'), dupHint);
    bug('ImportWizard: при повторном импорте только дублей (Добавлено 0) подсказка утверждает «Они появятся в списке со значком „Проверить“», хотя строки уже в базе и пропущены', 'hint="' + dupHint + '"; ImportWizard.tsx:257-263,188 (review считается по всем строкам предпросмотра, а не по вставленным)');
    // "Импортировать другой файл" reset
    await page.click('.modal__foot .btn--ghost', { text: 'Импортировать другой файл' });
    await page.waitVisible('#import-file');
    check('reset returns to file step', await ev(`!document.querySelector('#imp-preview-title') && document.querySelector('#import-file').value === ''`));
    // ---- partial duplicate: duplicate review row + new clean row -> review count wrong
    await uploadFile(fPartial);
    await page.wait(`!!document.querySelector('.table--preview tbody tr')`, 'partial preview');
    eq('partial preview pills', await page.texts('.import-summary .pill'), ['К импорту: 2', 'Ошибок: 0', 'Требуют проверки: 1']);
    clearLog();
    await page.click('.modal__foot .btn--primary');
    await waitToast('Импорт завершён: добавлено 1, пропущено 1');
    await page.wait(`__qa.norm(document.querySelector('.import-result__title')?.textContent) === 'Импорт завершён'`, 'partial result');
    eq('partial result stats', await ev(`[...document.querySelectorAll('.import-result .stat')].map((s) => [__qa.norm(s.querySelector('.stat__label').textContent), __qa.norm(s.querySelector('.stat__value').textContent)])`), [['Добавлено', '1'], ['Пропущено дублей', '1'], ['Ошибок в файле', '0']]);
    const partialHint = await ev(`__qa.norm(document.querySelector('.import-result .hint-box')?.textContent || '')`);
    includes('partial hint claims added ops need review', partialHint, 'Из добавленных операций 1 требует проверки');
    const addedRow = mock.db.transactions.find((t) => t.external_id === 'OP-3002');
    eq('the only added op does NOT need review', [addedRow.needs_review, addedRow.category_id], [false, 'c-health']);
    check('partial-duplicate import hint claims added ops need review', partialHint.includes('Из добавленных операций 1 требует проверки'), partialHint);
    bug('ImportWizard: счётчик «требуют проверки» в результате считается по всем строкам предпросмотра, включая пропущенные дубли: при 1 добавленной строке без review и 1 пропущенном дубле с review UI пишет «Из добавленных операций 1 требует проверки»', 'hint="' + partialHint + '"; ImportWizard.tsx:188 (review = build.rows.filter(needsReview)), 258-262');
    await page.click('.modal__foot .btn--primary', { text: 'Готово' });
    await page.waitGone('.modal');
    await page.waitText(found(48));
    eq('errors after import phase', errors.length, 0);
  });

  // ---------------------------------------------------------- 8. ONBOARDING, JOIN, EXPORT ROUND-TRIP
  await step('8a. Onboarding: create family (validation, RPC, empty states, defaults)', async () => {
    await logout();
    await signIn('petya@example.com');
    await page.waitText('Добро пожаловать!');
    eq('onboarding tabs', await page.texts('.auth-card .segmented__btn'), ['Создать семью', 'Присоединиться']);
    includes('onboarding hint accounts', await page.body(), 'Счета «Карта» и «Наличные» и базовые категории создадутся автоматически.');
    await page.click('.auth-card button[type="submit"]');
    await page.waitText('Укажите, как вас зовут — это имя увидят другие участники семьи');
    await page.setVal('#ob-name', 'Пётр');
    await page.click('.auth-card button[type="submit"]');
    await page.waitText('Введите название семьи');
    await page.click('.auth-card .segmented__btn', { text: 'Присоединиться' });
    check('join field appears', await ev(`!!document.querySelector('#ob-code') && !document.querySelector('#ob-family')`));
    await page.click('.auth-card button[type="submit"]');
    await page.waitText('Введите код приглашения');
    await page.setVal('#ob-code', 'abc');
    await page.click('.auth-card button[type="submit"]');
    await page.waitText('Код приглашения состоит из 8 латинских букв и цифр');
    await page.click('.auth-card .segmented__btn', { text: 'Создать семью' });
    await page.setVal('#ob-family', 'Семья Петровых');
    eq('display name kept when switching tabs', await page.value('#ob-name'), 'Пётр');
    await page.click('.auth-card button[type="submit"]');
    await waitDashboard();
    const rpc = lastLog((l) => l.kind === 'rpc' && l.name === 'create_family');
    eq('create_family RPC args', rpc.body, { p_name: 'Семья Петровых', p_display_name: 'Пётр' });
    includes('new family name in topbar', (await page.texts('.topbar__family'))[0] || '', 'Семья Петровых');
    eq('empty dashboard totals', await page.texts('.stat__value'), ['0,00 ₽', '0,00 ₽', '0,00 ₽']);
    includes('empty top categories', await page.body(), 'В этом месяце расходов пока нет.');
    includes('empty recent', await page.body(), 'В этом месяце операций нет');
    await page.click('.actions-row .btn', { text: 'Импорт выписки' });
    await page.wait(`__qa.norm(document.querySelector('.modal__title')?.textContent) === 'Импорт выписки CSV'`, 'import modal from dashboard');
    await page.click('.modal__foot .btn--ghost', { text: 'Закрыть' });
    await page.waitGone('.modal');
    // defaults from RPC: 2 accounts + seed categories
    await openAdd();
    eq('new family default accounts', await page.options('#tx-account'), ['Без счёта', 'Карта', 'Наличные']);
    eq('new family default expense categories', (await page.options('#tx-category')).length, 12);
    await closeModalByCancel();
    await nav('Операции');
    await page.waitText('Операций пока нет');
    includes('empty transactions hint', await page.body(), 'Добавьте первый расход или доход');
    check('export disabled with no ops', await ev(`__qa.find('.page__head .btn', { text: 'Экспорт CSV' })[0].disabled === true`));
    await nav('Отчёты');
    includes('empty reports categories', await page.body(), 'Расходов за этот месяц нет');
    includes('empty reports chart', await page.body(), 'Нет расходов — график появится после первой траты.');
    includes('empty reports members', await page.body(), 'За этот месяц расходов нет.');
    check('reports export disabled', await ev(`__qa.find('.page__head .btn', { text: 'Экспорт CSV' })[0].disabled === true`));
    await nav('Настройки');
    const members = await ev(`[...document.querySelectorAll('.member-row')].map((r) => ({ name: __qa.norm(r.querySelector('.member-row__name').textContent), role: __qa.norm(r.querySelector('.badge').textContent) }))`);
    eq('new family members', members, [{ name: 'Пётр — это вы', role: 'Владелец' }]);
  });

  await step('8b. Export CSV + re-import of own export into new family (round-trip)', async () => {
    // add 2 manual ops via UI
    await nav('Операции');
    await page.click('.page__head .btn--primary', { text: 'Добавить' });
    await page.wait(`__qa.norm(document.querySelector('.modal__title')?.textContent) === 'Новая операция'`, 'add modal petya');
    await page.setVal('#tx-amount', '1 234,56');
    await page.selectByText('#tx-category', 'Продукты');
    await page.setVal('#tx-description', 'Продукты в магазине');
    await page.click('.modal__foot .btn--primary');
    await waitToast('Расход добавлен');
    await page.waitGone('.modal');
    await openAdd();
    await page.click('.modal .segmented__btn', { text: 'Доход' });
    await page.setVal('#tx-amount', '50 000');
    await page.selectByText('#tx-category', 'Зарплата');
    await page.setVal('#tx-description', 'Зарплата');
    await page.click('.modal__foot .btn--primary');
    await waitToast('Доход добавлен');
    await page.waitGone('.modal');
    await waitToastGone();
    await nav('Обзор');
    await waitDashboard();
    eq('petya dashboard totals', await page.texts('.stat__value'), ['1 234,56 ₽', '50 000,00 ₽', '48 765,44 ₽']);
    // filter export from Transactions: only expenses
    await nav('Операции');
    await page.selectByText('#flt-type', 'Расходы');
    await page.waitText(found(1));
    const filteredDl = await downloadAction(() => page.click('.page__head .btn', { text: 'Экспорт CSV' }), 'operacii-');
    eq('filtered export filename', filteredDl.name, 'operacii-2026-12-2026-12-31.csv');
    const filteredRows = parseCsvText(filteredDl.text).rows;
    eq('filtered export has header + 1 row', filteredRows.length, 2);
    eq('filtered export row', filteredRows[1], ['2026-12-31', 'Расход', '-1234,56', 'RUB', 'Продукты', 'Карта', 'Пётр', 'Продукты в магазине', 'manual']);
    await waitToastGone();
    // reports export
    await nav('Отчёты');
    const repDl = await downloadAction(() => page.click('.page__head .btn', { text: 'Экспорт CSV' }), 'otchet-');
    eq('reports export filename', repDl.name, 'otchet-2026-12-2026-12-31.csv');
    eq('reports export rows', parseCsvText(repDl.text).rows.length, 3);
    await waitToastGone();
    // export all from settings
    await nav('Настройки');
    const allDl = await downloadAction(() => page.click('button', { text: 'Экспорт всех операций в CSV' }), 'buh-');
    eq('settings export filename', allDl.name, 'buh-2026-12-31.csv');
    const allRows = parseCsvText(allDl.text).rows;
    eq('settings export rows', allRows, [['Дата', 'Тип', 'Сумма', 'Валюта', 'Категория', 'Счёт', 'Кто', 'Описание', 'Источник'], ['2026-12-31', 'Доход', '50000,00', 'RUB', 'Зарплата', 'Карта', 'Пётр', 'Зарплата', 'manual'], ['2026-12-31', 'Расход', '-1234,56', 'RUB', 'Продукты', 'Карта', 'Пётр', 'Продукты в магазине', 'manual']]);
    await waitToastGone();
    const exportPath = path.join(DOWNLOADS, allDl.name);
    const saved = path.join(FILES, 'petya-export.csv');
    writeFileSync(saved, allDl.buf);
    // import own export back
    await nav('Операции'); // component remounts -> filters reset to defaults
    await page.waitText(found(2));
    await page.click('.page__head .btn', { text: 'Импорт CSV' });
    await page.wait(`__qa.norm(document.querySelector('.modal__title')?.textContent) === 'Импорт выписки CSV'`, 'import modal petya');
    await uploadFile(saved);
    await page.wait(`!!document.querySelector('.table--preview tbody tr')`, 'roundtrip preview');
    eq('roundtrip auto mapping', await ev(`['date','amount','description','category','externalId','balance','type'].map((k) => document.querySelector('#imp-map-' + k).value)`), ['0', '2', '7', '4', '', '', '1']);
    eq('roundtrip pills', await page.texts('.import-summary .pill'), ['К импорту: 2', 'Ошибок: 0']);
    const rtPrev = await ev(`[...document.querySelectorAll('.table--preview tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => __qa.norm(td.innerText)))`);
    eq('roundtrip preview rows', rtPrev.map((r) => [r[1], r[2], r[3], r[4], r[5]]), [['31.12.2026', 'Доход', '50 000,00 ₽', 'Зарплата', 'Зарплата'], ['31.12.2026', 'Расход', '1 234,56 ₽', 'Продукты в магазине', 'Продукты']]);
    clearLog();
    await page.click('.modal__foot .btn--primary');
    await waitToast('Импорт завершён: добавлено 2, пропущено 0');
    await page.wait(`__qa.norm(document.querySelector('.import-result__title')?.textContent) === 'Импорт завершён'`, 'roundtrip result');
    eq('roundtrip result stats', await ev(`[...document.querySelectorAll('.import-result .stat')].map((s) => [__qa.norm(s.querySelector('.stat__label').textContent), __qa.norm(s.querySelector('.stat__value').textContent)])`), [['Добавлено', '2'], ['Пропущено дублей', '0'], ['Ошибок в файле', '0']]);
    const rtPost = lastLog((l) => l.kind === 'post' && l.table === 'transactions');
    const rtByDesc = Object.fromEntries(rtPost.rows.map((r) => [r.description, r]));
    const petyaFam = mock.db.families.find((f) => f.created_by === U.petya);
    const petyaCat = (name, kind) => mock.db.categories.find((c) => c.family_id === petyaFam.id && c.name === name && c.kind === kind).id;
    eq('roundtrip preserved values', [
      rtByDesc['Зарплата'].type, rtByDesc['Зарплата'].amount_minor, rtByDesc['Зарплата'].category_id === petyaCat('Зарплата', 'income'), rtByDesc['Зарплата'].account_id,
      rtByDesc['Продукты в магазине'].type, rtByDesc['Продукты в магазине'].amount_minor, rtByDesc['Продукты в магазине'].category_id === petyaCat('Продукты', 'expense'), rtByDesc['Продукты в магазине'].account_id,
    ], ['income', 5000000, true, rtPost.rows[0].account_id, 'expense', 123456, true, rtPost.rows[0].account_id]);
    await page.click('.modal__foot .btn--primary', { text: 'Готово' });
    await page.waitGone('.modal');
    await page.waitText(found(4));
    await nav('Обзор');
    await waitDashboard();
    eq('petya dashboard after round-trip import', await page.texts('.stat__value'), ['2 469,12 ₽', '100 000,00 ₽', '97 530,88 ₽']);
    await waitToastGone();
  });

  await step('8c. Onboarding: join by invite code (wrong code, lowercase code, member role, settings as member)', async () => {
    await nav('Настройки');
    await logout();
    await signIn('olga@example.com');
    await page.waitText('Добро пожаловать!');
    await page.click('.auth-card .segmented__btn', { text: 'Присоединиться' });
    await page.setVal('#ob-name', 'Ольга');
    await page.setVal('#ob-code', 'ZZZZ9999');
    await page.click('.auth-card button[type="submit"]');
    await page.waitText('Семья с таким кодом не найдена');
    eq('join RPC upper-cased code', lastLog((l) => l.kind === 'rpc' && l.name === 'join_family').body, { p_code: 'ZZZZ9999', p_display_name: 'Ольга' });
    await page.setVal('#ob-code', 'a1b2c3d4');
    eq('invite code input upper-cases', await page.value('#ob-code'), 'A1B2C3D4');
    await page.click('.auth-card button[type="submit"]');
    await waitDashboard();
    const joinRpc = lastLog((l) => l.kind === 'rpc' && l.name === 'join_family');
    eq('join_family RPC args', joinRpc.body, { p_code: 'A1B2C3D4', p_display_name: 'Ольга' });
    includes('olga sees Ивановы family', (await page.texts('.topbar__family'))[0] || '', 'Семья Ивановых');
    const s = summary('2026-12');
    eq('olga sees family totals', await page.texts('.stat__value'), [fmt(s.expenses), fmt(s.income), fmt(s.balance)]);
    // settings as member
    await nav('Настройки');
    await page.waitText('Семья Ивановых');
    eq('member does not see Обновить код', await ev(`__qa.find('.invite-box .btn', { text: 'Обновить код' }).length`), 0);
    includes('member hint about owner-only regen', await page.body(), 'Обновить код может только владелец семьи.');
    check('member can copy code', await ev(`__qa.find('.invite-box .btn', { text: 'Скопировать' }).length === 1`));
    const members = await ev(`[...document.querySelectorAll('.member-row')].map((r) => ({ name: __qa.norm(r.querySelector('.member-row__name').textContent), role: __qa.norm(r.querySelector('.badge').textContent) }))`);
    eq('members include Olga as member', members, [{ name: 'Анна', role: 'Владелец' }, { name: 'Иван', role: 'Участник' }, { name: 'Ольга — это вы', role: 'Участник' }]);
    includes('owner-only hint for member', await page.body(), 'Обновить код может только владелец семьи.');
    eq('errors after onboarding phase', errors.length, 0);
  });

  // ---------------------------------------------------------- 9. ERROR STATES
  await step('9. Context load error screen, retry, logout from error screen', async () => {
    mock.seedDemo();
    mock.fail.fetchCtx = true;
    const before = errors.length;
    await logout();
    await signIn('anna@example.com');
    await page.waitText('Не удалось загрузить данные');
    includes('error screen fallback message', await page.body(), 'Не удалось загрузить данные семьи. Проверьте подключение к интернету и попробуйте ещё раз.');
    includes('error screen shows user email', await page.body(), 'anna@example.com');
    includes('error screen explains RLS/migrations', await page.body(), 'возможно, не применены миграции базы данных');
    await sleep(200); moveExpectedErrors(before, 'context load 500');
    mock.fail.fetchCtx = false;
    await page.click('button', { text: 'Повторить' });
    await waitDashboard();
    eq('retry recovers dashboard', (await page.texts('.page__title'))[0], 'Обзор');
    // error screen logout
    mock.fail.fetchCtx = true;
    const before2 = errors.length;
    await reload();
    await page.waitText('Не удалось загрузить данные');
    await sleep(150); moveExpectedErrors(before2, 'context load 500 (reload)');
    mock.fail.fetchCtx = false;
    await page.click('button', { text: 'Выйти из аккаунта' });
    await waitAuth();
    check('logout from error screen returns to auth', await ev(`!!document.querySelector('#auth-email')`));
    eq('errors after error-state phase', errors.length, 0);
  });

  // ---------------------------------------------------------- 10. DESKTOP SMOKE + LAYOUT/A11Y CHECKS
  if (!SKIP_DESKTOP) await step('10. Desktop 1280x900 + mobile layout/overflow/tap-target/a11y checks', async () => {
    // mobile layout checks first (still 390x844 from earlier phases? ensure)
    await setViewport(390, 844, 2, true);
    await signIn('anna@example.com');
    await waitDashboard();
    const overflowMobile = async (label) => {
      const r = await ev(`({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, bsw: document.body.scrollWidth })`);
      check(`no horizontal overflow mobile: ${label}`, r.sw <= r.cw + 1 && r.bsw <= r.cw + 1, JSON.stringify(r));
    };
    await overflowMobile('dashboard');
    await nav('Операции'); await overflowMobile('transactions');
    await nav('Отчёты'); await overflowMobile('reports');
    await nav('Настройки'); await overflowMobile('settings');
    // tap targets & font sizes on mobile (transactions + add modal)
    await nav('Операции');
    const small = await ev(`(() => { const out = []; for (const el of document.querySelectorAll('button, input, select, textarea, a')) { const cs = getComputedStyle(el); if (cs.display === 'none' || cs.visibility === 'hidden' || !__qa.isVisible(el)) continue; const r = el.getBoundingClientRect(); if (r.height < 44 - 0.5 && !el.closest('.toast')) out.push({ tag: el.tagName, cls: (el.className || '').toString().slice(0, 40), h: Math.round(r.height * 10) / 10, t: __qa.norm(el.textContent || el.getAttribute('aria-label') || el.id).slice(0, 30) }); } return out; })()`);
    record('all visible interactive controls on mobile are >= 44px tall (transactions)', small.length === 0, JSON.stringify(small.slice(0, 12)));
    const smallFonts = await ev(`(() => { const out = []; for (const el of document.querySelectorAll('input, select, textarea')) { if (!__qa.isVisible(el)) continue; const fs = parseFloat(getComputedStyle(el).fontSize); if (fs < 16) out.push({ id: el.id, cls: el.className, fs }); } return out; })()`);
    record('input/select font-size >= 16px on mobile (no iOS zoom)', smallFonts.length === 0, JSON.stringify(smallFonts.slice(0, 10)));
    await openAdd();
    const modalBox = await ev(`(() => { const m = document.querySelector('.modal'); const r = m.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), vw: innerWidth, vh: innerHeight }; })()`);
    check('mobile add modal fits viewport', modalBox.left >= 0 && modalBox.right <= modalBox.vw && modalBox.top >= 0 && modalBox.bottom <= modalBox.vh, JSON.stringify(modalBox));
    eq('modal receives focus on open', await ev(`document.activeElement === document.querySelector('.modal')`), true);
    await page.waitVisible('#tx-amount');
    const amountBox = await ev(`(() => { const r = document.querySelector('#tx-amount').getBoundingClientRect(); return { top: r.top, bottom: r.bottom, vh: innerHeight }; })()`);
    check('amount field visible without scrolling in add modal (390x844)', amountBox.top >= 0 && amountBox.bottom <= amountBox.vh, JSON.stringify(amountBox));
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await page.waitGone('.modal');
    // labels for form controls
    const unlabeled = await ev(`(() => { const out = []; for (const el of document.querySelectorAll('input:not([type=hidden]), select, textarea')) { if (!__qa.isVisible(el)) continue; const id = el.id; const hasLabel = (id && document.querySelector('label[for="' + id + '"]')) || el.getAttribute('aria-label') || el.closest('label'); if (!hasLabel) out.push(id || el.name || el.className); } return out; })()`);
    record('all visible form controls have labels (transactions)', unlabeled.length === 0, JSON.stringify(unlabeled));
    // dark theme
    await setScheme('dark');
    const darkBg = await ev(`getComputedStyle(document.body).backgroundColor`);
    check('dark scheme changes body background', darkBg === 'rgb(14, 17, 23)', darkBg);
    await nav('Обзор');
    check('dark scheme changes card bg', (await ev(`getComputedStyle(document.querySelector('.card')).backgroundColor`)) === 'rgb(23, 27, 36)', await ev(`getComputedStyle(document.querySelector('.card')).backgroundColor`));
    await setScheme('light');
    check('light scheme restores background', (await ev(`getComputedStyle(document.body).backgroundColor`)) === 'rgb(244, 246, 250)', await ev(`getComputedStyle(document.body).backgroundColor`));
    // desktop
    await setViewport(1280, 900, 1, false);
    await reload();
    await waitDashboard();
    check('desktop nav visible', await ev(`__qa.find('.desktop-nav__btn').length === 4 && __qa.find('.desktop-nav').length === 1`));
    check('bottom nav hidden on desktop', await ev(`getComputedStyle(document.querySelector('.bottom-nav')).display === 'none'`));
    const overflowDesktop = async (label) => {
      const r = await ev(`({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })`);
      check(`no horizontal overflow desktop: ${label}`, r.sw <= r.cw + 1, JSON.stringify(r));
    };
    await overflowDesktop('dashboard');
    await nav('Операции');
    await overflowDesktop('transactions');
    const filterBoxes = await ev(`[...document.querySelectorAll('.filters__grid .field')].map((f) => { const r = f.getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), h: Math.round(r.height) }; })`);
    check('4 desktop filter fields on one row within viewport', filterBoxes.length === 4 && filterBoxes.every((b) => b.l >= 0 && b.r <= 1280) && new Set(filterBoxes.map((b) => b.t)).size === 1, JSON.stringify(filterBoxes));
    await nav('Отчёты'); await overflowDesktop('reports');
    await nav('Настройки'); await overflowDesktop('settings');
    // desktop add modal centered & narrow
    await page.click('.desktop-nav__add');
    await page.wait(`__qa.norm(document.querySelector('.modal__title')?.textContent) === 'Новая операция'`, 'desktop add modal');
    const dBox = await ev(`(() => { const r = document.querySelector('.modal').getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), left: Math.round(r.left), top: Math.round(r.top), vw: innerWidth, vh: innerHeight }; })()`);
    check('desktop add modal centered, width <= 540', dBox.w <= 540 && Math.abs(dBox.left + dBox.w / 2 - dBox.vw / 2) < 3 && dBox.top > 20 && dBox.top + dBox.h < dBox.vh - 20, JSON.stringify(dBox));
    await closeModalByCancel();
    // desktop import modal wide
    await nav('Операции');
    await page.click('.page__head .btn', { text: 'Импорт CSV' });
    await page.wait(`__qa.norm(document.querySelector('.modal__title')?.textContent) === 'Импорт выписки CSV'`, 'desktop import modal');
    const wBox = await ev(`(() => { const r = document.querySelector('.modal').getBoundingClientRect(); return { w: Math.round(r.width), left: Math.round(r.left), vw: innerWidth }; })()`);
    check('desktop import modal wide (<=900) and fits', wBox.w > 600 && wBox.w <= 900 && wBox.left >= 0, JSON.stringify(wBox));
    await page.click('.modal__foot .btn--ghost', { text: 'Закрыть' });
    await page.waitGone('.modal');
    // keyboard: Escape closes confirm dialog; backdrop click closes add modal
    await page.click('.desktop-nav__add');
    await page.waitVisible('.modal');
    await ev(`document.querySelector('.modal-overlay').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))`);
    await page.waitGone('.modal');
    // desktop works: add via desktop button & month switch in reports
    await nav('Отчёты');
    await page.click('.page__head button[aria-label="Предыдущий месяц"]');
    await page.waitText('Ноябрь 2026');
    await page.click('.page__head button[aria-label="Следующий месяц"]');
    await page.waitText('Декабрь 2026');
    eq('errors after desktop/layout phase', errors.length, 0);
    // small phone 360x740 overflow
    await setViewport(360, 740, 2, true);
    for (const [tab, label] of [['Обзор', 'dashboard'], ['Операции', 'transactions'], ['Отчёты', 'reports'], ['Настройки', 'settings']]) {
      await nav(tab);
      await sleep(100);
      const r = await ev(`({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })`);
      check(`no horizontal overflow 360px: ${label}`, r.sw <= r.cw + 1, JSON.stringify(r));
    }
    await setViewport(390, 844, 2, true);
  });

  // ---------------------------------------------------------- 11. SCREENSHOTS (clean demo data)
  if (!SKIP_SHOTS) await step('11. Screenshots on clean demo data', async () => {
    mock.seedDemo();
    await setViewport(390, 844, 2, true);
    await setScheme('light');
    await clearSessionAndReload();
    await signIn('anna@example.com');
    await waitDashboard();
    await sleep(300);
    await shot('mobile-dashboard');

    await nav('Операции');
    await page.waitText(found(35));
    await shot('mobile-transactions');

    // add modal (filled, not saved)
    await nav('Обзор');
    await page.click('.bottom-nav__add');
    await page.wait(`__qa.norm(document.querySelector('.modal__title')?.textContent) === 'Новая операция'`, 'shot add modal');
    await page.setVal('#tx-amount', '1 250,50');
    await page.selectByText('#tx-category', 'Продукты');
    await page.setVal('#tx-description', 'Продукты в Пятёрочке');
    await shot('mobile-add-expense');
    await closeModalByCancel();

    // edit modal (existing tx)
    await page.click('.tx-mini', { text: 'Лента', exact: false });
    await page.wait(`__qa.norm(document.querySelector('.modal__title')?.textContent) === 'Редактирование операции'`, 'shot edit modal');
    await shot('mobile-edit-expense');
    await closeModalByCancel();

    // reports
    await nav('Отчёты');
    await page.waitText('Декабрь 2026');
    await shot('mobile-reports');
    await ev(`(() => { const sec = document.querySelector('section[aria-labelledby="rep-daily-title"]'); window.scrollTo(0, sec.getBoundingClientRect().top + window.scrollY - 64); return true; })()`);
    await shot('mobile-reports-charts', { keepScroll: true });
    await ev(`window.scrollTo(0, 0)`);

    // settings
    await nav('Настройки');
    await page.waitText('Семья Ивановых');
    await shot('mobile-settings');
    await ev(`(() => { const sec = document.querySelector('#set-accounts-title').closest('section'); window.scrollTo(0, sec.getBoundingClientRect().top + window.scrollY - 64); return true; })()`);
    await shot('mobile-settings-accounts', { keepScroll: true });
    await ev(`(() => { const sec = document.querySelector('#set-cats-title').closest('section'); window.scrollTo(0, sec.getBoundingClientRect().top + window.scrollY - 64); return true; })()`);
    await shot('mobile-settings-categories', { keepScroll: true });
    await ev(`window.scrollTo(0, 0)`);

    // CSV import preview & result (clean statement, default category not chosen yet)
    await nav('Операции');
    await page.click('.page__head .btn', { text: 'Импорт CSV' });
    await page.wait(`__qa.norm(document.querySelector('.modal__title')?.textContent) === 'Импорт выписки CSV'`, 'shot import modal');
    await uploadFile(fStatementClean);
    await page.wait(`!!document.querySelector('.table--preview tbody tr')`, 'shot import preview');
    await sleep(200);
    await shot('mobile-import-preview');
    await ev(`(() => { const body = document.querySelector('.modal__body'); const sec = document.querySelector('#imp-preview-title').closest('section'); body.scrollTop = sec.offsetTop - 14; return body.scrollTop; })()`);
    await sleep(150);
    await shot('mobile-import-preview-table', { keepScroll: true });
    await ev(`(() => { const body = document.querySelector('.modal__body'); body.scrollTop = 0; return true; })()`);
    await page.selectByText('#imp-default-category', 'Прочее');
    await page.click('.modal__foot .btn--primary');
    await waitToast('Импорт завершён: добавлено 9, пропущено 0');
    await page.wait(`__qa.norm(document.querySelector('.import-result__title')?.textContent) === 'Импорт завершён'`, 'shot import result');
    await sleep(250);
    await waitToastGone();
    await shot('mobile-import-result');
    await page.click('.modal__foot .btn--primary', { text: 'Готово' });
    await page.waitGone('.modal');
    await waitToastGone();

    // dark theme
    await setScheme('dark');
    mock.seedDemo(); await reload(); await waitDashboard();
    await sleep(250);
    await shot('mobile-dashboard-dark');
    await nav('Отчёты');
    await page.waitText('Декабрь 2026');
    await shot('mobile-reports-dark');
    await setScheme('light');

    // desktop
    await setViewport(1280, 900, 1, false);
    mock.seedDemo(); await reload(); await waitDashboard();
    await sleep(250);
    await shot('desktop-dashboard');
    await nav('Операции');
    await page.waitText(found(35));
    await shot('desktop-transactions');
    await nav('Отчёты');
    await page.waitText('Декабрь 2026');
    await shot('desktop-reports');
    const pageH = await ev(`document.documentElement.scrollHeight`);
    if (pageH > 900 && pageH < 2600) await shot('desktop-reports-full', { full: true });
    await nav('Настройки');
    await page.waitText('Семья Ивановых');
    await shot('desktop-settings');
    // desktop add modal
    await page.click('.desktop-nav__add');
    await page.wait(`__qa.norm(document.querySelector('.modal__title')?.textContent) === 'Новая операция'`, 'shot desktop add');
    await page.setVal('#tx-amount', '1 250,50');
    await page.selectByText('#tx-category', 'Продукты');
    await page.setVal('#tx-description', 'Продукты в Пятёрочке');
    await shot('desktop-add-expense');
    await closeModalByCancel();
    // login screen mobile for reference
    await setViewport(390, 844, 2, true);
    await logout();
    await shot('mobile-login');
  });
} catch (e) {
  console.log('HARNESS ERROR:', e.stack || e.message);
  results.push({ step: 'harness', name: 'harness error', ok: false, details: String(e.stack || e.message) });
} finally {
  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok);
  console.log('\n================ SUMMARY ================');
  console.log(`checks: ${results.length}, passed: ${passed}, failed: ${failed.length}`);
  if (failed.length) { console.log('FAILED CHECKS:'); for (const f of failed) console.log(` - [${f.step}] ${f.name} :: ${f.details}`); }
  console.log(`console/page errors (unexpected): ${errors.length}`);
  for (const e of errors) console.log('   !', e);
  console.log(`console warnings: ${warnings.length}`); for (const w of warnings) console.log('   ~', w);
  console.log(`mock supabase HTTP error logs (browser network log, expected): ${httpErrorLogs.length}`);
  console.log(`product bugs recorded: ${bugs.length}`); for (const b of bugs) console.log(`   BUG [${b.step}] ${b.name}${b.details ? ' :: ' + b.details : ''}`);
  console.log(`expected error logs (failure modes tested): ${expectedErrors.reduce((a, x) => a + x.errors.length, 0)} in ${expectedErrors.length} groups`);
  const allowed = allowedOrigins;
  const external = [...new Set(requests.filter((u) => /^https?:\/\//.test(u) && !allowed.includes(new URL(u).origin) && !u.startsWith('https://demo.supabase.co/') && !u.startsWith('blob:') && !u.startsWith('data:')).map((u) => new URL(u).origin))];
  console.log('external origins requested:', external.length ? JSON.stringify(external) : 'none');
  console.log('local responses >=400:', localBad.length ? JSON.stringify([...new Set(localBad)]) : 'none');
  if (shotFiles.length) { console.log('screenshots:'); for (const s of shotFiles) console.log(`   ${s.name} ${s.w}x${s.h} ${(s.bytes / 1024).toFixed(0)}KB${s.bytes > 300 * 1024 ? '  (>300KB)' : ''}`); }
  const reportPath = path.join(WORK, 'e2e-report.json');
  writeFileSync(reportPath, JSON.stringify({ when: new Date().toISOString(), origin: ORIGIN, checks: results, failed, errors, warnings, expectedErrors, httpErrorLogs, bugs, external, localBad, shotFiles, durationSec: Math.round((Date.now() - runStart) / 1000) }, null, 2));
  console.log('report:', reportPath);
  try { cdp.ws?.close(); } catch {}
  try { chrome?.kill('SIGKILL'); } catch {}
  process.exit(failed.length || errors.length || external.length || localBad.length ? 1 : 0);
}
