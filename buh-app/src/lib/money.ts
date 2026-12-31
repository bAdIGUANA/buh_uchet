/**
 * Парсинг денежных сумм в целые копейки без арифметики с плавающей точкой.
 * Поддерживает: пробелы/nbsp, ₽/$/€, минус «−»/«-», (123,45) = отрицательная,
 * «1 234,56», «1,234.56», «1.234,56», «1234», «1234,5», «-500».
 * Возвращает null, если строка не является суммой.
 */
export function parseAmountToMinor(raw: string): number | null {
  if (typeof raw !== 'string') return null;
  let s = raw.trim();
  if (!s) return null;

  let negative = false;

  // Валюта и пробелы (включая неразрывные) — удаляем
  s = s.replace(/[\s\u00A0\u202F\u2009\u2007]/g, '');
  s = s.replace(/[₽$€£¥]/g, '');
  s = s.replace(/(?:руб\.?|rub|р\.)$/i, '');
  if (!s) return null;

  // (123,45) — бухгалтерская запись отрицательной суммы
  if (s.startsWith('(') && s.endsWith(')')) {
    negative = true;
    s = s.slice(1, -1).replace(/[₽$€£¥]/g, '');
  }
  if (!s) return null;

  // Знак
  if (s.startsWith('-') || s.startsWith('−') || s.startsWith('–')) {
    negative = true;
    s = s.slice(1);
  } else if (s.startsWith('+')) {
    s = s.slice(1);
  }
  if (s.endsWith('-') || s.endsWith('−')) {
    negative = true;
    s = s.slice(0, -1);
  }
  // Повторный знак или мусор
  if (!/^\d[\d.,]*$/.test(s)) return null;

  const lastDot = s.lastIndexOf('.');
  const lastComma = s.lastIndexOf(',');
  let intPart = '';
  let fracPart = '';

  if (lastDot >= 0 && lastComma >= 0) {
    // Оба разделителя: десятичный — последний, другой — разделитель тысяч
    const decimalIsComma = lastComma > lastDot;
    const decimalIdx = decimalIsComma ? lastComma : lastDot;
    const thousandSep = decimalIsComma ? '.' : ',';
    let head = s.slice(0, decimalIdx);
    fracPart = s.slice(decimalIdx + 1);
    if (head.includes(decimalIsComma ? ',' : '.') || fracPart.includes(thousandSep)) return null;
    if (!isGroupedInteger(head, thousandSep)) return null;
    intPart = head.split(thousandSep).join('');
    if (fracPart.length === 0 || fracPart.length > 2 || !/^\d+$/.test(fracPart)) return null;
  } else if (lastDot >= 0 || lastComma >= 0) {
    const sep = lastDot >= 0 ? '.' : ',';
    const idx = lastDot >= 0 ? lastDot : lastComma;
    const head = s.slice(0, idx);
    const tail = s.slice(idx + 1);
    const occurrences = s.split(sep).length - 1;
    if (occurrences > 1) {
      // Несколько одинаковых разделителей — это разделители тысяч: 1.234.567
      if (!isGroupedInteger(s, sep)) return null;
      intPart = s.split(sep).join('');
    } else if (tail.length === 3 && /^[1-9]\d{0,2}$/.test(head)) {
      // Один разделитель и ровно 3 цифры после — трактуем как тысячи: 1,234 = 1234.00
      intPart = head + tail;
    } else {
      if (!/^\d+$/.test(head) || tail.length === 0 || tail.length > 2 || !/^\d+$/.test(tail)) return null;
      intPart = head;
      fracPart = tail;
    }
  } else {
    intPart = s;
  }

  intPart = intPart.replace(/^0+(?=\d)/, '');
  if (!/^\d+$/.test(intPart) || intPart.length > 13) return null;
  if (!/^\d{0,2}$/.test(fracPart)) return null;

  const minor = Number(intPart) * 100 + Number((fracPart + '00').slice(0, 2));
  if (!Number.isSafeInteger(minor)) return null;
  if (minor === 0) return 0;
  return negative ? -minor : minor;
}

/** Проверяет, что целая часть — корректная группировка тысяч разделителем sep (1.234.567). */
function isGroupedInteger(s: string, sep: string): boolean {
  const parts = s.split(sep);
  if (parts.length < 2) return /^\d+$/.test(s);
  if (!/^[1-9]\d{0,2}$/.test(parts[0])) return false;
  for (let i = 1; i < parts.length; i++) {
    if (!/^\d{3}$/.test(parts[i])) return false;
  }
  return true;
}

/**
 * Сумма в копейках → строка для CSV: знак, рубли, запятая, 2 знака копеек. Без пробелов.
 * formatMinorForCsv(-123456) === '-1234,56'
 */
export function formatMinorForCsv(minor: number): string {
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(Math.trunc(minor));
  const rub = Math.floor(abs / 100);
  const kop = abs % 100;
  return `${sign}${rub},${String(kop).padStart(2, '0')}`;
}

/** Сумма в копейках → значение для поля ввода: «1234,56» (без знака, если не отрицательная). */
export function minorToInput(minor: number): string {
  return formatMinorForCsv(minor);
}
