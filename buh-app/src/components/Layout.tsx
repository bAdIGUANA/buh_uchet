import type { ReactNode } from 'react';
import {
  IconChart,
  IconDashboard,
  IconList,
  IconPlus,
  IconSettings,
} from './ui';

export type Tab = 'dashboard' | 'transactions' | 'reports' | 'settings';

const TABS: { id: Tab; label: string; Icon: typeof IconDashboard }[] = [
  { id: 'dashboard', label: 'Обзор', Icon: IconDashboard },
  { id: 'transactions', label: 'Операции', Icon: IconList },
  { id: 'reports', label: 'Отчёты', Icon: IconChart },
  { id: 'settings', label: 'Настройки', Icon: IconSettings },
];

export function Layout({
  tab,
  onTab,
  onAdd,
  familyName,
  children,
}: {
  tab: Tab;
  onTab: (tab: Tab) => void;
  onAdd: () => void;
  familyName: string;
  children: ReactNode;
}) {
  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar__inner">
          <div className="topbar__brand">
            <span className="brand-mark brand-mark--sm" aria-hidden="true">
              Br
            </span>
            <span className="topbar__name">Семейный бюджет</span>
            <span className="topbar__family" title={familyName}>
              {familyName}
            </span>
          </div>
          <nav className="desktop-nav" aria-label="Основная навигация">
            {TABS.map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                className={`desktop-nav__btn${tab === id ? ' is-active' : ''}`}
                aria-current={tab === id ? 'page' : undefined}
                onClick={() => onTab(id)}
              >
                <Icon width={18} height={18} />
                <span>{label}</span>
              </button>
            ))}
            <button type="button" className="btn btn--primary btn--small desktop-nav__add" onClick={onAdd}>
              <IconPlus width={18} height={18} />
              <span>Добавить</span>
            </button>
          </nav>
        </div>
      </header>

      <main className="content" id="main">
        {children}
      </main>

      <nav className="bottom-nav" aria-label="Основная навигация">
        <button
          type="button"
          className={`bottom-nav__btn${tab === 'dashboard' ? ' is-active' : ''}`}
          aria-current={tab === 'dashboard' ? 'page' : undefined}
          onClick={() => onTab('dashboard')}
        >
          <IconDashboard />
          <span>Обзор</span>
        </button>
        <button
          type="button"
          className={`bottom-nav__btn${tab === 'transactions' ? ' is-active' : ''}`}
          aria-current={tab === 'transactions' ? 'page' : undefined}
          onClick={() => onTab('transactions')}
        >
          <IconList />
          <span>Операции</span>
        </button>
        <button type="button" className="bottom-nav__add" aria-label="Добавить операцию" onClick={onAdd}>
          <span className="bottom-nav__add-circle" aria-hidden="true">
            <IconPlus width={26} height={26} />
          </span>
          <span className="bottom-nav__add-label">Добавить</span>
        </button>
        <button
          type="button"
          className={`bottom-nav__btn${tab === 'reports' ? ' is-active' : ''}`}
          aria-current={tab === 'reports' ? 'page' : undefined}
          onClick={() => onTab('reports')}
        >
          <IconChart />
          <span>Отчёты</span>
        </button>
        <button
          type="button"
          className={`bottom-nav__btn${tab === 'settings' ? ' is-active' : ''}`}
          aria-current={tab === 'settings' ? 'page' : undefined}
          onClick={() => onTab('settings')}
        >
          <IconSettings />
          <span>Настройки</span>
        </button>
      </nav>
    </div>
  );
}
