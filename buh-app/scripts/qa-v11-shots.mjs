#!/usr/bin/env node
/**
 * QA v1.1 screenshots on realistic BYN demo data (mock Supabase + mock Edge Function `rates`).
 * Builds a fresh production bundle into a temp dir (does not touch shared buh-app/dist),
 * serves it under /buh-uchet/ and captures screenshots into docs/screenshots-v1.1/.
 *
 * Run: node scripts/qa-v11-shots.mjs
 * Env: CHROME_BIN, QA_V11_SHOTS_DIR (output dir, default buh-app/docs/screenshots-v1.1)
 */
import { mkdirSync, mkdtempSync, rmSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BASE_PATH,
  CHROME_BIN,
  MockSupabase,
  buildApp,
  CDP,
  launchChrome,
  makeClickText,
  makeEval,
  makeFill,
  makeShot,
  makeWaitFor,
  seedDemoDb,
  sleep,
  startMockSupabase,
  startStaticServer,
} from '../tests/e2e/qa-v11-mock.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const APP_DIR = resolve(__dirname, '..');
const OUT_DIR = process.env.QA_V11_SHOTS_DIR || join(APP_DIR, 'docs', 'screenshots-v1.1');

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  const work = mkdtempSync(join(tmpdir(), 'qa-v11-shots-'));
  const distDir = join(work, 'dist');

  const db = new MockSupabase();
  const seed = seedDemoDb(db);
  const mock = await startMockSupabase(db);
  const apiUrl = `http://127.0.0.1:${mock.port}`;
  console.log(`mock supabase: ${apiUrl}`);

  buildApp(distDir, apiUrl, APP_DIR);
  const stat = await startStaticServer(distDir);
  const pageUrl = `http://127.0.0.1:${stat.port}${BASE_PATH}`;
  console.log(`static server: ${pageUrl}`);

  const chrome = await launchChrome();
  const cdp = new CDP(chrome.wsUrl);
  await cdp.open();
  const errors = [];
  cdp.on((msg) => {
    if (msg.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(msg.params.type)) {
      errors.push(`${msg.params.type}: ${msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ')}`);
    }
    if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
  });
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Network.enable');
  const setViewport = async (width, height, dsf, mobile) => {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: dsf, mobile });
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: Boolean(mobile) });
    await sleep(150);
  };
  const setScheme = async (scheme) => {
    await cdp.send('Emulation.setEmulatedMedia', { features: scheme ? [{ name: 'prefers-color-scheme', value: scheme }] : [] });
    await sleep(150);
  };

  const evalJs = makeEval(cdp);
  const waitFor = makeWaitFor(evalJs);
  const fill = makeFill(evalJs);
  const clickText = makeClickText(evalJs);
  const shot = makeShot(cdp, evalJs);
  const bodyText = () => evalJs(`document.body.innerText`);
  const scrollToSel = async (sel, offset = 70) => {
    await evalJs(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) throw new Error('no element ' + ${JSON.stringify(sel)}); window.scrollTo(0, Math.max(0, el.getBoundingClientRect().top + window.scrollY - ${offset})); return true; })()`);
    await sleep(180);
  };

  const shots = [];
  const take = async (name, opts = {}) => {
    const info = await shot(name, OUT_DIR, opts);
    shots.push(info);
    console.log(`  ${info.name} ${info.w}×${info.h} ${(info.bytes / 1024).toFixed(0)}KB`);
  };

  try {
    await setViewport(390, 844, 2, true);
    await setScheme('light');
    await cdp.send('Page.navigate', { url: pageUrl });
    await waitFor(`document.querySelector('#auth-email')`, 10000, 'auth screen');
    await fill('#auth-email', 'anna@example.com');
    await fill('#auth-password', 'secret123');
    await clickText('Войти');
    await waitFor(`document.querySelector('#dash-week-title') && document.body.innerText.includes('Итоги недели')`, 10000, 'dashboard');
    await waitFor(`document.querySelector('[aria-labelledby="dash-rates-title"]')?.innerText.includes('3,028 Br')`, 8000, 'rates');
    await sleep(300);

    // ---- Mobile: dashboard (week totals + rates) ----
    await take('mobile-dashboard.png');
    await scrollToSel('[aria-labelledby="dash-rates-title"]', 70);
    await take('mobile-dashboard-rates.png', { keepScroll: true });
    await evalJs(`window.scrollTo(0, 0)`);
    await sleep(150);

    // ---- Mobile: add expense modal in USD with rate preview and ≈BYN ----
    await evalJs(`document.querySelector('.bottom-nav__add').click()`);
    await waitFor(`document.querySelector('#tx-amount')`, 5000, 'add modal');
    await fill('#tx-currency', 'USD');
    await fill('#tx-amount', '100');
    await fill('#tx-category', seed.catId.clothes);
    await fill('#tx-description', 'Покупка в интернете');
    await waitFor(`document.querySelector('.rate-preview')?.innerText.includes('302,80 Br')`, 3000, 'usd preview');
    await evalJs(`(() => { const b = document.querySelector('.modal__body'); if (b) b.scrollTop = 80; return true; })()`);
    await sleep(200);
    await take('mobile-add-expense-usd.png');
    await clickText('Отмена', `document.querySelector("[role=dialog]")`);
    await waitFor(`!document.querySelector('[role=dialog]')`, 3000, 'modal closed');
    await sleep(150);

    // ---- Mobile: reports week joint ----
    await clickText('Отчёты');
    await waitFor(`document.querySelector('#rep-subject') && document.body.innerText.includes('Расходы по дням недели')`, 5000, 'reports week');
    await sleep(250);
    await take('mobile-reports-week.png');
    await scrollToSel('section[aria-labelledby="rep-daily-title"]', 70);
    await take('mobile-reports-week-chart.png', { keepScroll: true });
    await evalJs(`window.scrollTo(0, 0)`);
    await sleep(150);

    // ---- Mobile: reports for a specific member (Иван) ----
    await fill('#rep-subject', seed.ivan.id);
    await waitFor(`document.body.innerText.includes('366,54 Br')`, 3000, 'member report totals');
    await sleep(200);
    await take('mobile-reports-member.png');
    await scrollToSel('section[aria-labelledby="rep-daily-title"]', 70);
    await take('mobile-reports-member-chart.png', { keepScroll: true });
    await evalJs(`window.scrollTo(0, 0)`);
    await sleep(150);

    // ---- Mobile: transactions with foreign currency and ≈BYN ----
    await clickText('Операции');
    await waitFor(`document.querySelector('#flt-search') && document.body.innerText.includes('−100,00 $')`, 5000, 'transactions');
    await sleep(250);
    await take('mobile-transactions-top.png');
    await scrollToSel('.tx-group', 64);
    await take('mobile-transactions.png', { keepScroll: true });
    await evalJs(`window.scrollTo(0, 0)`);
    await sleep(150);

    // ---- Mobile: settings with rates block ----
    await clickText('Настройки');
    await waitFor(`document.querySelector('#new-account-name') && document.querySelector('[aria-labelledby="set-rates-title"]')`, 5000, 'settings');
    await sleep(250);
    await scrollToSel('[aria-labelledby="set-rates-title"]', 70);
    await take('mobile-settings-rates.png', { keepScroll: true });
    await evalJs(`window.scrollTo(0, 0)`);
    await sleep(150);

    // ---- Desktop: dashboard & reports ----
    await setViewport(1280, 900, 1, false);
    await clickText('Обзор');
    await waitFor(`document.querySelector('#dash-week-title')`, 5000, 'desktop dashboard');
    await sleep(300);
    await take('desktop-dashboard.png');
    await take('desktop-dashboard-full.png', { full: true });
    await clickText('Отчёты');
    await waitFor(`document.querySelector('#rep-subject') && document.body.innerText.includes('Расходы по дням недели')`, 5000, 'desktop reports');
    await sleep(300);
    await take('desktop-reports.png');
    await take('desktop-reports-full.png', { full: true });

    // ---- Dark theme (mobile) ----
    await setViewport(390, 844, 2, true);
    await setScheme('dark');
    await clickText('Обзор');
    await waitFor(`document.querySelector('#dash-week-title')`, 5000, 'dark dashboard');
    await sleep(300);
    await take('mobile-dashboard-dark.png');
    await scrollToSel('[aria-labelledby="dash-rates-title"]', 70);
    await take('mobile-dashboard-dark-rates.png', { keepScroll: true });
    await evalJs(`window.scrollTo(0, 0)`);
    await clickText('Отчёты');
    await waitFor(`document.querySelector('#rep-subject')`, 5000, 'dark reports');
    await sleep(300);
    await take('mobile-reports-dark.png');
    await setScheme('light');

    console.log(`\nconsole errors: ${errors.length}${errors.length ? ' -> ' + errors.join(' | ') : ''}`);
    console.log(`screenshots saved to ${OUT_DIR} (${shots.length})`);
  } finally {
    cdp.close();
    chrome.proc.kill('SIGKILL');
    stat.server.close();
    mock.server.close();
    try { rmSync(chrome.userDir, { recursive: true, force: true }); } catch { /* ignore */ }
    try { rmSync(work, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

main().catch((e) => {
  console.error('SHOTS CRASHED:', e);
  process.exit(1);
});
