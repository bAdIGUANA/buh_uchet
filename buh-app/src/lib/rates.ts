import { friendlyError } from './errors';
import { requireSupabase } from './supabase';
import type { Currency } from './types';

/** Ключ localStorage с последним успешным ответом Edge Function `rates`. */
export const RATES_CACHE_KEY = 'buh_rates_v1';
/** Курсы считаются устаревшими через 15 минут (как кэш Edge Function). */
export const RATES_MAX_AGE_MS = 15 * 60 * 1000;

export const RATE_CURRENCIES = ['USD', 'EUR', 'RUB'] as const;
export type RateCurrency = (typeof RATE_CURRENCIES)[number];

export interface RateQuote {
  /** BYN за 1 единицу валюты: банк покупает валюту («сдать») — используется для оценки. */
  buy: number;
  sell: number;
  /** Сколько единиц валюты котируется на myfin.by (RUB — за 100). */
  raw_unit: number;
}

/** Успешный ответ Edge Function `rates` (ARCHITECTURE §8.2). */
export interface RatesResponse {
  base: 'BYN';
  source: string;
  source_url?: string;
  /** Дата курса YYYY-MM-DD (Europe/Minsk). */
  date: string;
  fetched_at: string;
  stale: boolean;
  rates: Record<RateCurrency, RateQuote>;
}

export interface CachedRates {
  data: RatesResponse;
  savedAt: string;
  ageMs: number;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

function isIsoDate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function isPositiveNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/** Проверяет и нормализует ответ курсов; null — если ответ не по контракту. */
export function validateRatesResponse(raw: unknown): RatesResponse | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (o.base !== 'BYN') return null;
  if (!isIsoDate(o.date)) return null;
  if (typeof o.fetched_at !== 'string' || Number.isNaN(Date.parse(o.fetched_at))) return null;
  if (!o.rates || typeof o.rates !== 'object') return null;
  const rawRates = o.rates as Record<string, unknown>;
  const rates = {} as Record<RateCurrency, RateQuote>;
  for (const currency of RATE_CURRENCIES) {
    const q = rawRates[currency];
    if (!q || typeof q !== 'object') return null;
    const quote = q as Record<string, unknown>;
    if (!isPositiveNumber(quote.buy) || !isPositiveNumber(quote.sell) || !isPositiveNumber(quote.raw_unit)) {
      return null;
    }
    rates[currency] = { buy: quote.buy, sell: quote.sell, raw_unit: quote.raw_unit };
  }
  return {
    base: 'BYN',
    source: typeof o.source === 'string' && o.source.trim() ? o.source : 'myfin.by',
    source_url: typeof o.source_url === 'string' ? o.source_url : undefined,
    date: o.date,
    fetched_at: o.fetched_at,
    stale: o.stale === true,
    rates,
  };
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

/** Читает последний хороший ответ из localStorage; битые/неполные данные игнорируются. */
export function readCachedRates(
  storage: StorageLike | null = defaultStorage(),
  now: number = Date.now(),
): CachedRates | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(RATES_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { savedAt?: unknown; data?: unknown } | null;
    const data = validateRatesResponse(parsed && typeof parsed === 'object' ? parsed.data ?? parsed : parsed);
    if (!data) return null;
    const savedAt =
      parsed && typeof parsed.savedAt === 'string' && !Number.isNaN(Date.parse(parsed.savedAt))
        ? parsed.savedAt
        : data.fetched_at;
    const savedMs = Date.parse(savedAt);
    return { data, savedAt, ageMs: Number.isFinite(savedMs) ? Math.max(0, now - savedMs) : 0 };
  } catch {
    return null;
  }
}

/** Сохраняет последний успешный ответ (не бросает при недоступном storage). */
export function writeCachedRates(
  data: RatesResponse,
  storage: StorageLike | null = defaultStorage(),
  now: Date = new Date(),
): void {
  if (!storage) return;
  try {
    storage.setItem(RATES_CACHE_KEY, JSON.stringify({ savedAt: now.toISOString(), data }));
  } catch {
    // переполнение квоты/приватный режим — работаем без кэша
  }
}

/** Курсы устарели: сервер пометил stale или ответ старше 15 минут. */
export function isRatesStale(data: RatesResponse | null | undefined, now: number = Date.now()): boolean {
  if (!data) return true;
  if (data.stale) return true;
  const fetchedMs = Date.parse(data.fetched_at);
  if (!Number.isFinite(fetchedMs)) return true;
  return now - fetchedMs > RATES_MAX_AGE_MS;
}

