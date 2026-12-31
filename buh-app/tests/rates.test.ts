import { describe, expect, it } from 'vitest';
import {
  MyfinParseError,
  parseMyfinRates,
} from '../supabase/functions/rates/parse.ts';

// Фрагмент реальной разметки https://myfin.by/currency/minsk (блок «Лучшие курсы»),
// включая popover-обёртки и идущие следом блоки НБРБ/биржи с другими accent-числами.
const FIXTURE_HTML = `
<div class="k-top-currencies__item">
  <div class="k-top-currencies__item-title"> Лучшие курсы </div>
  <div class="k-top-currencies__item-body">
    <div class="course-brief-info course-brief-info--best-courses course-brief-info--desk">
      <div class="course-brief-info__head"><div class="course-brief-info__r"><div class="course-brief-info__h">Сдать</div><div class="course-brief-info__h">Купить</div></div></div>
      <div class="course-brief-info__body">
        <div class="popover desk" data-popover="container" data-popover-selector="currencyUSD">
          <div class="popover__wrapper"><span class="popover__close" data-popover="btn" data-popover-target="currencyUSD" data-popover-action="hide"><span class="close-btn"></span></span><div class="popover__head"><span class="popover__title"> Колебания курса USD </span></div><div class="popover__body"><div class="load_block" data-controller="ajaxnew"></div></div></div>
        </div>
        <div class="course-brief-info__r">
          <div class="course-brief-info__b"><span class="accent">3.028 β</span></div>
          <div class="course-brief-info__b"><span class="accent">3.039 β</span></div>
          <div class="course-brief-info__b course-brief-info__b--pos-r"><div class="course-brief-info__chart-icon-wrapper"><i class="fake-link fs-20 ic-chart"></i></div></div>
        </div>
        <div class="popover desk" data-popover="container" data-popover-selector="currencyEUR">
          <div class="popover__wrapper"><span class="popover__close" data-popover="btn" data-popover-target="currencyEUR" data-popover-action="hide"><span class="close-btn"></span></span><div class="popover__head"><span class="popover__title"> Колебания курса EUR </span></div><div class="popover__body"><div class="load_block" data-controller="ajaxnew"></div></div></div>
        </div>
        <div class="course-brief-info__r">
          <div class="course-brief-info__b"><span class="accent">3.201 β</span></div>
          <div class="course-brief-info__b"><span class="accent">3.212 β</span></div>
          <div class="course-brief-info__b course-brief-info__b--pos-r"><div class="course-brief-info__chart-icon-wrapper"><i class="fake-link fs-20 ic-chart"></i></div></div>
        </div>
        <div class="popover desk" data-popover="container" data-popover-selector="currencyRUB">
          <div class="popover__wrapper"><span class="popover__close" data-popover="btn" data-popover-target="currencyRUB" data-popover-action="hide"><span class="close-btn"></span></span><div class="popover__head"><span class="popover__title"> Колебания курса RUB </span></div><div class="popover__body"><div class="load_block" data-controller="ajaxnew"></div></div></div>
        </div>
        <div class="course-brief-info__r">
          <div class="course-brief-info__b"><span class="accent">3.4713 β</span></div>
          <div class="course-brief-info__b"><span class="accent">3.636 β</span></div>
          <div class="course-brief-info__b course-brief-info__b--pos-r"><div class="course-brief-info__chart-icon-wrapper"><i class="fake-link fs-20 ic-chart"></i></div></div>
        </div>
      </div>
      <div class="course-brief-info__footer"><a href="/currency/large-amounts">Для больших сумм</a></div>
    </div>
  </div>
</div>
<div class="k-top-currencies__item">
  <div class="k-top-currencies__item-title"> НБРБ </div>
  <div class="k-top-currencies__item-body">
    <div class="course-brief-info course-brief-info--nbrb course-brief-info--desk">
      <div class="course-brief-info__body">
        <div class="popover desk" data-popover="container" data-popover-selector="nbrbUSD"></div>
        <div class="course-brief-info__r"><div class="course-brief-info__b"><span class="accent">3.0276 β</span></div></div>
        <div class="popover desk" data-popover="container" data-popover-selector="nbrbEUR"></div>
        <div class="course-brief-info__r"><div class="course-brief-info__b"><span class="accent">3.2123 β</span></div></div>
        <div class="popover desk" data-popover="container" data-popover-selector="nbrbRUB"></div>
        <div class="course-brief-info__r"><div class="course-brief-info__b"><span class="accent">3.654 β</span></div></div>
      </div>
    </div>
  </div>
</div>
`;

describe('parseMyfinRates', () => {
  it('парсит USD/EUR/RUB из блока лучших курсов', () => {
    const rates = parseMyfinRates(FIXTURE_HTML);
    expect(rates.USD).toEqual({ buy: 3.028, sell: 3.039, raw_unit: 1 });
    expect(rates.EUR).toEqual({ buy: 3.201, sell: 3.212, raw_unit: 1 });
  });

  it('нормализует RUB за 100 к курсу за 1 RUB', () => {
    const rates = parseMyfinRates(FIXTURE_HTML);
    expect(rates.RUB.raw_unit).toBe(100);
    expect(rates.RUB.buy).toBe(0.034713);
    expect(rates.RUB.sell).toBe(0.03636);
  });

  it('игнорирует accent-числа из блоков НБРБ/биржи', () => {
    const rates = parseMyfinRates(FIXTURE_HTML);
    expect(rates.USD.buy).not.toBe(3.0276);
    expect(rates.EUR.sell).not.toBe(3.2123);
    expect(rates.RUB.buy).not.toBe(3.654);
  });

  it('поддерживает запятую как десятичный разделитель', () => {
    const html = FIXTURE_HTML.replace('3.028 β', '3,028 β').replace('3.636 β', '3,636 β');
    const rates = parseMyfinRates(html);
    expect(rates.USD.buy).toBe(3.028);
    expect(rates.RUB.sell).toBe(0.03636);
  });

  it('бросает ошибку, если нет блока лучших курсов', () => {
    expect(() => parseMyfinRates('<html><body>ничего нет</body></html>')).toThrow(
      MyfinParseError,
    );
  });

  it('бросает ошибку на пустом/мусорном HTML', () => {
    expect(() => parseMyfinRates('')).toThrow(MyfinParseError);
    expect(() => parseMyfinRates('<<<>>>')).toThrow(MyfinParseError);
  });

  it('бросает ошибку, если не хватает валюты', () => {
    const start = FIXTURE_HTML.indexOf('data-popover-selector="currencyRUB"');
    const footer = FIXTURE_HTML.indexOf('course-brief-info__footer');
    const withoutRub = FIXTURE_HTML.slice(0, start) + FIXTURE_HTML.slice(footer);
    expect(() => parseMyfinRates(withoutRub)).toThrow(/RUB/);
  });

  it('бросает ошибку, если у валюты меньше двух значений', () => {
    const broken = FIXTURE_HTML.replace(
      '<span class="accent">3.039 β</span>',
      '<span class="other">3.039 β</span>',
    );
    expect(() => parseMyfinRates(broken)).toThrow(MyfinParseError);
  });

  it('бросает ошибку на нечисловом значении курса', () => {
    const broken = FIXTURE_HTML.replace('3.201 β', '— β');
    expect(() => parseMyfinRates(broken)).toThrow(/EUR/);
    const broken2 = FIXTURE_HTML.replace('3.028 β', '0 β');
    expect(() => parseMyfinRates(broken2)).toThrow(/USD/);
  });
});
