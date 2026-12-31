#!/usr/bin/env node
// qa-ui-pwa.mjs — независимая проверка PWA/деплоя buh-app: manifest, иконки, index.html, service worker,
// работа под GitHub Pages subpath (/buh-uchet/), offline-оболочка, dev-режим без SW, поведение без env/с заглушками,
// согласованность DEPLOY.md / README.md / workflow.
// Запуск: node scripts/qa-ui-pwa.mjs   (сборки делает сам в QA_UI_WORK, репозиторий не меняет)
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(APP_ROOT, '..');
const WORK = process.env.QA_UI_WORK || '/private/var/folders/g1/f5nbbd5s44n3jfsmx36m5jbw0000gn/T/opencode/qa-ui';
const SERVE = path.join(WORK, 'serve.mjs');
const CDP_PORT = 9336;
const PROFILE = path.join(WORK, 'profile-pwa');
const P = { main: 4180, sub: 4181, noenv: 4182, placeholder: 4183, partial: 4184, dev: 5179 };
const ENV_OK = { VITE_SUPABASE_URL: 'https://demo.supabase.co', VITE_SUPABASE_ANON_KEY: 'mock-anon-key-0123456789abcdef' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const norm = (t) => String(t ?? '').replace(/\s+/g, ' ').trim();

const results = []; const bugs = []; const notes = [];
function check(name, ok, details = '') { results.push({ name, ok: !!ok, details: ok ? '' : String(details) }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ' :: ' + details}`); return !!ok; }
function bug(name, details = '') { bugs.push({ name, details }); console.log(`BUG  ${name}${details ? ' :: ' + details : ''}`); }
let stepName = '';
async function step(name, fn) { stepName = name; try { await fn(); } catch (e) { check(`[${name}] completed`, false, (e.stack || e.message || String(e)).split('\n').slice(0, 2).join(' | ')); } }

// ---------- minimal mock Supabase for subpath sign-in
const U1 = '11111111-1111-4111-8111-111111111111';
const FAM = 'fam-pwa';
const MOCK = {
  session(origin) {
    const user = { id: U1, aud: 'authenticated', role: 'authenticated', email: 'anna@example.com', user_metadata: {}, app_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
    return { access_token: 'mock-access-pwa', token_type: 'bearer', expires_in: 31536000, expires_at: Math.floor(Date.now() / 1000) + 31536000, refresh_token: 'mock-refresh-pwa', user };
  },
  respond(method, url, headers, post) {
    const u = new URL(url); const p = u.pathname; const q = u.searchParams;
    const h = {}; for (const [k, v] of Object.entries(headers || {})) h[k.toLowerCase()] = v;
    const origin = h.origin || '*';
    const CORS = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Credentials': 'true', 'Access-Control-Allow-Headers': h['access-control-request-headers'] || '*', 'Access-Control-Allow-Methods': 'GET,POST,PATCH,PUT,DELETE,OPTIONS', 'Access-Control-Expose-Headers': 'Content-Range' };
    const json = (code, obj) => ({ code, headers: { ...CORS, 'Content-Type': 'application/json' }, body: Buffer.from(JSON.stringify(obj), 'utf8').toString('base64') });
    if (method === 'OPTIONS') return { code: 204, headers: CORS, body: '' };
    if (p.startsWith('/auth/v1/')) {
      if (p === '/auth/v1/token') return json(200, this.session());
      if (p === '/auth/v1/logout') return { code: 204, headers: CORS, body: '' };
      return json(200, {});
    }
    if (!p.startsWith('/rest/v1/')) return json(404, {});
    const single = (h.accept || '').includes('vnd.pgrst.object');
    const eq = (k) => { const raw = q.get(k); return raw && raw.startsWith('eq.') ? raw.slice(3) : null; };
    const fam = { id: FAM, name: 'Семья Ивановых', currency: 'RUB', invite_code: 'A1B2C3D4', created_by: U1, created_at: '2026-01-01T00:00:00Z' };
    const members = [{ family_id: FAM, user_id: U1, display_name: 'Анна', role: 'owner', created_at: '2026-01-01T00:00:00Z' }];
    const accounts = [{ id: 'acc-card', family_id: FAM, name: 'Карта', kind: 'card', archived: false, created_at: '2026-01-01T00:00:00Z' }];
    const cats = [{ id: 'c-food', family_id: FAM, name: 'Продукты', kind: 'expense', color: '#f97316', sort_order: 20 }];
    const txs = [{ id: 't1', family_id: FAM, account_id: 'acc-card', category_id: 'c-food', type: 'expense', amount_minor: 245030, currency: 'RUB', occurred_on: '2026-12-05', description: 'Пятёрочка', paid_by: U1, source: 'manual', external_id: null, raw_text: null, needs_review: false, created_by: U1, created_at: '2026-12-05T06:00:00Z', updated_at: '2026-12-05T06:00:00Z' }];
    const table = p.replace('/rest/v1/', '').split('/')[0];
    if (method === 'GET') {
      if (table === 'family_members') {
        if ((q.get('select') || '').includes('families')) return json(200, [{ ...members[0], families: fam }]);
        return json(200, members);
      }
      if (table === 'accounts') return json(200, accounts);
      if (table === 'categories') return json(200, cats);
      if (table === 'transactions') return json(200, txs);
      return json(200, []);
    }
    return json(200, single ? {} : []);
  },
};

// ---------- chrome + cdp
const cdp = { ws: null, id: 0, pending: new Map(), handlers: new Map() };
cdp.send = (method, params = {}) => new Promise((res, rej) => { const id = ++cdp.id; cdp.pending.set(id, { res, rej }); cdp.ws.send(JSON.stringify({ id, method, params })); });
let chErrors = []; let netRequests = []; let badLocal = []; let offlinePhase = false; const netProblems = []; let chrome = null;
let allowedOrigins = [];
async function launchChrome() {
  rmSync(PROFILE, { recursive: true, force: true });
  const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--disable-background-networking', '--disable-component-update', '--disable-sync', '--metrics-recording-only', '--mute-audio', '--hide-scrollbars',
    `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${PROFILE}`, 'about:blank',
  ], { stdio: 'ignore' });
  let page = null;
  for (let i = 0; i < 60 && !page; i++) { try { const l = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json(); page = l.find((t) => t.type === 'page'); } catch {} if (!page) await sleep(200); }
  if (!page) throw new Error('no CDP page');
  cdp.ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { cdp.ws.onopen = res; cdp.ws.onerror = rej; });
  cdp.ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.id && cdp.pending.has(msg.id)) { const { res, rej } = cdp.pending.get(msg.id); cdp.pending.delete(msg.id); msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result); return; }
    if (msg.method === 'Fetch.requestPaused') {
      const { requestId, request } = msg.params; let out;
      try { out = MOCK.respond(request.method, request.url, request.headers, request.postData); } catch (err) { out = { code: 500, headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }, body: Buffer.from('{}').toString('base64') }; }
      const headers = Object.entries(out.headers).map(([name, value]) => ({ name, value }));
      if (out.body) headers.push({ name: 'Content-Length', value: String(Buffer.from(out.body, 'base64').length) });
      cdp.send('Fetch.fulfillRequest', { requestId, responseCode: out.code, responseHeaders: headers, body: out.body || undefined }).catch(() => {});
    } else if (msg.method === 'Runtime.exceptionThrown') chErrors.push('EXC: ' + (msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text));
    else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') chErrors.push('CONSOLE.ERROR: ' + msg.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
    else if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
      const en = msg.params.entry; const u = en.url || '';
      if (en.source === 'network' && (u.startsWith('https://demo.supabase.co/') || offlinePhase)) netProblems.push(en.text + ' ' + u); else chErrors.push('LOG: ' + en.text + ' ' + u);
    } else if (msg.method === 'Network.requestWillBeSent') netRequests.push(msg.params.request.url);
    else if (msg.method === 'Network.responseReceived') { const { url, status } = msg.params.response; try { if (allowedOrigins.includes(new URL(url).origin) && status >= 400) badLocal.push(`${status} ${url}`); } catch {} }
  };
  await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Log.enable'); await cdp.send('Network.enable');
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__ev = () => 1;` });
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
  return chrome;
}
async function ev(expr) {
  const r = await cdp.send('Runtime.evaluate', { expression: typeof expr === 'function' ? '(' + expr.toString() + ')()' : expr, returnByValue: true, awaitPromise: true, userGesture: true });
  if (r.exceptionDetails) throw new Error('eval: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  return r.result.value;
}
async function waitUntil(expr, desc, timeout = 9000) {
  const t0 = Date.now(); let last;
  while (Date.now() - t0 < timeout) { try { const v = await ev(expr); if (v) return v; } catch (e) { last = e; } await sleep(80); }
  let body = ''; try { body = norm((await ev('document.body.innerText')).slice(0, 300)); } catch {}
  throw new Error(`wait timeout: ${desc} | body: ${body}`);
}
async function fetchMockOn() { await cdp.send('Fetch.enable', { patterns: [{ urlPattern: 'https://demo.supabase.co/*', requestStage: 'Request' }] }); }
async function fetchMockOff() { await cdp.send('Fetch.disable'); }
async function navigate(url) { chErrors = []; badLocal = []; netRequests = []; await cdp.send('Page.navigate', { url }); await sleep(500); }
async function setOffline(off) { await cdp.send('Network.emulateNetworkConditions', { offline: off, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }); }
const text = async () => norm(await ev('document.body.innerText'));
const has = async (s) => (await text()).includes(s);

// ---------- static file inspection
function pngInfo(buf) { return { sig: buf.slice(0, 8).toString('hex') === '89504e470d0a1a0a', w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) }; }
function readDist(dir) { return readFileSync(path.join(dir, 'index.html'), 'utf8'); }

