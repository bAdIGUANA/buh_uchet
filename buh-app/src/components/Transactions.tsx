import { useMemo, useState } from 'react';
import { downloadCsv, exportTransactionsCsv } from '../lib/csvExport';
import { formatDateWithWeekday, localToday, monthOf } from '../lib/dates';
import { formatMoney, formatOperationsCount, formatSignedMoney } from '../lib/format';
import type { FamilyContext, Transaction, TxType } from '../lib/types';
import { MonthSwitcher } from './MonthSwitcher';
import {
  ConfirmDialog,
  EmptyState,
  IconDownload,
  IconPlus,
  IconTrash,
  IconUpload,
  TruncatedNote,
} from './ui';

type Period = 'month' | 'all';
type TypeFilter = 'all' | TxType;
type LookupFilter = 'all' | 'none' | string;

export function Transactions({
  data,
  month,
  onMonthChange,
  onEdit,
  onDelete,
  onImport,
  onAdd,
  notify,
}: {
  data: FamilyContext;
  month: string;
  onMonthChange: (month: string) => void;
  onEdit: (tx: Transaction) => void;
  onDelete: (tx: Transaction) => Promise<void>;
  onImport: () => void;
  onAdd: () => void;
  notify: (text: string, kind?: 'ok' | 'error') => void;
}) {
  const [period, setPeriod] = useState<Period>('month');
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
  const [categoryFilter, setCategoryFilter] = useState<LookupFilter>('all');
  const [memberFilter, setMemberFilter] = useState<LookupFilter>('all');
  const [search, setSearch] = useState('');
  const [deleting, setDeleting] = useState<Transaction | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const categoryById = useMemo(() => new Map(data.categories.map((c) => [c.id, c])), [data.categories]);
  const accountById = useMemo(() => new Map(data.accounts.map((a) => [a.id, a])), [data.accounts]);
  const memberById = useMemo(() => new Map(data.members.map((m) => [m.user_id, m])), [data.members]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return data.transactions.filter((tx) => {
      if (period === 'month' && monthOf(tx.occurred_on) !== month) return false;
      if (typeFilter !== 'all' && tx.type !== typeFilter) return false;
      if (categoryFilter === 'none') {
        if (tx.category_id && categoryById.has(tx.category_id)) return false;
      } else if (categoryFilter !== 'all' && tx.category_id !== categoryFilter) {
        return false;
      }
      if (memberFilter === 'none') {
        if (tx.paid_by && memberById.has(tx.paid_by)) return false;
      } else if (memberFilter !== 'all' && tx.paid_by !== memberFilter) {
        return false;
      }
      if (q && !tx.description.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [data.transactions, period, month, typeFilter, categoryFilter, memberFilter, search, categoryById, memberById]);

  const groups = useMemo(() => {
    const out: { date: string; items: Transaction[] }[] = [];
    for (const tx of filtered) {
      const last = out[out.length - 1];
      if (last && last.date === tx.occurred_on) last.items.push(tx);
      else out.push({ date: tx.occurred_on, items: [tx] });
    }
    return out;
  }, [filtered]);

  const categoryOptions = useMemo(
    () => (typeFilter === 'all' ? data.categories : data.categories.filter((c) => c.kind === typeFilter)),
    [data.categories, typeFilter],
  );
  const hasActiveFilters =
    typeFilter !== 'all' || categoryFilter !== 'all' || memberFilter !== 'all' || search.trim() !== '';

  function changeTypeFilter(next: TypeFilter) {
    setTypeFilter(next);
    if (next !== 'all' && categoryFilter !== 'all' && categoryFilter !== 'none') {
      const cat = categoryById.get(categoryFilter);
      if (cat && cat.kind !== next) setCategoryFilter('all');
    }
  }

  function resetFilters() {
    setTypeFilter('all');
    setCategoryFilter('all');
    setMemberFilter('all');
    setSearch('');
  }

  function handleExport() {
    if (filtered.length === 0) {
      notify('Нет операций для экспорта', 'error');
      return;
    }
    const csv = exportTransactionsCsv(filtered, {
      categories: data.categories,
      accounts: data.accounts,
      members: data.members,
    });
    const suffix = period === 'month' ? month : 'vse';
    downloadCsv(`operacii-${suffix}-${localToday()}.csv`, csv);
    notify(`Экспортировано: ${formatOperationsCount(filtered.length)}`);
  }

  async function confirmDelete() {
    if (!deleting) return;
    setDeleteBusy(true);
    try {
      await onDelete(deleting);
      setDeleting(null);
    } catch {
      // ошибка уже показана в App; оставляем диалог открытым
    } finally {
      setDeleteBusy(false);
    }
  }

  return (
    <div className="page">
      <div className="page__head">
        <h1 className="page__title">Операции</h1>
        <div className="actions-row">
          <button type="button" className="btn btn--primary btn--small" onClick={onAdd}>
            <IconPlus width={18} height={18} />
            <span>Добавить</span>
          </button>
          <button type="button" className="btn btn--ghost btn--small" onClick={onImport}>
            <IconUpload width={18} height={18} />
            <span>Импорт CSV</span>
          </button>
          <button
            type="button"
            className="btn btn--ghost btn--small"
            onClick={handleExport}
            disabled={filtered.length === 0}
          >
            <IconDownload width={18} height={18} />
            <span>Экспорт CSV</span>
          </button>
        </div>
      </div>

      <TruncatedNote show={data.transactionsTruncated} />

      <section className="card filters" aria-label="Период и фильтры">
        <div className="filters__top">
          <div className="segmented segmented--compact" role="group" aria-label="Период">
            <button
              type="button"
              className={`segmented__btn${period === 'month' ? ' is-active' : ''}`}
              aria-pressed={period === 'month'}
              onClick={() => setPeriod('month')}
            >
              Месяц
            </button>
            <button
              type="button"
              className={`segmented__btn${period === 'all' ? ' is-active' : ''}`}
              aria-pressed={period === 'all'}
              onClick={() => setPeriod('all')}
            >
              Все
            </button>
          </div>
          {period === 'month' && <MonthSwitcher month={month} onChange={onMonthChange} />}
        </div>

        <div className="filters__grid">
          <div className="field field--compact">
            <label className="field__label" htmlFor="flt-type">
              Тип
            </label>
            <select
              id="flt-type"
              className="input select"
              value={typeFilter}
              onChange={(e) => changeTypeFilter(e.target.value as TypeFilter)}
            >
              <option value="all">Все</option>
              <option value="expense">Расходы</option>
              <option value="income">Доходы</option>
            </select>
          </div>
          <div className="field field--compact">
            <label className="field__label" htmlFor="flt-category">
              Категория
            </label>
            <select
              id="flt-category"
              className="input select"
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
            >
              <option value="all">Все категории</option>
              <option value="none">Без категории</option>
              {categoryOptions.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field field--compact">
            <label className="field__label" htmlFor="flt-member">
              Участник
            </label>
            <select
              id="flt-member"
              className="input select"
              value={memberFilter}
              onChange={(e) => setMemberFilter(e.target.value)}
            >
              <option value="all">Все участники</option>
              <option value="none">Не указано</option>
              {data.members.map((m) => (
                <option key={m.user_id} value={m.user_id}>
                  {m.display_name}
                </option>
              ))}
            </select>
          </div>
          <div className="field field--compact">
            <label className="field__label" htmlFor="flt-search">
              Поиск по описанию
            </label>
            <input
              id="flt-search"
              className="input"
              type="search"
              placeholder="Например, продукты"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>

        <div className="filters__foot">
          <span className="muted">
            Найдено: {formatOperationsCount(filtered.length)}
            {period === 'all' ? ' · Экспорт — текущий отфильтрованный список' : ''}
          </span>
          {hasActiveFilters && (
            <button type="button" className="link-btn" onClick={resetFilters}>
              Сбросить фильтры
            </button>
          )}
        </div>
      </section>

      {data.transactions.length === 0 ? (
        <section className="card">
          <EmptyState
            title="Операций пока нет"
            text="Добавьте первый расход или доход — или импортируйте выписку банка в CSV."
            action={
              <div className="actions-row actions-row--center">
                <button type="button" className="btn btn--primary" onClick={onAdd}>
                  Добавить операцию
                </button>
                <button type="button" className="btn btn--ghost" onClick={onImport}>
                  Импорт CSV
                </button>
              </div>
            }
          />
        </section>
      ) : filtered.length === 0 ? (
        <section className="card">
          <EmptyState
            title="Ничего не найдено"
            text={
              period === 'month'
                ? 'В выбранном месяце нет операций по этим фильтрам. Попробуйте изменить фильтры или выбрать период «Все».'
                : 'По этим фильтрам операций нет. Попробуйте изменить условия поиска.'
            }
            action={
              hasActiveFilters ? (
                <button type="button" className="btn btn--ghost" onClick={resetFilters}>
                  Сбросить фильтры
                </button>
              ) : period === 'month' ? (
                <button type="button" className="btn btn--ghost" onClick={() => setPeriod('all')}>
                  Показать все операции
                </button>
              ) : undefined
            }
          />
        </section>
      ) : (
        <div className="tx-groups">
          {groups.map((group) => (
            <section key={group.date} className="tx-group" aria-label={formatDateWithWeekday(group.date)}>
              <h2 className="tx-group__title">
                {formatDateWithWeekday(group.date)}
                <span className="tx-group__count">{group.items.length}</span>
              </h2>
              <ul className="tx-list card card--flush">
                {group.items.map((tx) => {
                  const cat = tx.category_id ? categoryById.get(tx.category_id) : undefined;
                  const acc = tx.account_id ? accountById.get(tx.account_id) : undefined;
                  const member = tx.paid_by ? memberById.get(tx.paid_by) : undefined;
                  const title = cat?.name ?? 'Без категории';
                  const meta = [acc?.name, member?.display_name].filter(Boolean).join(' · ');
                  const money = formatSignedMoney(tx.amount_minor, tx.type, tx.currency);
                  const foreign = tx.currency !== 'BYN';
                  return (
                    <li key={tx.id} className="tx-row">
                      <button
                        type="button"
                        className="tx-row__main"
                        onClick={() => onEdit(tx)}
                        aria-label={`${title}${tx.description ? `, ${tx.description}` : ''}, ${money}${foreign ? `, примерно ${formatMoney(tx.base_amount_minor, 'BYN')}` : ''}. Изменить`}
                      >
                        <span className="dot" style={{ background: cat?.color ?? '#94a3b8' }} aria-hidden="true" />
                        <span className="tx-row__info">
                          <span className="tx-row__title">
                            {title}
                            {tx.source === 'csv_import' && <span className="badge">Импорт</span>}
                            {tx.needs_review && <span className="badge badge--warn">Проверить</span>}
                          </span>
                          {tx.description && <span className="tx-row__desc">{tx.description}</span>}
                          {meta && <span className="tx-row__meta">{meta}</span>}
                        </span>
                        <span className={`tx-row__amount tx-row__amount--${tx.type}`}>
                          {money}
                          {foreign && (
                            <span className="tx-base-amount">≈ {formatMoney(tx.base_amount_minor, 'BYN')}</span>
                          )}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="icon-btn icon-btn--danger tx-row__delete"
                        aria-label={`Удалить операцию: ${title}, ${money}${foreign ? `, примерно ${formatMoney(tx.base_amount_minor, 'BYN')}` : ''}`}
                        onClick={() => setDeleting(tx)}
                      >
                        <IconTrash width={20} height={20} />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      )}

      {deleting && (
        <ConfirmDialog
          title="Удалить операцию?"
          message={
            <>
              <p>
                <strong>{deleting.type === 'expense' ? 'Расход' : 'Доход'} на{' '}
                {formatSignedMoney(deleting.amount_minor, deleting.type, deleting.currency)}</strong>{' '}
                {deleting.currency !== 'BYN' && (
                  <> (≈ {formatMoney(deleting.base_amount_minor, 'BYN')})</>
                )}{' '}
                от {formatDateWithWeekday(deleting.occurred_on)}.
              </p>
              {deleting.description && <p className="muted">«{deleting.description}»</p>}
              <p>Операция будет удалена без возможности восстановления.</p>
            </>
          }
          confirmLabel="Удалить"
          danger
          busy={deleteBusy}
          onConfirm={confirmDelete}
          onCancel={() => setDeleting(null)}
        />
      )}
    </div>
  );
}
