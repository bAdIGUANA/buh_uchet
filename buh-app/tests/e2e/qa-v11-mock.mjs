/**
 * Shared QA v1.1 harness helpers:
 *  - stateful mock Supabase (Auth + PostgREST subset + Edge Function `rates`) mirroring
 *    migrations 20261231000000_init.sql + 20261231120000_multicurrency_rates.sql;
 *  - static server emulating GitHub Pages project site under /buh-uchet/;
 *  - minimal CDP client for headless Chrome (no external dependencies).
 *
 * Used by tests/e2e/qa-browser-smoke.mjs and scripts/qa-v11-shots.mjs.
 * NOT a security test: this only reproduces request shapes the real app sends.
 */
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';
import { randomUUID } from 'node:crypto';

export const BASE_PATH = '/buh-uchet/';
export const CHROME_BIN = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const DEFAULT_EXPENSE = ['Жильё', 'Продукты', 'Транспорт', 'Здоровье', 'Дети', 'Развлечения', 'Одежда', 'Связь и интернет', 'Кафе и рестораны', 'Подарки', 'Прочее'];
const DEFAULT_INCOME = ['Зарплата', 'Премия', 'Подарки', 'Проценты', 'Прочее'];
export const DEFAULT_CAT_COLORS = ['#ef4444', '#f97316', '#eab308', '#22c55e', '#06b6d4', '#3b82f6', '#8b5cf6', '#ec4899', '#f43f5e', '#d946ef', '#64748b'];

export const DEFAULT_RATES = {
  USD: { buy: 3.028, sell: 3.039, raw_unit: 1 },
  EUR: { buy: 3.201, sell: 3.212, raw_unit: 1 },
  RUB: { buy: 0.034713, sell: 0.03636, raw_unit: 100 },
};

export function makeRatesState(overrides = {}) {
  return {
    mode: 'ok', // ok | stale | error
    date: '2026-12-31',
    fetchedAt: new Date().toISOString(),
    rates: JSON.parse(JSON.stringify(DEFAULT_RATES)),
    error: 'Не удалось получить курсы myfin.by, сохранённых курсов нет',
    calls: [],
    ...overrides,
  };
}

export class MockSupabase {
  constructor({ seedDemo = false } = {}) {
    this.users = new Map();
    this.usersById = new Map();
    this.tokens = new Map();
    this.families = [];
    this.members = [];
    this.accounts = [];
    this.categories = [];
    this.transactions = [];
    this.apiLog = [];
    this.unexpected = [];
    this.rates = makeRatesState();
    this.seq = 0;
    this.failures = {};
    if (seedDemo) seedDemoDb(this);
  }

  familyMember(fid, uid) { return this.members.some((m) => m.family_id === fid && m.user_id === uid); }
  memberFids(uid) { return this.members.filter((m) => m.user_id === uid).map((m) => m.family_id); }

  addUser(email, password = 'secret123', id = null) {
    const user = { id: id ?? randomUUID(), email: String(email).trim().toLowerCase(), password };
    this.users.set(user.email, user);
    this.usersById.set(user.id, user);
    return user;
  }

  makeToken(user) {
    const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const token = `${enc({ alg: 'HS256', typ: 'JWT' })}.${enc({ sub: user.id, email: user.email, role: 'authenticated', aud: 'authenticated', exp })}.qa`;
    this.tokens.set(token, user.id);
    return token;
  }

  session(user) {
    const now = new Date().toISOString();
    return {
      access_token: this.makeToken(user),
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      refresh_token: `refresh-${user.id}`,
      user: this.publicUser(user, now),
    };
  }

  publicUser(user, now = new Date().toISOString()) {
    return {
      id: user.id, aud: 'authenticated', role: 'authenticated', email: user.email,
      email_confirmed_at: now, confirmed_at: now, last_sign_in_at: now,
      app_metadata: { provider: 'email', providers: ['email'] }, user_metadata: {},
      identities: [], created_at: now, updated_at: now, is_anonymous: false,
    };
  }

  newInviteCode() {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    for (;;) {
      let c = '';
      for (let i = 0; i < 8; i++) c += chars[Math.floor(Math.random() * 36)];
      if (!this.families.some((f) => f.invite_code === c)) return c;
    }
  }

  createFamily(uid, name, display, { inviteCode = null } = {}) {
    const now = new Date().toISOString();
    const family = { id: randomUUID(), name, currency: 'BYN', invite_code: inviteCode ?? this.newInviteCode(), created_by: uid, created_at: now };
    this.families.push(family);
    this.members.push({ family_id: family.id, user_id: uid, display_name: display, role: 'owner', created_at: now });
    const card = { id: randomUUID(), family_id: family.id, name: 'Карта', kind: 'card', archived: false, created_at: now };
    const cash = { id: randomUUID(), family_id: family.id, name: 'Наличные', kind: 'cash', archived: false, created_at: now };
    this.accounts.push(card, cash);
    DEFAULT_EXPENSE.forEach((n, i) => this.categories.push({ id: randomUUID(), family_id: family.id, name: n, kind: 'expense', color: DEFAULT_CAT_COLORS[i % DEFAULT_CAT_COLORS.length], sort_order: (i + 1) * 10 }));
    DEFAULT_INCOME.forEach((n, i) => this.categories.push({ id: randomUUID(), family_id: family.id, name: n, kind: 'income', color: '#16a34a', sort_order: (i + 1) * 10 }));
    return family;
  }

