// Чистый парсер блока «Лучшие курсы» со страницы https://myfin.by/currency/minsk.
// Без Deno/Node API — импортируется и в Edge Function, и в Vitest.

export type RateCurrency = 'USD' | 'EUR' | 'RUB';

export interface ParsedRate {
  /** BYN за 1 единицу валюты (для RUB уже поделено на 100). */
  buy: number;
  sell: number;
  /** Сколько единиц валюты котирует myfin.by: 1 для USD/EUR, 100 для RUB. */
  raw_unit: number;
}

export type ParsedRates = Record<RateCurrency, ParsedRate>;

export const MYFIN_URL = 'https://myfin.by/currency/minsk';
export const SUPPORTED_CURRENCIES: readonly RateCurrency[] = ['USD', 'EUR', 'RUB'];
export const RAW_UNITS: Record<RateCurrency, number> = { USD: 1, EUR: 1, RUB: 100 };

export class MyfinParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MyfinParseError';
  }
}

function round8(value: number): number {
  return Math.round(value * 1e8) / 1e8;
}

function parseRateNumber(raw: string): number | null {
  const cleaned = raw
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\u00a0/g, ' ')
    .replace(/,/g, '.')
    .replace(/[^\d.]/g, '');
  if (!/^\d+(\.\d+)?$/.test(cleaned)) return null;
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : null;
}

const ACCENT_RE =
  /<span[^>]*class="[^"]*\baccent\b[^"]*"[^>]*>([\s\S]*?)<\/span>/gi;

// Блок «Лучшие курсы» заканчивается перед следующим блоком (НБРБ / биржа).
function extractBestCoursesBlock(html: string): string {
  const marker = 'course-brief-info--best-courses';
  const start = html.indexOf(marker);
  if (start === -1) {
    throw new MyfinParseError('Не найден блок лучших курсов myfin.by');
  }
  let end = html.length;
  for (const next of ['course-brief-info--nbrb', 'course-brief-info--exchange']) {
    const idx = html.indexOf(next, start + marker.length);
    if (idx !== -1 && idx < end) end = idx;
  }
  return html.slice(start, end);
}

/**
 * Достаёт курсы USD/EUR/RUB из HTML myfin.by.
 * В блоке лучших курсов у каждой валюты: первый accent — «Сдать» (buy),
 * второй — «Купить» (sell). Для RUB котировка за 100 RUB нормализуется к 1.
 */
export function parseMyfinRates(html: string): ParsedRates {
  if (typeof html !== 'string' || html.length === 0) {
    throw new MyfinParseError('Пустой HTML myfin.by');
  }
  const block = extractBestCoursesBlock(html);

  const selectorRe = /data-popover-selector="currency(USD|EUR|RUB)"/g;
  const positions: Array<{ currency: RateCurrency; index: number }> = [];
  for (const match of block.matchAll(selectorRe)) {
    const currency = match[1] as RateCurrency;
    if (!positions.some((p) => p.currency === currency)) {
      positions.push({ currency, index: match.index ?? 0 });
    }
  }
  positions.sort((a, b) => a.index - b.index);

  const rates = {} as ParsedRates;
  for (let i = 0; i < positions.length; i++) {
    const { currency, index } = positions[i];
    let end = i + 1 < positions.length ? positions[i + 1].index : block.length;
    const footerIdx = block.indexOf('course-brief-info__footer', index);
    if (footerIdx !== -1 && footerIdx < end) end = footerIdx;
    const chunk = block.slice(index, end);

    // Строка с курсами идёт после popover-обёртки этой валюты.
    const rowIdx = chunk.indexOf('course-brief-info__r');
    const row = rowIdx === -1 ? '' : chunk.slice(rowIdx);
    const accents = [...row.matchAll(ACCENT_RE)].map((m) => m[1]);
    if (accents.length < 2) {
      throw new MyfinParseError(`Не найдены курсы «Сдать»/«Купить» для ${currency}`);
    }
    const buyRaw = parseRateNumber(accents[0]);
    const sellRaw = parseRateNumber(accents[1]);
    if (buyRaw === null || sellRaw === null || buyRaw <= 0 || sellRaw <= 0) {
      throw new MyfinParseError(`Некорректные числа курса для ${currency}`);
    }
    const unit = RAW_UNITS[currency];
    rates[currency] = {
      buy: round8(buyRaw / unit),
      sell: round8(sellRaw / unit),
      raw_unit: unit,
    };
  }

  for (const currency of SUPPORTED_CURRENCIES) {
    if (!rates[currency]) {
      throw new MyfinParseError(`В блоке лучших курсов нет валюты ${currency}`);
    }
  }
  return rates;
}
