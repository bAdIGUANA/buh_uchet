import { useMemo } from 'react';
import { filterMonth, monthlySummary, rangeTotals, topWithOther } from '../lib/analytics';
import { currentWeekRange, formatDateRu, weekRangeLabel } from '../lib/dates';
import { formatMoney, formatPercent, formatSignedMoney } from '../lib/format';
import type { RatesResponse } from '../lib/rates';
import type { FamilyContext, Transaction } from '../lib/types';
import { RatesBlock } from './RatesBlock';
import { MonthSwitcher } from './MonthSwitcher';
import { EmptyState, IconPlus, IconUpload, TruncatedNote } from './ui';

export function Dashboard({
  data,
  month,
  onMonthChange,
  onAddExpense,
  onImport,
  onEdit,
  onOpenTransactions,
  onOpenWeekReport,
  rates,
  ratesError,
  ratesLoading,
  ratesFromCache,
  ratesSavedAt,
  onRefreshRates,
}: {
  data: FamilyContext;
  month: string;
  onMonthChange: (month: string) => void;
  onAddExpense: () => void;
  onImport: () => void;
  onEdit: (tx: Transaction) => void;
  onOpenTransactions: () => void;
  onOpenWeekReport: () => void;
  rates: RatesResponse | null;
  ratesError: string | null;
  ratesLoading: boolean;
  ratesFromCache: boolean;
  ratesSavedAt: string | null;
  onRefreshRates: () => void;
}) {
  const summary = useMemo(
    () => monthlySummary(data.transactions, data.categories, data.members, month),
    [data.transactions, data.categories, data.members, month],
  );
  const monthTxs = useMemo(() => filterMonth(data.transactions, month), [data.transactions, month]);
  const top = useMemo(() => topWithOther(summary.expenseCategories, 5), [summary.expenseCategories]);
  const recent = monthTxs.slice(0, 5);

  const weekRange = useMemo(() => currentWeekRange(), []);
  const weekTotals = useMemo(
    () => rangeTotals(data.transactions, weekRange.start, weekRange.end),
    [data.transactions, weekRange],
  );

  const categoryById = useMemo(() => new Map(data.categories.map((c) => [c.id, c])), [data.categories]);
  const accountById = useMemo(() => new Map(data.accounts.map((a) => [a.id, a])), [data.accounts]);
  const memberById = useMemo(() => new Map(data.members.map((m) => [m.user_id, m])), [data.members]);

  const { expenses, income, balance } = summary.totals;

  return (
    <div className="page">
      <div className="page__head">
        <h1 className="page__title">Обзор</h1>
        <MonthSwitcher month={month} onChange={onMonthChange} />
      </div>

      <TruncatedNote show={data.transactionsTruncated} />

      <section className="stats" aria-label="Итоги месяца">
        <div className="stat card">
          <div className="stat__label">Расходы</div>
          <div className="stat__value stat__value--expense">{formatMoney(expenses, 'BYN')}</div>
          <div className="stat__hint">за месяц</div>
        </div>
        <div className="stat card">
          <div className="stat__label">Доходы</div>
          <div className="stat__value stat__value--income">{formatMoney(income, 'BYN')}</div>
          <div className="stat__hint">за месяц</div>
        </div>
        <div className="stat card">
          <div className="stat__label">Баланс</div>
          <div className={`stat__value${balance < 0 ? ' stat__value--negative' : ''}`}>{formatMoney(balance, 'BYN')}</div>
          <div className="stat__hint">доходы − расходы</div>
        </div>
      </section>

      <section className="card week-summary" aria-labelledby="dash-week-title">
        <div className="card__head">
          <div>
            <h2 id="dash-week-title" className="card__title">
              Итоги недели
            </h2>
            <div className="muted small">{weekRangeLabel(weekRange.start, weekRange.end)}</div>
          </div>
          <button type="button" className="link-btn" onClick={onOpenWeekReport}>
            Отчёт за неделю
          </button>
        </div>
        <div className="week-summary__grid">
          <div className="week-summary__cell">
            <span className="week-summary__label">Расходы</span>
            <span className="week-summary__value stat__value--expense">{formatMoney(weekTotals.expenses, 'BYN')}</span>
          </div>
          <div className="week-summary__cell">
            <span className="week-summary__label">Доходы</span>
            <span className="week-summary__value stat__value--income">{formatMoney(weekTotals.income, 'BYN')}</span>
          </div>
          <div className="week-summary__cell">
            <span className="week-summary__label">Баланс</span>
            <span className={`week-summary__value${weekTotals.balance < 0 ? ' stat__value--negative' : ''}`}>
              {formatMoney(weekTotals.balance, 'BYN')}
            </span>
          </div>
        </div>
      </section>

      <div className="actions-row">
        <button type="button" className="btn btn--primary" onClick={onAddExpense}>
          <IconPlus width={18} height={18} />
          <span>Добавить трату</span>
        </button>
        <button type="button" className="btn btn--ghost" onClick={onImport}>
          <IconUpload width={18} height={18} />
          <span>Импорт выписки</span>
        </button>
      </div>

      <div className="grid-2">
        <section className="card" aria-labelledby="dash-top-title">
          <div className="card__head">
            <h2 id="dash-top-title" className="card__title">
              Топ категорий расходов
            </h2>
          </div>
          {top.length === 0 ? (
            <p className="muted">В этом месяце расходов пока нет.</p>
          ) : (
            <ul className="bars">
              {top.map((row) => (
                <li key={`${row.categoryId ?? row.name}`} className="bars__item">
                  <div className="bars__head">
                    <span className="bars__name">
                      <span className="dot" style={{ background: row.color }} aria-hidden="true" />
                      {row.name}
                    </span>
                    <span className="bars__value">
                      {formatMoney(row.amountMinor, 'BYN')}
                      <span className="bars__share"> · {formatPercent(row.share)}</span>
                    </span>
                  </div>
                  <div className="bar-track" aria-hidden="true">
                    <div
                      className="bar-fill"
                      style={{ width: `${Math.max(row.share, 1.5)}%`, background: row.color }}
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="card" aria-labelledby="dash-recent-title">
          <div className="card__head">
            <h2 id="dash-recent-title" className="card__title">
              Последние операции
            </h2>
            <button type="button" className="link-btn" onClick={onOpenTransactions}>
              Все операции
            </button>
          </div>
          {recent.length === 0 ? (
            <EmptyState
              title="В этом месяце операций нет"
              text="Добавьте трату или импортируйте выписку — операции появятся здесь."
            />
          ) : (
            <ul className="tx-mini-list">
              {recent.map((tx) => {
                const cat = tx.category_id ? categoryById.get(tx.category_id) : undefined;
                const acc = tx.account_id ? accountById.get(tx.account_id) : undefined;
                const member = tx.paid_by ? memberById.get(tx.paid_by) : undefined;
                const title = cat?.name ?? 'Без категории';
                const meta = [tx.description.trim(), acc?.name, member?.display_name, formatDateRu(tx.occurred_on)]
                  .filter(Boolean)
                  .join(' · ');
                const foreign = tx.currency !== 'BYN';
                return (
                  <li key={tx.id}>
                    <button
                      type="button"
                      className="tx-mini"
                      onClick={() => onEdit(tx)}
                      aria-label={`${title}, ${formatSignedMoney(tx.amount_minor, tx.type, tx.currency)}${foreign ? `, примерно ${formatMoney(tx.base_amount_minor, 'BYN')}` : ''}, ${formatDateRu(tx.occurred_on)}. Изменить`}
                    >
                      <span className="dot" style={{ background: cat?.color ?? '#94a3b8' }} aria-hidden="true" />
                      <span className="tx-mini__main">
                        <span className="tx-mini__title">{title}</span>
                        <span className="tx-mini__meta">{meta}</span>
                      </span>
                      <span className={`tx-mini__amount tx-mini__amount--${tx.type}`}>
                        {formatSignedMoney(tx.amount_minor, tx.type, tx.currency)}
                        {foreign && (
                          <span className="tx-base-amount">≈ {formatMoney(tx.base_amount_minor, 'BYN')}</span>
                        )}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>

      <RatesBlock
        id="dash-rates"
        rates={rates}
        error={ratesError}
        loading={ratesLoading}
        fromCache={ratesFromCache}
        savedAt={ratesSavedAt}
        onRefresh={() => void onRefreshRates()}
      />
    </div>
  );
}
