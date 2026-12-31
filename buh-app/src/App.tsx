import { useCallback, useEffect, useRef, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { AuthScreen } from './components/AuthScreen';
import { Dashboard } from './components/Dashboard';
import { ImportWizard } from './components/ImportWizard';
import { Layout, type Tab } from './components/Layout';
import { Onboarding } from './components/Onboarding';
import { Reports, type ReportPeriod } from './components/Reports';
import { Settings } from './components/Settings';
import { TransactionModal } from './components/TransactionModal';
import { Transactions } from './components/Transactions';
import { ErrorBanner, Spinner } from './components/ui';
import { deleteTransaction, fetchFamilyContext, getCurrentSession, signOut } from './lib/api';
import { currentMonthKey } from './lib/dates';
import { friendlyError } from './lib/errors';
import { requireSupabase, supabaseConfigError } from './lib/supabase';
import { useRates } from './lib/useRates';
import type { FamilyContext, Transaction, TxType } from './lib/types';

type CtxState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; data: FamilyContext }
  | { status: 'empty' }
  | { status: 'error'; message: string };

export default function App() {
  if (supabaseConfigError) return <ConfigScreen message={supabaseConfigError} />;
  return <AppInner />;
}

function ConfigScreen({ message }: { message: string }) {
  return (
    <div className="auth-page">
      <div className="auth-card card">
        <div className="auth-brand">
          <div className="brand-mark" aria-hidden="true">
            Br
          </div>
          <div>
            <h1 className="auth-title">Нужна настройка Supabase</h1>
            <p className="auth-subtitle">Приложение пока не подключено к базе данных</p>
          </div>
        </div>
        <div className="banner banner--error" role="alert">
          {message}
        </div>
        <div className="config-help">
          <p>
            Создайте файл <code>.env.local</code> в папке <code>buh-app/</code> (пример — в{' '}
            <code>.env.example</code>):
          </p>
          <pre className="code-block">{`VITE_SUPABASE_URL=https://<project>.supabase.co\nVITE_SUPABASE_ANON_KEY=<anon public key>`}</pre>
          <p>
            Значения находятся в настройках проекта Supabase: <strong>Project Settings → API</strong>. Используйте
            только <strong>anon public</strong> key — <code>service_role</code> во фронтенде не нужен.
          </p>
          <p>
            После изменения переменных перезапустите <code>npm run dev</code> или пересоберите приложение командой{' '}
            <code>npm run build</code>.
          </p>
          <p>
            Если приложение уже развёрнуто на GitHub Pages, добавьте эти переменные в{' '}
            <strong>Variables</strong> репозитория (Settings → Secrets and variables → Actions → Variables) и
            перезапустите деплой. Workflow читает именно <code>vars.VITE_SUPABASE_URL</code> и{' '}
            <code>vars.VITE_SUPABASE_ANON_KEY</code>, а не Secrets.
          </p>
        </div>
      </div>
    </div>
  );
}