/**
 * Курс «сдать» (buy) для валюты; для BYN — 1; null, если курса нет.
 * Если rates не передан вовсе — берётся последний кэш из localStorage.
 */
export function rateFor(currency: Currency, rates?: RatesResponse | null): RateQuote | null {
  if (currency === 'BYN') return { buy: 1, sell: 1, raw_unit: 1 };
  const source = rates === undefined ? readCachedRates()?.data ?? null : rates;
  if (!source) return null;
  const quote = source.rates[currency];
  return quote && quote.buy > 0 ? quote : null;
}

/** amount_minor в валюте операции → base_amount_minor в BYN (целые копейки). */
export function convertToBaseMinor(amountMinor: number, buyRate: number): number {
  return Math.round(amountMinor * buyRate);
}

/** Достаёт понятный текст ошибки из результата supabase.functions.invoke (в т.ч. тело {error}). */
export async function extractRatesError(error: unknown): Promise<string> {
  const fallback = 'Не удалось получить курсы валют';
  if (!error) return fallback;
  if (typeof error === 'object') {
    const e = error as { message?: unknown; context?: unknown };
    const ctx = e.context as { json?: () => Promise<unknown>; clone?: () => { json?: () => Promise<unknown> } } | undefined;
    try {
      const source = ctx?.clone?.() ?? ctx;
      if (source && typeof source.json === 'function') {
        const body = (await source.json()) as { error?: unknown } | null;
        if (body && typeof body.error === 'string' && body.error.trim()) return body.error.trim();
      }
    } catch {
      // тело не JSON — берём message ниже
    }
    if (typeof e.message === 'string' && e.message.trim()) return e.message.trim();
  }
  if (typeof error === 'string' && error.trim()) return error.trim();
  return fallback;
}

export type RatesInvoke = () => Promise<{ data: unknown; error: unknown }>;

export interface FetchRatesOptions {
  /** Для тестов: подмена вызова Edge Function. */
  invoke?: RatesInvoke;
  /** Для тестов: хранилище кэша (null — не кэшировать). */
  storage?: StorageLike | null;
  now?: Date;
}

/**
 * Запрашивает курсы у Edge Function `rates` (POST, JWT пользователя), проверяет ответ
 * и сохраняет последний хороший ответ в localStorage. При ошибке бросает Error с текстом;
 * кэш при этом не затирается (фолбэк на кэш делает вызывающий код / useRates).
 */
export async function fetchRates(options: FetchRatesOptions = {}): Promise<RatesResponse> {
  const invoke: RatesInvoke =
    options.invoke ?? (() => requireSupabase().functions.invoke('rates', { method: 'POST' }));
  let result: { data: unknown; error: unknown };
  try {
    result = await invoke();
  } catch (err) {
    throw new Error(await extractRatesError(err));
  }
  if (result.error) {
    throw new Error(await extractRatesError(result.error));
  }
  const data = validateRatesResponse(result.data);
  if (!data) {
    throw new Error('Сервис курсов вернул неожиданный ответ. Попробуйте обновить позже.');
  }
  const storage = options.storage === undefined ? defaultStorage() : options.storage;
  writeCachedRates(data, storage, options.now ?? new Date());
  return data;
}

export interface RatesSnapshot {
  data: RatesResponse | null;
  error: string | null;
  fromCache: boolean;
  savedAt: string | null;
}

/**
 * Обновляет курсы и при ошибке gracefully откатывается на кэш localStorage
 * (или на ранее загруженные данные): data остаётся, error объясняет причину,
 * fromCache=true сигнализирует UI показать дату/устаревание.
 */
export async function loadRatesSnapshot(
  prev: RatesSnapshot,
  options: FetchRatesOptions = {},
): Promise<RatesSnapshot> {
  const now = options.now ?? new Date();
  const storage = options.storage === undefined ? defaultStorage() : options.storage;
  try {
    const data = await fetchRates({ ...options, storage, now });
    return { data, error: null, fromCache: false, savedAt: now.toISOString() };
  } catch (err) {
    const message = friendlyError(err, 'Не удалось получить курсы валют');
    const cached = readCachedRates(storage, now.getTime());
    const data = cached?.data ?? prev.data;
    return {
      data,
      error: message,
      fromCache: Boolean(data),
      savedAt: cached?.savedAt ?? prev.savedAt,
    };
  }
}
