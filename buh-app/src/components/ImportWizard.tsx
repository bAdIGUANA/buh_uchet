import { useMemo, useRef, useState, type ChangeEvent } from 'react';
import { importTransactions } from '../lib/api';
import { decodeCsvBytes, parseCsv } from '../lib/csv';
import { friendlyError } from '../lib/errors';
import { formatMoney, formatRowsCount } from '../lib/format';
import {
  autoDetectMapping,
  buildImportRows,
  emptyMapping,
  splitStatement,
  validateMapping,
  type ImportMapping,
  type ImportTypeRule,
} from '../lib/statementImport';
import type { FamilyContext } from '../lib/types';
import { EmptyState, ErrorBanner, Modal } from './ui';

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const PREVIEW_ROWS = 20;
const MAX_SHOWN_ERRORS = 40;

const MAPPING_FIELDS: { key: keyof ImportMapping; label: string; required?: boolean }[] = [
  { key: 'date', label: 'Дата', required: true },
  { key: 'amount', label: 'Сумма', required: true },
  { key: 'description', label: 'Описание' },
  { key: 'category', label: 'Категория' },
  { key: 'externalId', label: 'ID операции' },
  { key: 'balance', label: 'Баланс' },
  { key: 'type', label: 'Тип (Расход/Доход)' },
];

interface LoadedTable {
  fileName: string;
  headers: string[];
  dataRows: string[][];
  startRowNumber: number;
  columnCount: number;
  hasHeader: boolean;
  delimiter: string;
}

interface ImportResult {
  inserted: number;
  skipped: number;
  errors: number;
  review: number;
}

function defaultAccountId(data: FamilyContext): string {
  const active = data.accounts.filter((a) => !a.archived);
  if (active.length === 0) return '';
  const ids = new Set(active.map((a) => a.id));
  for (const tx of data.transactions) {
    if (tx.account_id && ids.has(tx.account_id)) return tx.account_id;
  }
  return active[0].id;
}

