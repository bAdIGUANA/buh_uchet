import { addDaysIso, monthOf, monthRange } from './dates';
import type { TxType } from './types';

/** Минимум, необходимый аналитике от операции. Все суммы — в базовой валюте BYN (base_amount_minor). */
export interface AnalyticsTx {
  type: TxType;
  amount_minor: number;
  base_amount_minor: number;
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

export interface DateRange {
  start: string;
  end: string;
}

/** Фильтр по автору операции: все (all/joint), только без автора, или конкретный участник. */
export type PaidByFilter = 'all' | 'joint' | 'none' | (string & {});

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

/** Операции в диапазоне дат включительно (YYYY-MM-DD). */
export function filterRange<T extends Pick<AnalyticsTx, 'occurred_on'>>(txs: T[], start: string, end: string): T[] {
  return txs.filter((tx) => tx.occurred_on >= start && tx.occurred_on <= end);
}

/**
 * Фильтр по автору: 'all' — все; 'none' — без автора (paid_by = null или не из участников);
 * иначе — операции указанного участника.
 */
export function filterByPaidBy<T extends Pick<AnalyticsTx, 'paid_by'>>(
  txs: T[],
  paidBy: PaidByFilter,
  members: AnalyticsMember[],
): T[] {
  if (paidBy === 'all' || paidBy === 'joint') return txs;
  if (paidBy === 'none') {
    const known = new Set(members.map((m) => m.user_id));
    return txs.filter((tx) => !tx.paid_by || !known.has(tx.paid_by));
  }
  return txs.filter((tx) => tx.paid_by === paidBy);
}

/** Итоги за произвольный диапазон дат (по base_amount_minor). */
export function rangeTotals(txs: AnalyticsTx[], start: string, end: string): Totals {
  let expenses = 0;
  let income = 0;
  for (const tx of txs) {
    if (tx.occurred_on < start || tx.occurred_on > end) continue;
    if (tx.type === 'expense') expenses += tx.base_amount_minor;
    else income += tx.base_amount_minor;
  }
  return { expenses, income, balance: income - expenses };
}

export function monthTotals(txs: AnalyticsTx[], month: string): Totals {
  const r = monthRange(month);
  return rangeTotals(txs, r.start, r.end);
}

export function sumByType(txs: AnalyticsTx[], type: TxType): number {
  let sum = 0;
  for (const tx of txs) if (tx.type === type) sum += tx.base_amount_minor;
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

/** Группировка по категориям (по умолчанию — расходы) за диапазон, сортировка по сумме убыв. */
export function expensesByCategoryRange(
  txs: AnalyticsTx[],
  categories: AnalyticsCategory[],
  range: DateRange,
  type: TxType = 'expense',
): CategoryShare[] {
  const catMap = new Map(categories.map((c) => [c.id, c]));
  const groups = new Map<string, { categoryId: string | null; name: string; color: string; amountMinor: number }>();
  let total = 0;

  for (const tx of txs) {
    if (tx.type !== type || tx.occurred_on < range.start || tx.occurred_on > range.end) continue;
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
    g.amountMinor += tx.base_amount_minor;
    total += tx.base_amount_minor;
  }

  return [...groups.values()]
    .map((g) => ({ ...g, share: total > 0 ? (g.amountMinor / total) * 100 : 0 }))
    .sort((a, b) => b.amountMinor - a.amountMinor || a.name.localeCompare(b.name, 'ru'));
}

/** Группировка по категориям за месяц (обёртка над expensesByCategoryRange). */
export function expensesByCategory(
  txs: AnalyticsTx[],
  categories: AnalyticsCategory[],
  month: string,
  type: TxType = 'expense',
): CategoryShare[] {
  return expensesByCategoryRange(txs, categories, monthRange(month), type);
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

/** Расходы (или доходы) по участникам за диапазон; paid_by=null/неизвестный → «Не указано». */
export function totalsByMemberRange(
  txs: AnalyticsTx[],
  members: AnalyticsMember[],
  range: DateRange,
  type: TxType = 'expense',
): MemberShare[] {
  const memberMap = new Map(members.map((m) => [m.user_id, m.display_name]));
  const groups = new Map<string, { userId: string | null; name: string; amountMinor: number }>();
  let total = 0;
  for (const tx of txs) {
    if (tx.type !== type || tx.occurred_on < range.start || tx.occurred_on > range.end) continue;
    const known = tx.paid_by ? memberMap.get(tx.paid_by) : undefined;
    const key = known ? (tx.paid_by as string) : '__none__';
    let g = groups.get(key);
    if (!g) {
      g = { userId: known ? tx.paid_by : null, name: known ?? UNASSIGNED_LABEL, amountMinor: 0 };
      groups.set(key, g);
    }
    g.amountMinor += tx.base_amount_minor;
    total += tx.base_amount_minor;
  }
  return [...groups.values()]
    .map((g) => ({ ...g, share: total > 0 ? (g.amountMinor / total) * 100 : 0 }))
    .sort((a, b) => b.amountMinor - a.amountMinor || a.name.localeCompare(b.name, 'ru'));
}

export function totalsByMember(
  txs: AnalyticsTx[],
  members: AnalyticsMember[],
  month: string,
  type: TxType = 'expense',
): MemberShare[] {
  return totalsByMemberRange(txs, members, monthRange(month), type);
}

export interface DayExpense {
  day: number;
  date: string;
  amountMinor: number;
}

/** Расходы по каждому дню диапазона (дни без трат — 0). Для недели — 7 дней Пн–Вс. */
export function dailyExpensesRange(txs: AnalyticsTx[], start: string, end: string): DayExpense[] {
  if (end < start) return [];
  const result: DayExpense[] = [];
  const indexByDate = new Map<string, number>();
  for (let date = start; date <= end; date = addDaysIso(date, 1)) {
    indexByDate.set(date, result.length);
    result.push({ day: Number(date.slice(8, 10)), date, amountMinor: 0 });
    // ponytail: предохранитель от случайного огромного диапазона (10 лет)
    if (result.length >= 3660) break;
  }
  for (const tx of txs) {
    if (tx.type !== 'expense') continue;
    const idx = indexByDate.get(tx.occurred_on);
    if (idx !== undefined) result[idx].amountMinor += tx.base_amount_minor;
  }
  return result;
}

/** Расходы по каждому дню месяца (дни без трат — 0). */
export function dailyExpenses(txs: AnalyticsTx[], month: string): DayExpense[] {
  const r = monthRange(month);
  return dailyExpensesRange(txs, r.start, r.end);
}

export interface RangeSummary {
  range: DateRange;
  totals: Totals;
  expenseCategories: CategoryShare[];
  expenseByMember: MemberShare[];
  dailyExpenses: DayExpense[];
}

/** Сводка за произвольный диапазон с опциональным фильтром по автору. */
export function rangeSummary(
  txs: AnalyticsTx[],
  categories: AnalyticsCategory[],
  members: AnalyticsMember[],
  range: DateRange,
  paidBy: PaidByFilter = 'all',
): RangeSummary {
  const scoped = filterByPaidBy(txs, paidBy, members);
  return {
    range,
    totals: rangeTotals(scoped, range.start, range.end),
    expenseCategories: expensesByCategoryRange(scoped, categories, range, 'expense'),
    expenseByMember: totalsByMemberRange(scoped, members, range, 'expense'),
    dailyExpenses: dailyExpensesRange(scoped, range.start, range.end),
  };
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
  const s = rangeSummary(txs, categories, members, monthRange(month));
  return {
    month,
    totals: s.totals,
    expenseCategories: s.expenseCategories,
    expenseByMember: s.expenseByMember,
    dailyExpenses: s.dailyExpenses,
  };
}

/** Есть ли в списке операции без автора (paid_by = null или не из участников). */
export function hasUnassignedAuthor(
  txs: Pick<AnalyticsTx, 'paid_by'>[],
  members: AnalyticsMember[],
): boolean {
  return filterByPaidBy(txs, 'none', members).length > 0;
}
