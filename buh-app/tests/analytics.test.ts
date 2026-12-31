import { describe, expect, it } from 'vitest';
import {
  dailyExpenses,
  dailyExpensesRange,
  expensesByCategory,
  expensesByCategoryRange,
  filterByPaidBy,
  filterMonth,
  filterRange,
  hasUnassignedAuthor,
  monthlySummary,
  monthTotals,
  rangeSummary,
  rangeTotals,
  topWithOther,
  totalsByMember,
  totalsByMemberRange,
  type AnalyticsCategory,
  type AnalyticsMember,
  type AnalyticsTx,
} from '../src/lib/analytics';
import { endOfWeekIso, startOfWeekIso } from '../src/lib/dates';

const categories: AnalyticsCategory[] = [
  { id: 'c1', name: 'Продукты', color: '#22c55e', kind: 'expense' },
  { id: 'c2', name: 'Транспорт', color: '#f97316', kind: 'expense' },
  { id: 'c3', name: 'Кафе', color: '#ef4444', kind: 'expense' },
  { id: 'c4', name: 'Зарплата', color: '#2563eb', kind: 'income' },
];

const members: AnalyticsMember[] = [
  { user_id: 'u1', display_name: 'Анна' },
  { user_id: 'u2', display_name: 'Иван' },
];

const tx = (
  occurred_on: string,
  type: 'expense' | 'income',
  amount_minor: number,
  category_id: string | null,
  paid_by: string | null = 'u1',
  base_amount_minor: number = amount_minor,
): AnalyticsTx => ({ occurred_on, type, amount_minor, base_amount_minor, category_id, paid_by });

const txs: AnalyticsTx[] = [
  tx('2026-12-01', 'expense', 150000, 'c1', 'u1'),
  tx('2026-12-01', 'expense', 50000, 'c2', 'u2'),
  tx('2026-12-05', 'expense', 30000, 'c3', 'u1'),
  tx('2026-12-05', 'income', 5000000, 'c4', 'u2'),
  tx('2026-12-10', 'expense', 10000, null, null),
  tx('2026-12-10', 'expense', 20000, 'c3', 'u3'), // участник не из списка
  tx('2026-11-24', 'expense', 99900, 'c1', 'u1'), // другой месяц (24 ноября — ещё ноябрь)
  tx('2026-12-24', 'income', 100000, 'c4', 'u1'), // последний день декабря (учётный месяц 25.11–24.12)
];

describe('monthTotals / filterMonth', () => {
  it('итоги за месяц: расходы, доходы, баланс', () => {
    expect(monthTotals(txs, '2026-12')).toEqual({
      expenses: 260000,
      income: 5100000,
      balance: 4840000,
    });
  });

  it('пустой месяц — нули', () => {
    expect(monthTotals(txs, '2026-01')).toEqual({ expenses: 0, income: 0, balance: 0 });
  });

  it('filterMonth оставляет только операции месяца', () => {
    expect(filterMonth(txs, '2026-12')).toHaveLength(7);
    expect(filterMonth(txs, '2026-11')).toHaveLength(1);
  });
});

describe('expensesByCategory', () => {
  it('группирует расходы месяца, считает доли, сортирует по убыванию', () => {
    const rows = expensesByCategory(txs, categories, '2026-12');
    expect(rows.map((r) => [r.name, r.amountMinor])).toEqual([
      ['Продукты', 150000],
      ['Кафе', 50000],
      ['Транспорт', 50000],
      ['Без категории', 10000],
    ]);
    expect(rows[0].share).toBeCloseTo((150000 / 260000) * 100, 5);
    expect(rows.reduce((s, r) => s + r.share, 0)).toBeCloseTo(100, 5);
  });

  it('доходы по категориям считаются отдельно', () => {
    const rows = expensesByCategory(txs, categories, '2026-12', 'income');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: 'Зарплата', amountMinor: 5100000, share: 100 });
  });

  it('topWithOther: топ-5 и «Прочее» только когда категорий больше 5', () => {
    const many = Array.from({ length: 7 }, (_, i) => ({
      categoryId: `c${i}`,
      name: `Кат ${i}`,
      color: '#000',
      amountMinor: (7 - i) * 100,
      share: 0,
    }));
    const top = topWithOther(many, 5);
    expect(top).toHaveLength(6);
    expect(top[5].amountMinor).toBe(300);
    // суммы: 700,600,500,400,300 → в «Прочее» 200+100=300
    expect(top[5].amountMinor).toBe(300);
    expect(topWithOther(many.slice(0, 5), 5)).toHaveLength(5);
  });
});

