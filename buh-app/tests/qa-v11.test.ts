/**
 * QA v1.1 unit tests (independent pass):
 *  - pagination of ALL transactions (1000-row pages, 50 000 cap + truncated flag) — the only UI/API
 *    paths not covered by the existing suites without a browser;
 *  - extractRatesError() mapping of Edge Function error shapes (used by fetchRates/useRates).
 * Rates validation/cache/fallback and myfin parser are covered in tests/rates-lib.test.ts and
 * tests/rates.test.ts (not modified here).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ref = vi.hoisted(() => ({ client: null as unknown }));

vi.mock('../src/lib/supabase', () => ({
  requireSupabase: () => ref.client,
}));

import { fetchFamilyContext } from '../src/lib/api';
import { extractRatesError } from '../src/lib/rates';

const FAMILY_ID = 'fam-1';
const USER_ID = 'user-1';
const FAMILY = {
  id: FAMILY_ID,
  name: 'Семья Ивановых',
  currency: 'BYN',
  invite_code: 'ABCD1234',
  created_by: USER_ID,
  created_at: '2026-01-01T00:00:00Z',
};
const ME = {
  family_id: FAMILY_ID,
  user_id: USER_ID,
  display_name: 'Анна',
  role: 'owner',
  created_at: '2026-01-01T00:00:00Z',
};

function makeTx(i: number) {
  return {
    id: `tx-${String(i).padStart(6, '0')}`,
    family_id: FAMILY_ID,
    account_id: null,
    category_id: null,
    type: 'expense' as const,
    amount_minor: 100,
    currency: 'BYN' as const,
    base_currency: 'BYN' as const,
    base_amount_minor: 100,
    exchange_rate: 1,
    rate_date: '2026-12-01',
    rate_source: 'base' as const,
    occurred_on: '2026-12-01',
    description: `Операция ${i}`,
    paid_by: null,
    source: 'manual' as const,
    external_id: null,
    raw_text: null,
    needs_review: false,
    created_by: USER_ID,
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
  };
}

class FakeQuery {
  table: string;
  filters: [string, unknown][] = [];
  orders: [string, boolean][] = [];
  limitN: number | null = null;
  rangeFrom: number | null = null;
  rangeTo: number | null = null;
  single = false;

  constructor(table: string) {
    this.table = table;
  }
  select() { return this; }
  eq(col: string, val: unknown) { this.filters.push([col, val]); return this; }
  order(col: string, opts?: { ascending?: boolean }) { this.orders.push([col, opts?.ascending !== false]); return this; }
  limit(n: number) { this.limitN = n; return this; }
  range(from: number, to: number) { this.rangeFrom = from; this.rangeTo = to; return this; }
  then<T>(onFulfilled?: (v: unknown) => T, onRejected?: (e: unknown) => T) {
    return Promise.resolve(this.execute()).then(onFulfilled, onRejected);
  }

  execute(): { data: unknown; error: null } {
    if (this.table === 'family_members') {
      if (this.filters.some(([c, v]) => c === 'user_id' && v === USER_ID)) {
        return { data: [{ ...ME, families: FAMILY }], error: null };
      }
      return { data: [ME], error: null };
    }
    if (this.table === 'accounts') return { data: [], error: null };
    if (this.table === 'categories') return { data: [], error: null };
    if (this.table === 'transactions') {
      const store = ref.client as unknown as { txRequests: { offset: number; limit: number }[]; rows: ReturnType<typeof makeTx>[]; overrides?: Map<number, ReturnType<typeof makeTx>[]> };
      const offset = this.rangeFrom ?? 0;
      const limit = this.rangeTo != null ? this.rangeTo - this.rangeFrom! + 1 : this.limitN ?? store.rows.length;
      store.txRequests.push({ offset, limit });
      const page = store.rows.slice(offset, offset + limit);
      return { data: page, error: null };
    }
    throw new Error(`unexpected table ${this.table}`);
  }
}

function installFake(rows: ReturnType<typeof makeTx>[]) {
  const store = { rows, txRequests: [] as { offset: number; limit: number }[] };
  ref.client = {
    from: (table: string) => new FakeQuery(table),
    ...store,
  };
  // keep txRequests/rows reachable from FakeQuery via ref.client
  Object.assign(ref.client as object, store);
  return store;
}

beforeEach(() => {
  ref.client = null;
});

describe('QA v1.1: пагинация всех операций в fetchFamilyContext', () => {
  it('загружает 2 345 операций тремя страницами (1000/1000/1000) и не ставит truncated', async () => {
    const rows = Array.from({ length: 2345 }, (_, i) => makeTx(i));
    const store = installFake(rows);
    const ctx = await fetchFamilyContext(USER_ID);
    expect(ctx).not.toBeNull();
    expect(ctx!.family.currency).toBe('BYN');
    expect(ctx!.transactions).toHaveLength(2345);
    expect(ctx!.transactionsTruncated).toBe(false);
    expect(store.txRequests).toEqual([
      { offset: 0, limit: 1000 },
      { offset: 1000, limit: 1000 },
      { offset: 2000, limit: 1000 },
    ]);
    expect(ctx!.transactions[0].id).toBe('tx-000000');
    expect(ctx!.transactions[2344].id).toBe('tx-002344');
  });

  it('ровно 1 000 операций: полная страница → контрольный запрос пустой второй страницы, truncated=false', async () => {
    const rows = Array.from({ length: 1000 }, (_, i) => makeTx(i));
    const store = installFake(rows);
    const ctx = await fetchFamilyContext(USER_ID);
    expect(ctx!.transactions).toHaveLength(1000);
    expect(ctx!.transactionsTruncated).toBe(false);
    expect(store.txRequests).toEqual([
      { offset: 0, limit: 1000 },
      { offset: 1000, limit: 1000 },
    ]);
  });

  it('ровно 50 000 операций: загружены все, truncated=false (проверочный probe пуст)', async () => {
    const rows = Array.from({ length: 50_000 }, (_, i) => makeTx(i));
    const store = installFake(rows);
    const ctx = await fetchFamilyContext(USER_ID);
    expect(ctx!.transactions).toHaveLength(50_000);
    expect(ctx!.transactionsTruncated).toBe(false);
    expect(store.txRequests).toHaveLength(51); // 50 страниц + probe
    expect(store.txRequests[49]).toEqual({ offset: 49_000, limit: 1000 });
    expect(store.txRequests[50]).toEqual({ offset: 50_000, limit: 1 });
  });

  it('50 001 операция: предохранитель 50 000 срабатывает, truncated=true и предупреждение в UI', async () => {
    const rows = Array.from({ length: 50_001 }, (_, i) => makeTx(i));
    const store = installFake(rows);
    const ctx = await fetchFamilyContext(USER_ID);
    expect(ctx!.transactions).toHaveLength(50_000);
    expect(ctx!.transactionsTruncated).toBe(true);
    expect(store.txRequests).toHaveLength(51);
    expect(store.txRequests[50]).toEqual({ offset: 50_000, limit: 1 });
  });

  it('дубли id на границе страниц отбрасываются', async () => {
    const rows = Array.from({ length: 1500 }, (_, i) => makeTx(i));
    // simulate PostgREST returning a repeated row (data changed between page requests)
    const store = installFake(rows);
    const origExecute = FakeQuery.prototype.execute;
    let secondPage = true;
    FakeQuery.prototype.execute = function patched(this: FakeQuery) {
      const res = origExecute.call(this);
      if (this.table === 'transactions' && (this.rangeFrom ?? 0) === 1000 && secondPage) {
        secondPage = false;
        const data = res.data as ReturnType<typeof makeTx>[];
        // prepend a row already seen on page 1 (id tx-000999) instead of tx-001000
        (res as { data: unknown }).data = [rows[999], ...data.slice(1)];
      }
      return res;
    };
    try {
      const ctx = await fetchFamilyContext(USER_ID);
      expect(ctx!.transactions).toHaveLength(1499);
      expect(new Set(ctx!.transactions.map((t) => t.id)).size).toBe(1499);
      expect(store.txRequests.map((r) => r.offset)).toEqual([0, 1000]);
    } finally {
      FakeQuery.prototype.execute = origExecute;
    }
  });
});

describe('QA v1.1: extractRatesError', () => {
  it('достаёт {error} из тела ответа Edge Function (context.json)', async () => {
    const err = {
      message: 'Edge Function returned a non-2xx status code',
      context: { json: async () => ({ error: 'Не удалось получить курсы myfin.by' }) },
    };
    expect(await extractRatesError(err)).toBe('Не удалось получить курсы myfin.by');
  });

  it('использует clone(), если оригинальный Response уже прочитан', async () => {
    const err = {
      message: 'non-2xx',
      context: { json: async () => { throw new Error('body used'); }, clone: () => ({ json: async () => ({ error: 'Сервис курсов не настроен' }) }) },
    };
    expect(await extractRatesError(err)).toBe('Сервис курсов не настроен');
  });

  it('битое/пустое тело → message, затем строковый вариант и fallback', async () => {
    expect(await extractRatesError({ message: 'Network error', context: { json: async () => { throw new Error('bad'); } } })).toBe('Network error');
    expect(await extractRatesError('Сервер вернул ошибку')).toBe('Сервер вернул ошибку');
    expect(await extractRatesError(null)).toBe('Не удалось получить курсы валют');
    expect(await extractRatesError({ message: '   ' })).toBe('Не удалось получить курсы валют');
    expect(await extractRatesError({ context: { json: async () => ({ error: '  ' }) }, message: '' })).toBe('Не удалось получить курсы валют');
  });
});
