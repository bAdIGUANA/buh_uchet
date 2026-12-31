/**
 * QA browser smoke (optional, no extra dependencies): built PWA at a GitHub-Pages-like subpath
 * against a local MOCK Supabase (Auth + PostgREST subset, in-memory) driven by headless Chrome via CDP.
 *
 * It verifies the real built bundle + real network shapes from @supabase/supabase-js:
 * subpath assets, signup → onboarding → create family → add transaction → transactions/filter/edit →
 * reports → CSV import (preview + upsert + dedupe on re-import) → settings (account/category/code) →
 * logout/login → service worker/offline reload → dark theme → mobile overflow.
 *
 * It does NOT replace testing against a real Supabase project (PostgREST/Auth/RLS are mocked here).
 *
 * Run:  node tests/e2e/qa-browser-smoke.mjs
 * Env:  CHROME_BIN (default macOS Google Chrome), KEEP_ARTIFACTS=1 to keep screenshots.
 */
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, extname, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const __dirname = dirname(fileURLToPath(import.meta.url));
const APP_DIR = resolve(__dirname, '../..');
const CHROME_BIN = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE_PATH = '/buh-uchet/';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// Mock Supabase (Auth + PostgREST subset). Mirrors migration 20261231000000_init.sql closely
// enough to exercise the app's real queries/mutations. NOT a security test.
// ---------------------------------------------------------------------------
const DEFAULT_EXPENSE = ['Жильё', 'Продукты', 'Транспорт', 'Здоровье', 'Дети', 'Развлечения', 'Одежда', 'Связь и интернет', 'Кафе и рестораны', 'Подарки', 'Прочее'];
const DEFAULT_INCOME = ['Зарплата', 'Премия', 'Подарки', 'Проценты', 'Прочее'];

class MockSupabase {
  constructor() {
    this.users = new Map(); // email -> {id, email, password}
    this.tokens = new Map(); // token -> userId
    this.families = [];
    this.members = [];
    this.accounts = [];
    this.categories = [];
    this.transactions = [];
    this.apiLog = []; // {method, path, query, body}
    this.unexpected = [];
    this.failures = [];
  }

