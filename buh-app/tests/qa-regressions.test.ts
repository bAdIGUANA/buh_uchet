/**
 * QA regression tests (independent pass).
 * Covers gaps not exercised by the original suites:
 *  - Supabase config validation + friendlyError mapping (src/lib/supabase.ts, src/lib/errors.ts);
 *  - adversarial CSV export → import round-trip (quotes, newlines, ";" in names, max amounts);
 *  - dedupe id stability across repeated imports;
 *  - delimiter detection edge cases (incl. known limitation marked with it.fails);
 *  - date/month helpers across year boundaries;
 *  - analytics integer integrity, unknown categories/members, summary cross-checks;
 *  - statement row numbering with leading blank lines and auto-mapping collisions.
 */
import { describe, expect, it } from 'vitest';
import {
  autoDetectMapping,
  buildExternalId,
  buildImportRows,
  emptyMapping,
  matchCategory,
  recognizeType,
  splitStatement,
} from '../src/lib/statementImport';
import { decodeCsvBytes, detectDelimiter, parseCsv, serializeCsv } from '../src/lib/csv';
import { formatMinorForCsv, minorToInput, parseAmountToMinor } from '../src/lib/money';
import { exportTransactionsCsv, type ExportLookup } from '../src/lib/csvExport';
import {
  dailyExpenses,
  expensesByCategory,
  filterMonth,
  monthTotals,
  monthlySummary,
  topWithOther,
  totalsByMember,
  type AnalyticsTx,
} from '../src/lib/analytics';
import { friendlyError, isEmailValid } from '../src/lib/errors';
import { getSupabaseConfigError } from '../src/lib/supabase';
import {
  currentMonthKey,
  daysInMonthKey,
  formatDateWithWeekday,
  localToday,
  monthOf,
  parseDateRu,
  shiftMonth,
} from '../src/lib/dates';
import { formatOperationsCount, formatRowsCount } from '../src/lib/format';

function tx(partial: Partial<AnalyticsTx> & Pick<AnalyticsTx, 'type' | 'amount_minor' | 'occurred_on'>): AnalyticsTx {
  return { category_id: null, paid_by: null, ...partial };
}

