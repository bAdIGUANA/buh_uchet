import { describe, expect, it } from 'vitest';
import { resolveEmailRedirectTo } from '../src/lib/api';
import {
  RATES_CACHE_KEY,
  RATES_MAX_AGE_MS,
  convertToBaseMinor,
  fetchRates,
  isRatesStale,
  loadRatesSnapshot,
  rateFor,
  readCachedRates,
  validateRatesResponse,
  writeCachedRates,
  type RatesResponse,
  type StorageLike,
} from '../src/lib/rates';

function memoryStorage(initial: Record<string, string> = {}): StorageLike & { data: Record<string, string> } {
  const data: Record<string, string> = { ...initial };
  return {
    data,
    getItem: (key) => (key in data ? data[key] : null),
    setItem: (key, value) => {
      data[key] = value;
    },
    removeItem: (key) => {
      delete data[key];
    },
  };
}

const SAMPLE: RatesResponse = {
  base: 'BYN',
  source: 'myfin.by',
  source_url: 'https://myfin.by/currency/minsk',
  date: '2026-12-31',
  fetched_at: '2026-12-31T10:00:00.000Z',
  stale: false,
  rates: {
    USD: { buy: 3.028, sell: 3.039, raw_unit: 1 },
    EUR: { buy: 3.201, sell: 3.212, raw_unit: 1 },
    RUB: { buy: 0.034713, sell: 0.03636, raw_unit: 100 },
  },
};

const NOW = new Date('2026-12-31T10:05:00.000Z');

describe('rates: validateRatesResponse', () => {
  it('принимает корректный ответ по контракту §8.2', () => {
    expect(validateRatesResponse(SAMPLE)).toEqual(SAMPLE);
  });

  it('отклоняет неполные/некорректные ответы', () => {
    expect(validateRatesResponse(null)).toBeNull();
    expect(validateRatesResponse('строка')).toBeNull();
    expect(validateRatesResponse({ ...SAMPLE, base: 'USD' })).toBeNull();
    expect(validateRatesResponse({ ...SAMPLE, date: '31.12.2026' })).toBeNull();
    expect(validateRatesResponse({ ...SAMPLE, fetched_at: 'не дата' })).toBeNull();
    expect(validateRatesResponse({ ...SAMPLE, rates: { USD: SAMPLE.rates.USD, EUR: SAMPLE.rates.EUR } })).toBeNull();
    expect(
      validateRatesResponse({
        ...SAMPLE,
        rates: { ...SAMPLE.rates, USD: { ...SAMPLE.rates.USD, buy: 0 } },
      }),
    ).toBeNull();
    expect(
      validateRatesResponse({
        ...SAMPLE,
        rates: { ...SAMPLE.rates, EUR: { ...SAMPLE.rates.EUR, sell: '3.212' } },
      }),
    ).toBeNull();
    expect(
      validateRatesResponse({
        ...SAMPLE,
        rates: { ...SAMPLE.rates, RUB: { ...SAMPLE.rates.RUB, raw_unit: -1 } },
      }),
    ).toBeNull();
  });

  it('нормализует необязательные поля', () => {
    const parsed = validateRatesResponse({
      base: 'BYN',
      date: '2026-12-31',
      fetched_at: '2026-12-31T10:00:00.000Z',
      rates: SAMPLE.rates,
    });
    expect(parsed).toMatchObject({ base: 'BYN', source: 'myfin.by', stale: false });
    expect(parsed?.source_url).toBeUndefined();
  });
});

describe('rates: кэш в localStorage (buh_rates_v1)', () => {
  it('writeCachedRates → readCachedRates: сохраняет ответ и считает возраст', () => {
    const storage = memoryStorage();
    writeCachedRates(SAMPLE, storage, NOW);
    expect(JSON.parse(storage.data[RATES_CACHE_KEY]).data).toEqual(SAMPLE);
    const cached = readCachedRates(storage, NOW.getTime() + 60_000);
    expect(cached?.data).toEqual(SAMPLE);
    expect(cached?.ageMs).toBe(60_000);
    expect(cached?.savedAt).toBe(NOW.toISOString());
  });

  it('битый JSON, чужая форма и отсутствие ключа → null, без исключений', () => {
    expect(readCachedRates(memoryStorage())).toBeNull();
    expect(readCachedRates(memoryStorage({ [RATES_CACHE_KEY]: '{не json' }))).toBeNull();
    expect(readCachedRates(memoryStorage({ [RATES_CACHE_KEY]: '{"data":{"base":"BYN"}}' }))).toBeNull();
    expect(readCachedRates(null)).toBeNull();
    const throwing: StorageLike = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('quota');
      },
    };
    expect(readCachedRates(throwing)).toBeNull();
    expect(() => writeCachedRates(SAMPLE, throwing)).not.toThrow();
  });

  it('поддерживает «сырой» ответ без обёртки savedAt', () => {
    const storage = memoryStorage({ [RATES_CACHE_KEY]: JSON.stringify(SAMPLE) });
    const cached = readCachedRates(storage, Date.parse(SAMPLE.fetched_at));
    expect(cached?.data).toEqual(SAMPLE);
    expect(cached?.savedAt).toBe(SAMPLE.fetched_at);
  });
});

