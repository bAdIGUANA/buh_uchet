import { describe, expect, it } from 'vitest';
import {
  autoDetectMapping,
  buildExternalId,
  buildImportRows,
  emptyMapping,
  matchCategory,
  recognizeType,
  splitStatement,
  validateMapping,
  type BuildImportOptions,
  type ImportCategory,
} from '../src/lib/statementImport';
import { decodeCsvBytes, parseCsv } from '../src/lib/csv';
import { parseAmountToMinor } from '../src/lib/money';
import { exportTransactionsCsv, type ExportLookup } from '../src/lib/csvExport';
import type { Transaction } from '../src/lib/types';

const categories: ImportCategory[] = [
  { id: 'cat-food', name: 'Продукты', kind: 'expense' },
  { id: 'cat-cafe', name: 'Кафе и рестораны', kind: 'expense' },
  { id: 'cat-salary', name: 'Зарплата', kind: 'income' },
  { id: 'cat-gift', name: 'Подарки', kind: 'income' },
];

const baseOptions: BuildImportOptions = {
  mapping: { ...emptyMapping(), date: 0, amount: 1, description: 2 },
  typeRule: 'sign',
  categories,
  familyId: 'fam-1',
  accountId: 'acc-1',
  userId: 'user-1',
};

describe('autoDetectMapping / splitStatement', () => {
  it('распознаёт колонки экспорта по заголовкам', () => {
    const headers = ['Дата', 'Тип', 'Сумма', 'Валюта', 'Категория', 'Счёт', 'Кто', 'Описание', 'Источник'];
    const mapping = autoDetectMapping(headers);
    expect(mapping).toEqual({
      date: 0,
      type: 1,
      amount: 2,
      category: 4,
      description: 7,
      externalId: null,
      balance: null,
    });
  });

  it('распознаёт банковские заголовки и не путает баланс с суммой', () => {
    const headers = ['Дата операции', 'Сумма операции', 'Остаток', 'Категория', 'Описание', 'ID операции'];
    const mapping = autoDetectMapping(headers);
    expect(mapping.date).toBe(0);
    expect(mapping.amount).toBe(1);
    expect(mapping.balance).toBe(2);
    expect(mapping.category).toBe(3);
    expect(mapping.description).toBe(4);
    expect(mapping.externalId).toBe(5);
  });

  it('заголовок распознан → первая строка не попадает в данные', () => {
    const rows = parseCsv('Дата;Сумма;Описание\n01.12.2026;-500;Пятёрочка\n02.12.2026;1000;Зарплата\n').rows;
    const table = splitStatement(rows);
    expect(table.hasHeader).toBe(true);
    expect(table.headers).toEqual(['Дата', 'Сумма', 'Описание']);
    expect(table.dataRows).toHaveLength(2);
    expect(table.startRowNumber).toBe(2);
    expect(autoDetectMapping(table.headers)).toMatchObject({ date: 0, amount: 1, description: 2 });
  });

  it('без распознанных заголовков первая строка считается данными, колонки — по номерам', () => {
    const rows = parseCsv('01.12.2026;-500;Пятёрочка\n02.12.2026;1000;Зарплата\n').rows;
    const table = splitStatement(rows);
    expect(table.hasHeader).toBe(false);
    expect(table.headers).toEqual([]);
    expect(table.dataRows).toHaveLength(2);
    expect(table.startRowNumber).toBe(1);
    expect(table.columnCount).toBe(3);
  });

  it('пустой файл', () => {
    const table = splitStatement([[''], ['  ']]);
    expect(table.dataRows).toEqual([]);
    expect(table.columnCount).toBe(0);
  });

  it('validateMapping требует дату и сумму', () => {
    expect(validateMapping(emptyMapping())).toMatch(/дат/i);
    expect(validateMapping({ ...emptyMapping(), date: 0 })).toMatch(/сумм/i);
    expect(validateMapping({ ...emptyMapping(), date: 0, amount: 0 })).toMatch(/одной колонке/);
    expect(validateMapping({ ...emptyMapping(), date: 0, amount: 1 })).toBeNull();
  });
});

