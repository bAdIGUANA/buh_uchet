import { describe, expect, it } from 'vitest';
import { formatMinorForCsv, minorToInput, parseAmountToMinor } from '../src/lib/money';
import {
  addDaysIso,
  currentMonthKey,
  currentWeekRange,
  dayMonthGenitive,
  endOfWeekIso,
  formatDateRu,
  isValidIsoDate,
  localToday,
  monthLabel,
  monthRange,
  monthRangeLabel,
  parseDateRu,
  shiftMonth,
  shiftWeek,
  startOfWeekIso,
  weekDays,
  weekRangeLabel,
  weekdayShortRu,
} from '../src/lib/dates';
import { formatMoney, formatPercent, formatSignedMoney, pluralRu } from '../src/lib/format';

describe('parseAmountToMinor', () => {
  const cases: [string, number | null][] = [
    ['100', 10000],
    ['100,50', 10050],
    ['100.5', 10050],
    ['1 234,56', 123456],
    ['1\u00A0234,56 ₽', 123456],
    ['1,234.56', 123456],
    ['1.234,56', 123456],
    ['1 234 567,89', 123456789],
    ['1.234.567', 123456700],
    ['1,234,567', 123456700],
    ['1,234', 123400],
    ['−500,00', -50000],
    ['-500', -50000],
    ['(123,45)', -12345],
    ['(123,45) ₽', -12345],
    ['-1 234,56 $', -123456],
    ['+250,10', 25010],
    ['500 ₽', 50000],
    ['0', 0],
    ['0,00', 0],
    ['0,5', 50],
    ['0,05', 5],
    ['12,345', 1234500],
    ['0,125', null],
    ['abc', null],
    ['', null],
    ['   ', null],
    ['12,34,5', null],
    ['1,,2', null],
    ['--5', null],
    [',50', null],
    ['12.', null],
    ['1e3', null],
    ['19,99', 1999],
    ['0.1', 10],
    ['0.29', 29], // без float-ошибок: 0.29 * 100 = 28.999999999999996
    ['1.005,00', 100500],
    ['1.00,5', null],
  ];
  for (const [input, expected] of cases) {
    it(`${JSON.stringify(input)} → ${expected}`, () => {
      expect(parseAmountToMinor(input)).toBe(expected);
    });
  }
});

describe('formatMinorForCsv / minorToInput', () => {
  it('форматирует с запятой и двумя знаками', () => {
    expect(formatMinorForCsv(123456)).toBe('1234,56');
    expect(formatMinorForCsv(-123456)).toBe('-1234,56');
    expect(formatMinorForCsv(-5)).toBe('-0,05');
    expect(formatMinorForCsv(0)).toBe('0,00');
    expect(minorToInput(50000)).toBe('500,00');
  });

  it('round-trip: parseAmountToMinor(formatMinorForCsv(x)) === x', () => {
    for (const x of [0, 1, 5, 10, 99, 100, 12345, 123456, -123456, 999999999]) {
      expect(parseAmountToMinor(formatMinorForCsv(x))).toBe(x);
    }
  });
});

describe('parseDateRu', () => {
  const cases: [string, string | null][] = [
    ['01.12.2026', '2026-12-01'],
    ['1.2.2026', '2026-02-01'],
    ['31.12.26', '2026-12-31'],
    ['2026-12-31', '2026-12-31'],
    ['31/12/2026', '2026-12-31'],
    ['01.12.2026 14:35:00', '2026-12-01'],
    ['2026-12-01T14:35:00+03:00', '2026-12-01'],
    ['31.12.2026 00:00', '2026-12-31'],
    ['29.02.2024', '2024-02-29'],
    ['29.02.2026', null],
    ['31.04.2026', null],
    ['32.01.2026', null],
    ['13/13/2026', null],
    ['01-12-2026', null],
    ['', null],
    ['мусор', null],
    ['2026-13-01', null],
  ];
  for (const [input, expected] of cases) {
    it(`${JSON.stringify(input)} → ${expected}`, () => {
      expect(parseDateRu(input)).toBe(expected);
    });
  }
});

describe('локальные даты и месяцы', () => {
  it('localToday не сдвигает дату из-за UTC', () => {
    // 1 января 2026, 00:30 по местному времени
    expect(localToday(new Date(2026, 0, 1, 0, 30))).toBe('2026-01-01');
    // 31 декабря 2025, 23:30 по местному времени
    expect(localToday(new Date(2025, 11, 31, 23, 30))).toBe('2025-12-31');
  });

  it('monthKey / shiftMonth / подписи', () => {
    // Учётный месяц начинается 25-го: 24 декабря — ещё декабрь, 31 декабря — уже январь.
    expect(currentMonthKey(new Date(2026, 11, 24, 23, 59))).toBe('2026-12');
    expect(currentMonthKey(new Date(2026, 11, 31, 23, 59))).toBe('2027-01');
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
    expect(monthLabel('2026-12')).toBe('Декабрь 2026');
    expect(formatDateRu('2026-12-01')).toBe('01.12.2026');
    expect(addDaysIso('2026-12-31', 1)).toBe('2027-01-01');
  });

  it('isValidIsoDate', () => {
    expect(isValidIsoDate('2026-02-28')).toBe(true);
    expect(isValidIsoDate('2026-02-29')).toBe(false);
    expect(isValidIsoDate('2026-2-1')).toBe(false);
  });
});

