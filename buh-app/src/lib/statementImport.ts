import { isEmptyRow } from './csv';
import { parseDateRu } from './dates';
import { parseAmountToMinor } from './money';
import type { TransactionInsert, TxType } from './types';

export type ImportTypeRule = 'sign' | 'all-expenses';

/** Индексы колонок (0-based) в строке CSV; null — колонка не выбрана. */
export interface ImportMapping {
  date: number | null;
  amount: number | null;
  description: number | null;
  category: number | null;
  externalId: number | null;
  balance: number | null;
  type: number | null;
}

export interface ImportCategory {
  id: string;
  name: string;
  kind: TxType;
}

export interface StatementTable {
  hasHeader: boolean;
  /** Названия колонок из первой строки (пустой массив, если заголовок не распознан). */
  headers: string[];
  /** Строки данных, включая пустые (их пропускает buildImportRows, сохраняя нумерацию). */
  dataRows: string[][];
  /** Номер первой строки dataRows в исходном файле (1-based). */
  startRowNumber: number;
  columnCount: number;
  delimiterLabel?: string;
}

export interface ImportPreviewRow {
  rowNumber: number;
  date: string;
  type: TxType;
  amountMinor: number;
  description: string;
  categoryId: string | null;
  categoryName: string | null;
  needsReview: boolean;
  externalId: string;
}

export interface ImportRowError {
  rowNumber: number;
  message: string;
}

export interface BuildImportOptions {
  mapping: ImportMapping;
  typeRule: ImportTypeRule;
  categories: ImportCategory[];
  defaultCategoryId?: string | null;
  familyId: string;
  accountId: string | null;
  userId: string;
  /** Номер первой строки dataRows в файле (1-based) для сообщений об ошибках. */
  startRowNumber?: number;
}

export interface BuildImportResult {
  rows: ImportPreviewRow[];
  inserts: TransactionInsert[];
  errors: ImportRowError[];
  totalRows: number;
  skippedEmpty: number;
}

export const EMPTY_MAPPING: ImportMapping = {
  date: null,
  amount: null,
  description: null,
  category: null,
  externalId: null,
  balance: null,
  type: null,
};

export function emptyMapping(): ImportMapping {
  return { ...EMPTY_MAPPING };
}

function normalizeHeader(value: string): string {
  return value
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^a-zа-я0-9]+/g, ' ')
    .trim();
}

// \b в JS не работает с кириллицей, поэтому границы слов задаём явно: (?=\s|$)
const FIELD_PATTERNS: Record<keyof ImportMapping, RegExp[]> = {
  date: [/^дата(?=\s|$)/, /^date(?=\s|$)/, /(?:^|\s)дата(?=\s|$)/],
  amount: [/^сумма(?=\s|$)/, /^amount(?=\s|$)/, /^sum(?=\s|$)/, /(?:^|\s)сумма(?=\s|$)/],
  description: [
    /^описание(?=\s|$)/,
    /^назначение(?=\s|$)/,
    /^description(?=\s|$)/,
    /^комментар/,
    /^comment(?=\s|$)/,
    /^merchant(?=\s|$)/,
    /(?:^|\s)описание(?=\s|$)/,
    /(?:^|\s)назначение(?=\s|$)/,
    /контрагент/,
  ],
  category: [/^категория(?=\s|$)/, /^category(?=\s|$)/, /(?:^|\s)категория(?=\s|$)/],
  externalId: [
    /^id$/,
    /^id(?=\s|$)/,
    /^идентификатор/,
    /^номер операции$/,
    /^operation id$/,
    /^transaction id$/,
    /^№ /,
    /^№$/,
  ],
  balance: [/баланс/, /^balance(?=\s|$)/, /остаток/],
  type: [/^тип(?=\s|$)/, /^type(?=\s|$)/, /(?:^|\s)тип операции(?=\s|$)/],
};

const FIELD_EXCLUDES: Partial<Record<keyof ImportMapping, RegExp[]>> = {
  amount: [/баланс/, /balance/, /остаток/, /комисс/, /итог/],
  date: [/рожд/],
};

/** Автоопределение колонок по заголовкам. Возвращает null для ненайденных полей. */
export function autoDetectMapping(headers: string[]): ImportMapping {
  const normalized = headers.map(normalizeHeader);
  const used = new Set<number>();
  const result = emptyMapping();

  const fieldOrder: (keyof ImportMapping)[] = ['date', 'amount', 'description', 'category', 'externalId', 'balance', 'type'];
  for (const field of fieldOrder) {
    const patterns = FIELD_PATTERNS[field];
    const excludes = FIELD_EXCLUDES[field] ?? [];
    let best: { col: number; score: number } | null = null;
    for (let col = 0; col < normalized.length; col++) {
      if (used.has(col)) continue;
      const name = normalized[col];
      if (!name) continue;
      if (excludes.some((re) => re.test(name))) continue;
      for (let p = 0; p < patterns.length; p++) {
        if (patterns[p].test(name)) {
          const score = p;
          if (!best || score < best.score) best = { col, score };
          break;
        }
      }
    }
    if (best) {
      result[field] = best.col;
      used.add(best.col);
    }
  }
  return result;
}

