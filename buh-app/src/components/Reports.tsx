import { useMemo } from 'react';
import { filterMonth, monthlySummary } from '../lib/analytics';
import { downloadCsv, exportTransactionsCsv } from '../lib/csvExport';
import { monthLabel, localToday } from '../lib/dates';
import { formatMoney, formatOperationsCount, formatPercent } from '../lib/format';
import type { FamilyContext } from '../lib/types';
import { MonthSwitcher } from './MonthSwitcher';
import { EmptyState, IconDownload } from './ui';

const CHART_W = 720;
const CHART_H = 210;
const PAD_L = 10;
const PAD_R = 10;
const PAD_T = 14;
const PAD_B = 26;
const PLOT_H = CHART_H - PAD_T - PAD_B;

export function Reports({
  data,
  month,
  onMonthChange,
  notify,
}: {
  data: FamilyContext;
  month: string;
  onMonthChange: (month: string) => void;
  notify: (text: string, kind?: 'ok' | 'error') => void;
}) {
  const summary = useMemo(
    () => monthlySummary(data.transactions, data.categories, data.members, month),
    [data.transactions, data.categories, data.members, month],
  );
  const monthTxs = useMemo(() => filterMonth(data.transactions, month), [data.transactions, month]);
  const daily = summary.dailyExpenses;
  const maxDaily = useMemo(() => daily.reduce((m, d) => Math.max(m, d.amountMinor), 0), [daily]);
  const { expenses, income, balance } = summary.totals;

  const chart = useMemo(() => {
    const n = daily.length;
    const slot = (CHART_W - PAD_L - PAD_R) / n;
    const barW = Math.max(3, slot * 0.62);
    const bars = daily.map((d, i) => {
      const h = maxDaily > 0 ? (d.amountMinor / maxDaily) * PLOT_H : 0;
      return {
        ...d,
        x: PAD_L + i * slot + (slot - barW) / 2,
        y: PAD_T + PLOT_H - h,
        w: barW,
        h,
        cx: PAD_L + i * slot + slot / 2,
      };
    });
    const labelDays = new Set<number>([1, 10, 20, n]);
    for (let d = 5; d < n; d += 5) labelDays.add(d);
    return { bars, slot, labelDays };
  }, [daily, maxDaily]);

  function handleExport() {
    if (monthTxs.length === 0) {
      notify('За этот месяц нет операций для экспорта', 'error');
      return;
    }
    const csv = exportTransactionsCsv(monthTxs, {
      categories: data.categories,
      accounts: data.accounts,
      members: data.members,
    });
    downloadCsv(`otchet-${month}-${localToday()}.csv`, csv);
    notify(`Экспортировано: ${formatOperationsCount(monthTxs.length)}`);
  }

  return (
    <div className="page">
      <div className="page__head">
        <h1 className="page__title">Отчёты</h1>
        <div className="actions-row">
          <MonthSwitcher month={month} onChange={onMonthChange} />
          <button
            type="button"
            className="btn btn--ghost btn--small"
            onClick={handleExport}
            disabled={monthTxs.length === 0}
          >
            <IconDownload width={18} height={18} />
            <span>Экспорт CSV</span>
          </button>
        </div>
      </div>

      <section className="stats" aria-label={`Итоги за ${monthLabel(month).toLowerCase()}`}>
        <div className="stat card">
          <div className="stat__label">Расходы</div>
          <div className="stat__value stat__value--expense">{formatMoney(expenses)}</div>
        </div>
        <div className="stat card">
          <div className="stat__label">Доходы</div>
          <div className="stat__value stat__value--income">{formatMoney(income)}</div>
        </div>
        <div className="stat card">
          <div className="stat__label">Баланс</div>
          <div className={`stat__value${balance < 0 ? ' stat__value--negative' : ''}`}>{formatMoney(balance)}</div>
        </div>
      </section>

      <section className="card" aria-labelledby="rep-cat-title">
        <div className="card__head">
          <h2 id="rep-cat-title" className="card__title">
            Расходы по категориям
          </h2>
        </div>
        {summary.expenseCategories.length === 0 ? (
          <EmptyState title="Расходов за этот месяц нет" text="Добавьте траты — отчёт по категориям появится здесь." />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Категория</th>
                  <th scope="col" className="num">
                    Сумма
                  </th>
                  <th scope="col">Доля</th>
                </tr>
              </thead>
              <tbody>
                {summary.expenseCategories.map((row) => (
                  <tr key={row.categoryId ?? '__none__'}>
                    <td>
                      <span className="bars__name">
                        <span className="dot" style={{ background: row.color }} aria-hidden="true" />
                        {row.name}
                      </span>
                    </td>
                    <td className="num nowrap">{formatMoney(row.amountMinor)}</td>
                    <td>
                      <div className="share-cell">
                        <div className="bar-track" aria-hidden="true">
                          <div
                            className="bar-fill"
                            style={{ width: `${Math.max(row.share, 1.5)}%`, background: row.color }}
                          />
                        </div>
                        <span className="share-cell__pct">{formatPercent(row.share)}</span>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <div className="grid-2">
        <section className="card" aria-labelledby="rep-daily-title">
          <div className="card__head">
            <h2 id="rep-daily-title" className="card__title">
              Расходы по дням месяца
            </h2>
          </div>
          {maxDaily === 0 ? (
            <p className="muted">Нет расходов — график появится после первой траты.</p>
          ) : (
            <div className="chart-wrap">
              <svg
                className="chart"
                viewBox={`0 0 ${CHART_W} ${CHART_H}`}
                role="img"
                aria-label={`Расходы по дням месяца ${monthLabel(month).toLowerCase()}, максимум за день ${formatMoney(maxDaily)}`}
                preserveAspectRatio="xMidYMid meet"
              >
                <line
                  x1={PAD_L}
                  x2={CHART_W - PAD_R}
                  y1={PAD_T + PLOT_H}
                  y2={PAD_T + PLOT_H}
                  className="chart__axis"
                />
                {chart.bars.map((b) => (
                  <g key={b.day}>
                    {b.h > 0 && (
                      <rect
                        x={b.x}
                        y={b.y}
                        width={b.w}
                        height={Math.max(b.h, 1)}
                        rx={Math.min(3, b.w / 2)}
                        className="chart__bar"
                      >
                        <title>{`${b.day} ${monthLabel(month).split(' ')[0].toLowerCase()} — ${formatMoney(b.amountMinor)}`}</title>
                      </rect>
                    )}
                    {chart.labelDays.has(b.day) && (
                      <text x={b.cx} y={CHART_H - 8} textAnchor="middle" className="chart__label">
                        {b.day}
                      </text>
                    )}
                  </g>
                ))}
              </svg>
            </div>
          )}
        </section>

        <section className="card" aria-labelledby="rep-members-title">
          <div className="card__head">
            <h2 id="rep-members-title" className="card__title">
              Расходы по участникам
            </h2>
          </div>
          {summary.expenseByMember.length === 0 ? (
            <p className="muted">За этот месяц расходов нет.</p>
          ) : (
            <ul className="bars">
              {summary.expenseByMember.map((row) => (
                <li key={row.userId ?? '__none__'} className="bars__item">
                  <div className="bars__head">
                    <span className="bars__name">{row.name}</span>
                    <span className="bars__value">
                      {formatMoney(row.amountMinor)}
                      <span className="bars__share"> · {formatPercent(row.share)}</span>
                    </span>
                  </div>
                  <div className="bar-track" aria-hidden="true">
                    <div className="bar-fill" style={{ width: `${Math.max(row.share, 1.5)}%` }} />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