describe('format', () => {
  it('formatMoney: BYN по умолчанию, символы валют, ru-RU, типографский минус', () => {
    expect(formatMoney(123456)).toBe('1 234,56 Br');
    expect(formatMoney(123456, 'BYN')).toBe('1 234,56 Br');
    expect(formatMoney(-5000)).toBe('−50,00 Br');
    expect(formatMoney(123456, 'USD')).toBe('1 234,56 $');
    expect(formatMoney(123456, 'EUR')).toBe('1 234,56 €');
    expect(formatMoney(123456, 'RUB')).toBe('1 234,56 ₽');
    expect(formatMoney(123456, 'BYN', false)).toBe('1 234,56');
    expect(formatMoney(0, 'USD')).toBe('0,00 $');
    expect(formatMoney(-5, 'EUR')).toBe('−0,05 €');
    expect(formatPercent(33.333)).toBe('33,3%');
    expect(formatPercent(100)).toBe('100%');
  });

  it('formatSignedMoney: знак по типу операции и валюта', () => {
    expect(formatSignedMoney(123456, 'expense')).toBe('−1 234,56 Br');
    expect(formatSignedMoney(123456, 'income')).toBe('+1 234,56 Br');
    expect(formatSignedMoney(10000, 'expense', 'USD')).toBe('−100,00 $');
    expect(formatSignedMoney(50000, 'income', 'RUB')).toBe('+500,00 ₽');
    expect(formatSignedMoney(-10000, 'expense', 'EUR')).toBe('−100,00 €');
  });

  it('недельные и диапазонные помощники дат (локальные даты)', () => {
    // 31.12.2026 — четверг; неделя 28.12.2026 (пн) – 03.01.2027 (вс)
    expect(startOfWeekIso('2026-12-31')).toBe('2026-12-28');
    expect(endOfWeekIso('2026-12-31')).toBe('2027-01-03');
    expect(weekRangeLabel('2026-12-28', '2027-01-03')).toBe('28 дек 2026 — 3 янв 2027');
    expect(weekRangeLabel('2026-12-30', '2027-01-05')).toBe('30 дек 2026 — 5 янв 2027');
    expect(weekRangeLabel('2026-12-07', '2026-12-13')).toBe('7 дек — 13 дек 2026');

    // Понедельник и воскресенье остаются в своей неделе
    expect(startOfWeekIso('2026-12-28')).toBe('2026-12-28');
    expect(endOfWeekIso('2026-12-28')).toBe('2027-01-03');
    expect(startOfWeekIso('2027-01-03')).toBe('2026-12-28');
    expect(endOfWeekIso('2027-01-03')).toBe('2027-01-03');
    // Воскресенье — конец недели, следующий день — новый понедельник
    expect(startOfWeekIso('2026-03-01')).toBe('2026-02-23');
    expect(endOfWeekIso('2026-03-01')).toBe('2026-03-01');
    // Високосный февраль
    expect(startOfWeekIso('2024-03-01')).toBe('2024-02-26');
    expect(endOfWeekIso('2024-03-01')).toBe('2024-03-03');

    expect(shiftWeek('2026-12-28', 1)).toBe('2027-01-04');
    expect(shiftWeek('2026-12-28', -1)).toBe('2026-12-21');
    expect(shiftWeek('2026-12-28', 0)).toBe('2026-12-28');

    const range = currentWeekRange(new Date(2026, 11, 31, 23, 59, 59));
    expect(range).toEqual({ start: '2026-12-28', end: '2027-01-03' });
    // локальная полночь 1 января 2027 (пятница) — та же неделя
    expect(currentWeekRange(new Date(2027, 0, 1, 0, 0, 1))).toEqual({
      start: '2026-12-28',
      end: '2027-01-03',
    });

    expect(weekDays('2026-12-28')).toEqual([
      '2026-12-28',
      '2026-12-29',
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
      '2027-01-03',
    ]);
    expect(weekDays('2026-12-28').map(weekdayShortRu)).toEqual(['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс']);

    expect(monthRange('2026-12')).toEqual({ start: '2026-11-25', end: '2026-12-24' });
    expect(monthRange('2024-02')).toEqual({ start: '2024-01-25', end: '2024-02-24' });
    expect(monthRange('2026-02')).toEqual({ start: '2026-01-25', end: '2026-02-24' });
    expect(monthRange('2027-01')).toEqual({ start: '2026-12-25', end: '2027-01-24' });
    expect(monthRangeLabel('2027-01')).toBe('25 дек 2026 — 24 янв 2027');

    expect(dayMonthGenitive('2026-12-01')).toBe('1 декабря');
    expect(dayMonthGenitive('2027-01-05')).toBe('5 января');
    expect(weekdayShortRu('2026-12-31')).toBe('чт');
  });

  it('pluralRu', () => {
    const forms: [string, string, string] = ['операция', 'операции', 'операций'];
    expect(pluralRu(1, forms)).toBe('операция');
    expect(pluralRu(2, forms)).toBe('операции');
    expect(pluralRu(5, forms)).toBe('операций');
    expect(pluralRu(11, forms)).toBe('операций');
    expect(pluralRu(21, forms)).toBe('операция');
    expect(pluralRu(112, forms)).toBe('операций');
  });
});
