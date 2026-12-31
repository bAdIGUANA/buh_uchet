import { useMemo, useState, type FormEvent } from 'react';
import { addCategory, createTransaction, updateTransaction } from '../lib/api';
import { isValidIsoDate, localToday, formatDateRu } from '../lib/dates';
import { friendlyError } from '../lib/errors';
import { currencySymbol, formatMoney } from '../lib/format';
import { minorToInput, parseAmountToMinor } from '../lib/money';
import { convertToBaseMinor, rateFor, type RatesResponse } from '../lib/rates';
import {
  CATEGORY_PALETTE,
  CURRENCIES,
  type Currency,
  type FamilyContext,
  type RateSource,
  type Transaction,
  type TxType,
} from '../lib/types';
import { ErrorBanner, Modal } from './ui';

const rateFormatter = new Intl.NumberFormat('ru-RU', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 6,
});

/** «100 RUB = 3,4713 Br на 31.12.2026 (myfin.by)» */
function formatRateLine(currency: Currency, perUnitRate: number, date: string, source: RateSource): string {
  const unit = currency === 'RUB' && source === 'myfin.by' ? 100 : 1;
  const sourceLabel = source === 'manual' ? 'ручной курс' : source === 'base' ? 'базовая валюта' : 'myfin.by';
  return `${unit} ${currency} = ${rateFormatter.format(perUnitRate * unit)} Br на ${formatDateRu(date)} (${sourceLabel})`;
}

function findDefaultAccount(data: FamilyContext): string {
  const active = data.accounts.filter((a) => !a.archived);
  if (active.length === 0) return '';
  const activeIds = new Set(active.map((a) => a.id));
  // Последняя использованная (список операций отсортирован от новых к старым)
  for (const tx of data.transactions) {
    if (tx.account_id && activeIds.has(tx.account_id)) return tx.account_id;
  }
  return active[0].id;
}