/**
 * Делит таблицу на заголовок и данные. Если в первой непустой строке нет распознанных
 * названий колонок — она считается данными (ручной выбор колонок по номерам).
 */
export function splitStatement(rows: string[][]): StatementTable {
  const firstIdx = rows.findIndex((r) => !isEmptyRow(r));
  if (firstIdx < 0) {
    return { hasHeader: false, headers: [], dataRows: [], startRowNumber: 1, columnCount: 0 };
  }
  const firstRow = rows[firstIdx];
  const mapping = autoDetectMapping(firstRow);
  const recognized = Object.values(mapping).some((v) => v !== null);

  if (recognized) {
    const dataRows = rows.slice(firstIdx + 1);
    const columnCount = Math.max(firstRow.length, ...dataRows.map((r) => r.length), 0);
    return {
      hasHeader: true,
      headers: firstRow.map((h) => h.trim()),
      dataRows,
      startRowNumber: firstIdx + 2,
      columnCount,
    };
  }

  const dataRows = rows.slice(firstIdx);
  const columnCount = Math.max(...dataRows.map((r) => r.length), 0);
  return { hasHeader: false, headers: [], dataRows, startRowNumber: firstIdx + 1, columnCount };
}

/** Проверка обязательных колонок; возвращает текст ошибки или null. */
export function validateMapping(mapping: ImportMapping): string | null {
  if (mapping.date === null) return 'Выберите колонку с датой';
  if (mapping.amount === null) return 'Выберите колонку с суммой';
  if (mapping.date === mapping.amount) return 'Дата и сумма не могут быть в одной колонке';
  return null;
}

export function normalizeCategoryName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function matchCategory(
  categories: ImportCategory[],
  rawName: string,
  kind: TxType,
): ImportCategory | null {
  const key = normalizeCategoryName(rawName);
  if (!key) return null;
  return categories.find((c) => c.kind === kind && normalizeCategoryName(c.name) === key) ?? null;
}

const TYPE_VALUES: Record<string, TxType> = {
  расход: 'expense',
  расходы: 'expense',
  списание: 'expense',
  оплата: 'expense',
  покупка: 'expense',
  expense: 'expense',
  expenses: 'expense',
  debit: 'expense',
  доход: 'income',
  доходы: 'income',
  поступление: 'income',
  зачисление: 'income',
  приход: 'income',
  пополнение: 'income',
  income: 'income',
  credit: 'income',
};

/** Распознаёт значение колонки «Тип» («Расход»/«Доход»/bank-style). null — не распознано. */
export function recognizeType(value: string): TxType | null {
  const key = value.trim().toLowerCase().replace(/ё/g, 'е');
  return TYPE_VALUES[key] ?? null;
}

/** FNV-1a 64-bit в hex (16 символов) — стабильный хэш для external_id. */
export function stableHash(input: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  const bytes = new TextEncoder().encode(input);
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, '0');
}

/** Область счёта в external_id: id счёта или 'none' (без счёта). */
function accountScope(accountId: string | null | undefined): string {
  return accountId ? accountId : 'none';
}

/**
 * external_id для строки без ID: стабильный хэш нормализованных
 * `date|amount_minor|description` (+ `|balance`, если колонка баланса выбрана и заполнена),
 * привязанный к счёту: `csv:<accountId|none>:<hash>`.
 * Один и тот же файл в том же счёте даёт те же ID (дедупликация), а в другом счёте — другие (BUG-M2).
 * amount_minor — знаковая сумма, как в файле.
 */
export function buildExternalId(
  date: string,
  signedAmountMinor: number,
  description: string,
  balanceCell?: string,
  accountId?: string | null,
): string {
  const parts = [date, String(signedAmountMinor), description.trim().replace(/\s+/g, ' ')];
  const bal = (balanceCell ?? '').trim();
  if (bal) {
    const parsedBalance = parseAmountToMinor(bal);
    parts.push(parsedBalance !== null ? String(parsedBalance) : bal.replace(/\s+/g, ' '));
  }
  return `csv:${accountScope(accountId)}:${stableHash(parts.join('|'))}`;
}

