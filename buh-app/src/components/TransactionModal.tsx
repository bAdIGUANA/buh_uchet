import { useMemo, useState, type FormEvent } from 'react';
import { createTransaction, updateTransaction } from '../lib/api';
import { isValidIsoDate, localToday } from '../lib/dates';
import { friendlyError } from '../lib/errors';
import { minorToInput, parseAmountToMinor } from '../lib/money';
import type { FamilyContext, Transaction, TxType } from '../lib/types';
import { ErrorBanner, Modal } from './ui';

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
  onClose,
  onSaved,
  notify,
}: {
  data: FamilyContext;
  userId: string;
  transaction?: Transaction;
  initialType?: TxType;
  onClose: () => void;
  onSaved: () => Promise<void> | void;
  notify: (text: string, kind?: 'ok' | 'error') => void;
}) {
  const isEdit = Boolean(transaction);
  const [type, setType] = useState<TxType>(transaction?.type ?? initialType ?? 'expense');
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

  const categoriesForType = useMemo(
    () => data.categories.filter((c) => c.kind === type),
    [data.categories, type],
  );

  // Счета: активные + текущий счёт редактируемой операции, даже если он в архиве
  const accountOptions = useMemo(() => {
    return data.accounts.filter((a) => !a.archived || a.id === transaction?.account_id);
  }, [data.accounts, transaction?.account_id]);

  const paidByOptions = data.members.map((m) => ({ id: m.user_id, name: m.display_name }));

  function changeType(next: TxType) {
    if (next === type) return;
    setType(next);
    // Категория должна соответствовать типу операции (требование БД)
    setCategoryId((prev) => {
      if (!prev) return prev;
      const cat = data.categories.find((c) => c.id === prev);
      return cat && cat.kind === next ? prev : '';
    });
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
      onClose={busy ? () => undefined : onClose}
      dismissable={!busy}
      footer={
        <>
          <button type="button" className="btn btn--ghost" onClick={onClose} disabled={busy}>
            Отмена
          </button>
          <button type="submit" form="tx-form" className="btn btn--primary" disabled={busy}>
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
            disabled={busy}
          >
            Расход
          </button>
          <button
            type="button"
            className={`segmented__btn${type === 'income' ? ' is-active segmented__btn--income' : ''}`}
            aria-pressed={type === 'income'}
            onClick={() => changeType('income')}
            disabled={busy}
          >
            Доход
          </button>
        </div>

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
              ₽
            </span>
          </div>
          <div className="field__hint">Например: 1234,56 или 1 234.56</div>
        </div>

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
            <label className="field__label" htmlFor="tx-category">
              Категория
            </label>
            <select
              id="tx-category"
              className="input select"
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              disabled={busy}
            >
              <option value="">Без категории</option>
              {categoriesForType.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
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