function AppInner() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [ctxState, setCtxState] = useState<CtxState>({ status: 'idle' });
  const [bootError, setBootError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('dashboard');
  const [month, setMonth] = useState(currentMonthKey());
  const [reportsPeriod, setReportsPeriod] = useState<ReportPeriod>('week');
  const [txModal, setTxModal] = useState<{ tx?: Transaction; type?: TxType } | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [toast, setToast] = useState<{ id: number; text: string; kind: 'ok' | 'error' } | null>(null);
  const reqRef = useRef(0);
  const ratesState = useRates(Boolean(session));

  const notify = useCallback((text: string, kind: 'ok' | 'error' = 'ok') => {
    setToast({ id: Date.now(), text, kind });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), toast.kind === 'error' ? 5500 : 3500);
    return () => window.clearTimeout(timer);
  }, [toast]);

  // Начальная сессия + подписка на изменения авторизации
  useEffect(() => {
    const sb = requireSupabase();
    let alive = true;
    getCurrentSession()
      .then((s) => {
        if (alive) setSession((prev) => (prev === undefined ? s : prev));
      })
      .catch((err) => {
        if (!alive) return;
        setSession(null);
        setBootError(friendlyError(err, 'Не удалось проверить сессию. Проверьте подключение и обновите страницу.'));
      });
    const { data } = sb.auth.onAuthStateChange((_event, s) => {
      setSession(s);
    });
    return () => {
      alive = false;
      data.subscription.unsubscribe();
    };
  }, []);

  const userId = session?.user.id ?? null;

  const loadContext = useCallback(
    async (silent = false): Promise<boolean> => {
      if (!userId) return false;
      const reqId = ++reqRef.current;
      if (!silent) setCtxState({ status: 'loading' });
      try {
        const data = await fetchFamilyContext(userId);
        if (reqId !== reqRef.current) return false;
        setCtxState(data ? { status: 'ready', data } : { status: 'empty' });
        return true;
      } catch (err) {
        if (reqId !== reqRef.current) return false;
        const message = friendlyError(
          err,
          'Не удалось загрузить данные семьи. Проверьте подключение к интернету и попробуйте ещё раз.',
        );
        if (silent) notify(message, 'error');
        else setCtxState({ status: 'error', message });
        return false;
      }
    },
    [userId, notify],
  );

  useEffect(() => {
    if (!userId) {
      reqRef.current++;
      setCtxState({ status: 'idle' });
      return;
    }
    void loadContext();
  }, [userId, loadContext]);

  // L6: тихое обновление контекста при возврате на вкладку (данные с другого устройства).
  useEffect(() => {
    if (ctxState.status !== 'ready' || typeof document === 'undefined') return;
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void loadContext(true);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [ctxState.status, loadContext]);

  const handleLogout = useCallback(async () => {
    try {
      await signOut();
    } catch (err) {
      notify(friendlyError(err, 'Не удалось выйти из аккаунта'), 'error');
    }
    setSession(null);
    setCtxState({ status: 'idle' });
    setTab('dashboard');
    setTxModal(null);
    setImportOpen(false);
  }, [notify]);

  const handleDeleteTx = useCallback(
    async (tx: Transaction) => {
      try {
        await deleteTransaction(tx.id);
        await loadContext(true);
        notify('Операция удалена');
      } catch (err) {
        notify(friendlyError(err, 'Не удалось удалить операцию. Попробуйте ещё раз.'), 'error');
        throw err;
      }
    },
    [loadContext, notify],
  );

  const handleSaved = useCallback(async () => {
    await loadContext(true);
  }, [loadContext]);

  const toastEl = toast ? (
    <div className={`toast${toast.kind === 'error' ? ' toast--error' : ''}`} role="status" aria-live="polite">
      {toast.text}
    </div>
  ) : null;

  if (session === undefined) {
    return (
      <div className="center-screen">
        <Spinner label="Загрузка…" />
      </div>
    );
  }

  if (session === null) {
    return (
      <>
        {bootError && (
          <div className="boot-banner">
            <ErrorBanner message={bootError} />
          </div>
        )}
        <AuthScreen
          onAuthed={(s) => {
            setBootError(null);
            setSession(s);
          }}
        />
        {toastEl}
      </>
    );
  }

  if (ctxState.status === 'idle' || ctxState.status === 'loading') {
    return (
      <div className="center-screen">
        <Spinner label="Загружаем данные семьи…" />
      </div>
    );
  }

  if (ctxState.status === 'error') {
    return (
      <div className="center-screen center-screen--column">
        <div className="card message-card">
          <h1 className="auth-title">Не удалось загрузить данные</h1>
          <ErrorBanner message={ctxState.message} />
          <p className="muted">
            Вы вошли как <strong>{session.user.email}</strong>. Проверьте подключение к интернету и повторите
            попытку. Если ошибка повторяется — возможно, не применены миграции базы данных или неверно настроены
            права доступа (RLS).
          </p>
          <div className="actions-row actions-row--center">
            <button type="button" className="btn btn--primary" onClick={() => void loadContext()}>
              Повторить
            </button>
            <button type="button" className="btn btn--ghost" onClick={() => void handleLogout()}>
              Выйти из аккаунта
            </button>
          </div>
        </div>
        {toastEl}
      </div>
    );
  }

  if (ctxState.status === 'empty') {
    const metaName = (session.user.user_metadata as { display_name?: unknown } | undefined)?.display_name;
    return (
      <>
        <Onboarding
          defaultName={typeof metaName === 'string' ? metaName : ''}
          onDone={() => {
            void loadContext();
          }}
          onLogout={() => void handleLogout()}
        />
        {toastEl}
      </>
    );
  }

  const data = ctxState.data;

  return (
    <>
      <Layout
        tab={tab}
        onTab={setTab}
        onAdd={() => setTxModal({ type: 'expense' })}
        familyName={data.family.name}
      >
        {tab === 'dashboard' && (
          <Dashboard
            data={data}
            month={month}
            onMonthChange={setMonth}
            onAddExpense={() => setTxModal({ type: 'expense' })}
            onImport={() => setImportOpen(true)}
            onEdit={(tx) => setTxModal({ tx })}
            onOpenTransactions={() => setTab('transactions')}
            onOpenWeekReport={() => {
              setReportsPeriod('week');
              setTab('reports');
            }}
            rates={ratesState.data}
            ratesError={ratesState.error}
            ratesLoading={ratesState.loading}
            ratesFromCache={ratesState.fromCache}
            ratesSavedAt={ratesState.savedAt}
            onRefreshRates={() => void ratesState.refresh()}
          />
        )}
        {tab === 'transactions' && (
          <Transactions
            data={data}
            month={month}
            onMonthChange={setMonth}
            onEdit={(tx) => setTxModal({ tx })}
            onDelete={handleDeleteTx}
            onImport={() => setImportOpen(true)}
            onAdd={() => setTxModal({ type: 'expense' })}
            notify={notify}
          />
        )}
        {tab === 'reports' && (
          <Reports
            data={data}
            month={month}
            onMonthChange={setMonth}
            period={reportsPeriod}
            onPeriodChange={setReportsPeriod}
            notify={notify}
          />
        )}
        {tab === 'settings' && (
          <Settings
            data={data}
            userId={userId ?? ''}
            userEmail={session.user.email ?? ''}
            onReload={loadContext}
            onLogout={() => void handleLogout()}
            notify={notify}
            rates={ratesState.data}
            ratesError={ratesState.error}
            ratesLoading={ratesState.loading}
            ratesFromCache={ratesState.fromCache}
            ratesSavedAt={ratesState.savedAt}
            onRefreshRates={() => void ratesState.refresh()}
          />
        )}
      </Layout>

      {txModal && (
        <TransactionModal
          key={txModal.tx?.id ?? 'new'}
          data={data}
          userId={userId ?? ''}
          transaction={txModal.tx}
          initialType={txModal.type}
          rates={ratesState.data}
          ratesLoading={ratesState.loading}
          ratesError={ratesState.error}
          ratesFromCache={ratesState.fromCache}
          ratesSavedAt={ratesState.savedAt}
          onRefreshRates={() => void ratesState.refresh()}
          onClose={() => setTxModal(null)}
          onSaved={handleSaved}
          notify={notify}
        />
      )}
      {importOpen && (
        <ImportWizard
          data={data}
          userId={userId ?? ''}
          onClose={() => setImportOpen(false)}
          onImported={handleSaved}
          notify={notify}
        />
      )}
      {toastEl}
    </>
  );
}
