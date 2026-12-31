import { useState, type FormEvent } from 'react';
import type { Session } from '@supabase/supabase-js';
import { signInWithEmail, signUpWithEmail } from '../lib/api';
import { friendlyError, isEmailValid } from '../lib/errors';
import { ErrorBanner } from './ui';

type Mode = 'login' | 'signup';

export function AuthScreen({ onAuthed }: { onAuthed: (session: Session) => void }) {
  const [mode, setMode] = useState<Mode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  function switchMode(next: Mode) {
    if (busy || next === mode) return;
    setMode(next);
    setError(null);
    setNotice(null);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);
    setNotice(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setError('Введите email');
      return;
    }
    if (!isEmailValid(trimmedEmail)) {
      setError('Введите корректный email, например name@example.com');
      return;
    }
    if (!password) {
      setError('Введите пароль');
      return;
    }
    if (mode === 'signup' && password.length < 6) {
      setError('Пароль должен быть не короче 6 символов');
      return;
    }

    setBusy(true);
    try {
      if (mode === 'login') {
        const session = await signInWithEmail(trimmedEmail, password);
        onAuthed(session);
      } else {
        const { session, needsEmailConfirmation } = await signUpWithEmail(trimmedEmail, password);
        if (session) {
          onAuthed(session);
        } else if (needsEmailConfirmation) {
          setMode('login');
          setPassword('');
          setNotice(
            'Проверьте почту и подтвердите регистрацию: мы отправили письмо со ссылкой на ' +
              trimmedEmail +
              '. Перейдите по ссылке из письма — вход в приложение выполнится автоматически.',
          );
        }
      }
    } catch (err) {
      setError(friendlyError(err, 'Не удалось выполнить вход. Попробуйте ещё раз.'));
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
            <h1 className="auth-title">Семейный бюджет</h1>
            <p className="auth-subtitle">Общий учёт расходов и доходов семьи</p>
          </div>
        </div>

        <div className="segmented" role="tablist" aria-label="Вход или регистрация">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'login'}
            className={`segmented__btn${mode === 'login' ? ' is-active' : ''}`}
            onClick={() => switchMode('login')}
          >
            Вход
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'signup'}
            className={`segmented__btn${mode === 'signup' ? ' is-active' : ''}`}
            onClick={() => switchMode('signup')}
          >
            Регистрация
          </button>
        </div>

        {notice && (
          <div className="banner banner--info" role="status">
            {notice}
          </div>
        )}
        {error && <ErrorBanner message={error} />}

        <form className="form" onSubmit={handleSubmit} noValidate>
          <div className="field">
            <label className="field__label" htmlFor="auth-email">
              Email
            </label>
            <input
              id="auth-email"
              className="input"
              type="email"
              inputMode="email"
              autoComplete="email"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="name@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              disabled={busy}
            />
          </div>
          <div className="field">
            <label className="field__label" htmlFor="auth-password">
              Пароль
            </label>
            <input
              id="auth-password"
              className="input"
              type="password"
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              placeholder={mode === 'signup' ? 'Минимум 6 символов' : 'Ваш пароль'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={busy}
            />
          </div>
          <button type="submit" className="btn btn--primary btn--block" disabled={busy}>
            {busy ? 'Подождите…' : mode === 'login' ? 'Войти' : 'Зарегистрироваться'}
          </button>
        </form>

        <p className="auth-foot">
          {mode === 'login' ? 'Нет аккаунта? ' : 'Уже есть аккаунт? '}
          <button type="button" className="link-btn" onClick={() => switchMode(mode === 'login' ? 'signup' : 'login')}>
            {mode === 'login' ? 'Зарегистрируйтесь' : 'Войдите'}
          </button>
        </p>
      </div>
    </div>
  );
}