  /** Direct insert helper (for pagination / seeded data) applying the BYN normalization trigger. */
  addTransaction(familyId, row) {
    const now = new Date().toISOString();
    const amount = row.amount_minor;
    const currency = row.currency ?? 'BYN';
    const rec = {
      id: row.id ?? randomUUID(),
      family_id: familyId,
      account_id: row.account_id ?? null,
      category_id: row.category_id ?? null,
      type: row.type,
      amount_minor: amount,
      currency,
      base_currency: 'BYN',
      base_amount_minor: row.base_amount_minor ?? amount,
      exchange_rate: row.exchange_rate ?? 1,
      rate_date: row.rate_date ?? (row.occurred_on ?? now.slice(0, 10)),
      rate_source: row.rate_source ?? (currency === 'BYN' ? 'base' : 'myfin.by'),
      occurred_on: row.occurred_on ?? now.slice(0, 10),
      description: row.description ?? '',
      paid_by: row.paid_by ?? null,
      source: row.source ?? 'manual',
      external_id: row.external_id ?? null,
      raw_text: null,
      needs_review: row.needs_review ?? false,
      created_by: row.created_by ?? null,
      created_at: row.created_at ?? now,
      updated_at: now,
      ...row,
    };
    this.transactions.push(rec);
    return rec;
  }
}

function sendJson(res, status, body) {
  const text = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
  res.end(text);
}
function sendError(res, status, code, message) {
  sendJson(res, status, { code, message, details: null, hint: null });
}