describe('buildImportRows: правило знака', () => {
  it('минус → расход, плюс → доход; сумма в копейках положительная', () => {
    const rows = [
      ['01.12.2026', '-1 234,56', 'Пятёрочка'],
      ['02.12.2026', '+50 000,00', 'Зарплата'],
      ['2026-12-03', '−300', '(Кафе)'],
    ];
    const res = buildImportRows(rows, { ...baseOptions, startRowNumber: 2 });
    expect(res.errors).toEqual([]);
    expect(res.rows.map((r) => [r.rowNumber, r.date, r.type, r.amountMinor])).toEqual([
      [2, '2026-12-01', 'expense', 123456],
      [3, '2026-12-02', 'income', 5000000],
      [4, '2026-12-03', 'expense', 30000],
    ]);
    expect(res.inserts[0]).toMatchObject({
      family_id: 'fam-1',
      account_id: 'acc-1',
      type: 'expense',
      amount_minor: 123456,
      occurred_on: '2026-12-01',
      currency: 'BYN',
      base_currency: 'BYN',
      base_amount_minor: 123456,
      exchange_rate: 1,
      rate_date: '2026-12-01',
      rate_source: 'base',
      source: 'csv_import',
      paid_by: 'user-1',
      created_by: 'user-1',
      description: 'Пятёрочка',
      raw_text: null,
      needs_review: true,
      category_id: null,
    });
    expect(res.inserts[1]).toMatchObject({
      amount_minor: 5000000,
      currency: 'BYN',
      base_currency: 'BYN',
      base_amount_minor: 5000000,
      exchange_rate: 1,
      rate_date: '2026-12-02',
      rate_source: 'base',
    });
  });

  it('ноль и нераспознанные суммы — ошибки строк', () => {
    const rows = [
      ['01.12.2026', '0', 'Ноль'],
      ['01.12.2026', 'abc', 'Мусор'],
      ['01.12.2026', '', 'Пустая сумма'],
    ];
    const res = buildImportRows(rows, baseOptions);
    expect(res.rows).toHaveLength(0);
    expect(res.errors.map((e) => e.rowNumber)).toEqual([1, 2, 3]);
    expect(res.errors[0].message).toMatch(/нулю/);
    expect(res.errors[1].message).toMatch(/распознать сумму/);
    expect(res.errors[2].message).toMatch(/Не указана сумма/);
  });
});

describe('buildImportRows: правило «все расходы»', () => {
  it('положительные суммы становятся расходами', () => {
    const rows = [
      ['01.12.2026', '500,00', 'Покупка'],
      ['02.12.2026', '-700,50', 'Другая покупка'],
    ];
    const res = buildImportRows(rows, { ...baseOptions, typeRule: 'all-expenses' });
    expect(res.errors).toEqual([]);
    expect(res.rows.map((r) => [r.type, r.amountMinor])).toEqual([
      ['expense', 50000],
      ['expense', 70050],
    ]);
  });

  it('явная колонка «Тип» важнее правила', () => {
    const rows = [
      ['2026-12-01', 'Расход', '-500,00', 'Продукты', 'Магазин'],
      ['2026-12-02', 'Доход', '50000,00', 'Зарплата', 'Работа'],
      ['2026-12-03', 'Непонятно', '300', '', 'Прочее'],
    ];
    const res = buildImportRows(rows, {
      ...baseOptions,
      mapping: { ...emptyMapping(), date: 0, type: 1, amount: 2, category: 3, description: 4 },
      typeRule: 'all-expenses',
    });
    expect(res.errors).toEqual([]);
    expect(res.rows.map((r) => [r.type, r.amountMinor, r.categoryId])).toEqual([
      ['expense', 50000, 'cat-food'],
      ['income', 5000000, 'cat-salary'],
      ['expense', 30000, null],
    ]);
  });

  it('recognizeType', () => {
    expect(recognizeType('Расход')).toBe('expense');
    expect(recognizeType(' доход ')).toBe('income');
    expect(recognizeType('Поступление')).toBe('income');
    expect(recognizeType('Списание')).toBe('expense');
    expect(recognizeType('Карта')).toBeNull();
  });
});