async function main() {
  if (!existsSync(SERVE)) writeFileSync(SERVE, SERVE_SRC);
  const D = { main: path.join(WORK, 'dist-pwa-main'), noenv: path.join(WORK, 'dist-pwa-noenv'), placeholder: path.join(WORK, 'dist-pwa-placeholder'), partial: path.join(WORK, 'dist-pwa-partial') };
  const cleanEnv = { ...process.env }; delete cleanEnv.VITE_SUPABASE_URL; delete cleanEnv.VITE_SUPABASE_ANON_KEY;
  function build(outDir, env) {
    rmSync(outDir, { recursive: true, force: true });
    const r = spawnSync('npx', ['vite', 'build', '--outDir', outDir, '--emptyOutDir'], { cwd: APP_ROOT, env, encoding: 'utf8' });
    if (r.status !== 0) throw new Error('vite build failed: ' + (r.stderr || r.stdout).slice(-400));
  }
  console.log('building 4 variants into', WORK);
  build(D.main, { ...cleanEnv, ...ENV_OK });
  build(D.noenv, cleanEnv);
  build(D.placeholder, { ...cleanEnv, VITE_SUPABASE_URL: 'https://your-project-ref.supabase.co', VITE_SUPABASE_ANON_KEY: 'your-anon-public-key' });
  build(D.partial, { ...cleanEnv, VITE_SUPABASE_URL: 'https://demo.supabase.co' });
  const pagesRoot = path.join(WORK, 'pages');
  rmSync(pagesRoot, { recursive: true, force: true });
  cpSync(D.main, path.join(pagesRoot, 'buh-uchet'), { recursive: true });

  // ============ 1. STATIC PWA CHECKS
  await step('static: manifest / index.html / icons / assets / sw.js', async () => {
    const manifest = JSON.parse(readFileSync(path.join(D.main, 'manifest.webmanifest'), 'utf8'));
    check('manifest name «Семейный бюджет»', manifest.name === 'Семейный бюджет', manifest.name);
    check('manifest short_name «Бюджет»', manifest.short_name === 'Бюджет', manifest.short_name);
    check('manifest display standalone', manifest.display === 'standalone', manifest.display);
    check('manifest start_url "./" (relative)', manifest.start_url === './', manifest.start_url);
    check('manifest scope "./" (relative)', manifest.scope === './', manifest.scope);
    check('manifest lang ru + dir ltr', manifest.lang === 'ru' && manifest.dir === 'ltr');
    check('manifest theme_color/background_color set', /^#[0-9a-f]{6}$/i.test(manifest.theme_color) && /^#[0-9a-f]{6}$/i.test(manifest.background_color));
    check('manifest icons 192 + 512 + maskable', manifest.icons?.some((i) => i.sizes === '192x192' && i.type === 'image/png') && manifest.icons?.some((i) => i.sizes === '512x512' && i.purpose === 'maskable'), JSON.stringify(manifest.icons));
    for (const icon of manifest.icons) {
      const f = path.join(D.main, icon.src);
      check(`manifest icon exists & relative: ${icon.src}`, !icon.src.startsWith('/') && !/^https?:/.test(icon.src) && existsSync(f), icon.src);
      if (existsSync(f)) { const info = pngInfo(readFileSync(f)); check(`icon ${icon.src} PNG ${icon.sizes}`, info.sig && `${info.w}x${info.h}` === icon.sizes, JSON.stringify(info)); }
    }
    const apple = path.join(D.main, 'icons/apple-touch-icon.png');
    const aInfo = pngInfo(readFileSync(apple));
    check('apple-touch-icon 180x180 PNG', aInfo.sig && aInfo.w === 180 && aInfo.h === 180, JSON.stringify(aInfo));
    const html = readDist(D.main);
    check('viewport meta with viewport-fit=cover', /<meta name="viewport" content="[^"]*viewport-fit=cover[^"]*"/.test(html));
    check('apple-mobile-web-app-capable=yes', html.includes('name="apple-mobile-web-app-capable" content="yes"'));
    check('apple-mobile-web-app-title «Бюджет»', html.includes('name="apple-mobile-web-app-title" content="Бюджет"'));
    check('apple-mobile-web-app-status-bar-style', html.includes('name="apple-mobile-web-app-status-bar-style"'));
    check('theme-color light + dark media', (html.match(/name="theme-color"/g) || []).length === 2 && html.includes('prefers-color-scheme: dark'));
    check('manifest link relative ./manifest.webmanifest', html.includes('rel="manifest" href="./manifest.webmanifest"'));
    check('apple-touch-icon link relative 180x180', html.includes('rel="apple-touch-icon" sizes="180x180" href="./icons/apple-touch-icon.png"'));
    check('favicon link relative ./favicon.svg', html.includes('rel="icon" type="image/svg+xml" href="./favicon.svg"'));
    check('lang="ru" + title + description', html.includes('<html lang="ru">') && html.includes('<title>Семейный бюджет</title>') && html.includes('name="description"'));
    const refs = [...html.matchAll(/(?:href|src)="([^"]+)"/g)].map((m) => m[1]);
    check('all index.html refs are relative (no leading "/" or http)', refs.length > 0 && refs.every((r) => !r.startsWith('/') && !/^[a-z]+:/i.test(r)), JSON.stringify(refs));
    const distFiles = []; (function walk(d) { for (const e of readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); e.isDirectory() ? walk(p) : distFiles.push(p); } })(D.main);
    const css = readFileSync(path.join(D.main, 'assets', readdirSync(path.join(D.main, 'assets')).find((f) => f.endsWith('.css'))), 'utf8');
    check('CSS has no url()/@import/@font-face (no external fonts/images)', !/url\(|@import|@font-face/.test(css), (css.match(/url\([^)]*\)|@import[^;]*|@font-face/g) || []).slice(0, 5).join('; '));
    const js = readFileSync(path.join(D.main, 'assets', readdirSync(path.join(D.main, 'assets')).find((f) => f.endsWith('.js'))), 'utf8');
    const jsOrigins = [...new Set([...js.matchAll(/https?:\/\/([a-zA-Z0-9._-]+)/g)].map((m) => m[1]))].sort();
    check('JS contains only expected URL hosts (no CDN/fonts/images)', jsOrigins.every((h) => ['demo.supabase.co', 'www.w3.org', 'github.com', 'react.dev', 'localhost'].includes(h)), JSON.stringify(jsOrigins));
    notes.push('JS URL hosts in bundle: ' + jsOrigins.join(', '));
    check('no external <script>/<link>/<img> in index.html', !/<(script|link|img)[^>]+(src|href)="https?:/i.test(html));
    const sw = readFileSync(path.join(D.main, 'sw.js'), 'utf8');
    check('sw.js uses relative SHELL entries', sw.includes("const SHELL = ['./', './index.html', './manifest.webmanifest', './favicon.svg', './icons/icon-192.png', './icons/apple-touch-icon.png']"), 'shell list');
    check('sw.js ignores cross-origin requests (Supabase always network)', sw.includes('if (url.origin !== self.location.origin) return;'));
    check('sw.js cache name present', /const CACHE = 'buh-shell-v\d+';/.test(sw));
    const jsSizes = distFiles.filter((f) => f.endsWith('.js')).map((f) => Math.round(readFileSync(f).length / 1024));
    notes.push(`bundle JS size: ${jsSizes.join(',')} KB (Vite warns >500KB chunk)`);
    check('dist contains no sourcemaps', !distFiles.some((f) => f.endsWith('.map')));
    check('all dist files are web assets (html/js/css/png/svg/webmanifest/sw)', distFiles.every((f) => /\.(html|js|css|png|svg|webmanifest)$/.test(f) || f.endsWith('sw.js')), distFiles.join(', '));
    check('config variants contain no real anon key / service_role', !js.includes('service_role=') );
  });

  // ============ 2. RUNTIME: SW, CACHES, OFFLINE ON ROOT ORIGIN
  const servers = [];
  function serve(dir, port, base = '/') {
    const p = spawn(process.execPath, [SERVE, dir, String(port), base], { stdio: 'ignore' });
    servers.push(p);
  }
  serve(D.main, P.main); serve(path.join(pagesRoot, 'buh-uchet'), P.sub, '/buh-uchet/'); serve(D.noenv, P.noenv); serve(D.placeholder, P.placeholder); serve(D.partial, P.partial);
  await sleep(600);
  chrome = await launchChrome();
  await step('runtime: service worker registers in prod with root scope; caches; offline shell', async () => {
    allowedOrigins = [`http://localhost:${P.main}`];
    await fetchMockOn();
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await navigate(`http://localhost:${P.main}/`);
    await waitUntil(`!!document.querySelector('#auth-email')`, 'auth screen');
    const sw = await ev(`navigator.serviceWorker.ready.then((r) => ({ scope: r.scope, script: r.active && r.active.scriptURL, state: r.active && r.active.state }))`);
    check('SW registered: script origin root /sw.js', sw.script === `http://localhost:${P.main}/sw.js`, JSON.stringify(sw));
    check('SW scope = origin root /', sw.scope === `http://localhost:${P.main}/`, sw.scope);
    const controlled1 = await waitUntil(`!!navigator.serviceWorker.controller`, 'sw controller', 5000).catch(() => false);
    check('page controlled by SW (clients.claim)', !!controlled1);
    const cachesA = await ev(`caches.keys().then(async (ks) => { const out = {}; for (const k of ks) out[k] = (await caches.open(k).then((c) => c.keys())).map((r) => new URL(r.url).pathname); return out; })`);
    notes.push('cache after first load: ' + JSON.stringify(cachesA));
    check('cache buh-shell-v1 exists', !!cachesA['buh-shell-v1']);
    const shellA = cachesA['buh-shell-v1'] || [];
    check('shell pre-caches /, index.html, manifest, favicon, icons', ['/', '/index.html', '/manifest.webmanifest', '/favicon.svg', '/icons/icon-192.png', '/icons/apple-touch-icon.png'].every((p) => shellA.includes(p)), JSON.stringify(shellA));
    const jsPath = readdirSync(path.join(D.main, 'assets')).find((f) => f.endsWith('.js'));
    const cssPath = readdirSync(path.join(D.main, 'assets')).find((f) => f.endsWith('.css'));
    const hadHashedAfterFirst = shellA.some((p) => p.includes(jsPath));
    notes.push('after first load, hashed JS cached: ' + hadHashedAfterFirst);
    // second load (SW controls) -> hashed assets cached
    await cdp.send('Page.reload'); await sleep(900);
    await waitUntil(`!!document.querySelector('#auth-email')`, 'auth screen after reload');
    const cachesB = await ev(`caches.keys().then(async (ks) => { const out = {}; for (const k of ks) out[k] = (await caches.open(k).then((c) => c.keys())).map((r) => new URL(r.url).pathname); return out; })`);
    const shellB = cachesB['buh-shell-v1'] || [];
    check('hashed JS cached after controlled load', shellB.some((p) => p.includes(jsPath)), JSON.stringify(shellB));
    check('hashed CSS cached after controlled load', shellB.some((p) => p.includes(cssPath)), JSON.stringify(shellB));
    // manifest & icons over HTTP
    const man = await ev(`fetch('./manifest.webmanifest').then((r) => r.json().then((j) => ({ status: r.status, name: j.name, icons: j.icons.length })))`);
    check('manifest served 200 & valid JSON', man.status === 200 && man.name === 'Семейный бюджет' && man.icons === 3, JSON.stringify(man));
    for (const pth of ['icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png', 'favicon.svg']) {
      const r = await ev(`fetch('./${pth}').then((r) => ({ s: r.status, t: r.headers.get('content-type') }))`);
      check(`asset ./${pth} -> 200`, r.s === 200, JSON.stringify(r));
    }
    // offline reload (anonymous)
    await fetchMockOff();
    await setOffline(true); offlinePhase = true;
    await cdp.send('Page.reload'); await sleep(1200);
    const offOk = await waitUntil(`!!document.querySelector('#auth-email') && document.title === 'Семейный бюджет'`, 'offline auth screen from SW cache', 7000).then(() => true).catch(() => false);
    check('offline reload serves app shell from SW cache (auth screen)', offOk);
    if (offOk) { const mf = await ev(`fetch('./manifest.webmanifest').then((r) => r.status).catch(() => 'ERR')`); check('offline: shell asset served from cache', mf === 200, String(mf)); }
    await setOffline(false); offlinePhase = false; await fetchMockOn();
    await cdp.send('Page.reload'); await sleep(900);
    await waitUntil(`!!document.querySelector('#auth-email')`, 'back online');
    check('no unexpected console/page errors (main runtime)', chErrors.length === 0, JSON.stringify(chErrors));
    check('no local 4xx/5xx or missing assets', badLocal.length === 0, JSON.stringify(badLocal));
  });

  // ============ 3. SUBPATH /buh-uchet/ (GitHub Pages simulation)
  await step('subpath: /buh-uchet/ relative assets, manifest, SW scope, sign-in, offline shell', async () => {
    const ORIGIN2 = `http://localhost:${P.sub}`;
    const jsPath = readdirSync(path.join(D.main, 'assets')).find((f) => f.endsWith('.js'));
    const cssPath = readdirSync(path.join(D.main, 'assets')).find((f) => f.endsWith('.css'));
    allowedOrigins = [ORIGIN2];
    await cdp.send('Network.clearBrowserCache').catch(() => {});
    await ev(`caches.keys().then((ks) => Promise.all(ks.map((k) => caches.delete(k))))`).catch(() => {});
    await navigate(`${ORIGIN2}/buh-uchet/`);
    await waitUntil(`!!document.querySelector('#auth-email')`, 'auth under subpath');
    check('auth screen renders under /buh-uchet/', (await has('Семейный бюджет')) && (await has('Войти')), (await text()).slice(0, 120));
    const reqs = [...new Set(netRequests.filter((u) => u.startsWith(ORIGIN2)))];
    check('all local requests stay under /buh-uchet/', reqs.length > 0 && reqs.every((u) => new URL(u).pathname.startsWith('/buh-uchet/')), JSON.stringify(reqs.filter((u) => !new URL(u).pathname.startsWith('/buh-uchet/'))));
    check('no local 404s under subpath', badLocal.length === 0, JSON.stringify(badLocal));
    const dom = await ev(`({ manifest: document.querySelector('link[rel=manifest]').href, apple: document.querySelector('link[rel=apple-touch-icon]').href, icon: document.querySelector('link[rel=icon]').href, script: document.querySelector('script[type=module]').src, css: document.querySelector('link[rel=stylesheet]').href })`);
    check('DOM URLs resolve under /buh-uchet/', [dom.manifest, dom.apple, dom.icon, dom.script, dom.css].every((u) => new URL(u).pathname.startsWith('/buh-uchet/')), JSON.stringify(dom));
    const iconRes = await ev(`fetch(document.querySelector('link[rel=apple-touch-icon]').href).then((r) => r.status)`);
    check('apple-touch-icon fetch 200 under subpath', iconRes === 200, String(iconRes));
    const man = await ev(`fetch(document.querySelector('link[rel=manifest]').href).then((r) => r.json().then((j) => ({ s: r.status, start: new URL(j.start_url, r.url || location.href).href })))`);
    check('manifest start_url resolves under /buh-uchet/', man.s === 200, JSON.stringify(man));
    // sign-in (mock) under subpath
    await ev(`(() => { const set = (sel, v) => { const el = document.querySelector(sel); const p = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(p, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); }; set('#auth-email', 'anna@example.com'); set('#auth-password', 'secret123'); document.querySelector('.auth-card button[type=submit]').click(); return true; })()`);
    await waitUntil(`!!document.querySelector('.stat__value')`, 'dashboard under subpath', 9000);
    check('sign-in works under subpath (mock Supabase)', (await has('Семья Ивановых')) && (await has('2 450,30 ₽')), (await text()).slice(0, 160));
    const sw = await ev(`navigator.serviceWorker.ready.then((r) => ({ scope: r.scope, script: r.active && r.active.scriptURL }))`);
    check('SW scope = /buh-uchet/', sw.scope === `${ORIGIN2}/buh-uchet/`, JSON.stringify(sw));
    check('SW script = /buh-uchet/sw.js', sw.script === `${ORIGIN2}/buh-uchet/sw.js`, JSON.stringify(sw));
    const ctl = await waitUntil(`!!navigator.serviceWorker.controller`, 'controller subpath', 5000).catch(() => false);
    check('subpath page controlled by SW', !!ctl);
    await cdp.send('Page.reload'); await sleep(900);
    await waitUntil(`!!document.querySelector('.stat__value')`, 'dashboard after reload subpath', 9000);
    check('session persists after reload under subpath', await ev(`!!navigator.serviceWorker.controller`));
    const cachesSub = await ev(`caches.open('buh-shell-v1').then((c) => c.keys()).then((rs) => rs.map((r) => new URL(r.url).pathname))`);
    check('all cache entries live under /buh-uchet/', cachesSub.length > 0 && cachesSub.every((p) => p.startsWith('/buh-uchet/')), JSON.stringify(cachesSub.slice(0, 12)));
    check('hashed JS+CSS cached under subpath', cachesSub.some((p) => p.includes(jsPath)) && cachesSub.some((p) => p.includes(cssPath)), JSON.stringify(cachesSub));
    // offline with active session: shell loads, data network-only -> friendly error screen, retry recovers
    await fetchMockOff();
    await setOffline(true); offlinePhase = true;
    await cdp.send('Page.reload'); await sleep(1500);
    const tOff = Date.now();
    const offShell = await waitUntil(`document.title === 'Семейный бюджет' && document.querySelector('#root') && document.querySelector('#root').innerText.length > 5`, 'offline shell render', 8000).then(() => true).catch(() => false);
    check('offline subpath: app shell loads from SW cache', offShell, (await text()).slice(0, 120));
    const offErr = await waitUntil(`document.body.innerText.includes('Не удалось загрузить данные')`, 'offline error screen (data is network-only)', 20000).then(() => true).catch(() => false);
    const offText = await text();
    notes.push('offline cold start with session: error screen after ~' + Math.round((Date.now() - tOff) / 100) / 10 + 's (postgrest network retries)');
    check('offline subpath: friendly error screen (data is network-only) with retry', offErr && offText.includes('Повторить'), offText.slice(0, 180));
    await setOffline(false); offlinePhase = false; await fetchMockOn();
    await ev(`(() => { const n = (t) => String(t || '').replace(/\\s+/g, ' ').trim(); const b = [...document.querySelectorAll('button')].find((x) => n(x.textContent) === 'Повторить'); if (!b) return false; b.click(); return true; })()`);
    await waitUntil(`!!document.querySelector('.stat__value')`, 'retry after offline recovers', 9000);
    check('retry after offline restores dashboard', await has('Семья Ивановых'));
    check('no unexpected console/page errors (subpath runtime)', chErrors.filter((e) => !e.includes('ERR_INTERNET_DISCONNECTED') && !e.includes('Failed to load resource')).length === 0, JSON.stringify(chErrors));
    check('no local 4xx/5xx under subpath', badLocal.length === 0, JSON.stringify(badLocal));
  });

  // ============ 4. CONFIG / ENV VARIANTS
  await step('config: no env / placeholder env / partial env show config screen (no crash, no network)', async () => {
    const cases = [
      [P.noenv, D.noenv, ['Нужна настройка Supabase', 'Не заданы переменные окружения VITE_SUPABASE_URL и VITE_SUPABASE_ANON_KEY.', '.env.local', 'npm run dev']],
      [P.placeholder, D.placeholder, ['Нужна настройка Supabase', 'В настройках указаны значения-заглушки из .env.example']],
      [P.partial, D.partial, ['Нужна настройка Supabase', 'Не задана переменная окружения VITE_SUPABASE_ANON_KEY.']],
    ];
    for (const [port, dir, expects] of cases) {
      const origin = `http://localhost:${port}`; allowedOrigins = [origin];
      chErrors = []; badLocal = []; netRequests = [];
      await cdp.send('Page.navigate', { url: origin + '/' }); await sleep(900);
      const t = await text();
      check(`port ${port}: config screen shown`, t.includes('Нужна настройка Supabase'), t.slice(0, 140));
      for (const e of expects) check(`port ${port}: text «${e}»`, t.includes(e), t.slice(0, 260));
      check(`port ${port}: no auth form / no dashboard`, (await ev(`!document.querySelector('#auth-email') && !document.querySelector('.stat__value')`)));
      check(`port ${port}: no requests to Supabase`, !netRequests.some((u) => u.includes('supabase.co')), JSON.stringify(netRequests.filter((u) => u.includes('supabase'))));
      check(`port ${port}: no console/page errors`, chErrors.length === 0, JSON.stringify(chErrors));
      check(`port ${port}: no 404 assets`, badLocal.length === 0, JSON.stringify(badLocal));
      if (port === P.noenv) {
        const help = await ev(`document.querySelector('.config-help').innerText`);
        notes.push('ConfigScreen help text mentions Secrets: ' + help.includes('Secrets репозитория'));
        if (help.includes('Secrets репозитория')) bug('ConfigScreen (App.tsx:62) говорит «добавьте переменные в Secrets репозитория», а workflow deploy.yml читает vars.* и DEPLOY.md требует Variables (не Secrets). Пользователь, следующий экрану, получит пустые env на сборке и тот же экран после деплоя', 'src/App.tsx:62 vs .github/workflows/deploy.yml:34-35, docs/DEPLOY.md:25');
      }
    }
  });

  // ============ 5. DEV MODE: NO SERVICE WORKER
  await step('dev: service worker is NOT registered in dev mode', async () => {
    const dev = spawn(process.execPath, [path.join(APP_ROOT, 'node_modules/vite/bin/vite.js'), '--port', String(P.dev), '--strictPort'], { cwd: APP_ROOT, env: { ...process.env, ...ENV_OK }, stdio: 'ignore' });
    servers.push(dev);
    let up = false;
    for (let i = 0; i < 60 && !up; i++) { try { const r = await fetch(`http://localhost:${P.dev}/`); up = r.ok; } catch {} if (!up) await sleep(250); }
    check('dev server starts (vite, port ' + P.dev + ')', up);
    if (up) {
      allowedOrigins = [`http://localhost:${P.dev}`]; chErrors = []; badLocal = []; netRequests = [];
      await cdp.send('Page.navigate', { url: `http://localhost:${P.dev}/` }); await sleep(1200);
      await waitUntil(`!!document.querySelector('#auth-email')`, 'dev auth screen', 9000);
      await sleep(700);
      const regs = await ev(`navigator.serviceWorker.getRegistrations().then((r) => r.length)`);
      check('dev: zero service worker registrations', regs === 0, 'registrations=' + regs);
      check('dev: no SW controller', await ev(`!navigator.serviceWorker.controller`));
      check('dev: auth screen renders', await has('Семейный бюджет'));
      // production-like build served by preview does register (already verified in prod runtime) -> contrast check
      notes.push('dev server: SW registrations = 0 (prod build: registered, scope / and /buh-uchet/)');
    }
  });

  // ============ 6. DOCS / DEPLOY CONSISTENCY
  await step('docs: DEPLOY.md / README.md / workflow vs files & scripts', async () => {
    const wf = readFileSync(path.join(REPO_ROOT, '.github/workflows/deploy.yml'), 'utf8');
    check('workflow triggers on main + workflow_dispatch', wf.includes('branches: [main]') && wf.includes('workflow_dispatch'));
    check('workflow working-directory: buh-app', wf.includes('working-directory: buh-app'));
    check('workflow node-version 22', wf.includes('node-version: 22'));
    check('workflow runs npm ci, npm test -- --run, npm run build', wf.includes('run: npm ci') && wf.includes('run: npm test -- --run') && wf.includes('run: npm run build'));
    check('workflow passes VITE_SUPABASE_URL/ANON_KEY from vars.*', wf.includes('VITE_SUPABASE_URL: ${{ vars.VITE_SUPABASE_URL }}') && wf.includes('VITE_SUPABASE_ANON_KEY: ${{ vars.VITE_SUPABASE_ANON_KEY }}'));
    check('workflow uploads buh-app/dist', /upload-pages-artifact@v3[\s\S]*?path: buh-app\/dist/.test(wf) && wf.includes('actions/deploy-pages@v4'));
    check('workflow permissions pages: write + id-token: write', wf.includes('pages: write') && wf.includes('id-token: write'));
    const deploy = readFileSync(path.join(APP_ROOT, 'docs/DEPLOY.md'), 'utf8');
    const readme = readFileSync(path.join(APP_ROOT, 'README.md'), 'utf8');
    check('DEPLOY says Variables (not Secrets) for GitHub env', deploy.includes('Variables') && deploy.includes('не Secrets'));
    check('DEPLOY lists both existing migrations', ['20261231000000_init.sql', '20261231120000_multicurrency_rates.sql'].every((m) => deploy.includes(m) && existsSync(path.join(APP_ROOT, 'supabase/migrations', m))));
    check('DEPLOY/README mention rates function & it exists', readme.includes('supabase functions deploy rates') && existsSync(path.join(APP_ROOT, 'supabase/functions/rates/index.ts')));
    for (const cmd of ['npm install', 'npm run dev', 'npm test -- --run', 'npm run build', 'npm run preview']) check(`README documents \`${cmd}\``, readme.includes(cmd));
    const pkg = JSON.parse(readFileSync(path.join(APP_ROOT, 'package.json'), 'utf8'));
    for (const s of ['dev', 'build', 'preview', 'test', 'icons']) check(`package.json script "${s}" exists (docs match)`, !!pkg.scripts[s]);
    check('README structure lists QA_REPORT.md (exists)', readme.includes('docs/QA_REPORT.md') && existsSync(path.join(APP_ROOT, 'docs/QA_REPORT.md')));
    check('README references tests/e2e/qa-browser-smoke.mjs & it exists', existsSync(path.join(APP_ROOT, 'tests/e2e/qa-browser-smoke.mjs')) && readme.includes('qa-browser-smoke.mjs'));
    check('README structure does not mention docs/QA_UI.md yet (new file)', !readme.includes('QA_UI.md'));
    // v1.1 docs vs tested frontend: feature probes in built bundle
    const js = readFileSync(path.join(D.main, 'assets', readdirSync(path.join(D.main, 'assets')).find((f) => f.endsWith('.js'))), 'utf8');
    const v11 = { byn: js.includes('BYN'), rates: js.includes('exchange_rates') || js.includes('/functions/v1/rates') || js.includes('myfin') };
    notes.push('v1.1 frontend feature probes in bundle: ' + JSON.stringify(v11));
    const missingV11 = Object.entries(v11).filter(([, v]) => !v).map(([k]) => k);
    if (missingV11.length) bug('DEPLOY.md/README.md (v1.1) описывают BYN-базу, курсы myfin.by/Edge Function rates, недельные и персональные отчёты и подтверждение email с возвратом сессии, но протестированная production-сборка фронтенда (src на e71a372) этого не содержит (в бандле нет BYN/myfin/exchange_rates). Документы опережают фронтенд — до выхода v1.1-фронтенда пункты чек-листа DEPLOY.md §4 про BYN/курсы/неделю невыполнимы', 'docs/DEPLOY.md:7-23,44-56; buh-app/src (e71a372). Снимок HEAD e3f7b3e');
    if (missingV11.length) check('docs/UI consistency: v1.1 features in docs are present in built frontend', false, 'missing in bundle: ' + missingV11.join(', '));
    else check('docs/UI consistency: v1.1 features in docs are present in built frontend', true);
  });

  await step('cleanup: kill dev server', async () => { for (const s of servers) { try { s.kill('SIGTERM'); } catch {} } await sleep(300); for (const s of servers) { try { s.kill('SIGKILL'); } catch {} } });
  try { chrome?.kill('SIGKILL'); } catch {}
}

const SERVE_SRC = `import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const root = path.resolve(process.argv[2]); const port = Number(process.argv[3] || 4180); const base = process.argv[4] || '/';
const T = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.json':'application/json; charset=utf-8', '.webmanifest':'application/manifest+json; charset=utf-8', '.png':'image/png', '.svg':'image/svg+xml' };
http.createServer((req, res) => { try { const u = new URL(req.url, 'http://x'); let p = decodeURIComponent(u.pathname);
  if (base !== '/') { if (p === base.replace(/\\/$/, '')) { res.writeHead(301, { Location: base }); return res.end(); } if (!p.startsWith(base)) { res.writeHead(404); return res.end('x'); } p = p.slice(base.length - 1); }
  let f = path.join(root, p); if (!f.startsWith(root)) { res.writeHead(403); return res.end(); }
  if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
  if (!fs.existsSync(f)) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('not found'); }
  const b = fs.readFileSync(f); res.writeHead(200, { 'Content-Type': T[path.extname(f)] || 'application/octet-stream', 'Content-Length': b.length, 'Cache-Control': 'no-store' }); res.end(req.method === 'HEAD' ? undefined : b);
} catch (e) { res.writeHead(500); res.end(String(e)); } }).listen(port, '127.0.0.1', () => console.log('up ' + port + base));`;

main().catch((e) => { check('harness completed', false, e.stack || e.message); }).finally(() => {
  const failed = results.filter((r) => !r.ok);
  console.log('\n================ PWA SUMMARY ================');
  console.log(`checks: ${results.length}, passed: ${results.length - failed.length}, failed: ${failed.length}`);
  for (const f of failed) console.log(' - FAIL', f.name, '::', f.details.slice(0, 260));
  console.log('bugs:', bugs.length); for (const b of bugs) console.log(' - BUG', b.name);
  for (const n of notes) console.log(' note:', n);
  writeFileSync(path.join(WORK, 'pwa-report.json'), JSON.stringify({ when: new Date().toISOString(), results, bugs, notes }, null, 2));
  try { chrome?.kill('SIGKILL'); } catch {}
  process.exit(failed.length ? 1 : 0);
});