export function startMockSupabase(existingDb = null) {
  const db = existingDb ?? new MockSupabase();
  const server = createServer(async (req, res) => {
    const origin = req.headers.origin || '*';
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS,HEAD');
    res.setHeader('Access-Control-Allow-Headers', req.headers['access-control-request-headers'] || 'authorization,apikey,content-type,prefer,accept,accept-profile,content-profile,x-client-info');
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    let body = null;
    try { body = raw ? JSON.parse(raw) : null; } catch { body = null; }
    const url = new URL(req.url, 'http://127.0.0.1');
    const path = url.pathname;
    const q = url.searchParams;

    const authUser = () => {
      const h = req.headers.authorization || '';
      const token = h.replace(/^Bearer\s+/i, '');
      const uid = db.tokens.get(token);
      return uid ? db.usersById.get(uid) : null;
    };

    // ---------------- Edge Function: rates ----------------
    if (path === '/functions/v1/rates') {
      db.apiLog.push({ method: req.method, path, query: Object.fromEntries(q.entries()), body, headers: { authorization: req.headers.authorization || '', apikey: req.headers.apikey || '' } });
      if (req.method !== 'POST') return sendJson(res, 405, { error: 'Метод не поддерживается' });
      const user = authUser();
      if (!user) return sendJson(res, 401, { error: 'Требуется вход в аккаунт' });
      db.rates.calls.push({ at: Date.now(), token: req.headers.authorization || '' });
      if (db.rates.mode === 'error') {
        return sendJson(res, 502, { error: db.rates.error });
      }
      return sendJson(res, 200, {
        base: 'BYN',
        source: 'myfin.by',
        source_url: 'https://myfin.by/currency/minsk',
        date: db.rates.date,
        fetched_at: db.rates.mode === 'stale' ? new Date(Date.now() - 30 * 60 * 1000).toISOString() : db.rates.fetchedAt,
        stale: db.rates.mode === 'stale',
        rates: db.rates.rates,
      });
    }

    // ---------------- Auth ----------------
    if (path === '/auth/v1/signup' && req.method === 'POST') {
      const email = String(body?.email || '').trim().toLowerCase();
      const password = String(body?.password || '');
      const redirectTo = q.get('redirect_to') || null;
      db.apiLog.push({ method: 'POST', path, query: { redirect_to: redirectTo }, body: { email, password: '***' } });
      if (!email || !password || password.length < 6) return sendError(res, 400, 'weak_password', 'Password should be at least 6 characters.');
      if (db.users.has(email)) return sendError(res, 400, 'user_already_exists', 'User already registered');
      const user = db.addUser(email, password);
      db.apiLog.push({ method: 'SIGNUP_REDIRECT', path, query: {}, body: { redirect_to: redirectTo } });
      if (email.startsWith('confirm')) return sendJson(res, 200, db.publicUser(user));
      return sendJson(res, 200, db.session(user));
    }
    if (path === '/auth/v1/token' && req.method === 'POST') {
      const grant = q.get('grant_type');
      if (grant === 'password') {
        const email = String(body?.email || '').trim().toLowerCase();
        const user = db.users.get(email);
        db.apiLog.push({ method: 'POST', path, query: { grant_type: grant, email }, body: { password: '***' } });
        if (!user || user.password !== body?.password) return sendError(res, 400, 'invalid_credentials', 'Invalid login credentials');
        return sendJson(res, 200, db.session(user));
      }
      if (grant === 'refresh_token') {
        const m = /^refresh-(.+)$/.exec(body?.refresh_token || '');
        const user = (m && db.usersById.get(m[1])) || [...db.users.values()][0];
        if (!user) return sendError(res, 400, 'invalid_grant', 'Invalid Refresh Token');
        return sendJson(res, 200, db.session(user));
      }
      return sendError(res, 400, 'unsupported_grant_type', 'Unsupported grant type');
    }
    if (path === '/auth/v1/logout' && req.method === 'POST') {
      db.apiLog.push({ method: 'POST', path, query: {}, body: null });
      res.writeHead(204, { 'Access-Control-Allow-Origin': origin });
      res.end();
      return;
    }
    if (path === '/auth/v1/user' && req.method === 'GET') {
      db.apiLog.push({ method: 'GET', path, query: {}, body: null });
      const u = authUser();
      if (!u) return sendError(res, 401, 'bad_jwt', 'invalid JWT');
      return sendJson(res, 200, db.publicUser(u));
    }

    // ---------------- REST ----------------
    if (!path.startsWith('/rest/v1/')) { db.unexpected.push(`${req.method} ${req.url}`); return sendError(res, 404, 'PGRST404', 'not found'); }
    const rest = path.slice('/rest/v1/'.length);
    const user = authUser();
    const logEntry = { method: req.method, path: rest, query: Object.fromEntries(q.entries()), body, prefer: req.headers.prefer || '', accept: req.headers.accept || '' };
    db.apiLog.push(logEntry);

    // ---- RPC ----
    if (rest.startsWith('rpc/')) {
      if (!user) return sendError(res, 401, '28000', 'Требуется вход в аккаунт');
      const fn = rest.slice(4);
      const uid = user.id;
      if (fn === 'create_family') {
        const name = String(body?.p_name ?? '').trim();
        const display = String(body?.p_display_name ?? '').trim();
        if (name.length < 1 || name.length > 80) return sendError(res, 400, '22023', 'Укажите название семьи (от 1 до 80 символов)');
        if (display.length < 1 || display.length > 60) return sendError(res, 400, '22023', 'Укажите имя (от 1 до 60 символов)');
        return sendJson(res, 200, db.createFamily(uid, name, display));
      }
      if (fn === 'join_family') {
        const code = String(body?.p_code ?? '').trim().toUpperCase();
        const display = String(body?.p_display_name ?? '').trim();
        if (display.length < 1 || display.length > 60) return sendError(res, 400, '22023', 'Укажите имя (от 1 до 60 символов)');
        if (!code) return sendError(res, 400, '22023', 'Введите код приглашения');
        const fam = db.families.find((f) => f.invite_code === code);
        if (!fam) return sendError(res, 400, 'P0002', 'Семья с таким кодом приглашения не найдена');
        if (!db.familyMember(fam.id, uid)) db.members.push({ family_id: fam.id, user_id: uid, display_name: display, role: 'member', created_at: new Date().toISOString() });
        return sendJson(res, 200, fam);
      }
      if (fn === 'regenerate_invite_code') {
        const own = db.members.filter((m) => m.user_id === uid && m.role === 'owner').sort((a, b) => a.created_at.localeCompare(b.created_at))[0];
        if (!own) return sendError(res, 403, '42501', 'Только владелец семьи может обновить код приглашения');
        const fam = db.families.find((f) => f.id === own.family_id);
        fam.invite_code = db.newInviteCode();
        return sendJson(res, 200, fam.invite_code);
      }
      if (fn === 'update_my_display_name') {
        const name = String(body?.p_name ?? '').trim();
        if (name.length < 1 || name.length > 60) return sendError(res, 400, '22023', 'Укажите имя (от 1 до 60 символов)');
        const rows = db.members.filter((m) => m.user_id === uid);
        if (!rows.length) return sendError(res, 400, 'P0002', 'Вы не состоите ни в одной семье');
        rows.forEach((m) => { m.display_name = name; });
        return sendJson(res, 200, null);
      }
      db.unexpected.push(`RPC ${fn}`);
      return sendError(res, 404, 'PGRST202', `Could not find the function public.${fn}`);
    }

    // ---- Tables ----
    const tables = {
      families: db.families, family_members: db.members, accounts: db.accounts, categories: db.categories, transactions: db.transactions,
    };
    if (!(rest in tables)) { db.unexpected.push(`table ${rest}`); return sendError(res, 404, 'PGRST205', `table ${rest} not found`); }
    if (!user) return sendError(res, 401, '42501', 'permission denied');
    const uid = user.id;
    const table = tables[rest];

    const rlsVisible = (row) => {
      if (rest === 'families') return db.familyMember(row.id, uid);
      return db.familyMember(row.family_id, uid);
    };
    const canWriteFamily = (fid) => db.familyMember(fid, uid);

    const pre = q.getAll('order').flatMap((o) => o.split(',')).filter(Boolean).map((o) => {
      const parts = o.split('.');
      return { col: parts[0], dir: parts[1] || 'asc' };
    });
    const sortRows = (rows) => {
      const out = [...rows];
      for (let i = pre.length - 1; i >= 0; i--) {
        const { col, dir } = pre[i];
        const k = dir === 'desc' ? -1 : 1;
        out.sort((a, b) => (a[col] > b[col] ? k : a[col] < b[col] ? -k : 0));
      }
      return out;
    };
    const filters = [...q.entries()].filter(([k]) => !['select', 'order', 'limit', 'offset', 'on_conflict', 'columns'].includes(k));
    const applyFilters = (rows) => rows.filter((row) => filters.every(([k, expr]) => {
      const m = /^(eq|neq|gt|lt|gte|lte|is)\.(.*)$/.exec(expr);
      if (!m) return true;
      const [, op, val] = m;
      const rv = row[k];
      if (op === 'eq') return val === 'null' ? rv === null : String(rv) === val;
      if (op === 'neq') return String(rv) !== val;
      if (op === 'is') return val === 'null' ? rv === null : true;
      return true;
    }));
    const project = (row) => {
      const sel = q.get('select');
      if (!sel || sel === '*') return { ...row };
      const out = {};
      for (const part of sel.split(',').map((s) => s.trim()).filter(Boolean)) {
        if (part === 'families(*)') {
          const fam = db.families.find((f) => f.id === row.family_id);
          out.families = fam && db.familyMember(fam.id, uid) ? { ...fam } : null;
        } else if (part in row) out[part] = row[part];
      }
      return out;
    };
    const wantsObject = (req.headers.accept || '').includes('vnd.pgrst.object+json');
    const respondRows = (rows, status = 200) => {
      const projected = rows.map(project);
      if (wantsObject) {
        if (projected.length !== 1) return sendError(res, 406, 'PGRST116', `JSON object requested, multiple (or no) rows returned (${projected.length})`);
        return sendJson(res, status, projected[0]);
      }
      return sendJson(res, status, projected);
    };
    const rep = () => (req.headers.prefer || '').includes('return=representation');

    // ---- GET ----
    if (req.method === 'GET') {
      if (rest === 'transactions' && db.failures.fetchCtx) return sendError(res, 500, 'XX000', 'simulated outage');
      let rows = sortRows(applyFilters(table.filter(rlsVisible)));
      const offset = Number(q.get('offset') || 0);
      const limit = q.get('limit');
      if (offset > 0) rows = rows.slice(offset);
      if (limit) rows = rows.slice(0, Number(limit));
      return respondRows(rows);
    }

    // ---- Validation helpers for writes ----
    const validDate = (s) => {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || '');
      if (!m) return false;
      const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
      return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
    };
    const normalizeTx = (row) => {
      // BEFORE INSERT/UPDATE trigger normalize_transaction_base()
      if (row.currency === 'BYN') {
        if (row.base_currency === undefined || row.base_currency === null) row.base_currency = 'BYN';
        if (row.exchange_rate === undefined || row.exchange_rate === null) row.exchange_rate = 1;
        if (row.base_amount_minor === undefined || row.base_amount_minor === null) row.base_amount_minor = row.amount_minor;
        if (row.rate_source === undefined || row.rate_source === null || row.rate_source === 'manual') row.rate_source = 'base';
        if (row.rate_date === undefined || row.rate_date === null) row.rate_date = row.occurred_on || new Date().toISOString().slice(0, 10);
      }
      return row;
    };
    const validateRow = (tbl, row) => {
      if (tbl === 'accounts') {
        if (typeof row.name !== 'string' || row.name.trim().length < 1 || row.name.trim().length > 60) return ['23514', 'new row for relation "accounts" violates check constraint'];
        if (!['cash', 'card', 'bank', 'other'].includes(row.kind)) return ['23514', 'invalid account kind'];
        return null;
      }
      if (tbl === 'categories') {
        if (typeof row.name !== 'string' || row.name.trim().length < 1 || row.name.trim().length > 60) return ['23514', 'new row for relation "categories" violates check constraint'];
        if (!['expense', 'income'].includes(row.kind)) return ['23514', 'invalid category kind'];
        return null;
      }
      if (tbl === 'families') {
        if (row.currency !== undefined && !['BYN', 'USD', 'EUR', 'RUB'].includes(row.currency)) return ['23514', 'violates check constraint "families_currency_check"'];
        if (row.name !== undefined && (typeof row.name !== 'string' || row.name.trim().length < 1 || row.name.trim().length > 80)) return ['23514', 'violates check constraint on families.name'];
        if (row.invite_code !== undefined && !/^[A-Z0-9]{8}$/.test(row.invite_code)) return ['23514', 'violates check constraint on families.invite_code'];
        return null;
      }
      if (tbl === 'transactions') {
        if (!['BYN', 'USD', 'EUR', 'RUB'].includes(row.currency)) return ['23514', 'violates check constraint "transactions_currency_check"'];
        if (row.base_currency !== 'BYN') return ['23514', 'violates check constraint "transactions_base_currency_check"'];
        if (!['expense', 'income'].includes(row.type)) return ['23514', 'violates check constraint "transactions_type_check"'];
        if (!Number.isSafeInteger(row.amount_minor) || row.amount_minor <= 0) return ['23514', 'violates check constraint "transactions_amount_minor_check"'];
        if (!Number.isSafeInteger(row.base_amount_minor) || row.base_amount_minor <= 0) return ['23514', 'violates check constraint "transactions_base_amount_minor_check"'];
        if (!(Number(row.exchange_rate) > 0)) return ['23514', 'violates check constraint "transactions_exchange_rate_check"'];
        if (!['base', 'myfin.by', 'manual'].includes(row.rate_source)) return ['23514', 'violates check constraint "transactions_rate_source_check"'];
        if (row.base_amount_minor !== Math.round(row.amount_minor * Number(row.exchange_rate))) return ['23514', 'violates check constraint "transactions_base_amount_formula_check"'];
        if (row.currency === 'BYN') {
          const ok = Number(row.exchange_rate) === 1 && row.base_amount_minor === row.amount_minor && row.rate_source === 'base';
          if (!ok) return ['23514', 'violates check constraint "transactions_byn_rules_check"'];
        }
        if (typeof row.rate_date !== 'string' || !validDate(row.rate_date)) return ['22008', 'date/time field value out of range'];
        if (!['manual', 'csv_import', 'notification'].includes(row.source)) return ['23514', 'invalid source'];
        if (typeof row.occurred_on !== 'string' || !validDate(row.occurred_on)) return ['22008', 'date/time field value out of range'];
        if (typeof row.description !== 'string') return ['23502', 'null value in column "description"'];
        if (row.account_id !== null && row.account_id !== undefined) {
          const a = db.accounts.find((x) => x.id === row.account_id);
          if (!a || a.family_id !== row.family_id) return ['23503', 'insert or update on table "transactions" violates foreign key constraint "transactions_account_fkey"'];
        }
        if (row.category_id !== null && row.category_id !== undefined) {
          const c = db.categories.find((x) => x.id === row.category_id);
          if (!c || c.family_id !== row.family_id || c.kind !== row.type) return ['23503', 'insert or update on table "transactions" violates foreign key constraint "transactions_category_fkey"'];
        }
        if (row.paid_by !== null && row.paid_by !== undefined) {
          if (!db.familyMember(row.family_id, row.paid_by)) return ['23503', 'violates foreign key constraint "transactions_paid_by_fkey"'];
        }
        return null;
      }
      return null;
    };
    const uniqueCategory = (cand, ignoreId = null) => db.categories.find((c) => c.id !== ignoreId && c.family_id === cand.family_id && c.kind === cand.kind && c.name.toLowerCase() === cand.name.toLowerCase());
    const uniqueTx = (cand, ignoreId = null) => cand.external_id != null && db.transactions.find((t) => t.id !== ignoreId && t.family_id === cand.family_id && t.source === cand.source && t.external_id === cand.external_id);

    // ---- POST (insert / upsert) ----
    if (req.method === 'POST') {
      if (rest === 'transactions' && db.failures.postTx) return sendError(res, 500, 'XX000', 'simulated insert failure');
      const rows = Array.isArray(body) ? body : [body];
      const tbl = rest;
      const onConflict = q.get('on_conflict');
      const ignoreDup = (req.headers.prefer || '').includes('resolution=ignore-duplicates');
      const inserted = [];
      const now = new Date().toISOString();
      for (const input of rows) {
        const row = { ...input };
        if (tbl === 'families' || tbl === 'family_members') return sendError(res, 403, '42501', `permission denied for table ${tbl}`);
        if (!canWriteFamily(row.family_id)) return sendError(res, 403, '42501', `new row violates row-level security policy for table "${tbl}"`);
        if (tbl === 'accounts') { row.id = randomUUID(); row.archived = row.archived ?? false; row.created_at = now; }
        else if (tbl === 'categories') { row.id = randomUUID(); row.color = row.color ?? '#64748b'; row.sort_order = row.sort_order ?? 0; }
        else if (tbl === 'transactions') {
          row.id = row.id ?? randomUUID();
          row.currency = row.currency ?? 'BYN';
          row.base_currency = row.base_currency ?? 'BYN';
          row.source = row.source ?? 'manual';
          row.external_id = row.external_id ?? null; row.raw_text = row.raw_text ?? null; row.needs_review = row.needs_review ?? false;
          row.account_id = row.account_id ?? null; row.category_id = row.category_id ?? null; row.paid_by = row.paid_by ?? null;
          row.description = row.description ?? ''; row.occurred_on = row.occurred_on ?? new Date().toISOString().slice(0, 10);
          row.rate_date = row.rate_date ?? row.occurred_on;
          row.created_by = row.created_by ?? uid; row.created_at = now; row.updated_at = now;
          normalizeTx(row);
        }
        const err = validateRow(tbl, row);
        if (err) {
          if (ignoreDup && onConflict) continue;
          return sendError(res, err[0] === '23503' ? 409 : 400, err[0], err[1]);
        }
        if (tbl === 'categories') {
          const dup = uniqueCategory(row);
          if (dup) { if (ignoreDup) continue; return sendError(res, 409, '23505', 'duplicate key value violates unique constraint "categories_family_kind_lower_name_key"'); }
        }
        if (tbl === 'transactions') {
          const dup = uniqueTx(row);
          if (dup) {
            if (ignoreDup && onConflict) continue;
            return sendError(res, 409, '23505', 'duplicate key value violates unique constraint "transactions_family_source_external_key"');
          }
        }
        table.push(row);
        inserted.push(row);
      }
      if (!rep()) { res.writeHead(201, { 'Access-Control-Allow-Origin': origin }); res.end(); return; }
      return respondRows(inserted, 201);
    }

    // ---- PATCH ----
    if (req.method === 'PATCH') {
      if (rest === 'transactions' && db.failures.patchTx) return sendError(res, 500, 'XX000', 'simulated update failure');
      const patch = { ...body };
      const targets = applyFilters(table.filter(rlsVisible));
      const updated = [];
      const now = new Date().toISOString();
      for (const row of targets) {
        if (rest === 'families' && !db.members.some((m) => m.family_id === row.id && m.user_id === uid && m.role === 'owner')) continue;
        const next = { ...row, ...patch };
        if (rest === 'transactions') {
          next.updated_at = now; // trigger
          normalizeTx(next);
          const err = validateRow('transactions', next);
          if (err) return sendError(res, err[0] === '23503' ? 409 : 400, err[0], err[1]);
        } else {
          const err = validateRow(rest, next);
          if (err) return sendError(res, 400, err[0], err[1]);
          if (rest === 'categories') {
            const dup = uniqueCategory(next, row.id);
            if (dup) return sendError(res, 409, '23505', 'duplicate key value violates unique constraint "categories_family_kind_lower_name_key"');
          }
        }
        Object.assign(row, next);
        updated.push(row);
      }
      return respondRows(updated);
    }

    // ---- DELETE ----
    if (req.method === 'DELETE') {
      if (rest === 'transactions' && db.failures.deleteTx) return sendError(res, 500, 'XX000', 'simulated delete failure');
      const targets = applyFilters(table.filter(rlsVisible));
      for (const row of targets) {
        if (rest === 'families' && !db.members.some((m) => m.family_id === row.id && m.user_id === uid && m.role === 'owner')) continue;
        const i = table.indexOf(row);
        if (i >= 0) table.splice(i, 1);
        if (rest === 'accounts') db.transactions.forEach((t) => { if (t.account_id === row.id) t.account_id = null; });
        if (rest === 'categories') db.transactions.forEach((t) => { if (t.category_id === row.id) t.category_id = null; });
      }
      res.writeHead(204, { 'Access-Control-Allow-Origin': origin });
      res.end();
      return;
    }
    db.unexpected.push(`${req.method} /rest/v1/${rest}`);
    return sendError(res, 405, 'PGRST405', 'method not handled by QA mock');
  });
  return new Promise((resolvePromise) => server.listen(0, '127.0.0.1', () => resolvePromise({ server, db, port: server.address().port })));
}

