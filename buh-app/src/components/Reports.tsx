import { useMemo, useState } from 'react';
import {
  filterByPaidBy,
  filterRange,
  hasUnassignedAuthor,
  rangeSummary,
  type DateRange,
} from '../lib/analytics';
import { downloadCsv, exportTransactionsCsv } from '../lib/csvExport';
import {
  dayMonthGenitive,
  endOfWeekIso,
  localToday,
  monthLabel,
  monthRange,
  monthRangeLabel,
  shiftMonth,
  shiftWeek,
  startOfWeekIso,
  weekRangeLabel,
  weekdayShortRu,
} from '../lib/dates';
import { formatMoney, formatOperationsCount, formatPercent } from '../lib/format';
import type { FamilyContext } from '../lib/types';
import { EmptyState, IconChevronLeft, IconChevronRight, IconDownload, TruncatedNote } from './ui';

export type ReportPeriod = 'week' | 'month';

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
  period,
  onPeriodChange,
  notify,
}: {
  data: FamilyContext;
  month: string;
  onMonthChange: (month: string) => void;
  period: ReportPeriod;
  onPeriodChange: (period: ReportPeriod) => void;
  notify: (text: string, kind?: 'ok' | 'error') => void;
}) {
  const [weekStart, setWeekStart] = useState(() => startOfWeekIso(localToday()));
  const [subject, setSubject] = useState<string>('joint');

  const range: DateRange = useMemo(
    () =>
      period === 'week'
        ? { start: weekStart, end: endOfWeekIso(weekStart) }
        : monthRange(month),
    [period, weekStart, month],
  );
  const rangeLabel = period === 'week' ? weekRangeLabel(range.start, range.end) : monthLabel(month);

  const hasNone = useMemo(
    () => hasUnassignedAuthor(data.transactions, data.members),
    [data.transactions, data.members],
  );
  const effectiveSubject =
    subject === 'joint' || subject === 'none' || data.members.some((m) => m.user_id === subject)
      ? subject
      : 'joint';

  const summary = useMemo(
    () => rangeSummary(data.transactions, data.categories, data.members, range, effectiveSubject),
    [data.transactions, data.categories, data.members, range, effectiveSubject],
  );
  const subjectTxs = useMemo(
    () =>
      filterByPaidBy(
        filterRange(data.transactions, range.start, range.end),
        effectiveSubject,
        data.members,
      ),
    [data.transactions, range, effectiveSubject, data.members],
  );

  const daily = summary.dailyExpenses;
  const maxDaily = useMemo(() => daily.reduce((m, d) => Math.max(m, d.amountMinor), 0), [daily]);
  const { expenses, income, balance } = summary.totals;
  const periodNoun = period === 'week' ? 'эту неделю' : 'этот месяц';
  const isWeek = period === 'week';
  const isJoint = effectiveSubject === 'joint';

  const chart = useMemo(() => {
    const n = daily.length;
    const slot = (CHART_W - PAD_L - PAD_R) / Math.max(n, 1);
    const barW = Math.max(3, slot * 0.62);
    const bars = daily.map((d, i) => {
      const h = maxDaily > 0 ? (d.amountMinor / maxDaily) * PLOT_H : 0;
      return {
        ...d,
        index: i,
        x: PAD_L + i * slot + (slot - barW) / 2,
        y: PAD_T + PLOT_H - h,
        w: barW,
        h,
        cx: PAD_L + i * slot + slot / 2,
      };
    });
    const labelIndices = new Set<number>([0, n - 1]);
    for (let i = 5; i < n - 1; i += 5) labelIndices.add(i);
    return { bars, slot, labelIndices };
  }, [daily, maxDaily]);

  function shiftRange(delta: number) {
    if (isWeek) setWeekStart((prev) => shiftWeek(prev, delta));
    else onMonthChange(shiftMonth(month, delta));
  }

  function handleExport() {
    if (subjectTxs.length === 0) {
      notify('За выбранный период нет операций для экспорта', 'error');
      return;
    }
    const csv = exportTransactionsCsv(subjectTxs, {
      categories: data.categories,
      accounts: data.accounts,
      members: data.members,
    });
    const periodPart = isWeek ? `nedelya-${range.start}` : month;
    const subjectPart =
      effectiveSubject === 'joint'
        ? ''
        : effectiveSubject === 'none'
          ? '-bez-avtora'
          : `-${effectiveSubject.slice(0, 8)}`;
    downloadCsv(`otchet-${periodPart}${subjectPart}-${localToday()}.csv`, csv);
    notify(`Экспортировано: ${formatOperationsCount(subjectTxs.length)}`);
  }

  const monthRangeText = monthRangeLabel(month);
  const chartTitle = isWeek ? 'Расходы по дням недели' : 'Расходы по дням периода';
  const chartAria = isWeek
    ? `Расходы по дням недели ${rangeLabel}, максимум за день ${formatMoney(maxDaily, 'BYN')}`
    : `Расходы по дням периода ${monthLabel(month).toLowerCase()} (${monthRangeText}), максимум за день ${formatMoney(maxDaily, 'BYN')}`;

  return (
    <div className="page">
      <div className="page__head">
        <h1 className="page__title">Отчёты</h1>
        <button
          type="button"
          className="btn btn--ghost btn--small"
          onClick={handleExport}
          disabled={subjectTxs.length === 0}
        >
          <IconDownload width={18} height={18} />
          <span>Экспорт CSV</span>
        </button>
      </div>

      <TruncatedNote show={data.transactionsTruncated} />

      <section className="card reports-controls" aria-label="Настройки отчёта">
        <div className="reports-controls__row">
          <div className="segmented segmented--compact" role="group" aria-label="Период отчёта">
            <button
              type="button"
              className={`segmented__btn${isWeek ? ' is-active' : ''}`}
              aria-pressed={isWeek}
              onClick={() => onPeriodChange('week')}
            >
              Неделя
            </button>
            <button
              type="button"
              className={`segmented__btn${!isWeek ? ' is-active' : ''}`}
              aria-pressed={!isWeek}
              onClick={() => onPeriodChange('month')}
            >
              Месяц
            </button>
          </div>
          <div className="month-switch" role="group" aria-label="Выбор периода">
            <button
              type="button"
              className="icon-btn"
              aria-label={isWeek ? 'Предыдущая неделя' : 'Предыдущий месяц'}
              onClick={() => shiftRange(-1)}
            >
              <IconChevronLeft />
            </button>
            <div className="month-switch__label" aria-live="polite">
              {isWeek ? (
                rangeLabel
              ) : (
                <>
                  <span>{monthLabel(month)}</span>
                  <span className="month-switch__range">{monthRangeText}</span>
                </>
              )}
            </div>
            <button
              type="button"
              className="icon-btn"
              aria-label={isWeek ? 'Следующая неделя' : 'Следующий месяц'}
              onClick={() => shiftRange(1)}
            >
              <IconChevronRight />
            </button>
          </div>
        </div>
        <div className="field field--compact reports-controls__subject">
          <label className="field__label" htmlFor="rep-subject">
            Отчёт
          </label>
          <select
            id="rep-subject"
            className="input select"
            value={effectiveSubject}
            onChange={(e) => setSubject(e.target.value)}
          >
            <option value="joint">Совместный отчёт</option>
            {data.members.map((m) => (
              <option key={m.user_id} value={m.user_id}>
                {m.display_name}
              </option>
            ))}
            {hasNone && <option value="none">Без автора</option>}
          </select>
        </div>
      </section>

      <section
        className="stats"
        aria-label={`Итоги за ${isWeek ? rangeLabel.toLowerCase() : `${monthLabel(month).toLowerCase()} (${monthRangeText})`}`}
      >
        <div className="stat card">
          <div className="stat__label">Расходы</div>
          <div className="stat__value stat__value--expense">{formatMoney(expenses, 'BYN')}</div>
        </div>
        <div className="stat card">
          <div className="stat__label">Доходы</div>
          <div className="stat__value stat__value--income">{formatMoney(income, 'BYN')}</div>
        </div>
        <div className="stat card">
          <div className="stat__label">Баланс</div>
          <div className={`stat__value${balance < 0 ? ' stat__value--negative' : ''}`}>{formatMoney(balance, 'BYN')}</div>
        </div>
      </section>

      <section className="card" aria-labelledby="rep-cat-title">
        <div className="card__head">
          <h2 id="rep-cat-title" className="card__title">
            Расходы по категориям
          </h2>
        </div>
        {summary.expenseCategories.length === 0 ? (
          <EmptyState
            title={`Расходов за ${periodNoun} нет`}
            text="Добавьте траты — отчёт по категориям появится здесь."
          />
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
                    <td className="num nowrap">{formatMoney(row.amountMinor, 'BYN')}</td>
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

      <div className={isJoint ? 'grid-2' : 'grid-2 grid-2--single'}>
        <section className="card" aria-labelledby="rep-daily-title">
          <div className="card__head">
            <h2 id="rep-daily-title" className="card__title">
              {chartTitle}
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
                aria-label={chartAria}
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
                  <g key={b.date}>
                    {b.h > 0 && (
                      <rect
                        x={b.x}
                        y={b.y}
                        width={b.w}
                        height={Math.max(b.h, 1)}
                        rx={Math.min(3, b.w / 2)}
                        className="chart__bar"
                      >
                        <title>
                          {isWeek
                            ? `${weekdayShortRu(b.date)}, ${dayMonthGenitive(b.date)} — ${formatMoney(b.amountMinor, 'BYN')}`
                            : `${dayMonthGenitive(b.date)} — ${formatMoney(b.amountMinor, 'BYN')}`}
                        </title>
                      </rect>
                    )}
                    {isWeek ? (
                      <text x={b.cx} y={CHART_H - 8} textAnchor="middle" className="chart__label">
                        {weekdayShortRu(b.date)}
                      </text>
                    ) : (
                      chart.labelIndices.has(b.index) && (
                        <text x={b.cx} y={CHART_H - 8} textAnchor="middle" className="chart__label">
                          {b.day}
                        </text>
                      )
                    )}
                  </g>
                ))}
              </svg>
            </div>
          )}
        </section>

        {isJoint && (
          <section className="card" aria-labelledby="rep-members-title">
            <div className="card__head">
              <h2 id="rep-members-title" className="card__title">
                Расходы по участникам
              </h2>
            </div>
            {summary.expenseByMember.length === 0 ? (
              <p className="muted">За {periodNoun} расходов нет.</p>
            ) : (
              <ul className="bars">
                {summary.expenseByMember.map((row) => (
                  <li key={row.userId ?? '__none__'} className="bars__item">
                    <div className="bars__head">
                      <span className="bars__name">{row.name}</span>
                      <span className="bars__value">
                        {formatMoney(row.amountMinor, 'BYN')}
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
        )}
      </div>
    </div>
  );
}