describe('rates: fetchRates (Edge Function rates)', () => {
  it('вызывает invoke, возвращает данные и кэширует последний хороший ответ', async () => {
    const storage = memoryStorage();
    let calls = 0;
    const data = await fetchRates({
      invoke: async () => {
        calls++;
        return { data: SAMPLE, error: null };
      },
      storage,
      now: NOW,
    });
    expect(calls).toBe(1);
    expect(data).toEqual(SAMPLE);
    expect(readCachedRates(storage, NOW.getTime())?.data).toEqual(SAMPLE);
  });

  it('ошибка Edge Function ({error} в теле) → rejects с русским текстом, кэш не затирается', async () => {
    const storage = memoryStorage();
    writeCachedRates(SAMPLE, storage, NOW);
    const before = storage.data[RATES_CACHE_KEY];
    const error = {
      name: 'FunctionsHttpError',
      message: 'Edge Function returned a non-2xx status code',
      context: new Response(JSON.stringify({ error: 'Не удалось получить курсы myfin.by, сохранённых курсов нет' }), {
        status: 502,
        headers: { 'Content-Type': 'application/json' },
      }),
    };
    await expect(
      fetchRates({ invoke: async () => ({ data: null, error }), storage, now: NOW }),
    ).rejects.toThrow('Не удалось получить курсы myfin.by, сохранённых курсов нет');
    expect(storage.data[RATES_CACHE_KEY]).toBe(before);
  });

  it('ответ не по контракту → rejects, кэш не затирается', async () => {
    const storage = memoryStorage();
    writeCachedRates(SAMPLE, storage, NOW);
    const before = storage.data[RATES_CACHE_KEY];
    await expect(
      fetchRates({ invoke: async () => ({ data: { base: 'BYN', rates: {} }, error: null }), storage }),
    ).rejects.toThrow(/неожиданный ответ/);
    expect(storage.data[RATES_CACHE_KEY]).toBe(before);

    await expect(fetchRates({ invoke: async () => ({ data: null, error: null }), storage })).rejects.toThrow(
      /неожиданный ответ/,
    );
  });

  it('исключение сети/инвока → rejects с понятной ошибкой', async () => {
    await expect(
      fetchRates({
        invoke: async () => {
          throw new Error('Failed to fetch');
        },
        storage: null,
      }),
    ).rejects.toThrow(/Failed to fetch|связи/i);
  });
});

describe('rates: loadRatesSnapshot (stale/cached fallback)', () => {
  const empty = { data: null, error: null, fromCache: false, savedAt: null };

  it('успех → свежие данные, error=null, fromCache=false', async () => {
    const storage = memoryStorage();
    const snap = await loadRatesSnapshot(empty, {
      invoke: async () => ({ data: SAMPLE, error: null }),
      storage,
      now: NOW,
    });
    expect(snap).toEqual({ data: SAMPLE, error: null, fromCache: false, savedAt: NOW.toISOString() });
  });

  it('ошибка при наличии кэша → данные из кэша + error + fromCache=true (дата/устаревание видны UI)', async () => {
    const storage = memoryStorage();
    writeCachedRates(SAMPLE, storage, NOW);
    const failed = {
      name: 'FunctionsHttpError',
      message: 'non-2xx',
      context: new Response(JSON.stringify({ error: 'Сервис курсов недоступен' }), {
        status: 502,
        headers: { 'Content-Type': 'application/json' },
      }),
    };
    const snap = await loadRatesSnapshot(empty, {
      invoke: async () => ({ data: null, error: failed }),
      storage,
      now: new Date(NOW.getTime() + 3600_000),
    });
    expect(snap.data).toEqual(SAMPLE);
    expect(snap.error).toBe('Сервис курсов недоступен');
    expect(snap.fromCache).toBe(true);
    expect(snap.savedAt).toBe(NOW.toISOString());
  });

  it('ошибка без кэша и без предыдущих данных → data=null, error заполнен, fromCache=false', async () => {
    const snap = await loadRatesSnapshot(empty, {
      invoke: async () => ({ data: null, error: { message: 'Failed to fetch' } }),
      storage: memoryStorage(),
      now: NOW,
    });
    expect(snap.data).toBeNull();
    expect(snap.error).toBeTruthy();
    expect(snap.fromCache).toBe(false);
    expect(snap.savedAt).toBeNull();
  });

  it('ошибка без кэша, но с ранее загруженными данными → оставляет предыдущие данные', async () => {
    const snap = await loadRatesSnapshot(
      { data: SAMPLE, error: null, fromCache: false, savedAt: NOW.toISOString() },
      {
        invoke: async () => ({ data: null, error: { message: 'Failed to fetch' } }),
        storage: memoryStorage(),
        now: NOW,
      },
    );
    expect(snap.data).toEqual(SAMPLE);
    expect(snap.error).toBeTruthy();
    expect(snap.fromCache).toBe(true);
  });
});