// ---------------------------------------------------------------------------
// Realistic demo data (BYN) used by screenshots and smoke pagination checks
// ---------------------------------------------------------------------------
export function seedDemoDb(db) {
  db.users.clear(); db.usersById.clear(); db.tokens.clear();
  db.families = []; db.members = []; db.accounts = []; db.categories = []; db.transactions = [];
  db.rates = makeRatesState();

  const anna = db.addUser('anna@example.com', 'secret123', '11111111-1111-4111-8111-111111111111');
  const ivan = db.addUser('ivan@example.com', 'secret123', '22222222-2222-4222-8222-222222222222');
  const famId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const iso = (d, t = '06:00:00') => `${d}T${t}Z`;
  db.families.push({ id: famId, name: 'Семья Ивановых', currency: 'BYN', invite_code: 'A1B2C3D4', created_by: anna.id, created_at: iso('2026-01-01') });
  db.members.push(
    { family_id: famId, user_id: anna.id, display_name: 'Анна', role: 'owner', created_at: iso('2026-01-01') },
    { family_id: famId, user_id: ivan.id, display_name: 'Иван', role: 'member', created_at: iso('2026-01-02') },
  );
  const acc = {
    card: 'acc-card', cash: 'acc-cash', deposit: 'acc-deposit',
  };
  db.accounts.push(
    { id: acc.card, family_id: famId, name: 'Карта', kind: 'card', archived: false, created_at: iso('2026-01-01') },
    { id: acc.cash, family_id: famId, name: 'Наличные', kind: 'cash', archived: false, created_at: iso('2026-01-01') },
    { id: acc.deposit, family_id: famId, name: 'Вклад', kind: 'bank', archived: true, created_at: iso('2026-02-01') },
  );
  const cats = [
    ['housing', 'Жильё', 'expense', '#ef4444'], ['food', 'Продукты', 'expense', '#f97316'],
    ['transport', 'Транспорт', 'expense', '#eab308'], ['health', 'Здоровье', 'expense', '#22c55e'],
    ['kids', 'Дети', 'expense', '#06b6d4'], ['fun', 'Развлечения', 'expense', '#3b82f6'],
    ['clothes', 'Одежда', 'expense', '#8b5cf6'], ['comm', 'Связь и интернет', 'expense', '#ec4899'],
    ['cafe', 'Кафе и рестораны', 'expense', '#f43f5e'], ['gifts', 'Подарки', 'expense', '#d946ef'],
    ['other', 'Прочее', 'expense', '#64748b'], ['salary', 'Зарплата', 'income', '#16a34a'],
    ['bonus', 'Премия', 'income', '#22c55e'], ['gift-in', 'Подарки', 'income', '#10b981'],
    ['interest', 'Проценты', 'income', '#14b8a6'], ['other-in', 'Прочее', 'income', '#64748b'],
  ];
  const catId = {};
  cats.forEach(([key, name, kind, color], i) => {
    const id = `cat-${key}`;
    catId[key] = id;
    db.categories.push({ id, family_id: famId, name, kind, color, sort_order: (i % 11 + 1) * 10 });
  });
  const T = (id, occurred_on, type, amount, catKey, accountKey, paidBy, description, extra = {}) => db.addTransaction(famId, {
    id, type, amount_minor: amount, category_id: catKey ? catId[catKey] : null, account_id: acc[accountKey],
    paid_by: paidBy, description, occurred_on, created_at: iso(occurred_on, '06:00:00'), created_by: paidBy ?? anna.id, ...extra,
  });

  // December 2026: month totals have sense; current week is 28 Dec 2026 – 3 Jan 2027 (Mon–Sun).
  T('t01', '2026-12-01', 'expense', 78000, 'housing', 'card', anna.id, 'Аренда квартиры');
  T('t02', '2026-12-01', 'expense', 5430, 'food', 'card', anna.id, 'Пятёрочка');
  T('t03', '2026-12-02', 'expense', 1250, 'transport', 'cash', ivan.id, 'Метро', { source: 'csv_import', external_id: 'csv:acc-cash:id:BANK-1202' });
  T('t04', '2026-12-03', 'expense', 8640, 'food', 'card', ivan.id, 'Евроопт');
  T('t05', '2026-12-03', 'income', 125000, 'salary', 'card', anna.id, 'Зарплата за ноябрь');
  T('t06', '2026-12-04', 'expense', 1890, 'cafe', 'cash', anna.id, 'Кофейня');
  T('t07', '2026-12-05', 'expense', 4200, 'health', 'card', anna.id, 'Аптека', { source: 'csv_import', external_id: 'csv:acc-card:id:BANK-1205' });
  T('t08', '2026-12-06', 'expense', 6500, 'kids', 'card', ivan.id, 'Секция плавания');
  T('t09', '2026-12-07', 'expense', 2350, 'comm', 'card', anna.id, 'Мобильная связь');
  T('t10', '2026-12-08', 'expense', 3600, 'fun', 'cash', ivan.id, 'Кино');
  T('t11', '2026-12-09', 'income', 118000, 'salary', 'card', ivan.id, 'Зарплата за ноябрь');
  T('t12', '2026-12-09', 'expense', 14500, 'clothes', 'card', anna.id, 'Зимняя куртка');
  T('t13', '2026-12-10', 'expense', 11260, 'food', 'card', anna.id, 'Ашан', { source: 'csv_import', external_id: 'csv:acc-card:id:BANK-1210' });
  T('t14', '2026-12-11', 'expense', 3850, 'cafe', 'cash', ivan.id, 'Бургерная');
  T('t15', '2026-12-12', 'expense', 5500, 'gifts', 'card', anna.id, 'Подарок Маше');
  T('t16', '2026-12-13', 'expense', 7200, 'transport', 'card', ivan.id, 'Бензин');
  T('t17', '2026-12-14', 'expense', 9500, 'health', 'card', anna.id, 'Стоматология');
  T('t18', '2026-12-15', 'expense', 6000, 'kids', 'card', ivan.id, 'Детский сад');
  T('t19', '2026-12-16', 'expense', 2840, 'other', 'cash', anna.id, 'Хозтовары');
  T('t20', '2026-12-17', 'expense', 4980, 'food', 'card', ivan.id, 'Green');
  T('t21', '2026-12-18', 'expense', 6400, 'fun', 'card', anna.id, 'Концерт');
  T('t22', '2026-12-19', 'expense', 5320, 'cafe', 'card', anna.id, 'Ресторан', { source: 'csv_import', external_id: 'csv:acc-card:id:BANK-1219' });
  T('t23', '2026-12-20', 'expense', 1500, 'transport', 'cash', anna.id, 'Такси');
  T('t24', '2026-12-21', 'expense', 9800, 'clothes', 'card', ivan.id, 'Обувь');
  T('t25', '2026-12-22', 'expense', 5730, 'food', 'card', anna.id, 'Пятёрочка');
  T('t26', '2026-12-23', 'income', 50000, 'bonus', 'card', anna.id, 'Новогодняя премия');
  T('t27', '2026-12-23', 'expense', 4000, 'gifts', 'cash', ivan.id, 'Новогодние подарки');
  T('t28', '2026-12-24', 'expense', 6200, 'health', 'card', ivan.id, 'Анализы');
  T('t29', '2026-12-25', 'expense', 7850, 'cafe', 'card', anna.id, 'Семейный ужин');
  T('t30', '2026-12-26', 'income', 3420, 'interest', 'deposit', anna.id, 'Проценты по вкладу');
  T('t31', '2026-12-26', 'expense', 3100, 'kids', 'card', anna.id, 'Канцтовары');
  T('t32', '2026-12-27', 'expense', 16005, 'clothes', 'card', anna.id, 'Покупка в Польше', {
    currency: 'EUR', amount_minor: 5000, base_amount_minor: 16005, exchange_rate: 3.201, rate_date: '2026-12-27', rate_source: 'myfin.by',
  });
  // current week (Dec 28–31)
  T('t33', '2026-12-28', 'expense', 6740, 'food', 'card', ivan.id, 'Лента');
  T('t34', '2026-12-29', 'expense', 78000, 'housing', 'card', anna.id, 'Аренда квартиры');
  T('t35', '2026-12-29', 'expense', 2490, 'cafe', 'card', ivan.id, 'Кофейня');
  T('t36', '2026-12-29', 'expense', 24224, 'fun', 'card', ivan.id, 'Бронирование отеля', {
    currency: 'USD', amount_minor: 8000, base_amount_minor: 24224, exchange_rate: 3.028, rate_date: '2026-12-31', rate_source: 'myfin.by',
  });
  T('t37', '2026-12-30', 'expense', 1800, 'transport', 'cash', anna.id, 'Такси');
  T('t38', '2026-12-30', 'expense', 4560, 'food', 'card', anna.id, 'Евроопт');
  T('t39', '2026-12-30', 'income', 125000, 'salary', 'card', anna.id, 'Зарплата за декабрь');
  T('t40', '2026-12-31', 'expense', 30280, 'clothes', 'card', anna.id, 'Покупка в интернете', {
    currency: 'USD', amount_minor: 10000, base_amount_minor: 30280, exchange_rate: 3.028, rate_date: '2026-12-31', rate_source: 'myfin.by',
  });
  T('t41', '2026-12-31', 'expense', 3200, 'cafe', 'card', ivan.id, 'Кофейня');
  T('t42', '2026-12-31', 'expense', 1550, null, 'card', null, 'Аптека 36,6', {
    source: 'csv_import', external_id: 'csv:acc-card:id:BANK-1231', needs_review: true, paid_by: null, created_at: iso('2026-12-31', '05:00:00'),
  });
  return { famId, anna, ivan, acc, catId };
}