/** external_id из колонки ID операции, привязанный к счёту: `csv:<accountId|none>:id:<rawId>`. */
export function buildRawExternalId(rawId: string, accountId: string | null | undefined): string {
  return `csv:${accountScope(accountId)}:id:${rawId.trim()}`;
}

function cell(row: string[], idx: number | null): string {
  if (idx === null || idx < 0 || idx >= row.length) return '';
  return row[idx] ?? '';
}

/** Строка -> набор полей операции; ошибки возвращаются текстом. */
export function buildImportRows(dataRows: string[][], options: BuildImportOptions): BuildImportResult {
  const { mapping, typeRule, categories, familyId, accountId, userId } = options;
  const mappingError = validateMapping(mapping);
  if (mappingError) throw new Error(mappingError);

  const rows: ImportPreviewRow[] = [];
  const inserts: TransactionInsert[] = [];
  const errors: ImportRowError[] = [];
  let skippedEmpty = 0;
  let totalRows = 0;
  const startRowNumber = options.startRowNumber ?? 1;

  const defaultCategoryRaw = options.defaultCategoryId
    ? categories.find((c) => c.id === options.defaultCategoryId) ?? null
    : null;

  for (let i = 0; i < dataRows.length; i++) {
    const row = dataRows[i];
    const rowNumber = startRowNumber + i;
    if (isEmptyRow(row)) {
      skippedEmpty++;
      continue;
    }
    totalRows++;

    const rawDate = cell(row, mapping.date).trim();
    if (!rawDate) {
      errors.push({ rowNumber, message: 'Не указана дата' });
      continue;
    }
    const date = parseDateRu(rawDate);
    if (!date) {
      errors.push({ rowNumber, message: `Не удалось распознать дату: «${rawDate}»` });
      continue;
    }

    const rawAmount = cell(row, mapping.amount).trim();
    if (!rawAmount) {
      errors.push({ rowNumber, message: 'Не указана сумма' });
      continue;
    }
    const signedAmountMinor = parseAmountToMinor(rawAmount);
    if (signedAmountMinor === null) {
      errors.push({ rowNumber, message: `Не удалось распознать сумму: «${rawAmount}»` });
      continue;
    }
    if (signedAmountMinor === 0) {
      errors.push({ rowNumber, message: 'Сумма равна нулю' });
      continue;
    }

    // Тип: явное распознанное значение колонки «Тип» важнее правила;
    // иначе «все расходы» или знак суммы (минус — расход, плюс — доход).
    const explicitType = mapping.type !== null ? recognizeType(cell(row, mapping.type)) : null;
    let type: TxType;
    if (explicitType) type = explicitType;
    else if (typeRule === 'all-expenses') type = 'expense';
    else type = signedAmountMinor < 0 ? 'expense' : 'income';

    const amountMinor = Math.abs(signedAmountMinor);
    const description = cell(row, mapping.description).trim().split(/\r?\n/).join(' ').trim();

    const rawCategory = cell(row, mapping.category).trim();
    const matched = rawCategory ? matchCategory(categories, rawCategory, type) : null;
    const fallback = defaultCategoryRaw && defaultCategoryRaw.kind === type ? defaultCategoryRaw : null;
    let categoryId: string | null;
    let categoryName: string | null;
    let needsReview: boolean;
    if (matched) {
      categoryId = matched.id;
      categoryName = matched.name;
      needsReview = false;
    } else if (rawCategory) {
      // Категория из файла не найдена среди категорий семьи — помечаем на проверку.
      categoryId = fallback?.id ?? null;
      categoryName = fallback?.name ?? null;
      needsReview = true;
    } else {
      categoryId = fallback?.id ?? null;
      categoryName = fallback?.name ?? null;
      needsReview = !fallback;
    }

    const rawId = cell(row, mapping.externalId).trim();
    const externalId = rawId
      ? buildRawExternalId(rawId, accountId)
      : buildExternalId(date, signedAmountMinor, description, cell(row, mapping.balance), accountId);

    const preview: ImportPreviewRow = {
      rowNumber,
      date,
      type,
      amountMinor,
      description,
      categoryId,
      categoryName,
      needsReview,
      externalId,
    };
    rows.push(preview);
    inserts.push({
      family_id: familyId,
      account_id: accountId,
      category_id: categoryId,
      type,
      amount_minor: amountMinor,
      currency: 'BYN',
      base_currency: 'BYN',
      base_amount_minor: amountMinor,
      exchange_rate: 1,
      rate_date: date,
      rate_source: 'base',
      occurred_on: date,
      description,
      paid_by: userId,
      source: 'csv_import',
      external_id: externalId,
      raw_text: null,
      needs_review: needsReview,
      created_by: userId,
    });
  }

  return { rows, inserts, errors, totalRows, skippedEmpty };
}
