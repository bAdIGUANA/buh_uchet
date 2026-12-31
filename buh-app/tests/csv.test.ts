import { describe, expect, it } from 'vitest';
import {
  decodeCsvBytes,
  detectDelimiter,
  escapeCsvCell,
  isEmptyRow,
  parseCsv,
  serializeCsv,
  stripBom,
} from '../src/lib/csv';

describe('detectDelimiter / parseCsv', () => {
  it('определяет ; , и таб', () => {
    expect(detectDelimiter('Дата;Сумма;Описание\n01.12.2026;100;Тест')).toBe(';');
    expect(detectDelimiter('Date,Amount,Description\n2026-12-01,100,Test')).toBe(',');
    expect(detectDelimiter('Дата\tСумма\tОписание\n01.12.2026\t100\tТест')).toBe('\t');
  });

  it('не считает разделители внутри кавычек', () => {
    const text = 'Дата;"Сумма; итого";Описание\n01.12.2026;"1 234,56";"Кафе, бистро"';
    expect(detectDelimiter(text)).toBe(';');
    const parsed = parseCsv(text);
    expect(parsed.delimiter).toBe(';');
    expect(parsed.rows[1]).toEqual(['01.12.2026', '1 234,56', 'Кафе, бистро']);
  });

  it('парсит RFC4180: кавычки, удвоенные кавычки, переносы в кавычках, CRLF', () => {
    const text = 'a;b;c\r\n"x;y";"он сказал ""привет""";"строка1\r\nстрока2"\r\n\r\n"z";;';
    const { rows } = parseCsv(text);
    expect(rows[0]).toEqual(['a', 'b', 'c']);
    expect(rows[1]).toEqual(['x;y', 'он сказал "привет"', 'строка1\r\nстрока2']);
    expect(rows[2]).toEqual(['']);
    expect(rows[3]).toEqual(['z', '', '']);
  });

  it('обрабатывает завершающий перевод строки без лишней пустой записи', () => {
    const { rows } = parseCsv('a;b\n1;2\n');
    expect(rows).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  it('удаляет BOM в начале файла', () => {
    const { rows } = parseCsv('\uFEFFДата;Сумма\n01.12.2026;10');
    expect(rows[0]).toEqual(['Дата', 'Сумма']);
    expect(stripBom('\uFEFFabc')).toBe('abc');
  });

  it('поддерживает пустые ячейки и поля только из пробелов', () => {
    const { rows } = parseCsv('a;;c\n ; ; ');
    expect(rows[0]).toEqual(['a', '', 'c']);
    expect(isEmptyRow(rows[1])).toBe(true);
    expect(isEmptyRow(rows[0])).toBe(false);
  });
});

describe('decodeCsvBytes', () => {
  it('декодирует UTF-8 с BOM', () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('Дата;Сумма')]);
    expect(decodeCsvBytes(bytes)).toBe('Дата;Сумма');
  });

  it('декодирует UTF-8 без BOM', () => {
    const bytes = new TextEncoder().encode('Категория;Сумма');
    expect(decodeCsvBytes(bytes)).toBe('Категория;Сумма');
  });

  it('при невалидном UTF-8 откатывается на windows-1251', () => {
    // "Дата;Сумма" в windows-1251
    const bytes = new Uint8Array([0xc4, 0xe0, 0xf2, 0xe0, 0x3b, 0xd1, 0xf3, 0xec, 0xec, 0xe0]);
    expect(decodeCsvBytes(bytes)).toBe('Дата;Сумма');
    expect(() => new TextDecoder('utf-8', { fatal: true }).decode(bytes)).toThrow();
  });

  it('принимает ArrayBuffer', () => {
    const bytes = new TextEncoder().encode('ok');
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    expect(decodeCsvBytes(buf)).toBe('ok');
  });
});

describe('serializeCsv / escapeCsvCell', () => {
  it('экранирует разделитель, кавычки и переносы', () => {
    expect(escapeCsvCell('просто')).toBe('просто');
    expect(escapeCsvCell('a;b')).toBe('"a;b"');
    expect(escapeCsvCell('a"b')).toBe('"a""b"');
    expect(escapeCsvCell('a\nb')).toBe('"a\nb"');
    expect(escapeCsvCell('a,b', ',')).toBe('"a,b"');
  });

  it('собирает CSV с CRLF и BOM и читается обратно парсером', () => {
    const rows = [
      ['Дата', 'Описание'],
      ['2026-12-01', 'Кафе; "уют"'],
      ['2026-12-02', 'строка1\nстрока2'],
    ];
    const csv = serializeCsv(rows, ';', true);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv.endsWith('\r\n')).toBe(true);
    const parsed = parseCsv(csv);
    expect(parsed.delimiter).toBe(';');
    expect(parsed.rows).toEqual(rows);
  });
});