// ---------------------------------------------------------------------------
// Static server simulating GitHub Pages project site under /buh-uchet/
// ---------------------------------------------------------------------------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
export function startStaticServer(distDir) {
  const log = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = decodeURIComponent(url.pathname);
    if (p === BASE_PATH.slice(0, -1)) { res.writeHead(301, { Location: BASE_PATH }); res.end(); return; }
    if (!p.startsWith(BASE_PATH)) { log.push({ path: p, status: 404 }); res.writeHead(404); res.end('not under subpath'); return; }
    let rel = p.slice(BASE_PATH.length);
    if (rel === '' || rel.endsWith('/')) rel += 'index.html';
    const file = join(distDir, rel);
    if (!existsSync(file)) { log.push({ path: p, status: 404 }); res.writeHead(404); res.end('not found'); return; }
    const ext = extname(file);
    log.push({ path: p, status: 200, type: MIME[ext] || 'application/octet-stream' });
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(readFileSync(file));
  });
  return new Promise((resolvePromise) => server.listen(0, '127.0.0.1', () => resolvePromise({ server, log, port: server.address().port })));
}

// ---------------------------------------------------------------------------
// Minimal CDP client over built-in WebSocket
// ---------------------------------------------------------------------------
export class CDP {
  constructor(wsUrl) { this.wsUrl = wsUrl; this.id = 0; this.pending = new Map(); this.handlers = []; }
  async open() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((res, rej) => { this.ws.addEventListener('open', res, { once: true }); this.ws.addEventListener('error', rej, { once: true }); });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`CDP ${msg.error.message}`)); else resolve(msg.result);
      } else {
        for (const h of this.handlers) h(msg);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params })); });
  }
  on(fn) { this.handlers.push(fn); }
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

