/**
 * QA v1.1 browser smoke (optional, no extra dependencies): production build at a GitHub-Pages-like
 * subpath /buh-uchet/ against a local MOCK Supabase (Auth + PostgREST subset + Edge Function `rates`)
 * driven by headless Chrome via CDP.
 *
 * Covers v1.1 (ARCHITECTURE §8):
 *  - BYN base currency: create_family BYN, BYN expense/income payloads (base_amount_minor/exchange_rate/
 *    rate_date/rate_source), balances in Br;
 *  - myfin.by rates via POST /functions/v1/rates: rates block on dashboard/settings, localStorage cache,
 *    USD/EUR/RUB conversion preview, stored rate on edit without amount/currency change, recalculation
 *    after change, cache fallback with stale notice, foreign currency blocked without rate;
 *  - weekly/member reports (default week, joint + member + «Без автора», 7-day chart, month switch,
 *    CSV export in BYN, month-genitive tooltip UI-01);
 *  - CSV import in BYN with required account and account-scoped external_id (BUG-M2), review counter (UI-02);
 *  - pagination of all transactions (>1000 rows) and 50 000 cap warning;
 *  - auto-session after email confirmation redirect (#access_token ...) (BUG-M3) and emailRedirectTo subpath;
 *  - L6 refresh button, UI-03 Variables text, L5 toast below modal (static CSS check);
 *  - PWA service worker/offline shell, dark theme, no horizontal overflow, no external requests, clean console.
 *
 * It does NOT replace testing against a real Supabase project (Auth/PostgREST/RLS are mocked here).
 *
 * Run:  node tests/e2e/qa-browser-smoke.mjs
 * Env:  CHROME_BIN (default macOS Google Chrome), KEEP_ARTIFACTS=1 to keep screenshots.
 */
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BASE_PATH,
  CHROME_BIN,
  buildApp,
  CDP,
  launchChrome,
  makeClickText,
  makeEval,
  makeFill,
  makeWaitFor,
  sleep,
  startMockSupabase,
  startStaticServer,
} from './qa-v11-mock.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const APP_DIR = resolve(__dirname, '../..');

const SHORT_MONTHS = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const LONG_MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];

function addDaysIso(iso, days) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}
function weekLabel(todayIso) {
  const [y, m, d] = todayIso.split('-').map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const start = addDaysIso(todayIso, -((wd + 6) % 7));
  const end = addDaysIso(start, 6);
  const [y1, m1, d1] = start.split('-').map(Number);
  const [y2, m2, d2] = end.split('-').map(Number);
  const left = `${d1} ${SHORT_MONTHS[m1 - 1]}`;
  const right = `${d2} ${SHORT_MONTHS[m2 - 1]} ${y2}`;
  return y1 === y2 ? `${left} — ${right}` : `${left} ${y1} — ${right}`;
}
function formatMoneyRu(minor, currency = 'BYN') {
  const sym = { BYN: 'Br', USD: '$', EUR: '€', RUB: '₽' }[currency] ?? currency;
  const text = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(minor / 100).replace(/[\u00A0\u202F]/g, ' ').replace(/^-/, '−');
  return `${text} ${sym}`;
}