// ---------------------------------------------------------------------------
// Supabase config validation (same checks the ConfigScreen relies on)
// ---------------------------------------------------------------------------
describe('QA: getSupabaseConfigError', () => {
  it('пустые/частичные значения', () => {
    expect(getSupabaseConfigError('', '')).toMatch(/VITE_SUPABASE_URL и VITE_SUPABASE_ANON_KEY/);
    expect(getSupabaseConfigError('https://x.supabase.co', '')).toMatch(/VITE_SUPABASE_ANON_KEY/);
    expect(getSupabaseConfigError('', 'a'.repeat(40))).toMatch(/VITE_SUPABASE_URL/);
    expect(getSupabaseConfigError(undefined, undefined)).toMatch(/VITE_SUPABASE_URL/);
  });

  it('заглушки из .env.example распознаются', () => {
    expect(getSupabaseConfigError('https://your-project-ref.supabase.co', 'a'.repeat(40))).toMatch(/заглушки/);
    expect(getSupabaseConfigError('https://abc.supabase.co', 'your-anon-public-key')).toMatch(/заглушки/);
  });

  it('некорректный URL или протокол', () => {
    expect(getSupabaseConfigError('not a url', 'a'.repeat(40))).toMatch(/не является корректным URL/);
    expect(getSupabaseConfigError('ftp://abc.supabase.co', 'a'.repeat(40))).toMatch(/https/);
    expect(getSupabaseConfigError('https://abc.supabase.co', 'short-key')).toMatch(/неполным/);
  });

  it('валидные значения (в т.ч. http для локального Supabase и пробелы по краям)', () => {
    expect(getSupabaseConfigError('https://abc.supabase.co', 'a'.repeat(40))).toBeNull();
    expect(getSupabaseConfigError('  https://abc.supabase.co  ', `  ${'a'.repeat(40)}  `)).toBeNull();
    expect(getSupabaseConfigError('http://localhost:54321', 'a'.repeat(40))).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// friendlyError / isEmailValid
// ---------------------------------------------------------------------------
describe('QA: friendlyError', () => {
  const cases: [unknown, RegExp][] = [
    [new Error('Invalid login credentials'), /Неверный email или пароль/],
    [{ message: 'Email not confirmed' }, /Почта ещё не подтверждена/],
    [{ message: 'User already registered' }, /уже зарегистрирован/],
    [{ message: 'Password should be at least 6 characters.' }, /не короче 6 символов/],
    [{ message: 'Unable to validate email address: invalid format' }, /Проверьте правильность email/],
    [{ message: 'For security purposes, you can only request this after 42 seconds.' }, /Слишком много попыток/],
    [{ message: 'email rate limit exceeded' }, /Слишком много попыток/],
    [{ message: 'Signups not allowed for this instance' }, /Регистрация временно отключена/],
    [{ message: 'TypeError: Failed to fetch' }, /Нет связи с сервером/],
    [{ message: 'duplicate key value violates unique constraint "categories_..."' }, /Такая запись уже существует/],
    [{ message: 'Семья с таким кодом приглашения не найдена', code: 'P0002' }, /Семья с таким кодом приглашения не найдена/],
    ['Сервер вернул ошибку', /Сервер вернул ошибку/],
  ];
  for (const [input, expected] of cases) {
    it(`переводит ${JSON.stringify(input)}`, () => {
      expect(friendlyError(input)).toMatch(expected);
    });
  }

  it('неизвестные английские и пустые ошибки → fallback', () => {
    expect(friendlyError(new Error('new row violates row-level security policy'), 'Запасной текст')).toBe('Запасной текст');
    expect(friendlyError(null, 'Запасной текст')).toBe('Запасной текст');
    expect(friendlyError(undefined)).toBe('Не удалось выполнить действие. Попробуйте ещё раз.');
    expect(friendlyError({ message: '   ' }, 'Пусто')).toBe('Пусто');
    expect(friendlyError({}, 'Без message')).toBe('Без message');
  });

  it('isEmailValid', () => {
    expect(isEmailValid('name@example.com')).toBe(true);
    expect(isEmailValid('  name@example.com  ')).toBe(true);
    expect(isEmailValid('name@example')).toBe(false);
    expect(isEmailValid('name example@mail.ru')).toBe(false);
    expect(isEmailValid('')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// CSV export → import round-trip with adversarial data
// ---------------------------------------------------------------------------
const qaCategories = [
  { id: 'c-food', name: 'Продукты', kind: 'expense' as const },
  { id: 'c-cafe', name: 'Кафе; "уют"', kind: 'expense' as const },
  { id: 'c-salary', name: 'Зарплата', kind: 'income' as const },
];
const qaLookup: ExportLookup = {
  categories: qaCategories,
  accounts: [{ id: 'a-card', name: 'Карта' }],
  members: [{ user_id: 'u-1', display_name: 'Анна' }],
};

function baseTx(over: Partial<import('../src/lib/types').Transaction> = {}) {
  return {
    id: 't',
    family_id: 'fam-1',
    account_id: 'a-card',
    category_id: 'c-food',
    type: 'expense' as const,
    amount_minor: 100,
    currency: 'RUB',
    occurred_on: '2026-12-01',
    description: '',
    paid_by: 'u-1',
    source: 'manual' as const,
    external_id: null,
    raw_text: null,
    needs_review: false,
    created_by: 'u-1',
    created_at: '2026-12-01T10:00:00Z',
    updated_at: '2026-12-01T10:00:00Z',
    ...over,
  };
}

function importCsv(csv: string, categories = qaCategories) {
  const parsed = parseCsv(decodeCsvBytes(new TextEncoder().encode(csv)));
  const table = splitStatement(parsed.rows);
  const mapping = autoDetectMapping(table.headers);
  const res = buildImportRows(table.dataRows, {
    mapping,
    typeRule: 'sign',
    categories,
    familyId: 'fam-1',
    accountId: 'a-card',
    userId: 'u-1',
    startRowNumber: table.startRowNumber,
  });
  return { parsed, table, mapping, res };
}

describe('QA: round-trip экспорт → импорт на «злых» данных', () => {
  const txs = [
    baseTx({ id: 't1', amount_minor: 1, description: '=SUM(A1:A2)' }),
    baseTx({ id: 't2', amount_minor: 999999999999999, description: 'Максимум; "кавычки"' }),
    baseTx({ id: 't3', category_id: 'c-salary', type: 'income', amount_minor: 5000000000000, description: 'ООО "Ромашка"; перевод\r\nвторая строка' }),
    baseTx({ id: 't4', category_id: 'c-cafe', amount_minor: 25075, description: '  кофе  ' }),
    baseTx({ id: 't5', category_id: null, type: 'income', amount_minor: 7, description: '', source: 'csv_import' }),
  ];

  it('CSV парсится, колонки распознаются, потерь по дате/типу/сумме/категории нет', () => {
    const csv = exportTransactionsCsv(txs, qaLookup);
    const { parsed, table, mapping, res } = importCsv(csv);
    expect(parsed.delimiter).toBe(';');
    expect(table.hasHeader).toBe(true);
    expect(table.startRowNumber).toBe(2);
    expect(mapping).toMatchObject({ date: 0, type: 1, amount: 2, category: 4, description: 7 });
    expect(res.errors).toEqual([]);
    expect(res.rows).toHaveLength(5);
    expect(res.rows.map((r) => [r.date, r.type, r.amountMinor, r.categoryId])).toEqual([
      ['2026-12-01', 'expense', 1, 'c-food'],
      ['2026-12-01', 'expense', 999999999999999, 'c-food'],
      ['2026-12-01', 'income', 5000000000000, 'c-salary'],
      ['2026-12-01', 'expense', 25075, 'c-cafe'],
      ['2026-12-01', 'income', 7, null],
    ]);
    expect(res.rows[0].description).toBe('=SUM(A1:A2)');
    expect(res.rows[1].description).toBe('Максимум; "кавычки"');
    // переносы строк в описании при импорте нормализуются в пробел (так задумано), хвостовые пробелы срезаются
    expect(res.rows[2].description).toBe('ООО "Ромашка"; перевод вторая строка');
    expect(res.rows[3].description).toBe('кофе');
    expect(res.rows[4].needsReview).toBe(true);
    expect(res.rows[3].needsReview).toBe(false);
  });

  it('все inserts импорта имеют полный набор полей TransactionInsert и source=csv_import', () => {
    const csv = exportTransactionsCsv(txs, qaLookup);
    const { res } = importCsv(csv);
    const expectedKeys = [
      'account_id', 'amount_minor', 'category_id', 'created_by', 'currency', 'description', 'external_id',
      'family_id', 'needs_review', 'occurred_on', 'paid_by', 'raw_text', 'source', 'type',
    ];
    for (const ins of res.inserts) {
      expect(Object.keys(ins).sort()).toEqual(expectedKeys);
      expect(ins.family_id).toBe('fam-1');
      expect(ins.account_id).toBe('a-card');
      expect(ins.currency).toBe('RUB');
      expect(ins.source).toBe('csv_import');
      expect(Number.isSafeInteger(ins.amount_minor)).toBe(true);
      expect(ins.amount_minor).toBeGreaterThan(0);
      expect(ins.paid_by).toBe('u-1');
      expect(ins.created_by).toBe('u-1');
      expect(ins.external_id).toBeTruthy();
    }
  });

  it('повторный импорт того же файла даёт те же external_id (дедупликация сработает)', () => {
    const csv = exportTransactionsCsv(txs, qaLookup);
    const first = importCsv(csv).res;
    const second = importCsv(csv).res;
    expect(second.rows.map((r) => r.externalId)).toEqual(first.rows.map((r) => r.externalId));
    expect(second.inserts.map((r) => r.external_id)).toEqual(first.inserts.map((r) => r.external_id));
    // импорт собственного экспорта без колонки ID: id — хэш, а не исходный external_id
    for (const id of first.rows.map((r) => r.externalId)) expect(id).toMatch(/^csv:[0-9a-f]{16}$/);
  });

  it('CSV-инъекция: описание, начинающееся с «=», экспортируется как есть (риск Excel — см. QA_REPORT)', () => {
    const csv = exportTransactionsCsv([baseTx({ description: '=HYPERLINK("http://evil")' })], qaLookup);
    expect(csv).toContain('=HYPERLINK(');
  });

  it('колонка «Кто» и «Счёт» не мапятся импортом (становятся выбранными вручную)', () => {
    const csv = exportTransactionsCsv(txs, qaLookup);
    const { mapping } = importCsv(csv);
    // ни одна из колонок 5 («Счёт») и 6 («Кто») не назначена полям импорта
    expect(Object.values(mapping)).not.toContain(5);
    expect(Object.values(mapping)).not.toContain(6);
  });
});

// ---------------------------------------------------------------------------
// Money / dates edge cases
// ---------------------------------------------------------------------------
describe('QA: parseAmountToMinor — дополнительные края', () => {
  const cases: [string, number | null][] = [
    ['- 500', -50000],
    ['500-', -50000],
    ['–500', -50000], // en dash
    ['₽500', 50000],
    ['1 234,5', 123450],
    ['1.2', 120],
    ['001,50', 150],
    ['12.345', 1234500],
    ['1234.567', null],
    ['0,000', null],
    ['12,34,567', null],
    ['.50', null],
    ['-', null],
    ['()', null],
    ['(abc)', null],
    ['(0)', 0],
    ['(0,00) ₽', 0],
    ['-1,234.56', -123456],
    ['1,234,567.89', 123456789],
    ['1.234.567,89', 123456789],
    ['9999999999999,99', 999999999999999], // 13 цифр целой части
    ['10000000000000', null], // 14 цифр — отказ
    ['-9999999999999,99', -999999999999999],
    ['1 234,567', null],
    ['1234,56 ₽', 123456],
    ['1234,56 руб.', 123456],
    ['1234,56 RUB', 123456],
  ];
  for (const [input, expected] of cases) {
    it(`${JSON.stringify(input)} → ${expected}`, () => {
      expect(parseAmountToMinor(input)).toBe(expected);
    });
  }

  it('граничный максимум: formatMinorForCsv ↔ parseAmountToMinor без потерь', () => {
    const max = 999999999999999;
    expect(formatMinorForCsv(max)).toBe('9999999999999,99');
    expect(parseAmountToMinor(formatMinorForCsv(max))).toBe(max);
    expect(parseAmountToMinor(formatMinorForCsv(-max))).toBe(-max);
    expect(minorToInput(5)).toBe('0,05');
    expect(minorToInput(100)).toBe('1,00');
  });
});

describe('QA: dates', () => {
  it('shiftMonth через границы года', () => {
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
    expect(shiftMonth('2026-03', -1)).toBe('2026-02');
    expect(shiftMonth('2024-03', -1)).toBe('2024-02');
    expect(shiftMonth('2026-12', -24)).toBe('2024-12');
  });

  it('daysInMonthKey', () => {
    expect(daysInMonthKey('2024-02')).toBe(29);
    expect(daysInMonthKey('2026-02')).toBe(28);
    expect(daysInMonthKey('2026-04')).toBe(30);
    expect(daysInMonthKey('2026-12')).toBe(31);
  });

  it('formatDateWithWeekday и monthOf', () => {
    expect(formatDateWithWeekday('2026-12-31')).toBe('31 декабря 2026, четверг');
    expect(formatDateWithWeekday('2027-01-01')).toBe('1 января 2027, пятница');
    expect(monthOf('2026-12-31')).toBe('2026-12');
    expect(monthOf('2026-01-01')).toBe('2026-01');
  });

  it('parseDateRu: ISO с миллисекундами и Z, время без секунд, пробелы', () => {
    expect(parseDateRu('2026-12-01T00:00:00.000Z')).toBe('2026-12-01');
    expect(parseDateRu(' 01.12.2026 14:35 ')).toBe('2026-12-01');
    expect(parseDateRu('2026-12-01 23:59:59')).toBe('2026-12-01');
    expect(parseDateRu('01.12.2026, 14:35')).toBeNull(); // запятая после даты не поддерживается
  });

  it('localToday и currentMonthKey на границе года (локальное время)', () => {
    const nye = new Date(2026, 11, 31, 23, 59, 59);
    expect(localToday(nye)).toBe('2026-12-31');
    expect(currentMonthKey(nye)).toBe('2026-12');
    const jan1 = new Date(2027, 0, 1, 0, 0, 1);
    expect(localToday(jan1)).toBe('2027-01-01');
    expect(currentMonthKey(jan1)).toBe('2027-01');
  });
});

// ---------------------------------------------------------------------------
// Delimiter detection edge cases
// ---------------------------------------------------------------------------
describe('QA: detectDelimiter', () => {
  it('табуляция в реальной выписке с десятичными запятыми (≥3 колонок)', () => {
    const tsv = 'Дата\tСумма\tОписание\n01.12.2026\t-1 234,56\tПятёрочка\n02.12.2026\t50 000,00\tЗарплата';
    expect(detectDelimiter(tsv)).toBe('\t');
  });

  it('две колонки: «;» с десятичной запятой и «,» с точкой', () => {
    expect(detectDelimiter('Дата;Сумма\n01.12.2026;1 234,56')).toBe(';');
    expect(detectDelimiter('Date,Amount\n2026-12-01,-1234.56')).toBe(',');
  });

  it('BOM и пустые строки не мешают', () => {
    expect(detectDelimiter('\uFEFF\n\nДата,Сумма\n2026-12-01,100')).toBe(',');
  });

  // Известное ограничение (BUG-L1 в docs/QA_REPORT.md): в беззаголовочном 2-колоночном TSV
  // с десятичной запятой в каждой строке запятых и табуляций поровну, и приоритет «;» → «,»
  // выбирает запятую. it.fails «позеленеет», если detectDelimiter исправят.
  it.fails('BUG-L1: беззаголовочный 2-колоночный TSV с десятичной запятой должен определяться как табуляция', () => {
    expect(detectDelimiter('01.12.2026\t1 234,56\n02.12.2026\t500,00')).toBe('\t');
  });

  it('пустой ввод и файл без разделителей → «;» по умолчанию', () => {
    expect(detectDelimiter('')).toBe(';');
    expect(detectDelimiter('просто текст\nвторая строка')).toBe(';');
  });
});

describe('QA: parseCsv / serializeCsv — края', () => {
  it('пустой ввод → нет строк; одна точка с запятой → две пустые ячейки', () => {
    expect(parseCsv('').rows).toEqual([]);
    expect(parseCsv(';').rows).toEqual([['', '']]);
    expect(parseCsv('a;b').rows).toEqual([['a', 'b']]);
  });

  it('serializeCsv → parseCsv: кавычки, пустые ячейки, ведущие пробелы, переносы, таб', () => {
    const rows = [
      ['a"b', ' c ', '', '=1+1', 'x;y', 'l1\r\nl2', '\t', '"'],
      ['', '""', 'обычный', 'a,b', 'хвост ', '  ведущий', 'ё', ''],
    ];
    for (const delim of [';', ',', '\t'] as const) {
      const parsed = parseCsv(serializeCsv(rows, delim, true));
      expect(parsed.delimiter).toBe(delim);
      expect(parsed.rows).toEqual(rows);
    }
  });

  it('CRLF, одиночный CR и смешанные переводы строк', () => {
    expect(parseCsv('a;b\r\n1;2\r3;4\n5;6').rows).toEqual([
      ['a', 'b'],
      ['1', '2'],
      ['3', '4'],
      ['5', '6'],
    ]);
  });

  it('незакрытая кавычка не роняет парсер', () => {
    const { rows } = parseCsv('a;b\n"не закрыто;1');
    expect(rows[0]).toEqual(['a', 'b']);
    expect(rows[1]).toEqual(['не закрыто;1']);
  });
});

// ---------------------------------------------------------------------------
// Analytics: integer money, unknown refs, summary cross-checks
// ---------------------------------------------------------------------------
describe('QA: analytics — целостность сумм и неизвестные ссылки', () => {
  const txs: AnalyticsTx[] = [
    tx({ type: 'expense', amount_minor: 123456789012, occurred_on: '2026-12-01', category_id: 'food', paid_by: 'u1' }),
    tx({ type: 'expense', amount_minor: 987654321098, occurred_on: '2026-12-31', category_id: 'food', paid_by: 'u2' }),
    tx({ type: 'expense', amount_minor: 101, occurred_on: '2026-12-15', category_id: 'deleted-cat', paid_by: 'u3-gone' }),
    tx({ type: 'expense', amount_minor: 202, occurred_on: '2026-12-15', category_id: null, paid_by: null }),
    tx({ type: 'income', amount_minor: 5000000000000, occurred_on: '2026-12-10', category_id: 'salary', paid_by: 'u1' }),
    // соседние месяцы / годы не должны попадать в декабрь 2026
    tx({ type: 'expense', amount_minor: 999999, occurred_on: '2026-11-30', category_id: 'food', paid_by: 'u1' }),
    tx({ type: 'expense', amount_minor: 888888, occurred_on: '2027-01-01', category_id: 'food', paid_by: 'u1' }),
    tx({ type: 'income', amount_minor: 777777, occurred_on: '2025-12-31', category_id: 'salary', paid_by: 'u1' }),
  ];
  const cats = [
    { id: 'food', name: 'Продукты', color: '#f97316', kind: 'expense' as const },
    { id: 'salary', name: 'Зарплата', color: '#16a34a', kind: 'income' as const },
  ];
  const members = [
    { user_id: 'u1', display_name: 'Аня' },
    { user_id: 'u2', display_name: 'Боря' },
  ];
  const month = '2026-12';

  it('monthTotals: точные целые суммы, баланс = доходы − расходы', () => {
    expect(monthTotals(txs, month)).toEqual({
      expenses: 123456789012 + 987654321098 + 101 + 202,
      income: 5000000000000,
      balance: 5000000000000 - (123456789012 + 987654321098 + 101 + 202),
    });
    expect(filterMonth(txs, month)).toHaveLength(5);
    expect(monthTotals([], month)).toEqual({ expenses: 0, income: 0, balance: 0 });
  });

  it('удалённая/неизвестная категория и участник → «Без категории» / «Не указано»', () => {
    const byCat = expensesByCategory(txs, cats, month);
    expect(byCat.map((r) => [r.name, r.amountMinor, r.categoryId])).toEqual([
      ['Продукты', 123456789012 + 987654321098, 'food'],
      ['Без категории', 101 + 202, null],
    ]);
    expect(byCat[0].share + byCat[1].share).toBeCloseTo(100, 10);

    const byMember = totalsByMember(txs, members, month);
    expect(byMember.map((r) => [r.name, r.amountMinor, r.userId])).toEqual([
      ['Боря', 987654321098, 'u2'],
      ['Аня', 123456789012, 'u1'],
      ['Не указано', 101 + 202, null],
    ]);
    expect(byMember.reduce((s, r) => s + r.amountMinor, 0)).toBe(monthTotals(txs, month).expenses);
    expect(totalsByMember(txs, members, month, 'income').map((r) => [r.name, r.amountMinor])).toEqual([
      ['Аня', 5000000000000],
    ]);
  });

  it('dailyExpenses: только расходы нужного месяца по своим дням; сумма дней = расходы месяца', () => {
    const days = dailyExpenses(txs, month);
    expect(days).toHaveLength(31);
    expect(days[0].date).toBe('2026-12-01');
    expect(days[30].date).toBe('2026-12-31');
    expect(days[0].amountMinor).toBe(123456789012);
    expect(days[30].amountMinor).toBe(987654321098);
    expect(days[14].amountMinor).toBe(101 + 202);
    expect(days.reduce((s, d) => s + d.amountMinor, 0)).toBe(monthTotals(txs, month).expenses);
    expect(dailyExpenses(txs, '2024-02')).toHaveLength(29);
    expect(dailyExpenses(txs, '2026-02')).toHaveLength(28);
  });

  it('monthlySummary согласован: категории, участники и дни дают одинаковый итог', () => {
    const s = monthlySummary(txs, cats, members, month);
    const expense = s.totals.expenses;
    expect(s.expenseCategories.reduce((x, r) => x + r.amountMinor, 0)).toBe(expense);
    expect(s.expenseByMember.reduce((x, r) => x + r.amountMinor, 0)).toBe(expense);
    expect(s.dailyExpenses.reduce((x, r) => x + r.amountMinor, 0)).toBe(expense);
    expect(s.expenseCategories.reduce((x, r) => x + r.share, 0)).toBeCloseTo(100, 10);
  });

  it('topWithOther: топ-5 + «Прочее», суммы и доли сохраняются', () => {
    const many = Array.from({ length: 8 }, (_, i) => ({
      id: `c${i}`,
      name: `Категория ${i}`,
      color: '#000000',
      kind: 'expense' as const,
    }));
    const list: AnalyticsTx[] = [1, 2, 3, 4, 5, 6, 7, 8].map((v, i) =>
      tx({ type: 'expense', amount_minor: v * 100, occurred_on: '2026-12-05', category_id: `c${i}` }),
    );
    const shares = expensesByCategory(list, many, month);
    const top = topWithOther(shares, 5);
    expect(top).toHaveLength(6);
    expect(top.slice(0, 5).map((r) => r.categoryId)).toEqual(['c7', 'c6', 'c5', 'c4', 'c3']);
    expect(top[5]).toMatchObject({ categoryId: null, name: 'Прочее', amountMinor: 600 });
    expect(top.reduce((s, r) => s + r.amountMinor, 0)).toBe(3600);
    expect(top.reduce((s, r) => s + r.share, 0)).toBeCloseTo(100, 10);
    expect(topWithOther(shares.slice(0, 5), 5)).toHaveLength(5);
  });

  it('сортировка при равных суммах детерминирована (по названию, ru)', () => {
    const cats2 = [
      { id: 'a', name: 'Арбузы', color: '#111' },
      { id: 'b', name: 'Бананы', color: '#222' },
    ];
    const list = [
      tx({ type: 'expense', amount_minor: 500, occurred_on: '2026-12-01', category_id: 'b' }),
      tx({ type: 'expense', amount_minor: 500, occurred_on: '2026-12-01', category_id: 'a' }),
    ];
    expect(expensesByCategory(list, cats2, month).map((r) => r.name)).toEqual(['Арбузы', 'Бананы']);
  });
});

// ---------------------------------------------------------------------------
// statementImport: row numbering, mapping gaps, category nuances
// ---------------------------------------------------------------------------
describe('QA: statementImport — нумерация строк и маппинг', () => {
  const categories = [
    { id: 'c1', name: 'Продукты', kind: 'expense' as const },
    { id: 'c2', name: 'Жильё', kind: 'expense' as const },
    { id: 'c3', name: 'Зарплата', kind: 'income' as const },
  ];

  it('пустые строки в начале файла: номера строк данных и ошибок соответствуют файлу', () => {
    const rows = parseCsv('\n\nДата;Сумма;Описание\n01.12.2026;-100;Ок\nплохая;-200;Ошибка\n').rows;
    const table = splitStatement(rows);
    expect(table.hasHeader).toBe(true);
    expect(table.headers).toEqual(['Дата', 'Сумма', 'Описание']);
    expect(table.startRowNumber).toBe(4);
    const res = buildImportRows(table.dataRows, {
      mapping: { ...emptyMapping(), date: 0, amount: 1, description: 2 },
      typeRule: 'sign',
      categories,
      familyId: 'f',
      accountId: null,
      userId: 'u',
      startRowNumber: table.startRowNumber,
    });
    expect(res.rows.map((r) => r.rowNumber)).toEqual([4]);
    expect(res.errors.map((e) => e.rowNumber)).toEqual([5]);
  });

  it('autoDetectMapping не назначает одну колонку двум полям и игнорирует «Баланс» как сумму', () => {
    expect(autoDetectMapping(['Дата', 'Баланс', 'Сумма'])).toMatchObject({ date: 0, balance: 1, amount: 2 });
    expect(autoDetectMapping(['Дата', 'Сумма', 'Сумма операции'])).toMatchObject({ date: 0, amount: 1 });
    expect(autoDetectMapping(['Дата', 'Сумма', 'Сумма операции']).balance).toBeNull();
  });

  it('ID из колонки с пробелами обрезается; пустой ID → хэш', () => {
    const rows = [
      ['2026-12-01', '-100', 'Магазин', '  OP-1  '],
      ['2026-12-01', '-200', 'Магазин', '   '],
    ];
    const res = buildImportRows(rows, {
      mapping: { ...emptyMapping(), date: 0, amount: 1, description: 2, externalId: 3 },
      typeRule: 'sign',
      categories,
      familyId: 'f',
      accountId: null,
      userId: 'u',
    });
    expect(res.rows[0].externalId).toBe('OP-1');
    expect(res.rows[1].externalId).toMatch(/^csv:[0-9a-f]{16}$/);
    expect(res.rows[1].externalId).toBe(buildExternalId('2026-12-01', -20000, 'Магазин'));
  });

  it('категория «ё»/«е»: совпадение только при точном написании (документированное ограничение)', () => {
    expect(matchCategory(categories, '  жильё ', 'expense')?.id).toBe('c2');
    expect(matchCategory(categories, 'жилье', 'expense')).toBeNull();
    // при неизвестной категории строка не теряется, а помечается needs_review
    const res = buildImportRows([['2026-12-01', '-100', 'жилье', 'Оплата']], {
      mapping: { ...emptyMapping(), date: 0, amount: 1, category: 2, description: 3 },
      typeRule: 'sign',
      categories,
      familyId: 'f',
      accountId: null,
      userId: 'u',
    });
    expect(res.rows[0].categoryId).toBeNull();
    expect(res.rows[0].needsReview).toBe(true);
  });

  it('несуществующий defaultCategoryId игнорируется', () => {
    const res = buildImportRows([['2026-12-01', '-100', 'Магазин']], {
      mapping: { ...emptyMapping(), date: 0, amount: 1, description: 2 },
      typeRule: 'sign',
      categories,
      familyId: 'f',
      accountId: null,
      userId: 'u',
      defaultCategoryId: 'no-such-id',
    });
    expect(res.rows[0].categoryId).toBeNull();
    expect(res.rows[0].needsReview).toBe(true);
  });

  it('неизвестное значение колонки «Тип» → правило по знаку; ноль — ошибка', () => {
    const res = buildImportRows(
      [
        ['2026-12-01', 'Непонятно', '-100', 'Расход по знаку'],
        ['2026-12-02', 'Расход', '0', 'Ноль'],
      ],
      {
        mapping: { ...emptyMapping(), date: 0, type: 1, amount: 2, description: 3 },
        typeRule: 'sign',
        categories,
        familyId: 'f',
        accountId: null,
        userId: 'u',
      },
    );
    expect(res.rows).toHaveLength(1);
    expect(res.rows[0].type).toBe('expense');
    expect(res.errors).toEqual([{ rowNumber: 2, message: 'Сумма равна нулю' }]);
    expect(recognizeType('  ДОХОД ')).toBe('income');
  });

  it('два одинаковых платежа в одном файле получают одинаковый external_id (дедуп по хэшу)', () => {
    const rows = [
      ['2026-12-01', '-250,00', 'Кофе'],
      ['2026-12-01', '-250,00', 'Кофе'],
    ];
    const res = buildImportRows(rows, {
      mapping: { ...emptyMapping(), date: 0, amount: 1, description: 2 },
      typeRule: 'sign',
      categories,
      familyId: 'f',
      accountId: null,
      userId: 'u',
    });
    expect(res.rows).toHaveLength(2);
    expect(res.rows[0].externalId).toBe(res.rows[1].externalId);
    // разные даты/суммы/описания — разные id
    expect(buildExternalId('2026-12-01', -25000, 'Кофе')).not.toBe(buildExternalId('2026-12-02', -25000, 'Кофе'));
    expect(buildExternalId('2026-12-01', -25000, 'Кофе')).not.toBe(buildExternalId('2026-12-01', -25001, 'Кофе'));
  });

  it('колонка «Баланс» с нечисловым значением всё равно стабильно участвует в хэше', () => {
    const a = buildExternalId('2026-12-01', -25000, 'Кофе', 'н/д');
    const b = buildExternalId('2026-12-01', -25000, 'Кофе', ' н/д ');
    expect(a).toBe(b);
    expect(a).not.toBe(buildExternalId('2026-12-01', -25000, 'Кофе'));
  });

  it('валюта и признак «все расходы» пробрасываются в inserts', () => {
    const res = buildImportRows([['2026-12-01', '250,00', 'Кофе']], {
      mapping: { ...emptyMapping(), date: 0, amount: 1, description: 2 },
      typeRule: 'all-expenses',
      categories,
      familyId: 'f',
      accountId: 'acc',
      userId: 'u',
      currency: 'RUB',
    });
    expect(res.inserts[0]).toMatchObject({ type: 'expense', amount_minor: 25000, currency: 'RUB', account_id: 'acc' });
    expect(res.rows[0].needsReview).toBe(true);
  });
});

describe('QA: format helpers', () => {
  it('formatOperationsCount / formatRowsCount', () => {
    expect(formatOperationsCount(0)).toBe('0 операций');
    expect(formatOperationsCount(1)).toBe('1 операция');
    expect(formatOperationsCount(2)).toBe('2 операции');
    expect(formatOperationsCount(5)).toBe('5 операций');
    expect(formatOperationsCount(11)).toBe('11 операций');
    expect(formatOperationsCount(21)).toBe('21 операция');
    expect(formatOperationsCount(112)).toBe('112 операций');
    expect(formatRowsCount(1)).toBe('1 строка');
    expect(formatRowsCount(3)).toBe('3 строки');
    expect(formatRowsCount(5)).toBe('5 строк');
  });
});