describe('buildImportRows: категории', () => {
  it('совпадение по имени (trim + lower) и тому же kind; иначе needs_review', () => {
    const rows = [
      ['2026-12-01', '-100', '  продукты ', 'Магазин'],
      ['2026-12-02', '100', 'Продукты', 'Возврат'], // доход, а «Продукты» — расходная
      ['2026-12-03', '-200', 'Неизвестная', 'Магазин'],
      ['2026-12-04', '-300', '', 'Без категории в файле'],
    ];
    const res = buildImportRows(rows, {
      ...baseOptions,
      mapping: { ...emptyMapping(), date: 0, amount: 1, category: 2, description: 3 },
    });
    expect(res.errors).toEqual([]);
    expect(res.rows.map((r) => [r.categoryId, r.needsReview])).toEqual([
      ['cat-food', false],
      [null, true],
      [null, true],
      [null, true],
    ]);
    expect(res.inserts[0].category_id).toBe('cat-food');
    expect(res.inserts[1].category_id).toBeNull();
  });

  it('категория по умолчанию применяется с учётом kind и не снимает needs_review при неизвестной категории', () => {
    const rows = [
      ['2026-12-01', '-100', 'Неизвестная', 'Магазин'],
      ['2026-12-02', '-200', '', 'Без категории'],
      ['2026-12-03', '500', '', 'Доход'],
    ];
    const res = buildImportRows(rows, {
      ...baseOptions,
      mapping: { ...emptyMapping(), date: 0, amount: 1, category: 2, description: 3 },
      defaultCategoryId: 'cat-food',
    });
    expect(res.rows.map((r) => [r.categoryId, r.needsReview])).toEqual([
      ['cat-food', true],
      ['cat-food', false],
      [null, true],
    ]);
    expect(res.inserts[0].category_id).toBe('cat-food');
    expect(res.inserts[2].category_id).toBeNull();
  });

  it('matchCategory игнорирует регистр и лишние пробелы, но уважает kind', () => {
    expect(matchCategory(categories, '  КАФЕ   И РЕСТОРАНЫ ', 'expense')?.id).toBe('cat-cafe');
    expect(matchCategory(categories, 'Подарки', 'income')?.id).toBe('cat-gift');
    expect(matchCategory(categories, 'Подарки', 'expense')).toBeNull();
  });
});

describe('buildImportRows: ошибки строк и пустые строки', () => {
  it('пустые строки пропускаются, строки без даты/суммы — ошибки, остальные импортируются', () => {
    const rows = [
      ['01.12.2026', '-100', 'Ок'],
      ['', '', ''],
      ['   ', '   ', '   '],
      ['31.13.2026', '-200', 'Плохая дата'],
      ['Итого', '12345', ''],
      ['', '-300', 'Без даты'],
      ['02.12.2026', '-400', 'Тоже ок'],
    ];
    const res = buildImportRows(rows, { ...baseOptions, startRowNumber: 2 });
    expect(res.totalRows).toBe(5);
    expect(res.skippedEmpty).toBe(2);
    expect(res.rows.map((r) => r.rowNumber)).toEqual([2, 8]);
    expect(res.errors.map((e) => e.rowNumber)).toEqual([5, 6, 7]);
    expect(res.errors[0].message).toMatch(/распознать дату/);
    expect(res.errors[1].message).toMatch(/распознать дату: «Итого»/);
    expect(res.errors[2].message).toMatch(/Не указана дата/);
  });

  it('без выбранной колонки даты/суммы бросает понятную ошибку', () => {
    expect(() => buildImportRows([['1', '2']], { ...baseOptions, mapping: emptyMapping() })).toThrow(/дат/i);
    expect(() => buildImportRows([['1', '2']], { ...baseOptions, mapping: { ...emptyMapping(), date: 0 } })).toThrow(/сумм/i);
  });
});

