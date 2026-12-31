import { useState, type FormEvent } from 'react';
import { rpcCreateFamily, rpcJoinFamily } from '../lib/api';
import { friendlyError } from '../lib/errors';
import { ErrorBanner } from './ui';

type Mode = 'create' | 'join';

export function Onboarding({
  defaultName,
  onDone,
  onLogout,
}: {
  defaultName: string;
  onDone: () => Promise<void> | void;
  onLogout: () => void;
}) {
  const [mode, setMode] = useState<Mode>('create');
  const [familyName, setFamilyName] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [displayName, setDisplayName] = useState(defaultName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function switchMode(next: Mode) {
    if (busy || next === mode) return;
    setMode(next);
    setError(null);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);
    const name = displayName.trim();
    if (!name) {
      setError('Укажите, как вас зовут — это имя увидят другие участники семьи');
      return;
    }
    if (name.length > 60) {
      setError('Имя должно быть не длиннее 60 символов');
      return;
    }

    if (mode === 'create') {
      const fname = familyName.trim();
      if (!fname) {
        setError('Введите название семьи');
        return;
      }
      if (fname.length > 80) {
        setError('Название семьи должно быть не длиннее 80 символов');
        return;
      }
    } else {
      const code = inviteCode.trim().toUpperCase();
      if (!code) {
        setError('Введите код приглашения');
        return;
      }
      if (!/^[A-Z0-9]{8}$/.test(code)) {
        setError('Код приглашения состоит из 8 латинских букв и цифр');
        return;
      }
    }

    setBusy(true);
    try {
      if (mode === 'create') {
        await rpcCreateFamily(familyName.trim(), name);
      } else {
        await rpcJoinFamily(inviteCode.trim(), name);
      }
      await onDone();
    } catch (err) {
      setError(friendlyError(err, 'Не удалось выполнить действие. Попробуйте ещё раз.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <div className="auth-card card">
        <div className="auth-brand">
          <div className="brand-mark" aria-hidden="true">
            Br
          </div>
          <div>
            <h1 className="auth-title">Добро пожаловать!</h1>
            <p className="auth-subtitle">Создайте семью или присоединитесь к уже созданной</p>
          </div>
        </div>

        <div className="segmented" role="tablist" aria-label="Создать семью или присоединиться">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'create'}
            className={`segmented__btn${mode === 'create' ? ' is-active' : ''}`}
            onClick={() => switchMode('create')}
          >
            Создать семью
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'join'}
            className={`segmented__btn${mode === 'join' ? ' is-active' : ''}`}
            onClick={() => switchMode('join')}
          >
            Присоединиться
          </button>
        </div>

        {error && <ErrorBanner message={error} />}

        <form className="form" onSubmit={handleSubmit} noValidate>
          {mode === 'create' ? (
            <div className="field">
              <label className="field__label" htmlFor="ob-family">
                Название семьи
              </label>
              <input
                id="ob-family"
                className="input"
                type="text"
                placeholder="Например, Семья Ивановых"
                maxLength={80}
                autoComplete="off"
                value={familyName}
                onChange={(e) => setFamilyName(e.target.value)}
                disabled={busy}
              />
              <div className="field__hint">Счета «Карта» и «Наличные» и базовые категории создадутся автоматически.</div>
            </div>
          ) : (
            <div className="field">
              <label className="field__label" htmlFor="ob-code">
                Код приглашения
              </label>
              <input
                id="ob-code"
                className="input input--code"
                type="text"
                placeholder="A1B2C3D4"
                maxLength={8}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                value={inviteCode}
                onChange={(e) => setInviteCode(e.target.value.toUpperCase())}
                disabled={busy}
              />
              <div className="field__hint">Код из 8 символов — его можно посмотреть в настройках семьи у любого участника.</div>
            </div>
          )}

          <div className="field">
            <label className="field__label" htmlFor="ob-name">
              Ваше имя
            </label>
            <input
              id="ob-name"
              className="input"
              type="text"
              placeholder="Например, Анна"
              maxLength={60}
              autoComplete="given-name"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              disabled={busy}
            />
            <div className="field__hint">Так вас будут видеть в операциях («Кто потратил»).</div>
          </div>

          <button type="submit" className="btn btn--primary btn--block" disabled={busy}>
            {busy ? 'Подождите…' : mode === 'create' ? 'Создать семью' : 'Присоединиться'}
          </button>
        </form>

        <p className="auth-foot">
          <button type="button" className="link-btn" onClick={onLogout} disabled={busy}>
            Выйти из аккаунта
          </button>
        </p>
      </div>
    </div>
  );
}
