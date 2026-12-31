import { describe, expect, it } from 'vitest';
import {
  dailyExpenses,
  expensesByCategory,
  filterMonth,
  monthlySummary,
  monthTotals,
  topWithOther,
  totalsByMember,
  type AnalyticsCategory,
  type AnalyticsMember,
  type AnalyticsTx,
} from '../src/lib/analytics';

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
): AnalyticsTx => ({ occurred_on, type, amount_minor, category_id, paid_by });

const txs: AnalyticsTx[] = [
  tx('2026-12-01', 'expense', 150000, 'c1', 'u1'),
  tx('2026-12-01', 'expense', 50000, 'c2', 'u2'),
  tx('2026-12-05', 'expense', 30000, 'c3', 'u1'),
  tx('2026-12-05', 'income', 5000000, 'c4', 'u2'),
  tx('2026-12-10', 'expense', 10000, null, null),
  tx('2026-12-10', 'expense', 20000, 'c3', 'u3'), // участник не из списка
  tx('2026-11-30', 'expense', 99900, 'c1', 'u1'), // другой месяц
  tx('2026-12-31', 'income', 100000, 'c4', 'u1'),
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
  it('возвращает все дни месяца, включая нулевые', () => {
    const days = dailyExpenses(txs, '2026-12');
    expect(days).toHaveLength(31);
    expect(days[0]).toMatchObject({ day: 1, date: '2026-12-01', amountMinor: 200000 });
    expect(days[4]).toMatchObject({ day: 5, amountMinor: 30000 });
    expect(days[9]).toMatchObject({ day: 10, amountMinor: 30000 });
    expect(days[1]).toMatchObject({ day: 2, amountMinor: 0 });
    expect(days.reduce((s, d) => s + d.amountMinor, 0)).toBe(260000);
  });

  it('февраль високосного года — 29 дней', () => {
    expect(dailyExpenses([], '2024-02')).toHaveLength(29);
    expect(dailyExpenses([], '2026-02')).toHaveLength(28);
  });
});

describe('monthlySummary', () => {
  it('собирает все срезы за месяц', () => {
    const s = monthlySummary(txs, categories, members, '2026-12');
    expect(s.month).toBe('2026-12');
    expect(s.totals.expenses).toBe(260000);
    expect(s.expenseCategories).toHaveLength(4);
    expect(s.expenseByMember).toHaveLength(3);
    expect(s.dailyExpenses).toHaveLength(31);
  });
});
