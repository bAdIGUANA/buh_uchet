/** Локальная дата «сегодня» в формате YYYY-MM-DD (без UTC-сдвига). */
export function localToday(now: Date = new Date()): string {
  return toIsoDate(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

export function toIsoDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function daysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate();
}

export function isValidIsoDate(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year < 1900 || year > 2200 || month < 1 || month > 12 || day < 1) return false;
  return day <= daysInMonth(year, month);
}

function buildDate(year: number, month: number, day: number): string | null {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (year < 1900 || year > 2200 || month < 1 || month > 12 || day < 1) return null;
  if (day > daysInMonth(year, month)) return null;
  return toIsoDate(year, month, day);
}

/**
 * Парсит дату из банковской выписки/CSV: DD.MM.YYYY, DD.MM.YY, YYYY-MM-DD, DD/MM/YYYY.
 * Время (после пробела или «T») отбрасывается. Возвращает YYYY-MM-DD или null.
 */
export function parseDateRu(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  let s = raw.trim().replace(/^["']|["']$/g, '').trim();
  if (!s) return null;
  // Отбрасываем время: «31.12.2026 12:30:00», «2026-12-31T12:30:00»
  s = s.split(/[T\s]/)[0];
  if (!s) return null;

  let m = /^(\d{1,2})[./](\d{1,2})[./](\d{4}|\d{2})$/.exec(s);
  if (m) {
    const day = Number(m[1]);
    const month = Number(m[2]);
    let year = Number(m[3]);
    if (m[3].length === 2) year += 2000;
    return buildDate(year, month, day);
  }

  m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) {
    return buildDate(Number(m[1]), Number(m[2]), Number(m[3]));
  }

  m = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(s);
  if (m) {
    return buildDate(Number(m[1]), Number(m[2]), Number(m[3]));
  }

  return null;
}

/** YYYY-MM → YYYY-MM (валидация). */
export function isMonthKey(value: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

/** Зарплатный месяц начинается 25-го числа: 25 дек–24 янв = январь. */
export const ACCOUNTING_MONTH_START_DAY = 25;

function offsetMonthKey(monthKey: string, delta: number): string {
  const [y, m] = monthKey.split('-').map(Number);
  const total = y * 12 + (m - 1) + delta;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
}

export function monthOf(dateStr: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateStr);
  if (!match) return dateStr.slice(0, 7);
  const key = `${match[1]}-${match[2]}`;
  return Number(match[3]) >= ACCOUNTING_MONTH_START_DAY ? offsetMonthKey(key, 1) : key;
}

export function currentMonthKey(now: Date = new Date()): string {
  return monthOf(localToday(now));
}

export function shiftMonth(monthKey: string, delta: number): string {
  return offsetMonthKey(monthKey, delta);
}

export function daysInMonthKey(monthKey: string): number {
  const [y, m] = monthKey.split('-').map(Number);
  return daysInMonth(y, m);
}

const MONTHS_NOMINATIVE = [
  'Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь',
  'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь',
];

const MONTHS_GENITIVE = [
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
];

/** «Декабрь 2026» */
export function monthLabel(monthKey: string): string {
  const [y, m] = monthKey.split('-').map(Number);
  return `${MONTHS_NOMINATIVE[m - 1] ?? ''} ${y}`;
}

/** «31.12.2026» */
export function formatDateRu(dateStr: string): string {
  const [y, m, d] = dateStr.split('-');
  return `${d}.${m}.${y}`;
}

/** «31 декабря 2026» */
export function formatDateLongRu(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  return `${d} ${MONTHS_GENITIVE[m - 1] ?? ''} ${y}`;
}

const WEEKDAYS = ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'];

/** «31 декабря 2026, четверг» */
export function formatDateWithWeekday(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const wd = new Date(y, m - 1, d).getDay();
  return `${formatDateLongRu(dateStr)}, ${WEEKDAYS[wd]}`;
}

export function addDaysIso(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d + days);
  return localToday(dt);
}

export function compareIsoDesc(a: string, b: string): number {
  return a < b ? 1 : a > b ? -1 : 0;
}

// ---------- Недели (понедельник–воскресенье, локальные даты) ----------

const MONTHS_GENITIVE_SHORT = [
  'янв', 'фев', 'мар', 'апр', 'мая', 'июн',
  'июл', 'авг', 'сен', 'окт', 'ноя', 'дек',
];

const WEEKDAYS_SHORT = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];

/** Понедельник недели, содержащей dateStr (YYYY-MM-DD). */
export function startOfWeekIso(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const wd = new Date(y, m - 1, d).getDay(); // 0 = воскресенье
  const offset = (wd + 6) % 7;
  return addDaysIso(dateStr, -offset);
}

/** Воскресенье недели, содержащей dateStr (YYYY-MM-DD). */
export function endOfWeekIso(dateStr: string): string {
  return addDaysIso(startOfWeekIso(dateStr), 6);
}

/** Сдвиг недели на delta недель; возвращает понедельник новой недели. */
export function shiftWeek(start: string, delta: number): string {
  return startOfWeekIso(addDaysIso(start, delta * 7));
}

/** Текущая неделя (пн–вс) по локальной дате. */
export function currentWeekRange(now: Date = new Date()): { start: string; end: string } {
  const start = startOfWeekIso(localToday(now));
  return { start, end: endOfWeekIso(start) };
}

/** «30 дек — 5 янв 2027» */
export function weekRangeLabel(start: string, end: string): string {
  const [y1, m1, d1] = start.split('-').map(Number);
  const [y2, m2, d2] = end.split('-').map(Number);
  const left = `${d1} ${MONTHS_GENITIVE_SHORT[m1 - 1] ?? ''}`;
  const right = `${d2} ${MONTHS_GENITIVE_SHORT[m2 - 1] ?? ''} ${y2}`;
  return y1 === y2 ? `${left} — ${right}` : `${left} ${y1} — ${right}`;
}

/** Учётный месяц: с 25-го предыдущего месяца по 24-е включительно (YYYY-MM-DD). */
export function monthRange(monthKey: string): { start: string; end: string } {
  const prev = offsetMonthKey(monthKey, -1);
  return { start: `${prev}-25`, end: `${monthKey}-24` };
}

/** «25 дек 2026 — 24 янв 2027» */
export function monthRangeLabel(monthKey: string): string {
  const { start, end } = monthRange(monthKey);
  return weekRangeLabel(start, end);
}

/** 7 дат недели Пн–Вс, начиная с start (понедельник). */
export function weekDays(start: string): string[] {
  return Array.from({ length: 7 }, (_, i) => addDaysIso(start, i));
}

/** «1 декабря» (без года, родительный падеж). */
export function dayMonthGenitive(dateStr: string): string {
  const [, m, d] = dateStr.split('-').map(Number);
  return `${d} ${MONTHS_GENITIVE[m - 1] ?? ''}`;
}

/** Короткий день недели: «пн», «вт», … */
export function weekdayShortRu(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  return WEEKDAYS_SHORT[new Date(y, m - 1, d).getDay()];
}
