// Edge Function `rates`: курсы myfin.by (USD/EUR/RUB → BYN) с кэшем в exchange_rates.
// Деплой: supabase functions deploy rates (verify_jwt по умолчанию true).
// Секреты: SUPABASE_URL и SUPABASE_SERVICE_ROLE_KEY подставляет Supabase Edge Runtime.

import { createClient } from 'npm:@supabase/supabase-js@2';
import {
  MYFIN_URL,
  SUPPORTED_CURRENCIES,
  parseMyfinRates,
  type ParsedRates,
  type RateCurrency,
} from './parse.ts';

const SOURCE = 'myfin.by';
const BASE = 'BYN';
const CACHE_TTL_MS = 15 * 60 * 1000;
const FETCH_TIMEOUT_MS = 10_000;

const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, apikey, x-apikey, content-type, x-client-info',
};

interface RateRow {
  rate_date: string;
  currency: RateCurrency;
  buy_rate: number | string;
  sell_rate: number | string;
  raw_unit: number;
  fetched_at: string;
}

interface RatesResponse {
  base: 'BYN';
  source: string;
  source_url: string;
  date: string;
  fetched_at: string;
  stale: boolean;
  rates: ParsedRates;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function minskToday(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Europe/Minsk',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function rowsToRates(rows: RateRow[]): ParsedRates {
  const rates = {} as ParsedRates;
  for (const row of rows) {
    rates[row.currency] = {
      buy: Number(row.buy_rate),
      sell: Number(row.sell_rate),
      raw_unit: Number(row.raw_unit),
    };
  }
  return rates;
}

function hasAllCurrencies(rows: RateRow[]): boolean {
  return SUPPORTED_CURRENCIES.every((c) => rows.some((r) => r.currency === c));
}

function buildResponse(date: string, fetchedAt: string, stale: boolean, rates: ParsedRates): RatesResponse {
  return {
    base: BASE,
    source: SOURCE,
    source_url: MYFIN_URL,
    date,
    fetched_at: fetchedAt,
    stale,
    rates,
  };
}

async function readCachedForDate(
  supabase: ReturnType<typeof createClient>,
  date: string,
): Promise<{ rates: ParsedRates; fetchedAt: string; oldestFetchedAt: string } | null> {
  const { data, error } = await supabase
    .from('exchange_rates')
    .select('rate_date, currency, buy_rate, sell_rate, raw_unit, fetched_at')
    .eq('rate_date', date)
    .eq('source', SOURCE)
    .eq('base_currency', BASE);
  if (error) throw error;
  const rows = (data ?? []) as RateRow[];
  if (!hasAllCurrencies(rows)) return null;
  const times = rows.map((r) => Date.parse(r.fetched_at)).filter((t) => Number.isFinite(t));
  return {
    rates: rowsToRates(rows),
    fetchedAt: new Date(Math.max(...times)).toISOString(),
    oldestFetchedAt: new Date(Math.min(...times)).toISOString(),
  };
}

async function readLatestCached(
  supabase: ReturnType<typeof createClient>,
): Promise<{ date: string; fetchedAt: string; rates: ParsedRates } | null> {
  const { data, error } = await supabase
    .from('exchange_rates')
    .select('rate_date, currency, buy_rate, sell_rate, raw_unit, fetched_at')
    .eq('source', SOURCE)
    .eq('base_currency', BASE)
    .order('rate_date', { ascending: false })
    .limit(90);
  if (error) throw error;
  const rows = (data ?? []) as RateRow[];
  const dates = [...new Set(rows.map((r) => r.rate_date))].sort().reverse();
  for (const date of dates) {
    const dayRows = rows.filter((r) => r.rate_date === date);
    if (!hasAllCurrencies(dayRows)) continue;
    const times = dayRows.map((r) => Date.parse(r.fetched_at)).filter((t) => Number.isFinite(t));
    return {
      date,
      fetchedAt: new Date(Math.max(...times)).toISOString(),
      rates: rowsToRates(dayRows),
    };
  }
  return null;
}

async function fetchMyfinRates(): Promise<ParsedRates> {
  const res = await fetch(MYFIN_URL, {
    headers: {
      'User-Agent': BROWSER_UA,
      'Accept-Language': 'ru-RU,ru;q=0.9,en;q=0.8',
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`myfin.by вернул HTTP ${res.status}`);
  const html = await res.text();
  return parseMyfinRates(html);
}

async function upsertRates(
  supabase: ReturnType<typeof createClient>,
  date: string,
  fetchedAt: string,
  rates: ParsedRates,
): Promise<void> {
  const rows = SUPPORTED_CURRENCIES.map((currency) => ({
    rate_date: date,
    currency,
    base_currency: BASE,
    buy_rate: rates[currency].buy,
    sell_rate: rates[currency].sell,
    raw_unit: rates[currency].raw_unit,
    source: SOURCE,
    fetched_at: fetchedAt,
  }));
  const { error } = await supabase
    .from('exchange_rates')
    .upsert(rows, { onConflict: 'rate_date,currency,source' });
  if (error) throw error;
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (req.method !== 'POST') {
    return json({ error: 'Метод не поддерживается' }, 405);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !serviceRoleKey) {
    console.error('rates: не заданы SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY');
    return json({ error: 'Сервис курсов не настроен' }, 500);
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const today = minskToday();

  // 1. Свежий кэш (≤ 15 минут) за сегодня по Минску.
  try {
    const cached = await readCachedForDate(supabase, today);
    if (cached && Date.now() - Date.parse(cached.oldestFetchedAt) <= CACHE_TTL_MS) {
      return json(buildResponse(today, cached.fetchedAt, false, cached.rates));
    }
  } catch (err) {
    console.error('rates: ошибка чтения кэша', err);
  }

  // 2. Запрос myfin.by + upsert в кэш.
  try {
    const rates = await fetchMyfinRates();
    const fetchedAt = new Date().toISOString();
    try {
      await upsertRates(supabase, today, fetchedAt, rates);
    } catch (err) {
      console.error('rates: ошибка записи кэша', err);
    }
    return json(buildResponse(today, fetchedAt, false, rates));
  } catch (err) {
    console.error('rates: ошибка загрузки/парсинга myfin.by', err);
  }

  // 3. Fallback: последний сохранённый курс со stale: true.
  try {
    const latest = await readLatestCached(supabase);
    if (latest) {
      return json(buildResponse(latest.date, latest.fetchedAt, true, latest.rates));
    }
  } catch (err) {
    console.error('rates: ошибка чтения последнего кэша', err);
  }

  return json({ error: 'Не удалось получить курсы myfin.by, сохранённых курсов нет' }, 502);
});