export async function launchChrome() {
  const port = 9400 + Math.floor(Math.random() * 400);
  const userDir = mkdtempSync(join(tmpdir(), 'qa-v11-chrome-'));
  const proc = spawn(CHROME_BIN, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${userDir}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars', '--disable-extensions', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  let ok = false;
  for (let i = 0; i < 100; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/json/version`); if (r.ok) { ok = true; break; } } catch { /* retry */ }
    await sleep(100);
  }
  if (!ok) throw new Error('Chrome did not start');
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  return { proc, userDir, wsUrl: target.webSocketDebuggerUrl };
}

/** Builds production bundle into distDir with env pointing at apiUrl (mock). */
export function buildApp(distDir, apiUrl, appDir) {
  execFileSync('npm', ['run', 'build', '--', '--outDir', distDir], {
    cwd: appDir,
    env: { ...process.env, VITE_SUPABASE_URL: apiUrl, VITE_SUPABASE_ANON_KEY: 'qa-anon-key-0123456789abcdefghijklmnop' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export function makeEval(cdp) {
  return async (expression) => {
    const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`JS exception: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}\n expr: ${expression.slice(0, 300)}`);
    return r.result.value;
  };
}

export function makeWaitFor(evalJs) {
  return async (fnExpr, timeout = 8000, label = fnExpr) => {
    const start = Date.now();
    for (;;) {
      try { if (await evalJs(`Boolean(${fnExpr})`)) return true; } catch { /* retry */ }
      if (Date.now() - start > timeout) throw new Error(`waitFor timeout: ${label}`);
      await sleep(80);
    }
  };
}

export function makeFill(evalJs) {
  return async (selector, value) => evalJs(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error('no element ' + ${JSON.stringify(selector)});
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    desc.set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
    return true;
  })()`);
}

