import { useState, type FormEvent } from 'react';
import {
  addAccount,
  addCategory,
  deleteAccount,
  deleteCategory,
  renameAccount,
  renameCategory,
  rpcRegenerateInviteCode,
  setAccountArchived,
} from '../lib/api';
import { downloadCsv, exportTransactionsCsv } from '../lib/csvExport';
import { localToday } from '../lib/dates';
import { friendlyError } from '../lib/errors';
import { formatOperationsCount } from '../lib/format';
import type { RatesResponse } from '../lib/rates';
import {
  ACCOUNT_KIND_LABELS,
  ACCOUNT_KINDS,
  CATEGORY_PALETTE,
  type Account,
  type AccountKind,
  type Category,
  type FamilyContext,
  type TxType,
} from '../lib/types';
import { RatesBlock } from './RatesBlock';
import {
  ConfirmDialog,
  IconCopy,
  IconDownload,
  IconRefresh,
  TruncatedNote,
} from './ui';

type EditTarget = { type: 'account' | 'category'; id: string } | null;

export function Settings({
  data,
  userId,
  userEmail,
  onReload,
  onLogout,
  notify,
  rates,
  ratesError,
  ratesLoading,
  ratesFromCache,
  ratesSavedAt,
  onRefreshRates,
}: {
  data: FamilyContext;
  userId: string;
  userEmail: string;
  onReload: (silent?: boolean) => Promise<boolean>;
  onLogout: () => void;
  notify: (text: string, kind?: 'ok' | 'error') => void;
  rates: RatesResponse | null;
  ratesError: string | null;
  ratesLoading: boolean;
  ratesFromCache: boolean;
  ratesSavedAt: string | null;
  onRefreshRates: () => void;
}) {
  const { family, me } = data;
  const isOwner = me.role === 'owner';

  const [refreshing, setRefreshing] = useState(false);
  const [regenOpen, setRegenOpen] = useState(false);
  const [regenBusy, setRegenBusy] = useState(false);
  const [logoutOpen, setLogoutOpen] = useState(false);

  // Счета
  const [newAccountName, setNewAccountName] = useState('');
  const [newAccountKind, setNewAccountKind] = useState<AccountKind>('card');
  const [accountBusy, setAccountBusy] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState<Account | null>(null);
  const [accountDeleteBusy, setAccountDeleteBusy] = useState(false);

  // Категории
  const [newCategoryName, setNewCategoryName] = useState('');
  const [newCategoryKind, setNewCategoryKind] = useState<TxType>('expense');
  const [newCategoryColor, setNewCategoryColor] = useState(CATEGORY_PALETTE[0]);
  const [categoryBusy, setCategoryBusy] = useState(false);
  const [deletingCategory, setDeletingCategory] = useState<Category | null>(null);
  const [categoryDeleteBusy, setCategoryDeleteBusy] = useState(false);

  // Переименование
  const [editing, setEditing] = useState<EditTarget>(null);
  const [editName, setEditName] = useState('');
  const [editBusy, setEditBusy] = useState(false);

  async function run(action: () => Promise<void>, okMessage?: string): Promise<boolean> {
    try {
      await action();
      await onReload(true);
      if (okMessage) notify(okMessage);
      return true;
    } catch (err) {
      notify(friendlyError(err, 'Не удалось выполнить действие. Попробуйте ещё раз.'), 'error');
      return false;
    }
  }

  async function refreshData() {
    if (refreshing) return;
    setRefreshing(true);
    try {
      const ok = await onReload(true);
      if (ok) notify('Данные обновлены');
    } finally {
      setRefreshing(false);
    }
  }

  // ---------- Код приглашения ----------
  async function copyInviteCode() {
    const code = family.invite_code;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(code);
        notify('Код приглашения скопирован');
        return;
      }
      throw new Error('clipboard unavailable');
    } catch {
      try {
        const ta = document.createElement('textarea');
        ta.value = code;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        if (ok) notify('Код приглашения скопирован');
        else notify('Не удалось скопировать — выделите код вручную', 'error');
      } catch {
        notify('Не удалось скопировать — выделите код вручную', 'error');
      }
    }
  }

  async function regenerateCode() {
    setRegenBusy(true);
    try {
      const code = await rpcRegenerateInviteCode();
      await onReload(true);
      setRegenOpen(false);
      notify(`Новый код приглашения: ${code}`);
    } catch (err) {
      notify(friendlyError(err, 'Не удалось обновить код приглашения'), 'error');
    } finally {
      setRegenBusy(false);
    }
  }

  // ---------- Счета ----------
  async function handleAddAccount(e: FormEvent) {
    e.preventDefault();
    if (accountBusy) return;
    const name = newAccountName.trim();
    if (!name) {
      notify('Введите название счёта', 'error');
      return;
    }
    if (name.length > 60) {
      notify('Название счёта должно быть не длиннее 60 символов', 'error');
      return;
    }
    setAccountBusy(true);
    const ok = await run(() => addAccount(family.id, name, newAccountKind), 'Счёт добавлен');
    if (ok) setNewAccountName('');
    setAccountBusy(false);
  }

  async function toggleArchive(acc: Account) {
    const ok = await run(
      () => setAccountArchived(acc.id, !acc.archived),
      acc.archived ? 'Счёт возвращён из архива' : 'Счёт перенесён в архив',
    );
    if (ok && editing?.type === 'account' && editing.id === acc.id) setEditing(null);
  }

  async function confirmDeleteAccount() {
    if (!deletingAccount) return;
    setAccountDeleteBusy(true);
    const ok = await run(() => deleteAccount(deletingAccount.id), 'Счёт удалён');
    setAccountDeleteBusy(false);
    if (ok) {
      if (editing?.type === 'account' && editing.id === deletingAccount.id) setEditing(null);
      setDeletingAccount(null);
    }
  }

  // ---------- Категории ----------
  async function handleAddCategory(e: FormEvent) {
    e.preventDefault();
    if (categoryBusy) return;
    const name = newCategoryName.trim();
    if (!name) {
      notify('Введите название категории', 'error');
      return;
    }
    if (name.length > 60) {
      notify('Название категории должно быть не длиннее 60 символов', 'error');
      return;
    }
    const sameKind = data.categories.filter((c) => c.kind === newCategoryKind);
    const sortOrder = sameKind.reduce((m, c) => Math.max(m, c.sort_order), 0) + 10;
    setCategoryBusy(true);
    const ok = await run(
      () => addCategory(family.id, name, newCategoryKind, newCategoryColor, sortOrder),
      'Категория добавлена',
    );
    if (ok) setNewCategoryName('');
    setCategoryBusy(false);
  }

  function toggleCategoryKind(kind: TxType) {
    setNewCategoryKind(kind);
    setNewCategoryColor(kind === 'expense' ? CATEGORY_PALETTE[0] : CATEGORY_PALETTE[7]);
  }

  async function confirmDeleteCategory() {
    if (!deletingCategory) return;
    setCategoryDeleteBusy(true);
    const ok = await run(() => deleteCategory(deletingCategory.id), 'Категория удалена');
    setCategoryDeleteBusy(false);
    if (ok) {
      if (editing?.type === 'category' && editing.id === deletingCategory.id) setEditing(null);
      setDeletingCategory(null);
    }
  }

  // ---------- Переименование ----------
  function startEdit(type: 'account' | 'category', id: string, name: string) {
    setEditing({ type, id });
    setEditName(name);
  }

  async function saveEdit() {
    if (!editing || editBusy) return;
    const name = editName.trim();
    if (!name) {
      notify('Название не может быть пустым', 'error');
      return;
    }
    if (name.length > 60) {
      notify('Название должно быть не длиннее 60 символов', 'error');
      return;
    }
    setEditBusy(true);
    const ok = await run(
      () => (editing.type === 'account' ? renameAccount(editing.id, name) : renameCategory(editing.id, name)),
      'Название сохранено',
    );
    setEditBusy(false);
    if (ok) setEditing(null);
  }

  function renderEditRow(type: 'account' | 'category') {
    return (
      <div className="edit-row">
        <input
          className="input"
          type="text"
          maxLength={60}
          value={editName}
          autoFocus
          aria-label={type === 'account' ? 'Новое название счёта' : 'Новое название категории'}
          onChange={(e) => setEditName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void saveEdit();
            } else if (e.key === 'Escape' && !editBusy) {
              setEditing(null);
            }
          }}
          disabled={editBusy}
        />
        <div className="edit-row__actions">
          <button type="button" className="btn btn--primary btn--small" onClick={() => void saveEdit()} disabled={editBusy}>
            {editBusy ? '…' : 'Сохранить'}
          </button>
          <button type="button" className="btn btn--ghost btn--small" onClick={() => setEditing(null)} disabled={editBusy}>
            Отмена
          </button>
        </div>
      </div>
    );
  }

  // ---------- Экспорт ----------
  function exportAll() {
    if (data.transactions.length === 0) {
      notify('Нет операций для экспорта', 'error');
      return;
    }
    const csv = exportTransactionsCsv(data.transactions, {
      categories: data.categories,
      accounts: data.accounts,
      members: data.members,
    });
    downloadCsv(`buh-${localToday()}.csv`, csv);
    notify(`Экспортировано: ${formatOperationsCount(data.transactions.length)}`);
  }

  const expenseCats = data.categories.filter((c) => c.kind === 'expense');
  const incomeCats = data.categories.filter((c) => c.kind === 'income');

  return (
    <div className="page">
      <div className="page__head">
        <h1 className="page__title">Настройки</h1>
        <button
          type="button"
          className="btn btn--ghost btn--small"
          onClick={() => void refreshData()}
          disabled={refreshing}
        >
          <IconRefresh width={18} height={18} />
          <span>{refreshing ? 'Обновляем…' : 'Обновить данные'}</span>
        </button>
      </div>

      <TruncatedNote show={data.transactionsTruncated} />

      {/* ---------- Семья ---------- */}
      <section className="card" aria-labelledby="set-family-title">
        <div className="card__head">
          <h2 id="set-family-title" className="card__title">
            Семья
          </h2>
        </div>
        <div className="kv">
          <div className="kv__row">
            <span className="kv__key">Название</span>
            <span className="kv__value">{family.name}</span>
          </div>
        </div>
        <div className="invite-box">
          <div>
            <div className="field__label">Код приглашения</div>
            <div className="invite-code" aria-label={`Код приглашения: ${family.invite_code}`}>
              {family.invite_code}
            </div>
          </div>
          <div className="actions-row">
            <button type="button" className="btn btn--ghost btn--small" onClick={() => void copyInviteCode()}>
              <IconCopy width={18} height={18} />
              <span>Скопировать</span>
            </button>
            {isOwner && (
              <button type="button" className="btn btn--ghost btn--small" onClick={() => setRegenOpen(true)}>
                <IconRefresh width={18} height={18} />
                <span>Обновить код</span>
              </button>
            )}
          </div>
        </div>
        <p className="muted small">
          {isOwner
            ? 'Передайте код другому участнику: он выберет «Присоединиться» и введёт этот код. После обновления кода старый перестанет работать.'
            : 'Чтобы присоединить нового участника, передайте ему этот код. Обновить код может только владелец семьи.'}
        </p>
      </section>

      {/* ---------- Участники ---------- */}
      <section className="card" aria-labelledby="set-members-title">
        <div className="card__head">
          <h2 id="set-members-title" className="card__title">
            Участники
          </h2>
          <span className="muted small">{data.members.length}</span>
        </div>
        <ul className="member-list">
          {data.members.map((m) => (
            <li key={m.user_id} className="member-row">
              <span className="avatar" aria-hidden="true">
                {m.display_name.trim().charAt(0).toUpperCase() || '?'}
              </span>
              <span className="member-row__name">
                {m.display_name}
                {m.user_id === userId && <span className="muted"> — это вы</span>}
              </span>
              <span className={`badge${m.role === 'owner' ? ' badge--owner' : ''}`}>
                {m.role === 'owner' ? 'Владелец' : 'Участник'}
              </span>
            </li>
          ))}
        </ul>
      </section>

      {/* ---------- Счета ---------- */}
      <section className="card" aria-labelledby="set-accounts-title">
        <div className="card__head">
          <h2 id="set-accounts-title" className="card__title">
            Счета
          </h2>
        </div>
        <form className="add-form" onSubmit={handleAddAccount} noValidate>
          <div className="field field--compact add-form__grow">
            <label className="field__label" htmlFor="new-account-name">
              Название нового счёта
            </label>
            <input
              id="new-account-name"
              className="input"
              type="text"
              maxLength={60}
              placeholder="Например, Вклад"
              value={newAccountName}
              onChange={(e) => setNewAccountName(e.target.value)}
              disabled={accountBusy}
            />
          </div>
          <div className="field field--compact add-form__kind">
            <label className="field__label" htmlFor="new-account-kind">
              Вид
            </label>
            <select
              id="new-account-kind"
              className="input select"
              value={newAccountKind}
              onChange={(e) => setNewAccountKind(e.target.value as AccountKind)}
              disabled={accountBusy}
            >
              {ACCOUNT_KINDS.map((k) => (
                <option key={k} value={k}>
                  {ACCOUNT_KIND_LABELS[k]}
                </option>
              ))}
            </select>
          </div>
          <button type="submit" className="btn btn--primary btn--small add-form__btn" disabled={accountBusy}>
            {accountBusy ? '…' : 'Добавить'}
          </button>
        </form>

        {data.accounts.length === 0 ? (
          <p className="muted">Счетов пока нет — добавьте первый.</p>
        ) : (
          <ul className="manage-list">
            {data.accounts.map((acc) => {
              const isEditing = editing?.type === 'account' && editing.id === acc.id;
              return (
                <li key={acc.id} className="manage-row">
                  {isEditing ? (
                    renderEditRow('account')
                  ) : (
                    <div className="manage-row__inner">
                      <div className="manage-row__main">
                        <span className="manage-row__name">
                          {acc.name}
                          {acc.archived && <span className="badge">В архиве</span>}
                        </span>
                        <span className="muted small">{ACCOUNT_KIND_LABELS[acc.kind]}</span>
                      </div>
                      <div className="manage-row__actions">
                        <button
                          type="button"
                          className="btn btn--ghost btn--small"
                          onClick={() => startEdit('account', acc.id, acc.name)}
                        >
                          Переименовать
                        </button>
                        <button
                          type="button"
                          className="btn btn--ghost btn--small"
                          onClick={() => void toggleArchive(acc)}
                        >
                          {acc.archived ? 'Вернуть' : 'В архив'}
                        </button>
                        <button
                          type="button"
                          className="btn btn--ghost btn--small btn--danger-text"
                          onClick={() => setDeletingAccount(acc)}
                        >
                          Удалить
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <p className="muted small">
          Скрытые в архив счета не предлагаются при добавлении операций, но остаются в истории и отчётах.
        </p>
      </section>

      {/* ---------- Категории ---------- */}
      <section className="card" aria-labelledby="set-cats-title">
        <div className="card__head">
          <h2 id="set-cats-title" className="card__title">
            Категории
          </h2>
        </div>
        <form className="add-form add-form--category" onSubmit={handleAddCategory} noValidate>
          <div className="field field--compact add-form__kind">
            <label className="field__label" htmlFor="new-category-kind">
              Тип
            </label>
            <select
              id="new-category-kind"
              className="input select"
              value={newCategoryKind}
              onChange={(e) => toggleCategoryKind(e.target.value as TxType)}
              disabled={categoryBusy}
            >
              <option value="expense">Расход</option>
              <option value="income">Доход</option>
            </select>
          </div>
          <div className="field field--compact add-form__grow">
            <label className="field__label" htmlFor="new-category-name">
              Название новой категории
            </label>
            <input
              id="new-category-name"
              className="input"
              type="text"
              maxLength={60}
              placeholder="Например, Спорт"
              value={newCategoryName}
              onChange={(e) => setNewCategoryName(e.target.value)}
              disabled={categoryBusy}
            />
          </div>
          <div className="field field--compact add-form__color">
            <span className="field__label" id="new-category-color-label">
              Цвет
            </span>
            <div className="palette" role="group" aria-labelledby="new-category-color-label">
              {CATEGORY_PALETTE.map((color) => (
                <button
                  key={color}
                  type="button"
                  className={`swatch${newCategoryColor === color ? ' is-active' : ''}`}
                  style={{ background: color }}
                  aria-label={`Цвет ${color}`}
                  aria-pressed={newCategoryColor === color}
                  onClick={() => setNewCategoryColor(color)}
                  disabled={categoryBusy}
                />
              ))}
            </div>
          </div>
          <button type="submit" className="btn btn--primary btn--small add-form__btn" disabled={categoryBusy}>
            {categoryBusy ? '…' : 'Добавить'}
          </button>
        </form>

        {(
          [
            ['Расходы', expenseCats],
            ['Доходы', incomeCats],
          ] as [string, Category[]][]
        ).map(([title, list]) => (
          <div key={title} className="cat-group">
            <h3 className="cat-group__title">{title}</h3>
            {list.length === 0 ? (
              <p className="muted small">Пока нет категорий.</p>
            ) : (
              <ul className="manage-list">
                {list.map((cat) => {
                  const isEditing = editing?.type === 'category' && editing.id === cat.id;
                  return (
                    <li key={cat.id} className="manage-row">
                      {isEditing ? (
                        renderEditRow('category')
                      ) : (
                        <div className="manage-row__inner">
                          <div className="manage-row__main">
                            <span className="dot" style={{ background: cat.color }} aria-hidden="true" />
                            <span className="manage-row__name">{cat.name}</span>
                          </div>
                          <div className="manage-row__actions">
                            <button
                              type="button"
                              className="btn btn--ghost btn--small"
                              onClick={() => startEdit('category', cat.id, cat.name)}
                            >
                              Переименовать
                            </button>
                            <button
                              type="button"
                              className="btn btn--ghost btn--small btn--danger-text"
                              onClick={() => setDeletingCategory(cat)}
                            >
                              Удалить
                            </button>
                          </div>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        ))}
        <p className="muted small">
          Названия категорий одного типа не повторяются. При удалении категории операции останутся, но станут
          «Без категории».
        </p>
      </section>

      {/* ---------- Курсы валют ---------- */}
      <RatesBlock
        id="set-rates"
        rates={rates}
        error={ratesError}
        loading={ratesLoading}
        fromCache={ratesFromCache}
        savedAt={ratesSavedAt}
        onRefresh={onRefreshRates}
      />

      {/* ---------- Данные и аккаунт ---------- */}
      <section className="card" aria-labelledby="set-data-title">
        <div className="card__head">
          <h2 id="set-data-title" className="card__title">
            Данные и аккаунт
          </h2>
        </div>
        <div className="kv">
          <div className="kv__row">
            <span className="kv__key">Вы вошли как</span>
            <span className="kv__value">{userEmail || '—'}</span>
          </div>
        </div>
        <div className="actions-row">
          <button type="button" className="btn btn--ghost" onClick={exportAll}>
            <IconDownload width={18} height={18} />
            <span>Экспорт всех операций в CSV</span>
          </button>
          <button type="button" className="btn btn--ghost btn--danger-text" onClick={() => setLogoutOpen(true)}>
            Выйти из аккаунта
          </button>
        </div>
        <p className="muted small">
          Экспорт всегда в BYN (базовой валюте семьи): иностранные операции пересчитываются по сохранённому курсу.
        </p>
      </section>

      {/* ---------- Диалоги ---------- */}
      {regenOpen && (
        <ConfirmDialog
          title="Обновить код приглашения?"
          message={
            <>
              <p>Старый код сразу перестанет работать — по нему больше нельзя будет присоединиться к семье.</p>
              <p>Все, кто уже состоит в семье, останутся в ней. Новый код нужно будет передать тем, кто ещё не присоединился.</p>
            </>
          }
          confirmLabel="Обновить код"
          busy={regenBusy}
          onConfirm={() => void regenerateCode()}
          onCancel={() => setRegenOpen(false)}
        />
      )}

      {deletingAccount && (
        <ConfirmDialog
          title="Удалить счёт?"
          message={
            <>
              <p>
                Счёт <strong>«{deletingAccount.name}»</strong> будет удалён без возможности восстановления.
              </p>
              <p>Операции по этому счёту останутся в истории, но поле «Счёт» у них станет пустым.</p>
            </>
          }
          confirmLabel="Удалить счёт"
          danger
          busy={accountDeleteBusy}
          onConfirm={() => void confirmDeleteAccount()}
          onCancel={() => setDeletingAccount(null)}
        />
      )}

      {deletingCategory && (
        <ConfirmDialog
          title="Удалить категорию?"
          message={
            <>
              <p>
                Категория <strong>«{deletingCategory.name}»</strong> будет удалена без возможности восстановления.
              </p>
              <p>Операции останутся в истории, но станут «Без категории».</p>
            </>
          }
          confirmLabel="Удалить категорию"
          danger
          busy={categoryDeleteBusy}
          onConfirm={() => void confirmDeleteCategory()}
          onCancel={() => setDeletingCategory(null)}
        />
      )}

      {logoutOpen && (
        <ConfirmDialog
          title="Выйти из аккаунта?"
          message={<p>Данные семьи останутся в облаке — вы сможете войти снова на любом устройстве.</p>}
          confirmLabel="Выйти"
          danger
          onConfirm={() => {
            setLogoutOpen(false);
            onLogout();
          }}
          onCancel={() => setLogoutOpen(false)}
        />
      )}
    </div>
  );
}