export function TransactionModal({
  data,
  userId,
  transaction,
  initialType,
  rates,
  ratesLoading,
  ratesError,
  ratesFromCache,
  ratesSavedAt,
  onRefreshRates,
  onClose,
  onSaved,
  notify,
}: {
  data: FamilyContext;
  userId: string;
  transaction?: Transaction;
  initialType?: TxType;
  rates: RatesResponse | null;
  ratesLoading: boolean;
  ratesError: string | null;
  ratesFromCache: boolean;
  ratesSavedAt: string | null;
  onRefreshRates: () => void;
  onClose: () => void;
  onSaved: () => Promise<void> | void;
  notify: (text: string, kind?: 'ok' | 'error') => void;
}) {
  const isEdit = Boolean(transaction);
  const [type, setType] = useState<TxType>(transaction?.type ?? initialType ?? 'expense');
  const [currency, setCurrency] = useState<Currency>(transaction?.currency ?? 'BYN');
  const [amount, setAmount] = useState(transaction ? minorToInput(transaction.amount_minor) : '');
  const [date, setDate] = useState(transaction?.occurred_on ?? localToday());
  const [categoryId, setCategoryId] = useState(() => {
    const cat = transaction?.category_id
      ? data.categories.find((c) => c.id === transaction.category_id)
      : undefined;
    return cat && cat.kind === (transaction?.type ?? initialType ?? 'expense') ? cat.id : '';
  });
  const [accountId, setAccountId] = useState(() => {
    if (transaction) return transaction.account_id ?? '';
    return findDefaultAccount(data);
  });
  const [paidBy, setPaidBy] = useState(() => {
    if (transaction) {
      if (!transaction.paid_by) return '';
      return data.members.some((m) => m.user_id === transaction.paid_by) ? transaction.paid_by : '';
    }
    if (data.members.some((m) => m.user_id === userId)) return userId;
    return data.members[0]?.user_id ?? '';
  });
  const [description, setDescription] = useState(transaction?.description ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [addingCategory, setAddingCategory] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState('');
  const [categoryBusy, setCategoryBusy] = useState(false);
  const [categoryError, setCategoryError] = useState<string | null>(null);

  const categoriesForType = useMemo(
    () => data.categories.filter((c) => c.kind === type),
    [data.categories, type],
  );

  // Счета: активные + текущий счёт редактируемой операции, даже если он в архиве
  const accountOptions = useMemo(() => {
    return data.accounts.filter((a) => !a.archived || a.id === transaction?.account_id);
  }, [data.accounts, transaction?.account_id]);

  const paidByOptions = data.members.map((m) => ({ id: m.user_id, name: m.display_name }));

  const parsedAmount = useMemo(() => parseAmountToMinor(amount.trim()), [amount]);
  const isForeign = currency !== 'BYN';
  const quote = rateFor(currency, rates);
  // Иностранная операция без изменений суммы и валюты сохраняет ранее записанный курс.
  const keepStoredRate = Boolean(
    isEdit &&
      transaction &&
      transaction.currency !== 'BYN' &&
      currency === transaction.currency &&
      parsedAmount === transaction.amount_minor,
  );
  const rateUnavailable = isForeign && !keepStoredRate && !quote;
  const ratesStale = Boolean(rates && (rates.stale || ratesFromCache));
  const savedDateLabel = ratesSavedAt && !Number.isNaN(Date.parse(ratesSavedAt))
    ? formatDateRu(ratesSavedAt.slice(0, 10))
    : null;

  function changeType(next: TxType) {
    if (next === type) return;
    setType(next);
    setAddingCategory(false);
    setNewCategoryName('');
    setCategoryError(null);
    // Категория должна соответствовать типу операции (требование БД)
    setCategoryId((prev) => {
      if (!prev) return prev;
      const cat = data.categories.find((c) => c.id === prev);
      return cat && cat.kind === next ? prev : '';
    });
  }

  async function handleAddCategory() {
    if (categoryBusy || busy) return;
    const name = newCategoryName.trim();
    if (!name) {
      setCategoryError('Введите название категории');
      return;
    }
    if (name.length > 60) {
      setCategoryError('Название должно быть не длиннее 60 символов');
      return;
    }
    if (categoriesForType.some((c) => c.name.trim().toLowerCase() === name.toLowerCase())) {
      setCategoryError('Такая категория уже есть');
      return;
    }
    setCategoryBusy(true);
    setCategoryError(null);
    try {
      const sameKind = data.categories.filter((c) => c.kind === type);
      const color = CATEGORY_PALETTE[sameKind.length % CATEGORY_PALETTE.length] ?? '#64748b';
      const sortOrder = sameKind.reduce((max, c) => Math.max(max, c.sort_order), 0) + 10;
      const created = await addCategory(data.family.id, name, type, color, sortOrder);
      setCategoryId(created.id);
      setAddingCategory(false);
      setNewCategoryName('');
      await onSaved();
    } catch (err) {
      setCategoryError(friendlyError(err, 'Не удалось добавить категорию. Попробуйте ещё раз.'));
    } finally {
      setCategoryBusy(false);
    }
  }

  interface BaseFields {
    currency: Currency;
    base_currency: 'BYN';
    base_amount_minor: number;
    exchange_rate: number;
    rate_date: string;
    rate_source: RateSource;
  }

  /** Курс и базовая сумма для сохранения; null — если курса нет (сохранение блокируется). */
  function resolveBaseFields(amountMinor: number): BaseFields | null {
    if (!isForeign) {
      return {
        currency: 'BYN',
        base_currency: 'BYN',
        base_amount_minor: amountMinor,
        exchange_rate: 1,
        rate_date: date,
        rate_source: 'base',
      };
    }
    if (keepStoredRate && transaction) {
      return {
        currency,
        base_currency: 'BYN',
        base_amount_minor: transaction.base_amount_minor,
        exchange_rate: transaction.exchange_rate,
        rate_date: transaction.rate_date,
        rate_source: transaction.rate_source,
      };
    }
    if (!quote || !rates) return null;
    const baseMinor = convertToBaseMinor(amountMinor, quote.buy);
    if (baseMinor <= 0) return null;
    return {
      currency,
      base_currency: 'BYN',
      base_amount_minor: baseMinor,
      exchange_rate: quote.buy,
      rate_date: rates.date,
      rate_source: 'myfin.by',
    };
  }

  function basePreview(): string | null {
    if (!isForeign) return null;
    if (keepStoredRate && transaction) return formatMoney(transaction.base_amount_minor, 'BYN');
    if (!quote || parsedAmount === null || parsedAmount <= 0) return null;
    return formatMoney(convertToBaseMinor(parsedAmount, quote.buy), 'BYN');
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);

    const amountRaw = amount.trim();
    if (!amountRaw) {
      setError('Введите сумму');
      return;
    }
    const amountMinor = parseAmountToMinor(amountRaw);
    if (amountMinor === null) {
      setError('Не удалось распознать сумму. Пример: 1234,56');
      return;
    }
    if (amountMinor <= 0) {
      setError('Сумма должна быть больше нуля');
      return;
    }
    if (!isValidIsoDate(date)) {
      setError('Укажите корректную дату');
      return;
    }
    if (description.length > 500) {
      setError('Описание должно быть не длиннее 500 символов');
      return;
    }

    const baseFields = resolveBaseFields(amountMinor);
    if (!baseFields) {
      setError(
        isForeign && !keepStoredRate && quote && rates
          ? 'Сумма слишком мала для пересчёта в BYN — увеличьте сумму'
          : `Курс для ${currency} недоступен. Обновите курсы или выберите BYN — без курса операцию сохранить нельзя.`,
      );
      return;
    }

    const category = categoryId ? data.categories.find((c) => c.id === categoryId) : undefined;
    const validCategoryId = category && category.kind === type ? category.id : null;
    const validAccount = accountId ? data.accounts.find((a) => a.id === accountId) : undefined;
    const validAccountId = validAccount ? validAccount.id : null;
    const validPaidBy = paidBy && data.members.some((m) => m.user_id === paidBy) ? paidBy : null;

    setBusy(true);
    try {
      if (transaction) {
        // source и external_id не трогаем; needs_review сбрасывается в api.updateTransaction
        await updateTransaction(transaction.id, {
          account_id: validAccountId,
          category_id: validCategoryId,
          type,
          amount_minor: amountMinor,
          currency: baseFields.currency,
          base_currency: baseFields.base_currency,
          base_amount_minor: baseFields.base_amount_minor,
          exchange_rate: baseFields.exchange_rate,
          rate_date: baseFields.rate_date,
          rate_source: baseFields.rate_source,
          occurred_on: date,
          description: description.trim(),
          paid_by: validPaidBy,
        });
        await onSaved();
        notify('Изменения сохранены');
      } else {
        await createTransaction({
          family_id: data.family.id,
          account_id: validAccountId,
          category_id: validCategoryId,
          type,
          amount_minor: amountMinor,
          currency: baseFields.currency,
          base_currency: baseFields.base_currency,
          base_amount_minor: baseFields.base_amount_minor,
          exchange_rate: baseFields.exchange_rate,
          rate_date: baseFields.rate_date,
          rate_source: baseFields.rate_source,
          occurred_on: date,
          description: description.trim(),
          paid_by: validPaidBy,
          created_by: userId,
        });
        await onSaved();
        notify(type === 'expense' ? 'Расход добавлен' : 'Доход добавлен');
      }
      onClose();
    } catch (err) {
      setError(friendlyError(err, 'Не удалось сохранить операцию. Попробуйте ещё раз.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={isEdit ? 'Редактирование операции' : 'Новая операция'}
      onClose={busy || categoryBusy ? () => undefined : onClose}
      dismissable={!busy && !categoryBusy}
      footer={
        <>
          <button type="button" className="btn btn--ghost" onClick={onClose} disabled={busy || categoryBusy}>
            Отмена
          </button>
          <button
            type="submit"
            form="tx-form"
            className="btn btn--primary"
            disabled={busy || categoryBusy || rateUnavailable}
          >
            {busy ? 'Сохранение…' : isEdit ? 'Сохранить' : 'Добавить'}
          </button>
        </>
      }
    >
      <form id="tx-form" className="form" onSubmit={handleSubmit} noValidate>
        {error && <ErrorBanner message={error} />}

        <div className="segmented" role="group" aria-label="Тип операции">
          <button
            type="button"
            className={`segmented__btn${type === 'expense' ? ' is-active segmented__btn--expense' : ''}`}
            aria-pressed={type === 'expense'}
            onClick={() => changeType('expense')}
            disabled={busy || categoryBusy}
          >
            Расход
          </button>
          <button
            type="button"
            className={`segmented__btn${type === 'income' ? ' is-active segmented__btn--income' : ''}`}
            aria-pressed={type === 'income'}
            onClick={() => changeType('income')}
            disabled={busy || categoryBusy}
          >
            Доход
          </button>
        </div>

        <div className="form-row form-row--amount">
          <div className="field">
            <label className="field__label" htmlFor="tx-amount">
              Сумма
            </label>
            <div className="amount-wrap">
              <input
                id="tx-amount"
                className="input input--amount"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                placeholder="0,00"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                disabled={busy}
                autoFocus={!isEdit}
              />
              <span className="amount-wrap__suffix" aria-hidden="true">
                {currencySymbol(currency)}
              </span>
            </div>
            <div className="field__hint">Например: 1234,56 или 1 234.56</div>
          </div>
          <div className="field">
            <label className="field__label" htmlFor="tx-currency">
              Валюта
            </label>
            <select
              id="tx-currency"
              className="input select"
              value={currency}
              onChange={(e) => setCurrency(e.target.value as Currency)}
              disabled={busy}
            >
              {CURRENCIES.map((c) => (
                <option key={c} value={c}>
                  {c} ({currencySymbol(c)})
                </option>
              ))}
            </select>
          </div>
        </div>

        {isForeign && (
          <div
            className={`hint-box rate-preview${rateUnavailable ? ' rate-preview--warn' : ''}`}
            role="status"
            aria-live="polite"
          >
            {keepStoredRate && transaction ? (
              <>
                <div>
                  Сохранённый курс: {formatRateLine(currency, transaction.exchange_rate, transaction.rate_date, transaction.rate_source)}
                </div>
                <div>
                  ≈ {formatMoney(transaction.base_amount_minor, 'BYN')} — сумма и валюта не менялись, курс сохранится
                  прежним.
                </div>
              </>
            ) : quote && rates ? (
              <>
                <div>
                  ≈ <strong>{basePreview() ?? '—'}</strong> по курсу myfin.by (сдать):{' '}
                  {formatRateLine(currency, quote.buy, rates.date, 'myfin.by')}
                </div>
                {ratesStale && (
                  <div className="rate-preview__warn">
                    Курс сохранённый{savedDateLabel ? ` (сохранён ${savedDateLabel})` : ''} и может быть устаревшим —
                    обновите курс перед сохранением.
                  </div>
                )}
              </>
            ) : (
              <div className="rate-preview__warn">
                Курс для {currency} недоступен — операцию в этой валюте сохранить нельзя. Обновите курс или выберите
                BYN.
                {ratesError && <span> Причина: {ratesError}</span>}
              </div>
            )}
            {(rateUnavailable || ratesStale || !rates) && (
              <button
                type="button"
                className="link-btn rate-preview__refresh"
                onClick={onRefreshRates}
                disabled={busy || ratesLoading}
              >
                {ratesLoading ? 'Обновляем курс…' : 'Обновить курс'}
              </button>
            )}
          </div>
        )}

        <div className="form-row">
          <div className="field">
            <label className="field__label" htmlFor="tx-date">
              Дата
            </label>
            <input
              id="tx-date"
              className="input"
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              disabled={busy}
              required
            />
          </div>
          <div className="field">
            <div className="field__label-row">
              <label className="field__label" htmlFor="tx-category">
                Категория
              </label>
              <button
                type="button"
                className="link-btn category-add-toggle"
                aria-expanded={addingCategory}
                aria-controls="tx-new-category-box"
                onClick={() => {
                  setAddingCategory((v) => !v);
                  setNewCategoryName('');
                  setCategoryError(null);
                }}
                disabled={busy || categoryBusy}
              >
                {addingCategory ? 'Отмена' : '+ Своя категория'}
              </button>
            </div>
            <select
              id="tx-category"
              className="input select"
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              disabled={busy || categoryBusy}
            >
              <option value="">Без категории</option>
              {categoriesForType.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            {addingCategory && (
              <div className="category-add-box" id="tx-new-category-box">
                <div className="category-add-row">
                  <input
                    id="tx-new-category"
                    className="input"
                    type="text"
                    maxLength={60}
                    placeholder={type === 'expense' ? 'Например, Спорт' : 'Например, Подработка'}
                    aria-label="Название новой категории"
                    value={newCategoryName}
                    onChange={(e) => setNewCategoryName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleAddCategory();
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        setAddingCategory(false);
                        setNewCategoryName('');
                        setCategoryError(null);
                      }
                    }}
                    disabled={busy || categoryBusy}
                    autoFocus
                  />
                  <button
                    type="button"
                    className="btn btn--primary btn--small"
                    onClick={() => void handleAddCategory()}
                    disabled={busy || categoryBusy}
                  >
                    {categoryBusy ? '…' : 'Добавить'}
                  </button>
                </div>
                {categoryError && (
                  <div className="field__hint category-add-error" role="alert">
                    {categoryError}
                  </div>
                )}
                <div className="field__hint">
                  Категория появится в разделе «{type === 'expense' ? 'Расходы' : 'Доходы'}» и сразу выберется.
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="form-row">
          <div className="field">
            <label className="field__label" htmlFor="tx-account">
              Счёт
            </label>
            <select
              id="tx-account"
              className="input select"
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              disabled={busy || accountOptions.length === 0}
            >
              {accountOptions.length === 0 && <option value="">Нет счетов</option>}
              {accountOptions.length > 0 && <option value="">Без счёта</option>}
              {accountOptions.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                  {a.archived ? ' (в архиве)' : ''}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label className="field__label" htmlFor="tx-paid-by">
              Кто потратил
            </label>
            <select
              id="tx-paid-by"
              className="input select"
              value={paidBy}
              onChange={(e) => setPaidBy(e.target.value)}
              disabled={busy}
            >
              {!paidByOptions.some((m) => m.id === paidBy) && <option value="">Не указано</option>}
              {paidByOptions.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                  {m.id === userId ? ' (вы)' : ''}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="field">
          <label className="field__label" htmlFor="tx-description">
            Описание <span className="field__optional">— необязательно</span>
          </label>
          <textarea
            id="tx-description"
            className="input textarea"
            rows={2}
            maxLength={500}
            placeholder="Например, продукты в Пятёрочке"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            disabled={busy}
          />
        </div>

        {isEdit && transaction && transaction.source !== 'manual' && (
          <p className="hint-box">
            Операция импортирована из выписки. После сохранения отметка «проверить» снимется, источник и ID
            импорта сохранятся.
          </p>
        )}
      </form>
    </Modal>
  );
}