export function makeClickText(evalJs) {
  return (text, scope = 'document') => evalJs(`(() => {
    const root = ${scope};
    const els = [...root.querySelectorAll('button, a, [role=tab]')].filter((e) => e.offsetParent !== null || e.getClientRects().length);
    const el = els.find((e) => e.textContent.replace(/\\s+/g, ' ').trim() === ${JSON.stringify(text)})
      || els.find((e) => e.textContent.replace(/\\s+/g, ' ').trim().includes(${JSON.stringify(text)}));
    if (!el) throw new Error('no clickable element with text: ' + ${JSON.stringify(text)} + ' in ' + root.innerText.slice(0, 500));
    el.click();
    return el.textContent.trim().slice(0, 80);
  })()`);
}

export function makeShot(cdp, evalJs) {
  return async (name, outDir, opts = {}) => {
    await evalJs(`(() => { ${opts.keepScroll ? '' : 'window.scrollTo(0, 0);'} let st = document.getElementById('qa-shot-style'); if (!st) { st = document.createElement('style'); st.id = 'qa-shot-style'; st.textContent = '*,*::before,*::after{transition:none!important;animation:none!important;caret-color:transparent!important} html{scroll-behavior:auto!important}'; document.head.appendChild(st); } return true; })()`);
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
    const fileName = name.endsWith('.png') ? name : `${name}.png`;
    writeFileSync(join(outDir, fileName), buf);
    await evalJs(`document.getElementById('qa-shot-style')?.remove()`);
    return { name: fileName, bytes: buf.length, w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  };
}
