/** Декодирование байтов CSV: UTF-8 (strict), при невалидном UTF-8 — windows-1251. BOM снимается. */
export function decodeCsvBytes(bytes: Uint8Array | ArrayBuffer): string {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    text = new TextDecoder('windows-1251').decode(data);
  }
  return stripBom(text);
}

export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

export const DELIMITERS = [';', ',', '\t'] as const;
export type Delimiter = (typeof DELIMITERS)[number];

/**
 * Определяет разделитель по первым непустым строкам (вне кавычек).
 * При равенстве приоритет: табуляция, затем «;», затем «,» — иначе беззаголовочный
 * 2-колоночный TSV с десятичными запятыми определялся бы как «,» (BUG-L1).
 */
export function detectDelimiter(input: string): Delimiter {
  const text = stripBom(input);
  const counts: Record<Delimiter, number> = { ';': 0, ',': 0, '\t': 0 };
  const lineCounts: Record<Delimiter, number> = { ';': 0, ',': 0, '\t': 0 };
  let inQuotes = false;
  let lines = 0;
  let lineHasContent = false;

  const finishLine = () => {
    if (lineHasContent && lines < 10) {
      for (const d of DELIMITERS) counts[d] += lineCounts[d];
      lines++;
    }
    lineHasContent = false;
    lineCounts[';'] = lineCounts[','] = lineCounts['\t'] = 0;
  };

  for (let i = 0; i < text.length && lines < 10; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (inQuotes && text[i + 1] === '"') {
        i++;
      } else {
        inQuotes = !inQuotes;
      }
      lineHasContent = true;
      continue;
    }
    if (inQuotes) continue;
    if (ch === ';' || ch === ',' || ch === '\t') {
      lineCounts[ch]++;
      lineHasContent = true;
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      finishLine();
    } else if (!/\s/.test(ch)) {
      lineHasContent = true;
    }
  }
  finishLine();

  let best: Delimiter = ';';
  for (const d of ['\t', ';', ','] as Delimiter[]) {
    if (counts[d] > counts[best]) best = d;
  }
  return best;
}

export interface ParsedCsv {
  delimiter: Delimiter;
  rows: string[][];
}

/**
 * RFC4180-совместимый парсер: кавычки, удвоенные кавычки, переносы строк внутри кавычек,
 * BOM, CRLF/LF/CR. Пустые строки возвращаются как [''] — вызывающий код их отфильтровывает.
 */
export function parseCsv(input: string, delimiter?: Delimiter): ParsedCsv {
  const text = stripBom(input);
  const sep = delimiter ?? detectDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let fieldStarted = false; // было ли что-то в текущем поле (для кавычек только в начале поля)
  let quoteClosed = false;

  const endField = () => {
    row.push(field);
    field = '';
    fieldStarted = false;
    quoteClosed = false;
  };
  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
          quoteClosed = true;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"' && !fieldStarted && !quoteClosed) {
      inQuotes = true;
      fieldStarted = true;
      continue;
    }
    if (ch === sep) {
      endField();
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      endRow();
      continue;
    }
    field += ch;
    fieldStarted = true;
  }
  // Последняя запись, если файл не заканчивается переводом строки
  if (fieldStarted || field.length > 0 || row.length > 0 || quoteClosed) {
    endRow();
  }
  return { delimiter: sep, rows };
}

/** Строка полностью пустая (все ячейки — пробелы/пустые). */
export function isEmptyRow(row: string[]): boolean {
  return row.every((cell) => cell.trim() === '');
}

/**
 * Защита от CSV-инъекции формул (Excel): текстовые значения, начинающиеся с = + - @,
 * получают префикс-апостроф. Числовые/датовые колонки не трогаем.
 */
export function sanitizeCsvText(value: string): string {
  return /^[=+\-@]/.test(value) ? `'${value}` : value;
}

/** RFC4180-экранирование ячейки. */
export function escapeCsvCell(value: string, delimiter = ';'): string {
  if (value.includes('"') || value.includes(delimiter) || value.includes('\n') || value.includes('\r')) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/** Сборка CSV: RFC4180, CRLF, разделитель по умолчанию «;». */
export function serializeCsv(rows: string[][], delimiter = ';', addBom = false): string {
  const body = rows.map((r) => r.map((c) => escapeCsvCell(c, delimiter)).join(delimiter)).join('\r\n');
  return (addBom ? '\uFEFF' : '') + body + '\r\n';
}
