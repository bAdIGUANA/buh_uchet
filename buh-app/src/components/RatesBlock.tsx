import { formatDateRu } from '../lib/dates';
import { isRatesStale, RATE_CURRENCIES, type RatesResponse } from '../lib/rates';
import { IconRefresh } from './ui';

const rateFormatter = new Intl.NumberFormat('ru-RU', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 4,
});

export function RatesBlock({
  id = 'rates',
  rates,
  error,
  loading,
  fromCache,
  savedAt,
  onRefresh,
}: {
  id?: string;
  rates: RatesResponse | null;
  error: string | null;
  loading: boolean;
  fromCache: boolean;
  savedAt: string | null;
  onRefresh: () => void;
}) {
  const titleId = `${id}-title`;
  const stale = !rates || rates.stale || fromCache || isRatesStale(rates);
  const savedDate = savedAt && !Number.isNaN(Date.parse(savedAt)) ? formatDateRu(savedAt.slice(0, 10)) : null;

  return (
    <section className="card rates-card" aria-labelledby={titleId}>
      <div className="card__head">
        <h2 id={titleId} className="card__title">
          Курсы валют
        </h2>
        <button
          type="button"
          className="btn btn--ghost btn--small"
          onClick={onRefresh}
          disabled={loading}
          aria-label="Обновить курс"
        >
          <IconRefresh width={18} height={18} />
          <span>{loading ? 'Обновление…' : 'Обновить курс'}</span>
        </button>
      </div>

      {rates ? (
        <>
          <ul className="rates-list" aria-label="Курсы валют myfin.by (сдать)">
            {RATE_CURRENCIES.map((currency) => {
              const quote = rates.rates[currency];
              return (
                <li key={currency} className="rates-item">
                  <span className="rates-item__pair">
                    {quote.raw_unit} {currency}
                  </span>
                  <span className="rates-item__value">{rateFormatter.format(quote.buy * quote.raw_unit)} Br</span>
                </li>
              );
            })}
          </ul>
          <p className="muted small rates-card__note">
            Курс «сдать» (покупка валюты банком) на {formatDateRu(rates.date)} · источник myfin.by
            {savedDate && <span> · сохранён {savedDate}</span>}
          </p>
          {stale && (
            <p className="hint-box rates-card__warn">
              {rates.stale || fromCache
                ? `Показан сохранённый курс на ${formatDateRu(rates.date)} — он может быть устаревшим.`
                : `Курс на ${formatDateRu(rates.date)} мог устареть — обновите курс.`}
            </p>
          )}
        </>
      ) : (
        <p className="muted small">
          {loading ? 'Загружаем курсы…' : 'Курсы валют пока не загружены. Операции в BYN доступны без курсов.'}
        </p>
      )}
      {error && (
        <p className="hint-box rates-card__warn" role="status">
          {rates ? 'Не удалось обновить курс: ' : 'Курсы недоступны: '}
          {error}
        </p>
      )}
    </section>
  );
}
