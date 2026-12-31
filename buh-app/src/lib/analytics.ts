import { monthOf } from './dates';
import type { TxType } from './types';

/** Минимум, необходимый аналитике от операции. */
export interface AnalyticsTx {
  type: TxType;
  amount_minor: number;
  occurred_on: string;
  category_id: string | null;
  paid_by: string | null;
}

export interface AnalyticsCategory {
  id: string;
  name: string;
  color?: string;
  kind?: TxType;
}

export interface AnalyticsMember {
  user_id: string;
  display_name: string;
}

export const UNCATEGORIZED_LABEL = 'Без категории';
export const UNASSIGNED_LABEL = 'Не указано';
const UNCATEGORIZED_COLOR = '#94a3b8';

export interface Totals {
  expenses: number;
  income: number;
  balance: number;
}

export function filterMonth<T extends Pick<AnalyticsTx, 'occurred_on'>>(txs: T[], month: string): T[] {
  return txs.filter((tx) => monthOf(tx.occurred_on) === month);
}

export function monthTotals(txs: AnalyticsTx[], month: string): Totals {
  let expenses = 0;
  let income = 0;
  for (const tx of txs) {
    if (monthOf(tx.occurred_on) !== month) continue;
    if (tx.type === 'expense') expenses += tx.amount_minor;
    else income += tx.amount_minor;
  }
  return { expenses, income, balance: income - expenses };
}

export function sumByType(txs: AnalyticsTx[], type: TxType): number {
  let sum = 0;
  for (const tx of txs) if (tx.type === type) sum += tx.amount_minor;
  return sum;
}

export interface CategoryShare {
  categoryId: string | null;
  name: string;
  color: string;
  amountMinor: number;
  /** Доля в процентах 0..100. */
  share: number;
}

/** Группировка по категориям (по умолчанию — расходы) за месяц, сортировка по сумме убыв. */
export function expensesByCategory(
  txs: AnalyticsTx[],
  categories: AnalyticsCategory[],
  month: string,
  type: TxType = 'expense',
): CategoryShare[] {
  const catMap = new Map(categories.map((c) => [c.id, c]));
  const groups = new Map<string, { categoryId: string | null; name: string; color: string; amountMinor: number }>();
  let total = 0;

  for (const tx of txs) {
    if (tx.type !== type || monthOf(tx.occurred_on) !== month) continue;
    const cat = tx.category_id ? catMap.get(tx.category_id) : undefined;
    const key = cat ? cat.id : '__none__';
    let g = groups.get(key);
    if (!g) {
      g = {
        categoryId: cat ? cat.id : null,
        name: cat ? cat.name : UNCATEGORIZED_LABEL,
        color: cat?.color ?? UNCATEGORIZED_COLOR,
        amountMinor: 0,
      };
      groups.set(key, g);
    }
    g.amountMinor += tx.amount_minor;
    total += tx.amount_minor;
  }

  return [...groups.values()]
    .map((g) => ({ ...g, share: total > 0 ? (g.amountMinor / total) * 100 : 0 }))
    .sort((a, b) => b.amountMinor - a.amountMinor || a.name.localeCompare(b.name, 'ru'));
}

/**
 * Топ-N категорий + агрегат «Прочее» для остальных (для обзора).
 * Если категорий ≤ topN — «Прочее» не добавляется.
 */
export function topWithOther(rows: CategoryShare[], topN = 5): CategoryShare[] {
  if (rows.length <= topN) return rows;
  const head = rows.slice(0, topN);
  const rest = rows.slice(topN);
  const amountMinor = rest.reduce((s, r) => s + r.amountMinor, 0);
  const total = rows.reduce((s, r) => s + r.amountMinor, 0);
  return [
    ...head,
    {
      categoryId: null,
      name: 'Прочее',
      color: UNCATEGORIZED_COLOR,
      amountMinor,
      share: total > 0 ? (amountMinor / total) * 100 : 0,
    },
  ];
}

export interface MemberShare {
  userId: string | null;
  name: string;
  amountMinor: number;
  share: number;
}

/** Расходы (или доходы) по участникам за месяц; paid_by=null/неизвестный → «Не указано». */
export function totalsByMember(
  txs: AnalyticsTx[],
  members: AnalyticsMember[],
  month: string,
  type: TxType = 'expense',
): MemberShare[] {
  const memberMap = new Map(members.map((m) => [m.user_id, m.display_name]));
  const groups = new Map<string, { userId: string | null; name: string; amountMinor: number }>();
  let total = 0;
  for (const tx of txs) {
    if (tx.type !== type || monthOf(tx.occurred_on) !== month) continue;
    const known = tx.paid_by ? memberMap.get(tx.paid_by) : undefined;
    const key = known ? (tx.paid_by as string) : '__none__';
    let g = groups.get(key);
    if (!g) {
      g = { userId: known ? tx.paid_by : null, name: known ?? UNASSIGNED_LABEL, amountMinor: 0 };
      groups.set(key, g);
    }
    g.amountMinor += tx.amount_minor;
    total += tx.amount_minor;
  }
  return [...groups.values()]
    .map((g) => ({ ...g, share: total > 0 ? (g.amountMinor / total) * 100 : 0 }))
    .sort((a, b) => b.amountMinor - a.amountMinor || a.name.localeCompare(b.name, 'ru'));
}

export interface DayExpense {
  day: number;
  date: string;
  amountMinor: number;
}

/** Расходы по каждому дню месяца (дни без трат — 0). */
export function dailyExpenses(txs: AnalyticsTx[], month: string): DayExpense[] {
  const [y, m] = month.split('-').map(Number);
  const days = new Date(y, m, 0).getDate();
  const result: DayExpense[] = [];
  for (let d = 1; d <= days; d++) {
    result.push({
      day: d,
      date: `${month}-${String(d).padStart(2, '0')}`,
      amountMinor: 0,
    });
  }
  for (const tx of txs) {
    if (tx.type !== 'expense' || monthOf(tx.occurred_on) !== month) continue;
    const day = Number(tx.occurred_on.slice(8, 10));
    if (day >= 1 && day <= days) result[day - 1].amountMinor += tx.amount_minor;
  }
  return result;
}

export interface MonthlySummary {
  month: string;
  totals: Totals;
  expenseCategories: CategoryShare[];
  expenseByMember: MemberShare[];
  dailyExpenses: DayExpense[];
}

export function monthlySummary(
  txs: AnalyticsTx[],
  categories: AnalyticsCategory[],
  members: AnalyticsMember[],
  month: string,
): MonthlySummary {
  return {
    month,
    totals: monthTotals(txs, month),
    expenseCategories: expensesByCategory(txs, categories, month, 'expense'),
    expenseByMember: totalsByMember(txs, members, month, 'expense'),
    dailyExpenses: dailyExpenses(txs, month),
  };
}