const results = [];
function check(name, cond, detail = '') {
  results.push({ name, ok: Boolean(cond), detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : detail ? ` — ${String(detail).slice(0, 700)}` : ''}`);
}

async function main() {
  if (!existsSync(CHROME_BIN)) throw new Error(`Chrome not found at ${CHROME_BIN}`);
  const artifacts = mkdtempSync(join(tmpdir(), 'qa-v11-smoke-'));
  const distDir = join(artifacts, 'dist');

  const mock = await startMockSupabase();
  const anna = mock.db.addUser('anna@example.com', 'secret123');
  const apiUrl = `http://127.0.0.1:${mock.port}`;
  console.log(`mock supabase: ${apiUrl}`);

  // 1. production build with env pointing to the mock, into a temp dir (does not touch buh-app/dist)
  buildApp(distDir, apiUrl, APP_DIR);
  const distFiles = ['index.html', 'sw.js', 'manifest.webmanifest', 'favicon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png'];
  check('build: dist содержит index.html, sw.js, manifest и иконки', distFiles.every((f) => existsSync(join(distDir, f))));
  const distIndex = readFileSync(join(distDir, 'index.html'), 'utf8');
  check('build: ассеты index.html относительные (./assets/...)', /src="\.\/assets\//.test(distIndex) && /href="\.\/assets\//.test(distIndex), distIndex.match(/(?:src|href)="[^"]+"/g)?.join(' '));
  const assetDir = join(distDir, 'assets');
  const jsBundle = readdirSync(assetDir).filter((f) => f.endsWith('.js')).map((f) => readFileSync(join(assetDir, f), 'utf8')).join('\n');
  const cssBundle = readdirSync(assetDir).filter((f) => f.endsWith('.css')).map((f) => readFileSync(join(assetDir, f), 'utf8')).join('\n');
  check('build: v1.1 бандл содержит BYN/myfin/weekly-логику и текст UI-03 «Variables»', jsBundle.includes('myfin.by') && jsBundle.includes('BYN') && jsBundle.includes('Итоги недели') && jsBundle.includes('Variables') && jsBundle.includes('vars.VITE_SUPABASE_URL'));
  check('build: L5 тост ниже модалки (z-index 90 < 100), NIT-01 типографский минус в formatMoney', cssBundle.includes('z-index:90') && cssBundle.includes('z-index:100') && jsBundle.includes('\\u2212') || jsBundle.includes('−'));

  const stat = await startStaticServer(distDir);
  const pageUrl = `http://127.0.0.1:${stat.port}${BASE_PATH}`;
  console.log(`static server: ${pageUrl}`);

  const chrome = await launchChrome();
  const cdp = new CDP(chrome.wsUrl);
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

  const evalJs = makeEval(cdp);
  const waitFor = makeWaitFor(evalJs);
  const fill = makeFill(evalJs);
  const clickText = makeClickText(evalJs);
  const clickSel = (sel) => evalJs(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) throw new Error('no element ' + ${JSON.stringify(sel)}); el.click(); return true; })()`);
  const bodyText = () => evalJs(`document.body.innerText`);
  const overflow = () => evalJs(`({ sw: document.documentElement.scrollWidth, iw: window.innerWidth, bw: document.body.scrollWidth })`);
  const shot = async (name) => {
    const r = await cdp.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(artifacts, `${name}.png`), Buffer.from(r.data, 'base64'));
  };
  const apiFind = (method, pathPart, pred = () => true) => mock.db.apiLog.filter((e) => e.method === method && e.path.includes(pathPart) && pred(e));
  const reload = async () => {
    await cdp.send('Page.reload', { ignoreCache: false });
  };
  const waitToastGone = async () => {
    try { await waitFor(`!document.querySelector('.toast')`, 6000, 'toast gone'); } catch { /* ignore */ }
  };
  const modal = `document.querySelector("[role=dialog]")`;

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

  // ---- 2. Auth: signup with email confirmation notice + redirect_to subpath, then login ----
  await clickText('Регистрация');
  await fill('#auth-email', 'confirm@example.com');
  await fill('#auth-password', 'secret123');
  await clickText('Зарегистрироваться');
  await waitFor(`document.body.innerText.includes('Проверьте почту и подтвердите регистрацию')`, 5000, 'signup notice');
  const signupNotice = await bodyText();
  check('auth: регистрация без сессии → «Проверьте почту…» с email и авто-входом по ссылке', signupNotice.includes('confirm@example.com') && signupNotice.includes('вход в приложение выполнится автоматически'));
  const signupLog = mock.db.apiLog.find((e) => e.method === 'SIGNUP_REDIRECT');
  check('auth: signup передаёт emailRedirectTo на подпуть /buh-uchet/ (завершающий слэш)', signupLog && signupLog.body.redirect_to === pageUrl, JSON.stringify(signupLog));
  check('auth: после регистрации без сессии пароль очищен и вкладка «Вход»', (await evalJs(`document.querySelector('#auth-password').value`)) === '' && (await evalJs(`document.querySelector('.auth-card button[type=submit]').textContent.trim()`)) === 'Войти');

  await fill('#auth-email', 'anna@example.com');
  await fill('#auth-password', 'secret123');
  await clickText('Войти');
  await waitFor(`document.querySelector('#ob-family')`, 10000, 'onboarding');
  check('auth: вход → онбординг (семьи ещё нет)', (await bodyText()).includes('Создайте семью или присоединитесь'));
  const ov2 = await overflow();
  check('mobile: нет переполнения на онбординге', ov2.sw <= ov2.iw, JSON.stringify(ov2));

  // ---- 3. Onboarding → create family in BYN + rates loaded ----
  await fill('#ob-family', 'Семья Ивановых');
  await fill('#ob-name', 'Анна');
  await evalJs(`document.querySelector('form button[type=submit]').click()`);
  await waitFor(`document.querySelector('#dash-week-title') && document.body.innerText.includes('Итоги недели')`, 10000, 'dashboard after create');
  const fam = mock.db.families[0];
  const createCall = apiFind('POST', 'rpc/create_family')[0];
  check('онбординг: create_family вызван с p_name/p_display_name; семья создана в BYN', createCall && createCall.body.p_name === 'Семья Ивановых' && createCall.body.p_display_name === 'Анна' && fam.currency === 'BYN', JSON.stringify({ body: createCall?.body, currency: fam?.currency }));
  check('mock: после create_family создано 2 счёта и 16 категорий', mock.db.accounts.length === 2 && mock.db.categories.length === 16);
  const dash0 = await bodyText();
  check('обзор: нулевые итоги в BYN (Br) и блок «Итоги недели»', dash0.includes('0,00 Br') && dash0.includes('Итоги недели') && dash0.includes('Отчёт за неделю'), dash0.slice(0, 400));
  const todayLocal = await evalJs(`(() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0'); })()`);
  const expectedWeekLabel = weekLabel(todayLocal);
  check('обзор: «Итоги недели» показывают текущую неделю Пн–Вс', dash0.includes(expectedWeekLabel), `expected ${expectedWeekLabel}`);
  // rates request
  await waitFor(`document.body.innerText.includes('3,028 Br')`, 8000, 'rates block loaded');
  const ratesCalls = apiFind('POST', '/functions/v1/rates');
  check('курсы: при входе вызвана Edge Function rates (POST, Bearer)', ratesCalls.length >= 1 && /^Bearer\s+/.test(ratesCalls[0].headers.authorization), JSON.stringify(ratesCalls.map((c) => c.headers)));
  const ratesText = await evalJs(`document.querySelector('[aria-labelledby="dash-rates-title"]').innerText`);
  check('курсы: блок показывает USD/EUR/RUB «сдать» и дату/источник myfin.by', ratesText.includes('Курсы валют') && ratesText.includes('1 USD') && ratesText.includes('3,028 Br') && ratesText.includes('1 EUR') && ratesText.includes('3,201 Br') && ratesText.includes('100 RUB') && ratesText.includes('3,4713 Br') && ratesText.includes('на 31.12.2026') && ratesText.includes('myfin.by'), ratesText);
  const cached = await evalJs(`JSON.parse(localStorage.getItem('buh_rates_v1') || 'null')`);
  check('курсы: последний ответ сохранён в localStorage (buh_rates_v1)', cached && cached.data && cached.data.base === 'BYN' && cached.data.date === '2026-12-31' && cached.data.rates.USD.buy === 3.028, JSON.stringify(cached?.data?.date));
  const ov3 = await overflow();
  check('mobile: нет переполнения на обзоре', ov3.sw <= ov3.iw, JSON.stringify(ov3));
  await shot('03-dashboard-empty');

  // ---- 4. Add BYN expense ----
  await clickSel('.bottom-nav__add');
  await waitFor(`document.querySelector('#tx-amount')`, 5000, 'tx modal');
  const txForm0 = await evalJs(`({ date: document.querySelector('#tx-date').value, cat: document.querySelector('#tx-category').value, acc: document.querySelector('#tx-account').value, paid: document.querySelector('#tx-paid-by').value, cur: document.querySelector('#tx-currency').value, curOpts: [...document.querySelector('#tx-currency').options].map((o) => o.value + ':' + o.textContent) })`);
  const cardAcc = mock.db.accounts.find((a) => a.family_id === fam.id && a.kind === 'card');
  check('форма: дефолты — локальная дата, «Карта», текущий пользователь, валюта BYN; валюты BYN/USD/EUR/RUB', txForm0.date === todayLocal && txForm0.acc === cardAcc.id && txForm0.paid === anna.id && txForm0.cur === 'BYN' && txForm0.curOpts.join('|') === 'BYN:BYN (Br)|USD:USD ($)|EUR:EUR (€)|RUB:RUB (₽)', JSON.stringify(txForm0));
  check('форма: для BYN нет предпросмотра курса/пересчёта', (await evalJs(`!!!document.querySelector('.rate-preview')`)));
  const foodCat = mock.db.categories.find((c) => c.family_id === fam.id && c.name === 'Продукты' && c.kind === 'expense');
  await fill('#tx-amount', '1 234,56');
  await fill('#tx-category', foodCat.id);
  await fill('#tx-description', 'Пятёрочка; "акция"');
  await clickText('Добавить', modal);
  await waitFor(`document.querySelector('[role=dialog]') === null`, 5000, 'modal close');
  await waitFor(`document.body.innerText.includes('1 234,56 Br')`, 5000, 'expense in dashboard');
  const bynTx = mock.db.transactions[0];
  check('операция BYN: поля base_* сохранены (amount=base=123456, rate=1, rate_source=base, rate_date=дата операции)', bynTx && bynTx.type === 'expense' && bynTx.amount_minor === 123456 && bynTx.currency === 'BYN' && bynTx.base_currency === 'BYN' && bynTx.base_amount_minor === 123456 && bynTx.exchange_rate === 1 && bynTx.rate_source === 'base' && bynTx.rate_date === todayLocal && bynTx.occurred_on === todayLocal && bynTx.source === 'manual' && bynTx.external_id === null && bynTx.needs_review === false && bynTx.created_by === anna.id && bynTx.paid_by === anna.id && bynTx.category_id === foodCat.id && bynTx.account_id === cardAcc.id, JSON.stringify(bynTx));
  const dash1 = await bodyText();
  check('обзор: расходы 1 234,56 Br, отрицательный баланс с типографским минусом (NIT-01)', dash1.includes('−1 234,56 Br') && !dash1.match(/[^\u2212]-1 234,56 Br/), dash1.slice(0, 500));

  // income
  await clickSel('.bottom-nav__add');
  await waitFor(`document.querySelector('#tx-amount')`, 5000, 'tx modal 2');
  await clickText('Доход', modal);
  const incomeOnly = await evalJs(`(() => { const sel = document.querySelector('#tx-category'); return { value: sel.value, options: [...sel.options].map((o) => o.textContent) }; })()`);
  check('форма: переключение на «Доход» сбрасывает расходную категорию и показывает только доходные', incomeOnly.value === '' && incomeOnly.options.includes('Зарплата') && !incomeOnly.options.includes('Продукты'), JSON.stringify(incomeOnly));
  const salaryCat = mock.db.categories.find((c) => c.family_id === fam.id && c.name === 'Зарплата' && c.kind === 'income');
  await fill('#tx-amount', '50000');
  await fill('#tx-category', salaryCat.id);
  await fill('#tx-description', 'Зарплата за декабрь');
  await clickText('Добавить', modal);
  await waitFor(`document.querySelector('[role=dialog]') === null`, 5000, 'modal close 2');
  await waitFor(`document.body.innerText.includes('50 000,00 Br')`, 5000, 'income in dashboard');
  check('обзор: доходы 50 000,00 Br, баланс 48 765,44 Br', (await bodyText()).includes('48 765,44 Br'), (await bodyText()).slice(0, 400));

  // ---- 5. Foreign currency operations: USD, EUR, RUB ----
  const usdCat = mock.db.categories.find((c) => c.family_id === fam.id && c.name === 'Одежда' && c.kind === 'expense');
  await clickSel('.bottom-nav__add');
  await waitFor(`document.querySelector('#tx-amount')`, 5000, 'modal USD');
  await fill('#tx-currency', 'USD');
  await fill('#tx-amount', '100');
  await waitFor(`document.querySelector('.rate-preview')`, 3000, 'usd preview');
  const usdPreview = await evalJs(`document.querySelector('.rate-preview').innerText`);
  check('USD: предпросмотр ≈ BYN по курсу myfin.by «сдать» на дату', usdPreview.includes('≈ 302,80 Br') && usdPreview.includes('1 USD = 3,028 Br на 31.12.2026 (myfin.by)') && usdPreview.includes('по курсу myfin.by (сдать)'), usdPreview);
  await fill('#tx-category', usdCat.id);
  await fill('#tx-description', 'Покупка в интернете');
  await shot('04-add-expense-usd');
  await clickText('Добавить', modal);
  await waitFor(`document.querySelector('[role=dialog]') === null`, 5000, 'modal close USD');
  const usdTx = mock.db.transactions.find((t) => t.description === 'Покупка в интернете');
  check('USD: сохранены amount 10000, currency USD, exchange_rate 3.028, base_amount_minor 30280, rate_date 2026-12-31, rate_source myfin.by', usdTx && usdTx.amount_minor === 10000 && usdTx.currency === 'USD' && usdTx.base_currency === 'BYN' && usdTx.exchange_rate === 3.028 && usdTx.base_amount_minor === 30280 && usdTx.rate_date === '2026-12-31' && usdTx.rate_source === 'myfin.by', JSON.stringify(usdTx));

  // EUR
  await clickSel('.bottom-nav__add');
  await waitFor(`document.querySelector('#tx-amount')`, 5000, 'modal EUR');
  await fill('#tx-currency', 'EUR');
  await fill('#tx-amount', '50');
  await waitFor(`document.querySelector('.rate-preview').innerText.includes('160,05 Br')`, 3000, 'eur preview');
  const eurPreview = await evalJs(`document.querySelector('.rate-preview').innerText`);
  check('EUR: предпросмотр 50 EUR ≈ 160,05 Br по 3,201', eurPreview.includes('≈ 160,05 Br') && eurPreview.includes('1 EUR = 3,201 Br') && eurPreview.includes('31.12.2026'), eurPreview);
  await fill('#tx-category', usdCat.id);
  await fill('#tx-description', 'Покупка в Польше');
  await clickText('Добавить', modal);
  await waitFor(`document.querySelector('[role=dialog]') === null`, 5000, 'modal close EUR');
  const eurTx = mock.db.transactions.find((t) => t.description === 'Покупка в Польше');
  check('EUR: exchange_rate 3.201, base_amount_minor 16005 (round 5000*3.201)', eurTx && eurTx.currency === 'EUR' && eurTx.amount_minor === 5000 && eurTx.exchange_rate === 3.201 && eurTx.base_amount_minor === 16005 && eurTx.rate_source === 'myfin.by', JSON.stringify(eurTx));

  // RUB (quoted per 100 on myfin.by, normalized to 1 RUB)
  const transportCat = mock.db.categories.find((c) => c.family_id === fam.id && c.name === 'Транспорт' && c.kind === 'expense');
  await clickSel('.bottom-nav__add');
  await waitFor(`document.querySelector('#tx-amount')`, 5000, 'modal RUB');
  await fill('#tx-currency', 'RUB');
  await fill('#tx-amount', '100');
  await waitFor(`document.querySelector('.rate-preview').innerText.includes('3,47 Br')`, 3000, 'rub preview');
  const rubPreview = await evalJs(`document.querySelector('.rate-preview').innerText`);
  check('RUB: предпросмотр 100 RUB ≈ 3,47 Br, строка курса «100 RUB = 3,4713 Br»', rubPreview.includes('≈ 3,47 Br') && rubPreview.includes('100 RUB = 3,4713 Br') && rubPreview.includes('на 31.12.2026 (myfin.by)'), rubPreview);
  await fill('#tx-category', transportCat.id);
  await fill('#tx-description', 'Проезд в метро');
  await clickText('Добавить', modal);
  await waitFor(`document.querySelector('[role=dialog]') === null`, 5000, 'modal close RUB');
  const rubTx = mock.db.transactions.find((t) => t.description === 'Проезд в метро');
  check('RUB: курс за 1 RUB 0.034713, base_amount_minor 347 (round 10000*0.034713)', rubTx && rubTx.currency === 'RUB' && rubTx.amount_minor === 10000 && Math.abs(rubTx.exchange_rate - 0.034713) < 1e-12 && rubTx.base_amount_minor === 347 && rubTx.rate_source === 'myfin.by', JSON.stringify(rubTx));

  // ---- 6. Transactions list: foreign amounts + ≈BYN ----
  await clickText('Операции');
  await waitFor(`document.querySelector('#flt-search')`, 5000, 'transactions page');
  const listText = await bodyText();
  check('операции: найдено 5 операций; иностранные показывают исходную валюту и ≈ BYN', listText.includes('Найдено: 5 операций') && listText.includes('−100,00 $') && listText.includes('≈ 302,80 Br') && listText.includes('−50,00 €') && listText.includes('≈ 160,05 Br') && listText.includes('−100,00 ₽') && listText.includes('≈ 3,47 Br'), listText.slice(0, 900));
  await fill('#flt-search', 'покупка');
  await sleep(120);
  check('операции: поиск по описанию (регистр не важен)', (await bodyText()).includes('Найдено: 2 операции'));
  await fill('#flt-search', '');
  await sleep(100);
  const ov4 = await overflow();
  check('mobile: нет переполнения на операциях', ov4.sw <= ov4.iw, JSON.stringify(ov4));
  await shot('05-transactions');

  // ---- 7. Edit USD tx: keep stored rate when amount/currency unchanged; recalc when changed ----
  await clickText('Обзор');
  await waitFor(`document.querySelector('[aria-labelledby="dash-rates-title"]')`, 5000, 'dashboard');
  // change server rate to 3.100 and refresh via the UI button
  mock.db.rates.rates.USD.buy = 3.1;
  const callsBefore = mock.db.rates.calls.length;
  await clickText('Обновить курс', `document.querySelector('[aria-labelledby="dash-rates-title"]')`);
  await waitFor(`document.querySelector('[aria-labelledby="dash-rates-title"]').innerText.includes('3,10 Br')`, 5000, 'rates refreshed');
  check('курсы: кнопка «Обновить курс» перезапрашивает Edge Function и обновляет значения', mock.db.rates.calls.length === callsBefore + 1);
  await clickText('Операции');
  await waitFor(`document.querySelector('#flt-search')`, 5000, 'transactions page 2');
  await evalJs(`[...document.querySelectorAll('.tx-row__main')].find((b) => b.textContent.includes('Покупка в интернете')).click()`);
  await waitFor(`document.querySelector('#tx-amount')`, 5000, 'edit USD modal');
  const keepPreview = await evalJs(`document.querySelector('.rate-preview').innerText`);
  check('редактирование USD без изменения суммы/валюты: показан сохранённый курс 3,028 и сумма 302,80 Br', keepPreview.includes('Сохранённый курс: 1 USD = 3,028 Br на 31.12.2026 (myfin.by)') && keepPreview.includes('≈ 302,80 Br') && keepPreview.includes('курс сохранится прежним'), keepPreview);
  await fill('#tx-description', 'Покупка в интернете (правка)');
  await clickText('Сохранить', modal);
  await waitFor(`document.querySelector('[role=dialog]') === null`, 5000, 'edit USD closed');
  const patch1 = apiFind('PATCH', 'transactions').pop();
  check('PATCH без изменения суммы/валюты сохраняет старый курс (3.028, base 30280, rate_date 31.12.2026)', patch1 && patch1.body.currency === 'USD' && patch1.body.amount_minor === 10000 && patch1.body.exchange_rate === 3.028 && patch1.body.base_amount_minor === 30280 && patch1.body.rate_date === '2026-12-31' && patch1.body.rate_source === 'myfin.by', JSON.stringify(patch1?.body));
  check('PATCH не отправляет source/external_id/family_id/created_by', patch1 && !('source' in patch1.body) && !('external_id' in patch1.body) && !('family_id' in patch1.body) && !('created_by' in patch1.body));

  await evalJs(`[...document.querySelectorAll('.tx-row__main')].find((b) => b.textContent.includes('Покупка в интернете')).click()`);
  await waitFor(`document.querySelector('#tx-amount')`, 5000, 'edit USD modal 2');
  await fill('#tx-amount', '200');
  await waitFor(`document.querySelector('.rate-preview').innerText.includes('620,00 Br')`, 3000, 'recalc preview');
  const recalcPreview = await evalJs(`document.querySelector('.rate-preview').innerText`);
  check('редактирование USD с новой суммой: пересчёт по актуальному курсу 3,10 → ≈ 620,00 Br', recalcPreview.includes('≈ 620,00 Br') && recalcPreview.includes('1 USD = 3,10 Br'), recalcPreview);
  await clickText('Сохранить', modal);
  await waitFor(`document.querySelector('[role=dialog]') === null`, 5000, 'edit USD 2 closed');
  const patch2 = apiFind('PATCH', 'transactions').pop();
  check('PATCH с новой суммой пересчитывает base_amount_minor 62000 и exchange_rate 3.1', patch2 && patch2.body.amount_minor === 20000 && patch2.body.exchange_rate === 3.1 && patch2.body.base_amount_minor === 62000 && patch2.body.rate_date === '2026-12-31' && patch2.body.rate_source === 'myfin.by', JSON.stringify(patch2?.body));
  await waitFor(`document.body.innerText.includes('≈ 620,00 Br')`, 5000, 'updated list');
  check('операции: обновлённая сумма USD 200,00 $ и ≈ 620,00 Br', (await bodyText()).includes('−200,00 $') && (await bodyText()).includes('≈ 620,00 Br'));

  // ---- 8. Rates fallback: cache stale notice, then no cache → foreign blocked ----
  await clickText('Обзор');
  await waitFor(`document.querySelector('[aria-labelledby="dash-rates-title"]')`, 5000, 'dashboard rates');
  mock.db.rates.mode = 'error';
  await reload();
  await waitFor(`document.querySelector('[aria-labelledby="dash-rates-title"]') && document.querySelector('[aria-labelledby="dash-rates-title"]').innerText.includes('Не удалось обновить курс')`, 10000, 'rates fallback from cache');
  const cacheFallbackText = await evalJs(`document.querySelector('[aria-labelledby="dash-rates-title"]').innerText`);
  check('курсы при ошибке сети: fallback на кэш, предупреждение и дата последнего курса', cacheFallbackText.includes('3,10 Br') && cacheFallbackText.includes('Показан сохранённый курс на 31.12.2026') && cacheFallbackText.includes('Не удалось обновить курс'), cacheFallbackText);
  check('курсы при ошибке: кэш localStorage не затёрт', await evalJs(`JSON.parse(localStorage.getItem('buh_rates_v1')).data.rates.USD.buy === 3.1`));

  // clear rates cache → no rates at all
  await evalJs(`localStorage.removeItem('buh_rates_v1')`);
  await reload();
  await waitFor(`document.querySelector('[aria-labelledby="dash-rates-title"]') && document.querySelector('[aria-labelledby="dash-rates-title"]').innerText.includes('Курсы недоступны')`, 10000, 'rates unavailable');
  const noRatesText = await evalJs(`document.querySelector('[aria-labelledby="dash-rates-title"]').innerText`);
  check('курсы без кэша и без сети: блок сообщает «Курсы недоступны», BYN-операции доступны', noRatesText.includes('Курсы валют пока не загружены') && noRatesText.includes('Курсы недоступны'), noRatesText);
  await clickSel('.bottom-nav__add');
  await waitFor(`document.querySelector('#tx-amount')`, 5000, 'modal no rates');
  await fill('#tx-currency', 'USD');
  await fill('#tx-amount', '100');
  await waitFor(`document.querySelector('.rate-preview')`, 3000, 'blocked preview');
  const blockedText = await evalJs(`document.querySelector('.rate-preview').innerText`);
  const submitDisabled = await evalJs(`document.querySelector('.modal__foot .btn--primary').disabled`);
  check('блокировка иностранной валюты без курса: предупреждение и кнопка «Добавить» disabled', blockedText.includes('Курс для USD недоступен — операцию в этой валюте сохранить нельзя') && submitDisabled === true, `${blockedText} | disabled=${submitDisabled}`);
  // switch back to BYN → allowed
  await fill('#tx-currency', 'BYN');
  const submitEnabledByn = await evalJs(`!document.querySelector('.modal__foot .btn--primary').disabled`);
  check('без курсов BYN-операция остаётся доступной (кнопка активна)', submitEnabledByn);
  await clickText('Отмена', modal);
  await waitFor(`document.querySelector('[role=dialog]') === null`, 3000, 'modal closed');
  // restore rates and refresh via UI
  mock.db.rates.mode = 'ok';
  await clickText('Обновить курс', `document.querySelector('[aria-labelledby="dash-rates-title"]')`);
  await waitFor(`document.querySelector('[aria-labelledby="dash-rates-title"]').innerText.includes('3,10 Br') && !document.querySelector('[aria-labelledby="dash-rates-title"]').innerText.includes('Курсы недоступны')`, 5000, 'rates restored');
  check('курсы: после восстановления сети «Обновить курс» возвращает свежие курсы', !(await evalJs(`document.querySelector('[aria-labelledby="dash-rates-title"]').innerText.includes('Не удалось обновить курс')`)));

  // ---- 9. Reports: week default, joint, member, no author, chart, export ----
  await clickText('Отчёты');
  await waitFor(`document.querySelector('#rep-subject')`, 5000, 'reports');
  const repTop = await bodyText();
  const weekPressed = await evalJs(`document.querySelector('.reports-controls .segmented__btn[aria-pressed="true"]').textContent.trim()`);
  check('отчёты: по умолчанию период «Неделя», диапазон текущей недели', weekPressed === 'Неделя' && repTop.includes(expectedWeekLabel), `${weekPressed} / ${repTop.slice(0, 200)}`);
  // compute expected week totals from mock db (all 5 operations are today, in this week)
  const weekStart = (() => { const [y, m, d] = todayLocal.split('-').map(Number); const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); return addDaysIso(todayLocal, -((wd + 6) % 7)); })();
  const weekEnd = addDaysIso(weekStart, 6);
  const inWeek = mock.db.transactions.filter((t) => t.family_id === fam.id && t.occurred_on >= weekStart && t.occurred_on <= weekEnd);
  const sumBase = (type) => inWeek.filter((t) => t.type === type).reduce((s, t) => s + t.base_amount_minor, 0);
  const expWeek = sumBase('expense');
  const incWeek = sumBase('income');
  const balWeek = incWeek - expWeek;
  check('отчёты (неделя, совместный): итоги по base_amount_minor совпадают с БД', repTop.includes(formatMoneyRu(expWeek)) && repTop.includes(formatMoneyRu(incWeek)) && repTop.includes(formatMoneyRu(balWeek)), `exp=${formatMoneyRu(expWeek)} inc=${formatMoneyRu(incWeek)} bal=${formatMoneyRu(balWeek)} :: ${repTop.slice(0, 700)}`);
  check('отчёты (неделя): SVG-график по дням недели Пн–Вс, заголовок и подписи дней', await evalJs(`(() => { const svg = document.querySelector('svg.chart'); if (!svg) return false; const labels = [...svg.querySelectorAll('text')].map((t) => t.textContent); return document.body.innerText.includes('Расходы по дням недели') && labels.length === 7 && labels.join(',') === 'пн,вт,ср,чт,пт,сб,вс' && svg.getAttribute('aria-label').includes('Расходы по дням недели'); })()`));
  const tooltips = await evalJs(`[...document.querySelectorAll('svg.chart title')].map((t) => t.textContent)`);
  check('отчёты: подсказка графика в родительном падеже (UI-01)', tooltips.length > 0 && tooltips.every((t) => new RegExp(`^(?:(?:пн|вт|ср|чт|пт|сб|вс), )?\\d{1,2} (${LONG_MONTHS.join('|')}) — `).test(t)), tooltips.join(' | '));
  check('отчёты (совместный): есть разбивка «Расходы по участникам»', (await bodyText()).includes('Расходы по участникам') && (await bodyText()).includes('Анна'));
  // export CSV (intercept blobs)
  await evalJs(`(() => { window.__dl = []; const orig = URL.createObjectURL.bind(URL); URL.createObjectURL = (blob) => { blob.text().then((t) => window.__dl.push(t)); return orig(blob); }; return true; })()`);
  await clickText('Экспорт CSV');
  await waitFor(`window.__dl.length > 0`, 3000, 'csv download');
  const reportCsv = await evalJs(`window.__dl[0]`);
  check('отчёты: экспорт CSV в BYN («;», 9 колонок, сумма base_amount_minor для USD)', reportCsv.replace(/^\uFEFF/, '').startsWith('Дата;Тип;Сумма;Валюта;Категория;Счёт;Кто;Описание;Источник') && reportCsv.includes(';Расход;-620,00;BYN;') && reportCsv.includes('Покупка в интернете (правка)') && reportCsv.includes('2026-12-31'), reportCsv.slice(0, 500));

  // previous week (empty) and back
  await clickSel('button[aria-label="Предыдущая неделя"]');
  await waitFor(`document.body.innerText.includes('Расходов за эту неделю нет')`, 3000, 'empty previous week');
  check('отчёты: навигация ‹ на предыдущую неделю (пустое состояние)', (await bodyText()).includes(weekLabel(addDaysIso(weekStart, -7))) && (await bodyText()).includes('Расходов за эту неделю нет'));
  await clickSel('button[aria-label="Следующая неделя"]');
  await waitFor(`document.body.innerText.includes('${expectedWeekLabel}')`, 3000, 'back to current week');

  // month period
  await clickText('Месяц', `document.querySelector('.reports-controls')`);
  await waitFor(`document.body.innerText.includes('Расходы по дням месяца')`, 3000, 'month chart');
  const monthText = await bodyText();
  const todayMonth = todayLocal.slice(0, 7);
  const inMonth = mock.db.transactions.filter((t) => t.family_id === fam.id && t.occurred_on.startsWith(todayMonth));
  const expMonth = inMonth.filter((t) => t.type === 'expense').reduce((s, t) => s + t.base_amount_minor, 0);
  check('отчёты: переключение на «Месяц» → «Декабрь 2026», график по дням месяца, итоги за месяц', monthText.includes('Декабрь 2026') && monthText.includes(formatMoneyRu(expMonth)) && monthText.includes('Расходы по дням месяца'), monthText.slice(0, 500));
  await clickText('Неделя', `document.querySelector('.reports-controls')`);
  await waitFor(`document.body.innerText.includes('${expectedWeekLabel}')`, 3000, 'week again');

  // add second member + member/unassigned transactions directly in mock (week report scenarios)
  const ivan = mock.db.addUser('ivan@example.com', 'secret123');
  mock.db.members.push({ family_id: fam.id, user_id: ivan.id, display_name: 'Иван', role: 'member', created_at: new Date().toISOString() });
  const ivanTx = mock.db.addTransaction(fam.id, {
    type: 'expense', amount_minor: 40000, base_amount_minor: 40000, category_id: foodCat.id, account_id: cardAcc.id, paid_by: ivan.id,
    occurred_on: todayLocal, description: 'Продукты (Иван)', created_by: ivan.id,
  });
  // make the BYN expense unassigned for «Без автора»
  const bynExpense = mock.db.transactions.find((t) => t.description === 'Пятёрочка; "акция"');
  bynExpense.paid_by = null;
  await reload();
  await waitFor(`document.querySelector('#dash-week-title')`, 10000, 'dashboard after reload');
  await clickText('Отчёты');
  await waitFor(`document.querySelector('#rep-subject')`, 10000, 'reports after reload');
  const subjectOpts = await evalJs(`[...document.querySelector('#rep-subject').options].map((o) => ({ v: o.value, t: o.textContent }))`);
  check('отчёты: переключатель отчёта содержит «Совместный отчёт», участников и «Без автора»', subjectOpts[0].t === 'Совместный отчёт' && subjectOpts.some((o) => o.t === 'Анна') && subjectOpts.some((o) => o.t === 'Иван') && subjectOpts.some((o) => o.t === 'Без автора'), JSON.stringify(subjectOpts));
  await fill('#rep-subject', ivan.id);
  await sleep(150);
  const ivanText = await bodyText();
  check('отчёты по участнику «Иван»: только его итоги (400,00 Br расходы), нет разбивки по участникам', ivanText.includes('400,00 Br') && ivanText.includes('−400,00 Br') && !ivanText.includes('Расходы по участникам') && ivanText.includes('Продукты (Иван)') === false, ivanText.slice(0, 600));
  check('отчёты по участнику: график с максимумом за день 400,00 Br и 7 дней', await evalJs(`(() => { const svg = document.querySelector('svg.chart'); return !!svg && svg.getAttribute('aria-label').includes('максимум за день 400,00 Br') && [...svg.querySelectorAll('text')].length === 7; })()`));
  const unassignedOpt = subjectOpts.find((o) => o.t === 'Без автора');
  await fill('#rep-subject', 'none');
  await sleep(150);
  const noneText = await bodyText();
  check('отчёты «Без автора»: 1 234,56 Br, без разбивки по участникам', noneText.includes('1 234,56 Br') && noneText.includes('−1 234,56 Br') && !noneText.includes('Расходы по участникам'), noneText.slice(0, 600));
  await fill('#rep-subject', 'joint');
  await sleep(150);
  check('отчёты (совместный): разбивка по участникам включает Анну, Ивана и «Не указано»', await evalJs(`(() => { const sec = document.querySelector('section[aria-labelledby="rep-members-title"]'); return !!sec && sec.innerText.includes('Анна') && sec.innerText.includes('Иван') && sec.innerText.includes('Не указано'); })()`), await evalJs(`document.querySelector('section[aria-labelledby="rep-members-title"]')?.innerText`));
  await shot('06-reports');

  // ---- 10. CSV import: BYN, required account, account-scoped external_id, UI-02 ----
  await clickText('Операции');
  await waitFor(`document.querySelector('#flt-search')`, 5000, 'transactions page 3');
  await clickText('Импорт CSV');
  await waitFor(`document.querySelector('#import-file')`, 5000, 'import wizard');
  const cashAcc = mock.db.accounts.find((a) => a.family_id === fam.id && a.kind === 'cash');
  const csvText = [
    'Дата операции;Сумма операции;Описание;Категория;ID операции',
    '01.12.2026;-500,00;Пятёрочка;Продукты;OP-1',
    '01.12.2026;-500,00;Пятёрочка;Продукты;OP-1',
    '02.12.2026;100000,00;Зарплата;Зарплата;OP-2',
    '03.12.2026;0;Ноль;Продукты;OP-3',
    '04.12.2026;-250,00;Кофейня;Кафе;OP-5',
    '31.13.2026;-100;Плохая дата;Продукты;OP-4',
  ].join('\r\n');
  const uploadCsv = async (text) => {
    await evalJs(`(() => {
      const input = document.querySelector('#import-file');
      const dt = new DataTransfer();
      dt.items.add(new File([${JSON.stringify(text)}], 'statement.csv', { type: 'text/csv' }));
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
  };
  await uploadCsv(csvText);
  await waitFor(`document.body.innerText.includes('К импорту: 4')`, 8000, 'import preview');
  const impDefault = await evalJs(`({ acc: document.querySelector('#imp-account')?.value, hint: document.querySelector('#imp-account')?.closest('.field')?.innerText || '' })`);
  check('импорт: поле «Счёт» обязательно и выбрано по умолчанию (Карта)', impDefault.acc === cardAcc.id && impDefault.hint.includes('Обязательно'), JSON.stringify(impDefault));
  const impText = await bodyText();
  check('импорт: предпросмотр 4 к импорту, 2 ошибки, 1 требует проверки; суммы в BYN', impText.includes('Ошибок: 2') && impText.includes('Требуют проверки: 1') && impText.includes('Строка 5: Сумма равна нулю') && impText.includes('Строка 7: Не удалось распознать дату') && impText.includes('500,00 Br'), impText.slice(0, 1200));
  await clickText('Импортировать 4');
  await waitFor(`document.querySelector('.import-result')`, 8000, 'import result');
  const resText = await evalJs(`document.querySelector('.import-result').innerText`);
  check('импорт: результат — добавлено 3, пропущено 1, ошибок 2; UI-02: предупреждение только про 1 добавленную строку', /Добавлено\s*3/.test(resText) && /Пропущено дублей\s*1/.test(resText) && /Ошибок в файле\s*2/.test(resText) && resText.includes('Из добавленных операций 1 требует проверки'), resText.slice(0, 700));
  const upsertCall = apiFind('POST', 'transactions', (e) => String(e.query.on_conflict || '').includes('family_id'))[0];
  check('api: upsert с on_conflict=family_id,source,external_id и Prefer resolution=ignore-duplicates', Boolean(upsertCall) && upsertCall.query.on_conflict === 'family_id,source,external_id' && upsertCall.prefer.includes('resolution=ignore-duplicates') && upsertCall.prefer.includes('return=representation'), JSON.stringify(upsertCall?.query));
  const csvRows = mock.db.transactions.filter((t) => t.source === 'csv_import');
  const foodRow = csvRows.find((r) => r.external_id === `csv:${cardAcc.id}:id:OP-1`);
  const salaryRow = csvRows.find((r) => r.external_id === `csv:${cardAcc.id}:id:OP-2`);
  const reviewRow = csvRows.find((r) => r.external_id === `csv:${cardAcc.id}:id:OP-5`);
  check('импорт BYN: поля base_* (currency=BYN, exchange_rate=1, rate_source=base, rate_date=occurred_on), account_id, external_id с областью счёта', foodRow && foodRow.type === 'expense' && foodRow.amount_minor === 50000 && foodRow.currency === 'BYN' && foodRow.base_currency === 'BYN' && foodRow.base_amount_minor === 50000 && foodRow.exchange_rate === 1 && foodRow.rate_source === 'base' && foodRow.rate_date === '2026-12-01' && foodRow.occurred_on === '2026-12-01' && foodRow.account_id === cardAcc.id && foodRow.category_id === foodCat.id && foodRow.needs_review === false
    && salaryRow && salaryRow.type === 'income' && salaryRow.amount_minor === 10000000 && salaryRow.base_amount_minor === 10000000 && salaryRow.category_id === salaryCat.id && salaryRow.paid_by === anna.id
    && reviewRow && reviewRow.type === 'expense' && reviewRow.amount_minor === 25000 && reviewRow.category_id === null && reviewRow.needs_review === true, JSON.stringify({ foodRow, salaryRow, reviewRow }));

  // re-import same file same account → 0 added, 4 skipped, no review hint (UI-02)
  await clickText('Импортировать другой файл');
  await waitFor(`document.querySelector('#import-file')`, 3000, 'file input again');
  await uploadCsv(csvText);
  await waitFor(`document.body.innerText.includes('К импорту: 4')`, 8000, 'preview again');
  await clickText('Импортировать 4');
  await waitFor(`document.querySelector('.import-result')`, 8000, 'result 2');
  const resText2 = await evalJs(`document.querySelector('.import-result').innerText`);
  check('импорт: повторно тот же файл/счёт — добавлено 0, пропущено 4, без ложной подсказки о проверке (UI-02)', /Добавлено\s*0/.test(resText2) && /Пропущено дублей\s*4/.test(resText2) && !resText2.includes('требует проверки'), resText2.slice(0, 500));

  // same file on another account → inserted (BUG-M2 account-scoped external_id)
  await clickText('Импортировать другой файл');
  await waitFor(`document.querySelector('#import-file')`, 3000, 'file input again 2');
  await uploadCsv(csvText);
  await waitFor(`document.body.innerText.includes('К импорту: 4')`, 8000, 'preview again 2');
  await fill('#imp-account', cashAcc.id);
  await sleep(100);
  await clickText('Импортировать 4');
  await waitFor(`document.querySelector('.import-result')`, 8000, 'result 3');
  const resText3 = await evalJs(`document.querySelector('.import-result').innerText`);
  check('импорт в другой счёт: тот же файл добавляется (добавлено 3, пропущено дубль внутри файла 1) — external_id привязан к счёту (BUG-M2)', /Добавлено\s*3/.test(resText3) && /Пропущено дублей\s*1/.test(resText3), resText3.slice(0, 500));
  const cashRows = mock.db.transactions.filter((t) => t.source === 'csv_import' && t.account_id === cashAcc.id);
  check('импорт в другой счёт: external_id имеют префикс csv:<cash account>:…', cashRows.length === 3 && cashRows.every((r) => String(r.external_id).startsWith(`csv:${cashAcc.id}:`)), JSON.stringify(cashRows.map((r) => r.external_id)));
  await clickText('Готово');
  await waitFor(`document.querySelector('[role=dialog]') === null`, 5000, 'import closed');

  // ---- 11. Settings: rates block, refresh button (L6), logout later ----
  await clickText('Настройки');
  await waitFor(`document.querySelector('[aria-labelledby="set-rates-title"]') && document.querySelector('#new-account-name')`, 5000, 'settings');
  const setRates = await evalJs(`document.querySelector('[aria-labelledby="set-rates-title"]').innerText`);
  check('настройки: блок «Курсы валют» с myfin.by и датой', setRates.includes('Курсы валют') && setRates.includes('3,10 Br') && setRates.includes('на 31.12.2026') && setRates.includes('myfin.by'), setRates);
  const txFetchesBefore = apiFind('GET', 'transactions').length;
  await clickText('Обновить данные');
  await waitFor(`true`, 100);
  await waitFor(`document.body.innerText.includes('Обновить данные')`, 5000, 'refresh done');
  await sleep(200);
  check('настройки: кнопка «Обновить данные» (L6) перезагружает контекст семьи', apiFind('GET', 'transactions').length > txFetchesBefore, `${txFetchesBefore} -> ${apiFind('GET', 'transactions').length}`);

  // ---- 12. Pagination (>1000) and 50 000 cap ----
  const snapshot = mock.db.transactions.slice();
  const baseDay = todayLocal;
  // add 2,345 rows with deterministic ordering (unique created_at / id) so all fit in ~3 pages
  for (let i = 0; i < 2345; i++) {
    const ts = new Date(Date.UTC(2026, 11, 1, 0, 0, 0) + i * 1000).toISOString();
    mock.db.addTransaction(fam.id, {
      id: `page-${String(i).padStart(5, '0')}`, type: 'expense', amount_minor: 100 + (i % 50), base_amount_minor: 100 + (i % 50),
      category_id: foodCat.id, account_id: cardAcc.id, paid_by: ivan.id, occurred_on: baseDay,
      description: `Пагинация ${i}`, created_by: ivan.id, created_at: ts,
    });
  }
  const txGetBeforePage = mock.db.apiLog.length;
  await clickText('Обзор');
  await reload();
  await waitFor(`document.querySelector('#dash-week-title')`, 15000, 'dashboard after pagination rows');
  await sleep(300);
  const pageRequests = mock.db.apiLog.slice(txGetBeforePage).filter((e) => e.method === 'GET' && e.path === 'transactions');
  const offsets = [...new Set(pageRequests.map((e) => Number(e.query.offset || 0)))].sort((a, b) => a - b);
  check('пагинация: >1000 операций загружаются страницами (offset 0/1000/2000), без обрезки', offsets.join(',') === '0,1000,2000' && (await evalJs(`!document.querySelector('.truncated-note')`)), `offsets=${offsets.join(',')} requests=${pageRequests.length}`);
  // dashboard week total includes all 2345 rows
  const allWeek = mock.db.transactions.filter((t) => t.family_id === fam.id && t.occurred_on >= weekStart && t.occurred_on <= weekEnd);
  const allExp = allWeek.filter((t) => t.type === 'expense').reduce((s, t) => s + t.base_amount_minor, 0);
  check('пагинация: итоги за неделю учитывают все загруженные страницы', (await bodyText()).includes(formatMoneyRu(allExp)), `expected ${formatMoneyRu(allExp)}`);

  // 50 000 cap: push up to 50 002 total
  const need = 50002 - mock.db.transactions.length;
  for (let i = 0; i < need; i++) {
    const ts = new Date(Date.UTC(2027, 0, 1, 0, 0, 0) + i * 1000).toISOString();
    mock.db.addTransaction(fam.id, {
      id: `cap-${String(i).padStart(5, '0')}`, type: 'expense', amount_minor: 100, base_amount_minor: 100,
      category_id: foodCat.id, account_id: cardAcc.id, paid_by: ivan.id, occurred_on: '2026-12-31',
      description: `Предел ${i}`, created_by: ivan.id, created_at: ts,
    });
  }
  const logBeforeCap = mock.db.apiLog.length;
  await reload();
  await waitFor(`document.querySelector('#dash-week-title')`, 30000, 'dashboard after 50k rows');
  await waitFor(`document.querySelector('.truncated-note')`, 15000, 'truncated note');
  const capRequests = mock.db.apiLog.slice(logBeforeCap).filter((e) => e.method === 'GET' && e.path === 'transactions');
  const capOffsets = capRequests.map((e) => Number(e.query.offset || 0));
  check('лимит 50 000: загружено 50 страниц + проверочный запрос offset=50000, показано предупреждение', capRequests.length >= 51 && capOffsets.includes(50000) && !capOffsets.some((o) => o > 50000), `requests=${capRequests.length} lastOffsets=${capOffsets.slice(-3).join(',')}`);
  const trunc = await evalJs(`document.querySelector('.truncated-note').innerText`);
  check('лимит 50 000: текст предупреждения о неполных итогах/экспорте', trunc.includes('Показаны не все операции: превышен предел загрузки. Итоги, графики и экспорт могут быть неполными.'), trunc);
  // restore lean dataset
  mock.db.transactions = snapshot;
  await reload();
  await waitFor(`document.querySelector('#dash-week-title') && !document.querySelector('.truncated-note')`, 15000, 'dashboard after cleanup');

  // ---- 13. PWA service worker + offline ----
  const swState = await evalJs(`(async () => { if (!('serviceWorker' in navigator)) return { supported: false }; const reg = await navigator.serviceWorker.ready; await new Promise((r) => setTimeout(r, 300)); return { supported: true, scope: reg.scope, active: !!reg.active }; })()`);
  check('pwa: service worker зарегистрирован, scope = /buh-uchet/, активен', swState.supported && swState.scope.endsWith(BASE_PATH) && swState.active, JSON.stringify(swState));
  await reload();
  await waitFor(`document.body.innerText.includes('Итоги недели')`, 10000, 'dashboard after online reload');
  const cacheInfo = await evalJs(`(async () => { const keys = await caches.keys(); if (!keys.length) return { keys, urls: [] }; const c = await caches.open(keys[0]); const reqs = await c.keys(); return { keys, urls: reqs.map((r) => new URL(r.url).pathname) }; })()`);
  check('pwa: SW закешировал оболочку (html + hashed js/css)', cacheInfo.urls.some((u) => u.endsWith('.js')) && cacheInfo.urls.some((u) => u.endsWith('.css')), JSON.stringify(cacheInfo));
  await cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await reload();
  await waitFor(`document.body.innerText.includes('Не удалось загрузить данные')`, 10000, 'offline error state');
  const offlineText = await bodyText();
  check('pwa: офлайн-перезагрузка поднимает оболочку из кеша и понятный экран ошибки', offlineText.includes('Не удалось загрузить данные') && offlineText.includes('Повторить') && offlineText.includes('Проверьте подключение'), offlineText.slice(0, 300));
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await clickText('Повторить');
  await waitFor(`document.body.innerText.includes('Итоги недели') && document.body.innerText.includes('Семья Ивановых')`, 10000, 'online retry');

  // ---- 14. Desktop viewport ----
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await waitFor(`document.querySelector('.desktop-nav')`, 3000, 'desktop nav');
  await sleep(200);
  const ovDesk = await overflow();
  check('desktop: нет горизонтального переполнения (1280px)', ovDesk.sw <= ovDesk.iw, JSON.stringify(ovDesk));
  check('desktop: верхняя навигация видима, нижний таб-бар скрыт', await evalJs(`(() => { const d = document.querySelector('.desktop-nav'); const b = document.querySelector('.bottom-nav'); return d && b && getComputedStyle(d).display === 'flex' && getComputedStyle(b).display === 'none'; })()`));
  await shot('07-desktop');

  // ---- 15. Logout → auto-session via confirmation link hash (BUG-M3) ----
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await clickText('Настройки');
  await waitFor(`document.body.innerText.includes('Выйти из аккаунта')`, 3000, 'settings logout');
  await clickText('Выйти из аккаунта');
  await waitFor(modal, 3000, 'logout confirm');
  await clickText('Выйти', modal);
  await waitFor(`document.querySelector('#auth-email')`, 8000, 'auth screen after logout');
  check('выход: возврат на экран входа, вызов logout', apiFind('POST', 'logout').length === 1);
  const confirmToken = mock.db.makeToken(anna);
  const deepLink = `${pageUrl}?confirmed=1#access_token=${confirmToken}&refresh_token=refresh-${anna.id}&expires_in=3600&token_type=bearer&type=signup`;
  await cdp.send('Page.navigate', { url: deepLink });
  await waitFor(`document.body.innerText.includes('Итоги недели') && document.body.innerText.includes('Семья Ивановых')`, 10000, 'auto-session after confirmation link');
  const autoSession = await evalJs(`({ hash: location.hash, hasSession: !!Object.keys(localStorage).find((k) => k.includes('-auth-token')) })`);
  check('авто-сессия после подтверждения email: hash-токены из письма логинят без ручного входа, hash очищен', autoSession.hash === '' && autoSession.hasSession, JSON.stringify(autoSession));
  check('авто-сессия: контекст семьи загружен (обзор с операциями)', (await bodyText()).includes('Обзор') && (await bodyText()).includes('Итоги недели'));

  // ---- 16. Network / console hygiene ----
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
    for (const f of readdirSync(artifacts).filter((f) => f.endsWith('.png'))) {
      writeFileSync(join(keepDir, f), readFileSync(join(artifacts, f)));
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

main().catch((err) => {
  console.error('SMOKE CRASHED:', err);
  process.exit(1);
});
