import { describe, expect, it } from 'vitest';
import { formatMinorForCsv, minorToInput, parseAmountToMinor } from '../src/lib/money';
import {
  addDaysIso,
  currentMonthKey,
  formatDateRu,
  isValidIsoDate,
  localToday,
  monthLabel,
  parseDateRu,
  shiftMonth,
} from '../src/lib/dates';
import { formatMoney, formatPercent, pluralRu } from '../src/lib/format';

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
    expect(currentMonthKey(new Date(2026, 11, 31, 23, 59))).toBe('2026-12');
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
  it('formatMoney и formatPercent', () => {
    expect(formatMoney(123456)).toBe('1 234,56 ₽');
    expect(formatMoney(-5000)).toBe('-50,00 ₽');
    expect(formatPercent(33.333)).toBe('33,3%');
    expect(formatPercent(100)).toBe('100%');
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