describe('rates: конвертация и свежесть', () => {
  it('rateFor: BYN работает без курсов (buy=1), иностранные — из ответа или null', () => {
    expect(rateFor('BYN', null)).toEqual({ buy: 1, sell: 1, raw_unit: 1 });
    expect(rateFor('USD', null)).toBeNull();
    expect(rateFor('EUR', SAMPLE)).toEqual({ buy: 3.201, sell: 3.212, raw_unit: 1 });
    expect(rateFor('RUB', SAMPLE)?.buy).toBe(0.034713);
    expect(rateFor('USD', { ...SAMPLE, rates: { ...SAMPLE.rates, USD: { buy: 0, sell: 1, raw_unit: 1 } } })).toBeNull();
  });

  it('convertToBaseMinor = Math.round(amountMinor * rate)', () => {
    expect(convertToBaseMinor(10000, 3.028)).toBe(30280); // 100,00 USD → 302,80 BYN
    expect(convertToBaseMinor(50000, 0.034713)).toBe(1736); // 500,00 RUB → 17,36 BYN
    expect(convertToBaseMinor(100, 3.028)).toBe(303); // 1,00 USD → 3,03 BYN (302.8 → 303)
    expect(convertToBaseMinor(123456, 3.028)).toBe(Math.round(123456 * 3.028));
    expect(convertToBaseMinor(1, 0.49)).toBe(0);
    expect(convertToBaseMinor(1, 0.5)).toBe(1);
    expect(convertToBaseMinor(123456, 1)).toBe(123456);
  });

  it('isRatesStale: stale-флаг, 15-минутный TTL, битая дата, null', () => {
    const fetchedAt = Date.parse(SAMPLE.fetched_at);
    expect(isRatesStale(SAMPLE, fetchedAt + 10 * 60_000)).toBe(false);
    expect(isRatesStale(SAMPLE, fetchedAt + RATES_MAX_AGE_MS)).toBe(false);
    expect(isRatesStale(SAMPLE, fetchedAt + RATES_MAX_AGE_MS + 1)).toBe(true);
    expect(isRatesStale({ ...SAMPLE, stale: true }, fetchedAt + 1000)).toBe(true);
    expect(isRatesStale({ ...SAMPLE, fetched_at: 'мусор' }, fetchedAt)).toBe(true);
    expect(isRatesStale(null)).toBe(true);
  });
});

describe('auth: emailRedirectTo для GitHub Pages subpath', () => {
  it("Vite base './' разворачивается в URL подпапки с завершающим слэшем", () => {
    expect(resolveEmailRedirectTo('./', 'https://user.github.io/buh-uchet/')).toBe('https://user.github.io/buh-uchet/');
    expect(resolveEmailRedirectTo('./', 'https://user.github.io/buh-uchet/index.html')).toBe(
      'https://user.github.io/buh-uchet/',
    );
    expect(resolveEmailRedirectTo('./', 'http://localhost:5173/')).toBe('http://localhost:5173/');
    expect(resolveEmailRedirectTo('./', 'https://user.github.io/buh-uchet/?x=1#access_token=abc')).toBe(
      'https://user.github.io/buh-uchet/',
    );
  });

  it("абсолютный base ('/buh-uchet/' или без слэша) сохраняет подпапку", () => {
    expect(resolveEmailRedirectTo('/buh-uchet/', 'https://user.github.io/buh-uchet/')).toBe(
      'https://user.github.io/buh-uchet/',
    );
    expect(resolveEmailRedirectTo('/buh-uchet', 'https://user.github.io/buh-uchet/')).toBe(
      'https://user.github.io/buh-uchet/',
    );
    expect(resolveEmailRedirectTo('https://app.example.com/', 'https://user.github.io/buh-uchet/')).toBe(
      'https://app.example.com/',
    );
  });
});
