import { sanitizeCsvText, serializeCsv } from './csv';
import { formatMinorForCsv } from './money';
import type { Transaction } from './types';

/** Колонки экспорта по контракту. */
export const EXPORT_COLUMNS = [
  'Дата',
  'Тип',
  'Сумма',
  'Валюта',
  'Категория',
  'Счёт',
  'Кто',
  'Описание',
  'Источник',
] as const;

export interface ExportLookup {
  categories: { id: string; name: string }[];
  accounts: { id: string; name: string }[];
  members: { user_id: string; display_name: string }[];
}

export type ExportableTransaction = Pick<
  Transaction,
  'occurred_on' | 'type' | 'base_amount_minor' | 'category_id' | 'account_id' | 'paid_by' | 'description' | 'source'
>;

/**
 * Строки для экспорта. Сумма — всегда в базовой BYN (base_amount_minor), поэтому экспорт
 * согласован с импортом (импорт читает только BYN). Расход — отрицательная сумма,
 * доход — положительная, чтобы файл корректно импортировался обратно по правилу «по знаку».
 * Текстовые поля защищены от формул Excel (префикс-апостроф для = + - @).
 */
export function buildExportRows(transactions: ExportableTransaction[], lookup: ExportLookup): string[][] {
  const categories = new Map(lookup.categories.map((c) => [c.id, c.name]));
  const accounts = new Map(lookup.accounts.map((a) => [a.id, a.name]));
  const members = new Map(lookup.members.map((m) => [m.user_id, m.display_name]));

  const rows: string[][] = [[...EXPORT_COLUMNS]];
  for (const tx of transactions) {
    const signed = tx.type === 'expense' ? -Math.abs(tx.base_amount_minor) : Math.abs(tx.base_amount_minor);
    rows.push([
      tx.occurred_on,
      tx.type === 'expense' ? 'Расход' : 'Доход',
      formatMinorForCsv(signed),
      'BYN',
      sanitizeCsvText((tx.category_id && categories.get(tx.category_id)) || ''),
      sanitizeCsvText((tx.account_id && accounts.get(tx.account_id)) || ''),
      sanitizeCsvText((tx.paid_by && members.get(tx.paid_by)) || ''),
      sanitizeCsvText(tx.description ?? ''),
      tx.source,
    ]);
  }
  return rows;
}

/** CSV-строка: UTF-8 с BOM, разделитель «;», кавычки RFC4180. */
export function exportTransactionsCsv(transactions: ExportableTransaction[], lookup: ExportLookup): string {
  return serializeCsv(buildExportRows(transactions, lookup), ';', true);
}

/** Скачивание файла в браузере (в тестах/Node не вызывается). */
export function downloadCsv(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
