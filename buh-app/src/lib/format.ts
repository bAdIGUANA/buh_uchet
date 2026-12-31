import type { Currency } from './types';

const moneyFormatter = new Intl.NumberFormat('ru-RU', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export const CURRENCY_SYMBOLS: Record<Currency, string> = {
  BYN: 'Br',
  USD: '$',
  EUR: '€',
  RUB: '₽',
};

export function currencySymbol(currency: Currency = 'BYN'): string {
  return CURRENCY_SYMBOLS[currency] ?? currency;
}

/** 123456 → «1 234,56 Br»; валюта по умолчанию — базовая BYN. Минус — типографский «−». */
export function formatMoney(minor: number, currency: Currency = 'BYN', withSymbol = true): string {
  const value = minor / 100;
  const text = moneyFormatter.format(value).replace(/[\u00A0\u202F]/g, ' ').replace(/^-/, '−');
  return withSymbol ? `${text} ${currencySymbol(currency)}` : text;
}

/** Сумма со знаком для списков: расход «−1 234,56 Br», доход «+1 234,56 $». */
export function formatSignedMoney(minor: number, type: 'expense' | 'income', currency: Currency = 'BYN'): string {
  const sign = type === 'expense' ? '−' : '+';
  return `${sign}${formatMoney(Math.abs(minor), currency)}`;
}

/** Доля 0..100 → «12,3%». */
export function formatPercent(share: number): string {
  const rounded = Math.round(share * 10) / 10;
  return `${String(rounded).replace('.', ',')}%`;
}

/** Русская форма числительного: pluralRu(5, ['операция', 'операции', 'операций']). */
export function pluralRu(n: number, forms: [string, string, string]): string {
  const abs = Math.abs(n) % 100;
  const last = abs % 10;
  if (abs > 10 && abs < 20) return forms[2];
  if (last > 1 && last < 5) return forms[1];
  if (last === 1) return forms[0];
  return forms[2];
}

export function formatOperationsCount(n: number): string {
  return `${n} ${pluralRu(n, ['операция', 'операции', 'операций'])}`;
}

export function formatRowsCount(n: number): string {
  return `${n} ${pluralRu(n, ['строка', 'строки', 'строк'])}`;
}