describe('external_id и дедупликация', () => {
  it('ID из колонки оборачивается в область счёта: csv:<accountId>:id:<rawId>', () => {
    const res = buildImportRows([['2026-12-01', '-100', 'Магазин', 'OP-123']], {
      ...baseOptions,
      mapping: { ...emptyMapping(), date: 0, amount: 1, description: 2, externalId: 3 },
    });
    expect(res.rows[0].externalId).toBe('csv:acc-1:id:OP-123');
    const other = buildImportRows([['2026-12-01', '-100', 'Магазин', 'OP-123']], {
      ...baseOptions,
      accountId: 'acc-2',
      mapping: { ...emptyMapping(), date: 0, amount: 1, description: 2, externalId: 3 },
    });
    expect(other.rows[0].externalId).toBe('csv:acc-2:id:OP-123');
    expect(other.rows[0].externalId).not.toBe(res.rows[0].externalId);
  });

  it('без ID — стабильный хэш от date|amount|description[|balance], привязанный к счёту', () => {
    const rows = [
      ['2026-12-01', '-100', 'Магазин'],
      ['2026-12-01', '-100', 'Магазин'],
      ['2026-12-01', '-101', 'Магазин'],
      ['2026-12-02', '-100', 'Магазин'],
      ['2026-12-01', '-100', 'Другой магазин'],
    ];
    const res = buildImportRows(rows, baseOptions);
    const ids = res.rows.map((r) => r.externalId);
    expect(ids[0]).toBe(ids[1]);
    expect(ids[0]).not.toBe(ids[2]);
    expect(ids[0]).not.toBe(ids[3]);
    expect(ids[0]).not.toBe(ids[4]);
    expect(ids[0]).toMatch(/^csv:acc-1:[0-9a-f]{16}$/);
    expect(res.inserts[0].external_id).toBe(ids[0]);
    // повторный импорт того же файла в тот же счёт даёт те же ID
    const again = buildImportRows(rows, baseOptions);
    expect(again.rows.map((r) => r.externalId)).toEqual(ids);
  });

  it('тот же файл в другом счёте получает другие external_id (BUG-M2)', () => {
    const rows = [
      ['2026-12-01', '-100', 'Магазин'],
      ['2026-12-02', '-250,50', 'Кофе', 'BAL-1'],
    ];
    const a = buildImportRows(rows, { ...baseOptions, accountId: 'acc-card' });
    const b = buildImportRows(rows, { ...baseOptions, accountId: 'acc-deposit' });
    const none = buildImportRows(rows, { ...baseOptions, accountId: null });
    expect(a.rows.map((r) => r.externalId)).not.toEqual(b.rows.map((r) => r.externalId));
    expect(a.rows[0].externalId).toMatch(/^csv:acc-card:[0-9a-f]{16}$/);
    expect(b.rows[0].externalId).toMatch(/^csv:acc-deposit:[0-9a-f]{16}$/);
    expect(none.rows[0].externalId).toMatch(/^csv:none:[0-9a-f]{16}$/);
    // внутри одного счёта ID стабильны
    expect(buildImportRows(rows, { ...baseOptions, accountId: 'acc-card' }).rows.map((r) => r.externalId)).toEqual(
      a.rows.map((r) => r.externalId),
    );
  });

  it('balance участвует в хэше, только если колонка выбрана и заполнена', () => {
    const base = buildExternalId('2026-12-01', -10000, 'Магазин');
    expect(buildExternalId('2026-12-01', -10000, 'Магазин', '')).toBe(base);
    expect(buildExternalId('2026-12-01', -10000, 'Магазин', '   ')).toBe(base);
    expect(buildExternalId('2026-12-01', -10000, 'Магазин', '5 000,00')).not.toBe(base);
    expect(buildExternalId('2026-12-01', -10000, 'Магазин', '5000')).toBe(
      buildExternalId('2026-12-01', -10000, 'Магазин', '5 000,00'),
    );
  });

  it('нормализация описания: пробелы и переводы строк не меняют хэш', () => {
    const a = buildExternalId('2026-12-01', -10000, ' Магазин   у дома ');
    const b = buildExternalId('2026-12-01', -10000, 'Магазин у дома');
    expect(a).toBe(b);
  });
});