describe('totalsByMember', () => {
  it('группирует расходы по участникам, неизвестные — «Не указано»', () => {
    const rows = totalsByMember(txs, members, '2026-12');
    expect(rows.map((r) => [r.name, r.amountMinor])).toEqual([
      ['Анна', 180000],
      ['Иван', 50000],
      ['Не указано', 30000],
    ]);
    expect(rows[0].share).toBeCloseTo((180000 / 260000) * 100, 5);
    expect(rows[2].userId).toBeNull();
  });

  it('без операций за месяц — пустой список', () => {
    expect(totalsByMember(txs, members, '2026-01')).toEqual([]);
  });
});

describe('dailyExpenses', () => {
  it('возвращает все дни учётного месяца (25.11–24.12), включая нулевые', () => {
    const days = dailyExpenses(txs, '2026-12');
    expect(days).toHaveLength(30);
    expect(days[0]).toMatchObject({ day: 25, date: '2026-11-25', amountMinor: 0 });
    expect(days[6]).toMatchObject({ day: 1, date: '2026-12-01', amountMinor: 200000 });
    expect(days[10]).toMatchObject({ day: 5, amountMinor: 30000 });
    expect(days[15]).toMatchObject({ day: 10, amountMinor: 30000 });
    expect(days[29]).toMatchObject({ day: 24, date: '2026-12-24', amountMinor: 0 });
    expect(days.reduce((s, d) => s + d.amountMinor, 0)).toBe(260000);
  });

  it('длина учётного месяца зависит от февраля', () => {
    expect(dailyExpenses([], '2026-03')).toHaveLength(28);
    expect(dailyExpenses([], '2024-03')).toHaveLength(29);
    expect(dailyExpenses([], '2026-02')).toHaveLength(31);
  });
});

describe('monthlySummary', () => {
  it('собирает все срезы за месяц', () => {
    const s = monthlySummary(txs, categories, members, '2026-12');
    expect(s.month).toBe('2026-12');
    expect(s.totals.expenses).toBe(260000);
    expect(s.expenseCategories).toHaveLength(4);
    expect(s.expenseByMember).toHaveLength(3);
    expect(s.dailyExpenses).toHaveLength(30);
  });
});

