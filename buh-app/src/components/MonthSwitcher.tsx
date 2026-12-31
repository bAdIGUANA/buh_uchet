import { monthLabel, monthRangeLabel, shiftMonth } from '../lib/dates';
import { IconChevronLeft, IconChevronRight } from './ui';

export function MonthSwitcher({
  month,
  onChange,
  label = 'Выбор месяца',
}: {
  month: string;
  onChange: (month: string) => void;
  label?: string;
}) {
  return (
    <div className="month-switch" role="group" aria-label={label}>
      <button
        type="button"
        className="icon-btn"
        aria-label="Предыдущий месяц"
        onClick={() => onChange(shiftMonth(month, -1))}
      >
        <IconChevronLeft />
      </button>
      <div className="month-switch__label" aria-live="polite">
        <span>{monthLabel(month)}</span>
        <span className="month-switch__range">{monthRangeLabel(month)}</span>
      </div>
      <button
        type="button"
        className="icon-btn"
        aria-label="Следующий месяц"
        onClick={() => onChange(shiftMonth(month, 1))}
      >
        <IconChevronRight />
      </button>
    </div>
  );
}