  familyMember(fid, uid) { return this.members.some((m) => m.family_id === fid && m.user_id === uid); }
  memberFids(uid) { return this.members.filter((m) => m.user_id === uid).map((m) => m.family_id); }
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
      user: {
        id: user.id, aud: 'authenticated', role: 'authenticated', email: user.email,
        email_confirmed_at: now, confirmed_at: now, last_sign_in_at: now,
        app_metadata: { provider: 'email', providers: ['email'] }, user_metadata: {},
        identities: [], created_at: now, updated_at: now, is_anonymous: false,
      },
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
  createFamily(uid, name, display) {
    const now = new Date().toISOString();
    const family = { id: randomUUID(), name, currency: 'RUB', invite_code: this.newInviteCode(), created_by: uid, created_at: now };
    this.families.push(family);
    this.members.push({ family_id: family.id, user_id: uid, display_name: display, role: 'owner', created_at: now });
    this.accounts.push({ id: randomUUID(), family_id: family.id, name: 'Карта', kind: 'card', archived: false, created_at: now });
    this.accounts.push({ id: randomUUID(), family_id: family.id, name: 'Наличные', kind: 'cash', archived: false, created_at: now });
    DEFAULT_EXPENSE.forEach((n, i) => this.categories.push({ id: randomUUID(), family_id: family.id, name: n, kind: 'expense', color: '#64748b', sort_order: (i + 1) * 10 }));
    DEFAULT_INCOME.forEach((n, i) => this.categories.push({ id: randomUUID(), family_id: family.id, name: n, kind: 'income', color: '#16a34a', sort_order: (i + 1) * 10 }));
    return family;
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

function startMockSupabase() {
  const db = new MockSupabase();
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
      return uid ? db.usersById?.get(uid) : null;
    };
    // users by id lookup
    if (!db.usersById) db.usersById = new Map();

    // ---------------- Auth ----------------
    if (path === '/auth/v1/signup' && req.method === 'POST') {
      const email = String(body?.email || '').trim().toLowerCase();
      const password = String(body?.password || '');
      db.apiLog.push({ method: 'POST', path, query: {}, body: { email, password: '***' } });
      if (!email || !password || password.length < 6) return sendError(res, 400, 'weak_password', 'Password should be at least 6 characters.');
      if (db.users.has(email)) return sendError(res, 400, 'user_already_exists', 'User already registered');
      const user = { id: randomUUID(), email, password };
      db.users.set(email, user);
      db.usersById.set(user.id, user);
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
        const user = authUser() || [...db.users.values()][0];
        return sendJson(res, 200, db.session(user));
      }
    }
    if (path === '/auth/v1/logout' && req.method === 'POST') {
      db.apiLog.push({ method: 'POST', path, query: {}, body: null });
      res.writeHead(204, { 'Access-Control-Allow-Origin': origin });
      res.end();
      return;
    }
    if (path === '/auth/v1/user' && req.method === 'GET') {
      const u = authUser();
      if (!u) return sendError(res, 401, 'bad_jwt', 'invalid JWT');
      return sendJson(res, 200, db.session(u).user);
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
      let rows = sortRows(applyFilters(table.filter(rlsVisible)));
      const limit = q.get('limit');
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
      if (tbl === 'transactions') {
        if (!['expense', 'income'].includes(row.type)) return ['23514', 'violates check constraint "transactions_type_check"'];
        if (!Number.isSafeInteger(row.amount_minor) || row.amount_minor <= 0) return ['23514', 'violates check constraint "transactions_amount_minor_check"'];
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
      if (tbl === 'families') {
        if (row.name !== undefined && (typeof row.name !== 'string' || row.name.trim().length < 1 || row.name.trim().length > 80)) return ['23514', 'violates check constraint on families.name'];
        if (row.invite_code !== undefined && !/^[A-Z0-9]{8}$/.test(row.invite_code)) return ['23514', 'violates check constraint on families.invite_code'];
        return null;
      }
      return null;
    };
    const uniqueCategory = (cand, ignoreId = null) => db.categories.find((c) => c.id !== ignoreId && c.family_id === cand.family_id && c.kind === cand.kind && c.name.toLowerCase() === cand.name.toLowerCase());
    const uniqueTx = (cand, ignoreId = null) => cand.external_id != null && db.transactions.find((t) => t.id !== ignoreId && t.family_id === cand.family_id && t.source === cand.source && t.external_id === cand.external_id);

    // ---- POST (insert / upsert) ----
    if (req.method === 'POST') {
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
          row.id = row.id ?? randomUUID(); row.currency = row.currency ?? 'RUB'; row.source = row.source ?? 'manual';
          row.external_id = row.external_id ?? null; row.raw_text = row.raw_text ?? null; row.needs_review = row.needs_review ?? false;
          row.account_id = row.account_id ?? null; row.category_id = row.category_id ?? null; row.paid_by = row.paid_by ?? null;
          row.description = row.description ?? ''; row.occurred_on = row.occurred_on ?? new Date().toISOString().slice(0, 10);
          row.created_by = row.created_by ?? uid; row.created_at = now; row.updated_at = now;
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
      const patch = { ...body };
      const targets = applyFilters(table.filter(rlsVisible));
      const updated = [];
      const now = new Date().toISOString();
      for (const row of targets) {
        if (rest === 'families' && !db.members.some((m) => m.family_id === row.id && m.user_id === uid && m.role === 'owner')) continue;
        const next = { ...row, ...patch };
        if (rest === 'transactions') {
          next.updated_at = now; // trigger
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
// Static server simulating GitHub Pages project site under /buh-uchet/
// ---------------------------------------------------------------------------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
function startStaticServer(distDir) {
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
class CDP {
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

async function launchChrome() {
  const port = 9400 + Math.floor(Math.random() * 400);
  const userDir = mkdtempSync(join(tmpdir(), 'qa-chrome-'));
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

// ---------------------------------------------------------------------------
// Test driver
// ---------------------------------------------------------------------------
const results = [];
const cleanupFns = [];
function runCleanup() { for (const f of cleanupFns.splice(0)) { try { f(); } catch { /* ignore */ } } }
function check(name, cond, detail = '') {
  results.push({ name, ok: Boolean(cond), detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : detail ? ` — ${detail}` : ''}`);
}

async function main() {
  if (!existsSync(CHROME_BIN)) throw new Error(`Chrome not found at ${CHROME_BIN}`);
  const artifacts = mkdtempSync(join(tmpdir(), 'qa-smoke-'));
  const distDir = join(artifacts, 'dist');

  const mock = await startMockSupabase();
  const apiUrl = `http://127.0.0.1:${mock.port}`;
  console.log(`mock supabase: ${apiUrl}`);

  // 1. production build with env pointing to the mock, into a temp dir (does not touch buh-app/dist)
  execFileSync('npm', ['run', 'build', '--', '--outDir', distDir], {
    cwd: APP_DIR,
    env: { ...process.env, VITE_SUPABASE_URL: apiUrl, VITE_SUPABASE_ANON_KEY: 'qa-anon-key-0123456789abcdefghijklmnop' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const distFiles = ['index.html', 'sw.js', 'manifest.webmanifest', 'favicon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png'];
  check('build: dist содержит index.html, sw.js, manifest и иконки', distFiles.every((f) => existsSync(join(distDir, f))));
  const distIndex = readFileSync(join(distDir, 'index.html'), 'utf8');
  check('build: ассеты index.html относительные (./assets/...)', /src="\.\/assets\//.test(distIndex) && /href="\.\/assets\//.test(distIndex), distIndex.match(/(?:src|href)="[^"]+"/g)?.join(' '));

  const stat = await startStaticServer(distDir);
  const pageUrl = `http://127.0.0.1:${stat.port}${BASE_PATH}`;
  console.log(`static server: ${pageUrl}`);

  const chrome = await launchChrome();
  cleanupFns.push(() => { try { chrome.proc.kill('SIGKILL'); } catch { /* ignore */ } });
  cleanupFns.push(() => { try { rmSync(chrome.userDir, { recursive: true, force: true }); } catch { /* ignore */ } });
  cleanupFns.push(() => { try { stat.server.close(); } catch { /* ignore */ } });
  cleanupFns.push(() => { try { mock.server.close(); } catch { /* ignore */ } });
  const cdp = new CDP(chrome.wsUrl);
  cleanupFns.push(() => cdp.close());
  await cdp.open();
  const consoleErrors = [];
  const pageExceptions = [];
  const externalRequests = [];
  cdp.on((msg) => {
    if (msg.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(msg.params.type)) {
      consoleErrors.push(`${msg.params.type}: ${msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ')}`);
    }
    if (msg.method === 'Runtime.exceptionThrown') pageExceptions.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
    if (msg.method === 'Network.requestWillBeSent') {
      const u = msg.params.request.url;
      if (!u.startsWith(`http://127.0.0.1:${stat.port}`) && !u.startsWith(`http://127.0.0.1:${mock.port}`) && !u.startsWith('data:') && !u.startsWith('blob:')) externalRequests.push(u);
    }
  });
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Network.enable');
  await cdp.send('Log.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });

  const evalJs = async (expression) => {
    const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`JS exception: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}\n expr: ${expression.slice(0, 300)}`);
    return r.result.value;
  };
  const waitFor = async (fnExpr, timeout = 8000, label = fnExpr) => {
    const start = Date.now();
    for (;;) {
      try { if (await evalJs(`Boolean(${fnExpr})`)) return true; } catch { /* retry */ }
      if (Date.now() - start > timeout) throw new Error(`waitFor timeout: ${label}`);
      await sleep(80);
    }
  };
  const bodyText = () => evalJs(`document.body.innerText`);
  const fill = async (selector, value) => evalJs(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error('no element ' + ${JSON.stringify(selector)});
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    desc.set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
    return true;
  })()`);
  const clickText = (text, scope = 'document') => evalJs(`(() => {
    const root = ${scope};
    const els = [...root.querySelectorAll('button, a, [role=tab]')].filter((e) => e.offsetParent !== null || e.getClientRects().length);
    const el = els.find((e) => e.textContent.replace(/\\s+/g, ' ').trim() === ${JSON.stringify(text)})
      || els.find((e) => e.textContent.replace(/\\s+/g, ' ').trim().includes(${JSON.stringify(text)}));
    if (!el) throw new Error('no clickable element with text: ' + ${JSON.stringify(text)} + ' in ' + root.innerText.slice(0, 500));
    el.click();
    return el.textContent.trim().slice(0, 80);
  })()`);
  const clickSel = (sel) => evalJs(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) throw new Error('no element ' + ${JSON.stringify(sel)}); el.click(); return true; })()`);
  const overflow = () => evalJs(`({ sw: document.documentElement.scrollWidth, iw: window.innerWidth, bw: document.body.scrollWidth })`);
  const shot = async (name) => {
    const r = await cdp.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(artifacts, `${name}.png`), Buffer.from(r.data, 'base64'));
  };
  const apiFind = (method, pathPart, pred = () => true) => mock.db.apiLog.filter((e) => e.method === method && e.path.includes(pathPart) && pred(e));

  // ---- 1. First load at subpath ----
  await cdp.send('Page.navigate', { url: pageUrl });
  await waitFor(`document.querySelector('#auth-email')`, 10000, 'auth screen');
  check('load: приложение загрузилось по подпути /buh-uchet/ (экран входа)', (await bodyText()).includes('Семейный бюджет'));
  check('load: ассеты отданы с 200, без 404', stat.log.every((l) => l.status === 200), JSON.stringify(stat.log.filter((l) => l.status !== 200)));
  const ov1 = await overflow();
  check('mobile: нет горизонтального переполнения на экране входа (390px)', ov1.sw <= ov1.iw, JSON.stringify(ov1));
  check('pwa: manifest подключён и валиден', await evalJs(`(async () => { const l = document.querySelector('link[rel=manifest]'); if (!l) return false; const r = await fetch(l.href); const j = await r.json(); return j.name === 'Семейный бюджет' && j.display === 'standalone' && j.start_url === './' && j.scope === './' && j.icons.length >= 2 && r.headers.get('content-type').includes('manifest'); })()`));
  check('pwa: apple-touch-icon 180x180 доступен', await evalJs(`(async () => { const l = document.querySelector('link[rel=apple-touch-icon]'); if (!l) return false; const r = await fetch(l.href); return r.ok && r.headers.get('content-type') === 'image/png'; })()`));
  check('pwa: viewport-fit=cover, apple-mobile-web-app-*, theme-color', await evalJs(`(() => { const v = document.querySelector('meta[name=viewport]').content; return v.includes('viewport-fit=cover') && !!document.querySelector('meta[name="apple-mobile-web-app-capable"]') && !!document.querySelector('meta[name="apple-mobile-web-app-title"]') && document.querySelectorAll('meta[name=theme-color]').length === 2; })()`));
  await shot('01-auth-light');

  // dark theme
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  await sleep(150);
  const darkBg = await evalJs(`getComputedStyle(document.body).backgroundColor`);
  await shot('02-auth-dark');
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  await sleep(100);
  const lightBg = await evalJs(`getComputedStyle(document.body).backgroundColor`);
  check('тема: prefers-color-scheme: dark меняет фон', darkBg !== lightBg, `${lightBg} vs ${darkBg}`);

  // ---- 2. Signup → onboarding → create family ----
  await clickText('Регистрация');
  await fill('#auth-email', 'anna@example.com');
  await fill('#auth-password', 'secret123');
  await clickText('Зарегистрироваться');
  await waitFor(`document.querySelector('#ob-family')`, 10000, 'onboarding');
  check('auth: регистрация (сессия сразу) → онбординг', (await bodyText()).includes('Создайте семью или присоединитесь'));
  const ov2 = await overflow();
  check('mobile: нет переполнения на онбординге', ov2.sw <= ov2.iw, JSON.stringify(ov2));

  await fill('#ob-family', 'Семья Ивановых');
  await fill('#ob-name', 'Анна');
  // вкладка и кнопка отправки называются одинаково — нажимаем именно submit формы
  await evalJs(`document.querySelector('form button[type=submit]').click()`);
  await waitFor(`document.body.innerText.includes('Обзор') && document.body.innerText.includes('Расходы')`, 10000, 'dashboard after create');
  check('онбординг: create_family → обзор с нулевыми итогами', (await bodyText()).includes('0,00 ₽'));
  const createCall = apiFind('POST', 'rpc/create_family')[0];
  check('api: create_family вызван с p_name/p_display_name в trimmed-виде', createCall && createCall.body.p_name === 'Семья Ивановых' && createCall.body.p_display_name === 'Анна', JSON.stringify(createCall?.body));
  const fam = mock.db.families[0];
  check('mock: после create_family создано 2 счёта и 16 категорий', mock.db.accounts.length === 2 && mock.db.categories.length === 16);
  check('api: контекст загружен через family_members?select=...,families(*)', apiFind('GET', 'family_members').some((e) => String(e.query.select).includes('families(*)')) && apiFind('GET', 'transactions').length > 0);
  const ov3 = await overflow();
  check('mobile: нет переполнения на обзоре', ov3.sw <= ov3.iw, JSON.stringify(ov3));
  await shot('03-dashboard-empty');

  // ---- 3. Add expense via bottom-nav "+ Добавить" ----
  await clickSel('.bottom-nav__add');
  await waitFor(`document.querySelector('#tx-amount')`, 5000, 'tx modal');
  const txForm0 = await evalJs(`({ date: document.querySelector('#tx-date').value, cat: document.querySelector('#tx-category').value, acc: document.querySelector('#tx-account').value, paid: document.querySelector('#tx-paid-by').value })`);
  const todayLocal = await evalJs(`(() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0'); })()`);
  check('форма: дата по умолчанию — локальная сегодня, счёт «Карта», плательщик — текущий пользователь', txForm0.date === todayLocal && txForm0.acc === mock.db.accounts.find((a) => a.family_id === fam.id && a.kind === 'card').id && txForm0.paid === [...mock.db.users.values()][0].id, JSON.stringify(txForm0));
  const foodCat = mock.db.categories.find((c) => c.family_id === fam.id && c.name === 'Продукты');
  // amount with spaces + comma
  await fill('#tx-amount', '1 234,56');
  await fill('#tx-category', foodCat.id);
  await fill('#tx-description', 'Пятёрочка; "акция"');
  await shot('04-add-expense');
  await clickText('Добавить', 'document.querySelector("[role=dialog]")');
  await waitFor(`document.querySelector('[role=dialog]') === null`, 5000, 'modal close');
  await waitFor(`document.body.innerText.includes('1 234,56 ₽')`, 5000, 'expense in dashboard');
  const tx1 = mock.db.transactions[0];
  check('операция: создан расход 123456 копеек, source=manual, external_id=null, needs_review=false, created_by=uid, paid_by=uid',
    tx1 && tx1.type === 'expense' && tx1.amount_minor === 123456 && tx1.source === 'manual' && tx1.external_id === null && tx1.needs_review === false && tx1.created_by === tx1.paid_by && tx1.category_id === foodCat.id && tx1.account_id === txForm0.acc && tx1.occurred_on === todayLocal,
    JSON.stringify(tx1));
  check('обзор: расходы 1 234,56 ₽, баланс отрицательный', (await bodyText()).includes('Расходы') && (await bodyText()).includes('-1 234,56 ₽'));

  // add income
  await clickSel('.bottom-nav__add');
  await waitFor(`document.querySelector('#tx-amount')`, 5000, 'tx modal 2');
  await clickText('Доход', 'document.querySelector("[role=dialog]")');
  // category list must now only contain income categories
  const incomeOnly = await evalJs(`(() => { const sel = document.querySelector('#tx-category'); const before = sel.value; return { value: before, options: [...sel.options].map((o) => o.textContent) }; })()`);
  check('форма: переключение на «Доход» сбрасывает расходную категорию и показывает только доходные', incomeOnly.value === '' && incomeOnly.options.includes('Зарплата') && !incomeOnly.options.includes('Продукты'), JSON.stringify(incomeOnly));
  const salaryCat = mock.db.categories.find((c) => c.family_id === fam.id && c.name === 'Зарплата');
  await fill('#tx-amount', '50000');
  await fill('#tx-category', salaryCat.id);
  await fill('#tx-description', 'Зарплата за декабрь');
  await clickText('Добавить', 'document.querySelector("[role=dialog]")');
  await waitFor(`document.querySelector('[role=dialog]') === null`, 5000, 'modal close 2');
  await waitFor(`document.body.innerText.includes('50 000,00 ₽')`, 5000, 'income in dashboard');
  check('обзор: доходы 50 000,00 ₽, баланс 48 765,44 ₽', (await bodyText()).includes('48 765,44 ₽'), (await bodyText()).slice(0, 400));

  // ---- 4. Transactions tab: list, filters, edit type ----
  await clickText('Операции');
  await waitFor(`document.querySelector('#flt-search')`, 5000, 'transactions page');
  check('операции: обе операции в списке, суммы со знаком', (await bodyText()).includes('−1 234,56 ₽') && (await bodyText()).includes('+50 000,00 ₽'));
  await fill('#flt-search', 'пятёрочка');
  await sleep(120);
  check('операции: поиск по описанию (регистр не важен)', (await bodyText()).includes('Найдено: 1 операция') && !(await bodyText()).includes('Зарплата за декабрь'));
  const ov4 = await overflow();
  check('mobile: нет переполнения на операциях', ov4.sw <= ov4.iw, JSON.stringify(ov4));
  await fill('#flt-search', '');
  await sleep(100);
  await shot('05-transactions');

  // edit expense: change type to income with category selected → category is cleared → PATCH sends category_id null + type income
  await evalJs(`[...document.querySelectorAll('.tx-row__main')].find((b) => b.textContent.includes('Продукты')).click()`);
  await waitFor(`document.querySelector('#tx-amount')`, 5000, 'edit modal');
  check('редактирование: сумма подставлена в формате 1234,56', (await evalJs(`document.querySelector('#tx-amount').value`)) === '1234,56');
  await clickText('Доход', 'document.querySelector("[role=dialog]")');
  const catAfterSwitch = await evalJs(`document.querySelector('#tx-category').value`);
  check('редактирование: смена типа очищает несовместимую категорию', catAfterSwitch === '');
  await fill('#tx-description', 'Возврат в Пятёрочке');
  await clickText('Сохранить', 'document.querySelector("[role=dialog]")');
  await waitFor(`document.querySelector('[role=dialog]') === null`, 5000, 'edit modal close');
  await waitFor(`document.body.innerText.includes('Возврат в Пятёрочке')`, 5000, 'edited tx visible');
  const patchCall = apiFind('PATCH', 'transactions')[0];
  check('api: PATCH операции отправляет type=income и category_id=null одним запросом (+updated_at)', patchCall && patchCall.body.type === 'income' && patchCall.body.category_id === null && typeof patchCall.body.updated_at === 'string' && !('source' in patchCall.body) && !('external_id' in patchCall.body), JSON.stringify(patchCall?.body));
  check('api: PATCH не отправляет family_id/created_by', patchCall && !('family_id' in patchCall.body) && !('created_by' in patchCall.body));

  // ---- 5. Reports ----
  await clickText('Отчёты');
  await waitFor(`document.querySelector('#rep-cat-title')`, 5000, 'reports');
  const repText = await bodyText();
  check('отчёты: итоги пересчитаны (доходы 51 234,56 ₽, расходы 0,00 ₽)', repText.includes('51 234,56 ₽') && repText.includes('0,00 ₽'), repText.slice(0, 500));
  check('отчёты: SVG-график по дням и таблица категорий (расходов нет → пустое состояние)', (await evalJs(`!!document.querySelector('svg.chart')`)) === false && repText.includes('Расходов за этот месяц нет'));
  const ov5 = await overflow();
  check('mobile: нет переполнения на отчётах', ov5.sw <= ov5.iw, JSON.stringify(ov5));
  await shot('06-reports');

  // ---- 6. CSV import: preview, errors, upsert, dedupe on re-import ----
  await clickText('Операции');
  await waitFor(`document.querySelector('#flt-search')`, 5000, 'transactions page 2');
  await clickText('Импорт CSV');
  await waitFor(`document.querySelector('#import-file')`, 5000, 'import wizard');
  const csvText = [
    'Дата операции;Сумма операции;Описание;Категория;ID операции',
    '01.12.2026;-500,00;Пятёрочка;Продукты;OP-1',
    '01.12.2026;-500,00;Пятёрочка;Продукты;OP-1',
    '02.12.2026;100000,00;Зарплата;Зарплата;OP-2',
    '03.12.2026;0;Ноль;Продукты;OP-3',
    '04.12.2026;-250,00;Кофейня;Кафе;OP-5',
    '31.13.2026;-100;Плохая дата;Продукты;OP-4',
  ].join('\r\n');
  await evalJs(`(() => {
    const input = document.querySelector('#import-file');
    const dt = new DataTransfer();
    dt.items.add(new File([${JSON.stringify(csvText)}], 'statement.csv', { type: 'text/csv' }));
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await waitFor(`document.body.innerText.includes('К импорту: 4')`, 8000, 'import preview');
  const impText = await bodyText();
  check('импорт: автоопределение колонок, предпросмотр 4 строк к импорту, 2 ошибки, 1 требует проверки', impText.includes('Ошибок: 2') && impText.includes('Требуют проверки: 1'), impText.slice(0, 900));
  check('импорт: номера строк ошибок соответствуют файлу (строка 5 — ноль, строка 7 — дата)', impText.includes('Строка 5: Сумма равна нулю') && impText.includes('Строка 7: Не удалось распознать дату'), impText.slice(0, 1200));
  const importMapping = await evalJs(`({ date: document.querySelector('#imp-map-date').value, amount: document.querySelector('#imp-map-amount').value, desc: document.querySelector('#imp-map-description').value, cat: document.querySelector('#imp-map-category').value, ext: document.querySelector('#imp-map-externalId').value, bal: document.querySelector('#imp-map-balance').value })`);
  check('импорт: колонки сматчены автоматически (дата 0, сумма 1, описание 2, категория 3, ID 4)', importMapping.date === '0' && importMapping.amount === '1' && importMapping.desc === '2' && importMapping.cat === '3' && importMapping.ext === '4' && importMapping.bal === '', JSON.stringify(importMapping));
  const ov6 = await overflow();
  check('mobile: нет переполнения в мастере импорта', ov6.sw <= ov6.iw, JSON.stringify(ov6));
  await shot('07-import-preview');
  await clickText('Импортировать 4');
  await waitFor(`document.querySelector('[role=dialog]') && document.querySelector('[role=dialog]').innerText.includes('Импорт завершён')`, 8000, 'import result');
  const resText = await evalJs(`document.querySelector('[role=dialog]').innerText`);
  check('импорт: результат — добавлено 3, пропущено дублей 1 (дубль внутри файла), ошибок 2', /Добавлено\s*3/.test(resText) && /Пропущено дублей\s*1/.test(resText) && /Ошибок в файле\s*2/.test(resText), resText.slice(0, 700));
  const upsertCall = apiFind('POST', 'transactions', (e) => String(e.query.on_conflict || '').includes('family_id'))[0];
  check('api: upsert с on_conflict=family_id,source,external_id и Prefer resolution=ignore-duplicates', Boolean(upsertCall) && upsertCall.query.on_conflict === 'family_id,source,external_id' && upsertCall.prefer.includes('resolution=ignore-duplicates') && upsertCall.prefer.includes('return=representation'), JSON.stringify({ q: upsertCall?.query, prefer: upsertCall?.prefer }));
  const csvRows = mock.db.transactions.filter((t) => t.source === 'csv_import');
  const foodRow = csvRows.find((r) => r.external_id === 'OP-1');
  const salaryRow = csvRows.find((r) => r.external_id === 'OP-2');
  const unknownRow = csvRows.find((r) => r.external_id === 'OP-5');
  check('импорт: строки сохранены корректно (OP-1: expense 50000, Продукты; OP-2: income 10000000, Зарплата; OP-5: 25000, без категории, needs_review=true)',
    foodRow && foodRow.type === 'expense' && foodRow.amount_minor === 50000 && foodRow.category_id === foodCat.id && foodRow.needs_review === false && foodRow.occurred_on === '2026-12-01' && foodRow.created_by === salaryRow.created_by
    && salaryRow && salaryRow.type === 'income' && salaryRow.amount_minor === 10000000 && salaryRow.category_id === salaryCat.id && salaryRow.needs_review === false && salaryRow.occurred_on === '2026-12-02'
    && unknownRow && unknownRow.type === 'expense' && unknownRow.amount_minor === 25000 && unknownRow.category_id === null && unknownRow.needs_review === true && unknownRow.occurred_on === '2026-12-04',
    JSON.stringify({ foodRow, salaryRow, unknownRow }));

  // re-import same file → 0 added, 3 skipped
  await clickText('Импортировать другой файл');
  await waitFor(`document.querySelector('#import-file')`, 3000, 'file input again');
  await evalJs(`(() => {
    const input = document.querySelector('#import-file');
    const dt = new DataTransfer();
    dt.items.add(new File([${JSON.stringify(csvText)}], 'statement.csv', { type: 'text/csv' }));
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await waitFor(`document.body.innerText.includes('К импорту: 4')`, 8000, 'preview again');
  await clickText('Импортировать 4');
  await waitFor(`document.querySelector('[role=dialog]') && document.querySelector('[role=dialog]').innerText.includes('Импорт завершён')`, 8000, 'import result 2');
  const resText2 = await evalJs(`document.querySelector('[role=dialog]').innerText`);
  check('импорт: повторный импорт того же файла — добавлено 0, пропущено 4', /Добавлено\s*0/.test(resText2) && /Пропущено дублей\s*4/.test(resText2), resText2.slice(0, 500));
  await shot('08-import-result');
  await clickText('Готово');
  await waitFor(`document.querySelector('[role=dialog]') === null`, 5000, 'import closed');
  check('импорт: список операций обновился (5 операций: 2 ручные + 3 импортированные)', mock.db.transactions.length === 5 && (await bodyText()).includes('Найдено: 5 операций'), await bodyText().then((t) => t.slice(0, 400)));

  // ---- 7. Settings: account, category, invite code, export all ----
  await clickText('Настройки');
  await waitFor(`document.querySelector('#new-account-name')`, 5000, 'settings');
  const setText = await bodyText();
  check('настройки: семья, код приглашения (8 символов), участники, счета и категории', setText.includes('Семья Ивановых') && setText.includes(fam.invite_code) && setText.includes('Анна') && setText.includes('Владелец') && setText.includes('Карта') && setText.includes('Наличные') && setText.includes('Кафе и рестораны'));
  await fill('#new-account-name', 'Вклад');
  await fill('#new-account-kind', 'bank');
  const addAccButtons = await evalJs(`[...document.querySelectorAll('form.add-form button[type=submit]')].map((b) => b.textContent.trim())`);
  await evalJs(`document.querySelectorAll('form.add-form button[type=submit]')[0].click()`);
  await waitFor(`document.body.innerText.includes('Вклад')`, 5000, 'account added');
  check('настройки: добавление счёта (INSERT accounts с family_id, name, kind)', mock.db.accounts.some((a) => a.family_id === fam.id && a.name === 'Вклад' && a.kind === 'bank'), JSON.stringify(addAccButtons));
  await fill('#new-category-name', 'Спорт');
  await evalJs(`document.querySelectorAll('form.add-form button[type=submit]')[1].click()`);
  await waitFor(`document.body.innerText.includes('Спорт')`, 5000, 'category added');
  check('настройки: добавление категории (sort_order = max+10, color)', mock.db.categories.some((c) => c.family_id === fam.id && c.name === 'Спорт' && c.kind === 'expense' && c.sort_order === 120));
  // regenerate invite code
  const oldCode = fam.invite_code;
  await clickText('Обновить код');
  await waitFor(`document.querySelector('[role=dialog]')`, 3000, 'regen confirm');
  await clickText('Обновить код', 'document.querySelector("[role=dialog]")');
  await waitFor(`!document.querySelector('[role=dialog]')`, 5000, 'regen done');
  await waitFor(`document.body.innerText.includes('${mock.db.families[0].invite_code}')`, 5000, 'new code shown');
  check('настройки: «Обновить код» вызывает RPC regenerate_invite_code и показывает новый код', mock.db.families[0].invite_code !== oldCode && apiFind('POST', 'rpc/regenerate_invite_code').length === 1);
  const ov7 = await overflow();
  check('mobile: нет переполнения в настройках', ov7.sw <= ov7.iw, JSON.stringify(ov7));
  await shot('09-settings');

  // ---- 8. Logout → login → context restored ----
  await clickText('Выйти из аккаунта');
  await waitFor(`document.querySelector('[role=dialog]')`, 3000, 'logout confirm');
  await clickText('Выйти', 'document.querySelector("[role=dialog]")');
  await waitFor(`document.querySelector('#auth-email')`, 8000, 'auth screen after logout');
  check('выход: возврат на экран входа', apiFind('POST', 'logout').length === 1);
  await fill('#auth-email', 'anna@example.com');
  await fill('#auth-password', 'wrong-password');
  await clickText('Войти');
  await waitFor(`document.body.innerText.includes('Неверный email или пароль')`, 5000, 'login error');
  check('вход: неверный пароль → русское сообщение об ошибке', true);
  await fill('#auth-password', 'secret123');
  await clickText('Войти');
  await waitFor(`document.body.innerText.includes('Обзор') && document.body.innerText.includes('Семья Ивановых')`, 10000, 'dashboard after login');
  check('вход: контекст семьи восстановлен (операции на месте)', mock.db.transactions.length === 5);

  // ---- 9. Service worker + offline reload ----
  const swState = await evalJs(`(async () => { if (!('serviceWorker' in navigator)) return { supported: false }; const reg = await navigator.serviceWorker.ready; await new Promise((r) => setTimeout(r, 300)); return { supported: true, scope: reg.scope, active: !!reg.active, controller: !!navigator.serviceWorker.controller }; })()`);
  check('pwa: service worker зарегистрирован, scope = /buh-uchet/, активен', swState.supported && swState.scope.endsWith(BASE_PATH) && swState.active, JSON.stringify(swState));
  // online reload: SW intercepts and caches the shell assets
  await cdp.send('Page.reload', { ignoreCache: false });
  await waitFor(`document.body.innerText.includes('Обзор')`, 10000, 'dashboard after online reload');
  const cacheInfo = await evalJs(`(async () => { const keys = await caches.keys(); const c = await caches.open(keys[0]); const reqs = await c.keys(); return { keys, urls: reqs.map((r) => new URL(r.url).pathname) }; })()`);
  check('pwa: SW закешировал оболочку (index.html + hashed js/css + иконки)', cacheInfo.urls.includes(BASE_PATH) || cacheInfo.urls.includes(`${BASE_PATH}index.html`) ? cacheInfo.urls.some((u) => u.endsWith('.js')) && cacheInfo.urls.some((u) => u.endsWith('.css')) : false, JSON.stringify(cacheInfo));
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await cdp.send('Page.reload', { ignoreCache: false });
  // оболочка из кеша SW загружается; без сети контекст семьи не получить → экран ошибки с кнопкой «Повторить»
  await waitFor(`document.body.innerText.includes('Не удалось загрузить данные')`, 10000, 'offline error state');
  const offlineText = await bodyText();
  check('pwa: офлайн-перезагрузка поднимает оболочку из кеша SW и показывает понятный экран ошибки (не страницу Chrome)', offlineText.includes('Не удалось загрузить данные') && offlineText.includes('Повторить') && offlineText.includes('Проверьте подключение'), offlineText.slice(0, 300));
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await clickText('Повторить');
  await waitFor(`document.body.innerText.includes('Обзор') && document.body.innerText.includes('Семья Ивановых')`, 10000, 'online retry');
  check('офлайн → онлайн: кнопка «Повторить» восстанавливает приложение', true);

  // ---- 10. Desktop viewport: no overflow, nav switch ----
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await waitFor(`document.querySelector('.desktop-nav')`, 3000, 'desktop nav');
  await sleep(200);
  const ovDesk = await overflow();
  check('desktop: нет горизонтального переполнения (1280px)', ovDesk.sw <= ovDesk.iw, JSON.stringify(ovDesk));
  check('desktop: боковая/верхняя навигация видима, нижний таб-бар скрыт', await evalJs(`(() => { const d = document.querySelector('.desktop-nav'); const b = document.querySelector('.bottom-nav'); return d && b && getComputedStyle(d).display === 'flex' && getComputedStyle(b).display === 'none'; })()`));
  await shot('10-desktop');

  // ---- 11. Network / console hygiene ----
  check('сеть: нет запросов на внешние домены (без CDN/шрифтов)', externalRequests.length === 0, externalRequests.join(', '));
  check('mock: нет необработанных API-запросов', mock.db.unexpected.length === 0, mock.db.unexpected.join('; '));
  check('консоль: нет JS-исключений', pageExceptions.length === 0, pageExceptions.join(' | '));
  const relevantConsole = consoleErrors.filter((e) => !/favicon/.test(e));
  check('консоль: нет ошибок/предупреждений (кроме допустимых)', relevantConsole.length === 0, relevantConsole.join(' | '));
  check('статика: все запросы к /buh-uchet/ вернули 200', stat.log.every((l) => l.status === 200), JSON.stringify(stat.log.filter((l) => l.status !== 200)));

  cdp.close();
  chrome.proc.kill('SIGKILL');
  stat.server.close();
  mock.server.close();
  try { rmSync(chrome.userDir, { recursive: true, force: true }); } catch { /* ignore */ }
  if (process.env.KEEP_ARTIFACTS === '1') {
    const keepDir = join(APP_DIR, 'tests', 'e2e', 'artifacts');
    mkdirSync(keepDir, { recursive: true });
    for (const f of ['01-auth-light.png', '02-auth-dark.png', '03-dashboard-empty.png', '04-add-expense.png', '05-transactions.png', '06-reports.png', '07-import-preview.png', '08-import-result.png', '09-settings.png', '10-desktop.png']) {
      if (existsSync(join(artifacts, f))) writeFileSync(join(keepDir, f), readFileSync(join(artifacts, f)));
    }
    console.log(`screenshots saved to ${keepDir}`);
  }
  try { rmSync(artifacts, { recursive: true, force: true }); } catch { /* ignore */ }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) {
    console.log('FAILED:');
    for (const f of failed) console.log(` - ${f.name}${f.detail ? `: ${f.detail}` : ''}`);
    process.exitCode = 1;
  }
}

main()
  .then(() => { runCleanup(); process.exit(process.exitCode || 0); })
  .catch((err) => {
    console.error('SMOKE CRASHED:', err);
    try {
      const keepDir = join(APP_DIR, 'tests', 'e2e', 'artifacts');
      mkdirSync(keepDir, { recursive: true });
    } catch { /* ignore */ }
    runCleanup();
    process.exit(1);
  });