describe('round-trip: экспорт → импорт', () => {
  const lookup: ExportLookup = {
    categories: [
      { id: 'cat-food', name: 'Продукты' },
      { id: 'cat-salary', name: 'Зарплата' },
    ],
    accounts: [{ id: 'acc-1', name: 'Карта' }],
    members: [{ user_id: 'user-1', display_name: 'Анна' }],
  };

  const txs: Transaction[] = [
    {
      id: 't1', family_id: 'fam-1', account_id: 'acc-1', category_id: 'cat-food', type: 'expense',
      amount_minor: 123456, currency: 'BYN', base_currency: 'BYN', base_amount_minor: 123456,
      exchange_rate: 1, rate_date: '2026-12-01', rate_source: 'base', occurred_on: '2026-12-01',
      description: 'Пятёрочка; "акция"',
      paid_by: 'user-1', source: 'manual', external_id: null, raw_text: null, needs_review: false,
      created_by: 'user-1', created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-01T10:00:00Z',
    },
    {
      id: 't2', family_id: 'fam-1', account_id: 'acc-1', category_id: 'cat-salary', type: 'income',
      amount_minor: 5000000, currency: 'BYN', base_currency: 'BYN', base_amount_minor: 5000000,
      exchange_rate: 1, rate_date: '2026-12-02', rate_source: 'base', occurred_on: '2026-12-02',
      description: 'Зарплата\nза декабрь',
      paid_by: 'user-1', source: 'manual', external_id: null, raw_text: null, needs_review: false,
      created_by: 'user-1', created_at: '2026-12-02T10:00:00Z', updated_at: '2026-12-02T10:00:00Z',
    },
    {
      id: 't3', family_id: 'fam-1', account_id: null, category_id: null, type: 'expense',
      amount_minor: 5, currency: 'BYN', base_currency: 'BYN', base_amount_minor: 5,
      exchange_rate: 1, rate_date: '2026-12-03', rate_source: 'base', occurred_on: '2026-12-03',
      description: '',
      paid_by: null, source: 'csv_import', external_id: 'old-id', raw_text: null, needs_review: true,
      created_by: null, created_at: '2026-12-03T10:00:00Z', updated_at: '2026-12-03T10:00:00Z',
    },
  ];

  it('CSV содержит BOM, «;», BYN, отрицательные расходы и положительные доходы', () => {
    const csv = exportTransactionsCsv(txs, lookup);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    const lines = csv.slice(1).split('\r\n');
    expect(lines[0]).toBe('Дата;Тип;Сумма;Валюта;Категория;Счёт;Кто;Описание;Источник');
    expect(lines[1]).toBe('2026-12-01;Расход;-1234,56;BYN;Продукты;Карта;Анна;"Пятёрочка; ""акция""";manual');
    expect(lines[2].startsWith('2026-12-02;Доход;50000,00;BYN;Зарплата;Карта;Анна;')).toBe(true);
    expect(lines[2].endsWith(';manual')).toBe(true);
    expect(lines[3]).toBe('2026-12-03;Расход;-0,05;BYN;;;;;csv_import');
  });

  it('иностранная операция экспортируется в базовой BYN (base_amount_minor), а не в исходной валюте', () => {
    const foreign: Transaction = {
      ...txs[0],
      id: 't-usd',
      amount_minor: 10000, // 100,00 USD
      currency: 'USD',
      base_amount_minor: 30280, // 302,80 BYN по курсу 3,028
      exchange_rate: 3.028,
      rate_date: '2026-12-01',
      rate_source: 'myfin.by',
    };
    const csv = exportTransactionsCsv([foreign], lookup);
    const lines = csv.slice(1).split('\r\n');
    expect(lines[1].startsWith('2026-12-01;Расход;-302,80;BYN;Продукты;Карта;Анна;')).toBe(true);
    const parsed = parseCsv(decodeCsvBytes(new TextEncoder().encode(csv)));
    const table = splitStatement(parsed.rows);
    const res = buildImportRows(table.dataRows, {
      mapping: autoDetectMapping(table.headers),
      typeRule: 'sign',
      categories,
      familyId: 'fam-1',
      accountId: 'acc-1',
      userId: 'user-1',
      startRowNumber: table.startRowNumber,
    });
    expect(res.errors).toEqual([]);
    expect(res.rows[0].amountMinor).toBe(30280);
  });

  it('экспорт читается импортом по правилу знака без потерь', () => {
    const csv = exportTransactionsCsv(txs, lookup);
    const bytes = new TextEncoder().encode(csv);
    const text = decodeCsvBytes(bytes);
    const parsed = parseCsv(text);
    expect(parsed.delimiter).toBe(';');
    const table = splitStatement(parsed.rows);
    expect(table.hasHeader).toBe(true);
    const mapping = autoDetectMapping(table.headers);
    expect(mapping).toMatchObject({ date: 0, type: 1, amount: 2, category: 4, description: 7 });

    const res = buildImportRows(table.dataRows, {
      mapping,
      typeRule: 'sign',
      categories,
      familyId: 'fam-1',
      accountId: 'acc-1',
      userId: 'user-1',
      startRowNumber: table.startRowNumber,
    });
    expect(res.errors).toEqual([]);
    expect(res.rows).toHaveLength(3);
    expect(res.rows.map((r) => [r.date, r.type, r.amountMinor, r.categoryId, r.needsReview])).toEqual([
      ['2026-12-01', 'expense', 123456, 'cat-food', false],
      ['2026-12-02', 'income', 5000000, 'cat-salary', false],
      ['2026-12-03', 'expense', 5, null, true],
    ]);
    expect(res.rows[0].description).toBe('Пятёрочка; "акция"');
    expect(res.rows[1].description).toBe('Зарплата за декабрь');
  });

  it('импорт того же экспорта без колонки «Тип» тоже работает по знаку', () => {
    const csv = exportTransactionsCsv(txs.slice(0, 2), lookup);
    const parsed = parseCsv(decodeCsvBytes(new TextEncoder().encode(csv)));
    const table = splitStatement(parsed.rows);
    const mapping = { ...autoDetectMapping(table.headers), type: null };
    const res = buildImportRows(table.dataRows, {
      ...baseOptions,
      mapping,
      typeRule: 'sign',
      startRowNumber: table.startRowNumber,
    });
    expect(res.errors).toEqual([]);
    expect(res.rows.map((r) => [r.type, r.amountMinor])).toEqual([
      ['expense', 123456],
      ['income', 5000000],
    ]);
  });

  it('все колонки экспорта соответствуют контракту', () => {
    const csv = exportTransactionsCsv([], lookup);
    expect(csv.slice(1).trim()).toBe('Дата;Тип;Сумма;Валюта;Категория;Счёт;Кто;Описание;Источник');
  });
});

describe('parseAmountToMinor в контексте импорта', () => {
  it('суммы из выписки: пробелы, валюта, скобки', () => {
    expect(parseAmountToMinor('1 234,56')).toBe(123456);
    expect(parseAmountToMinor('(1 000,00)')).toBe(-100000);
    expect(parseAmountToMinor('−250,00 ₽')).toBe(-25000);
  });
});