export function ImportWizard({
  data,
  userId,
  onClose,
  onImported,
  notify,
}: {
  data: FamilyContext;
  userId: string;
  onClose: () => void;
  onImported: () => Promise<void>;
  notify: (text: string, kind?: 'ok' | 'error') => void;
}) {
  const [table, setTable] = useState<LoadedTable | null>(null);
  const [mapping, setMapping] = useState<ImportMapping>(emptyMapping());
  const [typeRule, setTypeRule] = useState<ImportTypeRule>('sign');
  const [accountId, setAccountId] = useState(() => defaultAccountId(data));
  const [defaultCategoryId, setDefaultCategoryId] = useState('');
  const [fileError, setFileError] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const activeAccounts = useMemo(() => data.accounts.filter((a) => !a.archived), [data.accounts]);
  const expenseCategories = useMemo(() => data.categories.filter((c) => c.kind === 'expense'), [data.categories]);
  const incomeCategories = useMemo(() => data.categories.filter((c) => c.kind === 'income'), [data.categories]);

  const mappingError = table ? validateMapping(mapping) : 'Файл не выбран';

  const build = useMemo(() => {
    if (!table || mappingError) return null;
    try {
      return buildImportRows(table.dataRows, {
        mapping,
        typeRule,
        categories: data.categories,
        defaultCategoryId: defaultCategoryId || null,
        familyId: data.family.id,
        accountId: accountId || null,
        userId,
        startRowNumber: table.startRowNumber,
      });
    } catch {
      return null;
    }
  }, [table, mappingError, mapping, typeRule, data.categories, data.family.id, defaultCategoryId, accountId, userId]);

  const previewRows = build ? build.rows.slice(0, PREVIEW_ROWS) : [];
  const shownErrors = build ? build.errors.slice(0, MAX_SHOWN_ERRORS) : [];
  const reviewCount = build ? build.rows.filter((r) => r.needsReview).length : 0;

  function resetAll() {
    setTable(null);
    setMapping(emptyMapping());
    setFileError(null);
    setImportError(null);
    setResult(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  async function handleFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileError(null);
    setImportError(null);
    setResult(null);
    if (file.size > MAX_FILE_BYTES) {
      setFileError('Файл слишком большой (больше 10 МБ). Разделите выписку на части.');
      setTable(null);
      return;
    }
    try {
      const buffer = await file.arrayBuffer();
      const text = decodeCsvBytes(new Uint8Array(buffer));
      if (!text.trim()) {
        setFileError('Файл пуст или не содержит данных');
        setTable(null);
        return;
      }
      const parsed = parseCsv(text);
      const st = splitStatement(parsed.rows);
      if (st.dataRows.length === 0 || st.columnCount === 0) {
        setFileError('В файле не найдено строк с данными');
        setTable(null);
        return;
      }
      setTable({
        fileName: file.name,
        headers: st.headers,
        dataRows: st.dataRows,
        startRowNumber: st.startRowNumber,
        columnCount: st.columnCount,
        hasHeader: st.hasHeader,
        delimiter: parsed.delimiter,
      });
      setMapping(st.hasHeader ? autoDetectMapping(st.headers) : emptyMapping());
    } catch {
      setFileError('Не удалось прочитать файл. Убедитесь, что это CSV-файл (текст, разделённый «;», «,» или табуляцией).');
      setTable(null);
    }
  }

  function setMappingField(key: keyof ImportMapping, rawValue: string) {
    const value = rawValue === '' ? null : Number(rawValue);
    setMapping((prev) => {
      const next: ImportMapping = { ...prev, [key]: value };
      // одна колонка не может быть выбрана для двух полей
      if (value !== null) {
        for (const k of Object.keys(next) as (keyof ImportMapping)[]) {
          if (k !== key && next[k] === value) next[k] = null;
        }
      }
      return next;
    });
  }

  function columnLabel(index: number): string {
    const header = table?.headers[index]?.trim();
    return header ? `${index + 1}. ${header}` : `Колонка ${index + 1}`;
  }

  async function handleImport() {
    if (!build || build.inserts.length === 0 || importing) return;
    setImporting(true);
    setImportError(null);
    try {
      const res = await importTransactions(build.inserts);
      const skipped = res.total - res.inserted;
      const review = build.rows.filter((r) => r.needsReview).length;
      await onImported();
      setResult({ inserted: res.inserted, skipped, errors: build.errors.length, review });
      notify(`Импорт завершён: добавлено ${res.inserted}, пропущено ${skipped}`);
    } catch (err) {
      setImportError(friendlyError(err, 'Не удалось импортировать операции. Попробуйте ещё раз.'));
    } finally {
      setImporting(false);
    }
  }

  const footer = result ? (
    <>
      <button type="button" className="btn btn--ghost" onClick={resetAll}>
        Импортировать другой файл
      </button>
      <button type="button" className="btn btn--primary" onClick={onClose}>
        Готово
      </button>
    </>
  ) : (
    <>
      <button type="button" className="btn btn--ghost" onClick={onClose} disabled={importing}>
        Закрыть
      </button>
      {table && (
        <button
          type="button"
          className="btn btn--primary"
          onClick={() => void handleImport()}
          disabled={importing || !build || build.inserts.length === 0}
        >
          {importing ? 'Импорт…' : `Импортировать ${build?.inserts.length ?? 0}`}
        </button>
      )}
    </>
  );

  return (
    <Modal
      title="Импорт выписки CSV"
      onClose={importing ? () => undefined : onClose}
      dismissable={!importing}
      wide
      footer={footer}
    >
      {result ? (
        <div className="import-result">
          <div className="import-result__badge" aria-hidden="true">
            ✓
          </div>
          <h3 className="import-result__title">Импорт завершён</h3>
          <div className="stats">
            <div className="stat card">
              <div className="stat__label">Добавлено</div>
              <div className="stat__value import-result__ok">{result.inserted}</div>
              <div className="stat__hint">{formatRowsCount(result.inserted)}</div>
            </div>
            <div className="stat card">
              <div className="stat__label">Пропущено дублей</div>
              <div className="stat__value">{result.skipped}</div>
              <div className="stat__hint">уже были в базе</div>
            </div>
            <div className="stat card">
              <div className="stat__label">Ошибок в файле</div>
              <div className="stat__value">{result.errors}</div>
              <div className="stat__hint">строки не импортированы</div>
            </div>
          </div>
          {result.review > 0 && (
            <p className="hint-box">
              {result.inserted > 0
                ? `Из добавленных операций ${result.review} ${result.review === 1 ? 'требует' : 'требуют'} проверки: не найдена категория или не указан тип. Они помечены значком «Проверить» в списке операций.`
                : 'Часть строк требует проверки: не найдена категория. Они появятся в списке со значком «Проверить».'}
            </p>
          )}
          <p className="muted small">
            Повторный импорт того же файла не создаст дублей: строки с тем же ID или хэшем пропускаются.
          </p>
        </div>
      ) : (
        <>
          <section className="import-step" aria-labelledby="imp-file-title">
            <h3 id="imp-file-title" className="import-step__title">
              <span className="step-num">1</span> Файл выписки
            </h3>
            <div className="field">
              <label className="field__label" htmlFor="import-file">
                CSV-файл (до 10 МБ)
              </label>
              <input
                ref={fileInputRef}
                id="import-file"
                className="input file-input"
                type="file"
                accept=".csv,text/csv,text/plain"
                onChange={(e) => void handleFile(e)}
                disabled={importing}
              />
              <div className="field__hint">
                Кодировка UTF-8 или Windows-1251, разделители «;», «,» или табуляция, суммы и даты — в любом из
                поддерживаемых форматов.
              </div>
            </div>
            {fileError && <ErrorBanner message={fileError} />}
            {!table && !fileError && (
              <p className="muted">
                Выберите файл — мы попробуем распознать колонки автоматически. Затем проверьте сопоставление,
                посмотрите предпросмотр и импортируйте операции.
              </p>
            )}
            {table && (
              <div className="import-file-info">
                <span>
                  <strong>{table.fileName}</strong> · {formatRowsCount(table.dataRows.length)}
                </span>
                <span className="muted">
                  Разделитель: {table.delimiter === '\t' ? 'табуляция' : `«${table.delimiter}»`} ·{' '}
                  {table.hasHeader ? 'заголовок распознан' : 'заголовок не распознан — первая строка считается данными'}
                </span>
              </div>
            )}
          </section>

          {table && (
            <>
              <section className="import-step" aria-labelledby="imp-cols-title">
                <h3 id="imp-cols-title" className="import-step__title">
                  <span className="step-num">2</span> Сопоставление колонок
                </h3>
                {!table.hasHeader && (
                  <p className="hint-box">
                    В первой строке не найдено названий колонок, поэтому она считается данными. Выберите нужные
                    колонки вручную — номера соответствуют порядку столбцов в файле (с 1).
                  </p>
                )}
                <div className="mapping-grid">
                  {MAPPING_FIELDS.map((f) => (
                    <div className="field field--compact" key={f.key}>
                      <label className="field__label" htmlFor={`imp-map-${f.key}`}>
                        {f.label}
                        {f.required ? ' *' : ''}
                      </label>
                      <select
                        id={`imp-map-${f.key}`}
                        className="input select"
                        value={mapping[f.key] === null ? '' : String(mapping[f.key])}
                        onChange={(e) => setMappingField(f.key, e.target.value)}
                        disabled={importing}
                        aria-required={f.required}
                      >
                        <option value="">{f.required ? '— выберите колонку —' : '— не выбрано —'}</option>
                        {Array.from({ length: table.columnCount }, (_, i) => (
                          <option key={i} value={String(i)}>
                            {columnLabel(i)}
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
                {mappingError && (
                  <div className="banner banner--info" role="status">
                    {mappingError}
                  </div>
                )}
              </section>

              <section className="import-step" aria-labelledby="imp-opts-title">
                <h3 id="imp-opts-title" className="import-step__title">
                  <span className="step-num">3</span> Параметры импорта
                </h3>
                <div className="mapping-grid">
                  <div className="field field--compact">
                    <label className="field__label" htmlFor="imp-account">
                      Счёт
                    </label>
                    <select
                      id="imp-account"
                      className="input select"
                      value={accountId}
                      onChange={(e) => setAccountId(e.target.value)}
                      disabled={importing}
                    >
                      <option value="">Без счёта</option>
                      {activeAccounts.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field field--compact">
                    <label className="field__label" htmlFor="imp-default-category">
                      Категория по умолчанию
                    </label>
                    <select
                      id="imp-default-category"
                      className="input select"
                      value={defaultCategoryId}
                      onChange={(e) => setDefaultCategoryId(e.target.value)}
                      disabled={importing}
                    >
                      <option value="">— не выбрана —</option>
                      <optgroup label="Расходы">
                        {expenseCategories.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </optgroup>
                      <optgroup label="Доходы">
                        {incomeCategories.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </optgroup>
                    </select>
                    <div className="field__hint">
                      Применяется, если в файле нет категории или она не найдена. Неподходящая по типу категория
                      игнорируется.
                    </div>
                  </div>
                </div>

                <fieldset className="radio-group">
                  <legend className="field__label">Правило определения типа</legend>
                  <label className="radio">
                    <input
                      type="radio"
                      name="import-type-rule"
                      checked={typeRule === 'sign'}
                      onChange={() => setTypeRule('sign')}
                      disabled={importing}
                    />
                    <span>
                      По знаку суммы: минус — расход, плюс — доход{' '}
                      <span className="muted">(по умолчанию)</span>
                    </span>
                  </label>
                  <label className="radio">
                    <input
                      type="radio"
                      name="import-type-rule"
                      checked={typeRule === 'all-expenses'}
                      onChange={() => setTypeRule('all-expenses')}
                      disabled={importing}
                    />
                    <span>Все суммы — расходы</span>
                  </label>
                  {mapping.type !== null && (
                    <p className="field__hint">
                      В файле выбрана колонка «Тип»: распознанные значения «Расход»/«Доход» имеют приоритет над
                      правилом.
                    </p>
                  )}
                </fieldset>
              </section>

              <section className="import-step" aria-labelledby="imp-preview-title">
                <h3 id="imp-preview-title" className="import-step__title">
                  <span className="step-num">4</span> Предпросмотр
                </h3>
                {!build ? (
                  <EmptyState
                    title="Выберите обязательные колонки"
                    text="Для предпросмотра укажите колонки с датой и суммой."
                  />
                ) : (
                  <>
                    <div className="import-summary" role="status">
                      <span className="pill pill--ok">К импорту: {build.inserts.length}</span>
                      <span className={`pill${build.errors.length > 0 ? ' pill--warn' : ''}`}>
                        Ошибок: {build.errors.length}
                      </span>
                      {build.skippedEmpty > 0 && <span className="pill">Пустых строк: {build.skippedEmpty}</span>}
                      {reviewCount > 0 && (
                        <span className="pill pill--warn">Требуют проверки: {reviewCount}</span>
                      )}
                    </div>

                    {build.rows.length === 0 ? (
                      <EmptyState
                        title="Нет строк для импорта"
                        text="Проверьте сопоставление колонок и ошибки ниже. Строки с ошибками не импортируются."
                      />
                    ) : (
                      <div className="table-wrap">
                        <table className="table table--preview">
                          <thead>
                            <tr>
                              <th scope="col">Стр.</th>
                              <th scope="col">Дата</th>
                              <th scope="col">Тип</th>
                              <th scope="col" className="num">
                                Сумма
                              </th>
                              <th scope="col">Описание</th>
                              <th scope="col">Категория</th>
                            </tr>
                          </thead>
                          <tbody>
                            {previewRows.map((r) => (
                              <tr key={`${r.rowNumber}-${r.externalId}`}>
                                <td className="muted">{r.rowNumber}</td>
                                <td className="nowrap">{r.date.split('-').reverse().join('.')}</td>
                                <td className="nowrap">
                                  <span className={`type-tag type-tag--${r.type}`}>
                                    {r.type === 'expense' ? 'Расход' : 'Доход'}
                                  </span>
                                </td>
                                <td className="num nowrap">{formatMoney(r.amountMinor)}</td>
                                <td className="preview-desc">{r.description || <span className="muted">—</span>}</td>
                                <td>
                                  {r.categoryName ?? <span className="muted">Без категории</span>}
                                  {r.needsReview && <span className="badge badge--warn">Проверить</span>}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                    {build.rows.length > PREVIEW_ROWS && (
                      <p className="muted small">
                        Показаны первые {PREVIEW_ROWS} из {build.rows.length} строк предпросмотра. Импортированы
                        будут все корректные строки ({build.inserts.length}).
                      </p>
                    )}

                    {build.errors.length > 0 && (
                      <div className="import-errors" role="alert">
                        <div className="import-errors__title">
                          Строки с ошибками не будут импортированы ({build.errors.length}):
                        </div>
                        <ul className="error-list">
                          {shownErrors.map((e) => (
                            <li key={`${e.rowNumber}-${e.message}`}>
                              <strong>Строка {e.rowNumber}:</strong> {e.message}
                            </li>
                          ))}
                        </ul>
                        {build.errors.length > shownErrors.length && (
                          <div className="muted small">
                            …и ещё {build.errors.length - shownErrors.length} ошибок.
                          </div>
                        )}
                      </div>
                    )}

                    {importError && <ErrorBanner message={importError} />}
                    <p className="muted small">
                      Повторный импорт того же файла не создаёт дублей. Операции без найденной категории
                      помечаются «Проверить». Импортированные операции можно отредактировать или удалить в
                      списке операций.
                    </p>
                  </>
                )}
              </section>
            </>
          )}
        </>
      )}
    </Modal>
  );
}
