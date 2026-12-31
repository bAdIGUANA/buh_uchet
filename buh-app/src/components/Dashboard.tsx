import { useMemo } from 'react';
import { filterMonth, monthlySummary, topWithOther } from '../lib/analytics';
import { formatDateRu } from '../lib/dates';
import { formatMoney, formatPercent, formatSignedMoney } from '../lib/format';
import type { FamilyContext, Transaction } from '../lib/types';
import { MonthSwitcher } from './MonthSwitcher';
import { EmptyState, IconPlus, IconUpload } from './ui';

export function Dashboard({
  data,
  month,
  onMonthChange,
  onAddExpense,
  onImport,
  onEdit,
  onOpenTransactions,
}: {
  data: FamilyContext;
  month: string;
  onMonthChange: (month: string) => void;
  onAddExpense: () => void;
  onImport: () => void;
  onEdit: (tx: Transaction) => void;
  onOpenTransactions: () => void;
}) {
  const summary = useMemo(
    () => monthlySummary(data.transactions, data.categories, data.members, month),
    [data.transactions, data.categories, data.members, month],
  );
  const monthTxs = useMemo(() => filterMonth(data.transactions, month), [data.transactions, month]);
  const top = useMemo(() => topWithOther(summary.expenseCategories, 5), [summary.expenseCategories]);
  const recent = monthTxs.slice(0, 5);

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

      <section className="stats" aria-label="Итоги месяца">
        <div className="stat card">
          <div className="stat__label">Расходы</div>
          <div className="stat__value stat__value--expense">{formatMoney(expenses)}</div>
          <div className="stat__hint">за месяц</div>
        </div>
        <div className="stat card">
          <div className="stat__label">Доходы</div>
          <div className="stat__value stat__value--income">{formatMoney(income)}</div>
          <div className="stat__hint">за месяц</div>
        </div>
        <div className="stat card">
          <div className="stat__label">Баланс</div>
          <div className={`stat__value${balance < 0 ? ' stat__value--negative' : ''}`}>{formatMoney(balance)}</div>
          <div className="stat__hint">доходы − расходы</div>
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
                      {formatMoney(row.amountMinor)}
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
                return (
                  <li key={tx.id}>
                    <button
                      type="button"
                      className="tx-mini"
                      onClick={() => onEdit(tx)}
                      aria-label={`${title}, ${formatMoney(tx.amount_minor)}, ${formatDateRu(tx.occurred_on)}. Изменить`}
                    >
                      <span className="dot" style={{ background: cat?.color ?? '#94a3b8' }} aria-hidden="true" />
                      <span className="tx-mini__main">
                        <span className="tx-mini__title">{title}</span>
                        <span className="tx-mini__meta">{meta}</span>
                      </span>
                      <span className={`tx-mini__amount tx-mini__amount--${tx.type}`}>
                        {formatSignedMoney(tx.amount_minor, tx.type)}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