describe('v1.1: агрегации по base_amount_minor', () => {
  it('итоги, категории, участники и график считают base_amount_minor, а не amount_minor', () => {
    const foreign: AnalyticsTx[] = [
      // 100 USD по курсу 3,028 → 30280 BYN-копеек
      tx('2026-12-01', 'expense', 10000, 'c1', 'u1', 30280),
      // 500 RUB по курсу 0,034713 → 1736 (round(50000 * 0.034713) = 1736)
      tx('2026-12-02', 'expense', 50000, 'c2', 'u2', 1736),
      tx('2026-12-02', 'income', 10000, 'c4', 'u1', 30280),
    ];
    expect(rangeTotals(foreign, '2026-12-01', '2026-12-02')).toEqual({
      expenses: 32016,
      income: 30280,
      balance: -1736,
    });
    expect(expensesByCategoryRange(foreign, categories, { start: '2026-12-01', end: '2026-12-02' })).toEqual([
      expect.objectContaining({ name: 'Продукты', amountMinor: 30280 }),
      expect.objectContaining({ name: 'Транспорт', amountMinor: 1736 }),
    ]);
    expect(
      totalsByMemberRange(foreign, members, { start: '2026-12-01', end: '2026-12-02' }).map((r) => [
        r.name,
        r.amountMinor,
      ]),
    ).toEqual([
      ['Анна', 30280],
      ['Иван', 1736],
    ]);
    expect(dailyExpensesRange(foreign, '2026-12-01', '2026-12-02').map((d) => d.amountMinor)).toEqual([30280, 1736]);
  });

  it('rangeSummary за неделю Пн–Вс: 7 точек, границы диапазона включительны', () => {
    // 30.12.2026 — среда; неделя 28.12.2026 (пн) – 03.01.2027 (вс)
    const start = startOfWeekIso('2026-12-31');
    const end = endOfWeekIso('2026-12-31');
    expect(start).toBe('2026-12-28');
    expect(end).toBe('2027-01-03');

    const weekTxs: AnalyticsTx[] = [
      tx('2026-12-27', 'expense', 999, 'c1', 'u1'), // воскресенье прошлой недели
      tx('2026-12-28', 'expense', 1000, 'c1', 'u1'),
      tx('2026-12-31', 'expense', 2000, 'c2', 'u2'),
      tx('2027-01-03', 'expense', 3000, 'c2', null),
      tx('2027-01-03', 'income', 5000, 'c4', 'u1'),
      tx('2027-01-04', 'expense', 888, 'c1', 'u1'), // понедельник следующей недели
    ];
    expect(filterRange(weekTxs, start, end).map((t) => t.occurred_on)).toEqual([
      '2026-12-28',
      '2026-12-31',
      '2027-01-03',
      '2027-01-03',
    ]);
    const s = rangeSummary(weekTxs, categories, members, { start, end });
    expect(s.dailyExpenses).toHaveLength(7);
    expect(s.dailyExpenses.map((d) => d.date)).toEqual([
      '2026-12-28',
      '2026-12-29',
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
      '2027-01-03',
    ]);
    expect(s.dailyExpenses.map((d) => d.amountMinor)).toEqual([1000, 0, 0, 2000, 0, 0, 3000]);
    expect(s.totals).toEqual({ expenses: 6000, income: 5000, balance: -1000 });
    expect(s.expenseByMember.map((r) => [r.name, r.amountMinor])).toEqual([
      ['Не указано', 3000],
      ['Иван', 2000],
      ['Анна', 1000],
    ]);
  });

  it('фильтр по участнику: конкретный userId и «none» (без автора/неизвестный)', () => {
    const list: AnalyticsTx[] = [
      tx('2026-12-01', 'expense', 100, 'c1', 'u1'),
      tx('2026-12-02', 'expense', 200, 'c2', 'u2'),
      tx('2026-12-03', 'expense', 300, 'c1', null),
      tx('2026-12-04', 'expense', 400, 'c2', 'u3'), // не из участников семьи
      tx('2026-12-05', 'income', 500, 'c4', 'u2'),
    ];
    const range = { start: '2026-12-01', end: '2026-12-31' };
    expect(filterByPaidBy(list, 'all', members)).toHaveLength(5);
    expect(filterByPaidBy(list, 'joint', members)).toHaveLength(5);
    expect(rangeSummary(list, categories, members, range, 'joint').totals).toEqual({
      expenses: 1000,
      income: 500,
      balance: -500,
    });
    expect(filterByPaidBy(list, 'u1', members).map((t) => t.amount_minor)).toEqual([100]);
    expect(filterByPaidBy(list, 'none', members).map((t) => t.amount_minor)).toEqual([300, 400]);
    expect(hasUnassignedAuthor(list, members)).toBe(true);
    expect(hasUnassignedAuthor([list[0], list[1]], members)).toBe(false);

    const u1 = rangeSummary(list, categories, members, range, 'u1');
    expect(u1.totals).toEqual({ expenses: 100, income: 0, balance: -100 });
    expect(u1.expenseCategories.map((r) => [r.name, r.amountMinor])).toEqual([['Продукты', 100]]);
    expect(u1.expenseByMember.map((r) => [r.name, r.amountMinor])).toEqual([['Анна', 100]]);
    expect(u1.dailyExpenses.filter((d) => d.amountMinor > 0).map((d) => [d.date, d.amountMinor])).toEqual([
      ['2026-12-01', 100],
    ]);

    const none = rangeSummary(list, categories, members, range, 'none');
    expect(none.totals.expenses).toBe(700);
    expect(none.expenseCategories.map((r) => [r.name, r.amountMinor])).toEqual([
      ['Транспорт', 400],
      ['Продукты', 300],
    ]);
    expect(none.expenseByMember.map((r) => [r.name, r.amountMinor])).toEqual([['Не указано', 700]]);
  });
});
