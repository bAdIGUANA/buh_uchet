# QA backend: независимая проверка SQL / RLS / RPC

Дата: 2026-12-31. Проверяющий: `qa-backend` (независимо от `qa`).
Проверяемая миграция: `supabase/migrations/20261231000000_init.sql` (коммит `53a7fea`).
Контракт: `docs/ARCHITECTURE.md`. Инструкция: `supabase/README.md`.

## 1. Как воспроизвести

```bash
cd buh-app
bash tests/sql/qa_backend_run.sh
```

Скрипт создаёт одноразовую БД `qa_backend_$$` на локальном PostgreSQL 17
(порт 55432, сокет `/private/var/folders/g1/f5nbbd5s44n3jfsmx36m5jbw0000gn/T/opencode`),
эмулирует `auth`-схему и **дефолтные привилегии Supabase** (`alter default
privileges ... grant all on tables/functions/sequences to anon, authenticated`
для роли `postgres` — чтобы `REVOKE` в миграции реально проверялись), применяет
миграцию с `ON_ERROR_STOP=1` (и отдельно с `-1`/без `-1`), гоняет
`tests/sql/qa_backend_rls.sql`, затем проверяет, что повторное применение
миграции ожидаемо падает с `already exists`, и удаляет БД.

Свои файлы (не пересекаются с файлами `qa`):
- `tests/sql/qa_backend_run.sh`
- `tests/sql/qa_backend_auth_mock.sql`
- `tests/sql/qa_backend_rls.sql`

Результат последнего прогона: `EXIT=0`, `OK: all qa_backend checks passed`,
`OK: migration re-run rejected as documented (already exists)`,
`OK: migration applies cleanly on fresh DB (with and without --single-transaction)`.
Одноразовые БД после прогона не остаются.

## 2. Итоговый вердикт

**Критических и высоких проблем безопасности не найдено.** Ядро модели
безопасности работает как заявлено: RLS включён на всех 5 таблицах, изоляция
семей подтверждена на чтении и записи, прямые записи в `families`/
`family_members` закрыты, `anon` без прав, `PUBLIC` без грантов, `security
definer` функции имеют зафиксированный `search_path` и явные ACL, составные FK
не дают межсемейных ссылок и проверяют вид категории, дедупликация upsert
работает (включая дубли внутри одной пачки), `updated_at` перезаписывается
триггером, `auth.uid() IS NULL` всё закрывает.

Найдены **низкоприоритетные** дефекты валидации/целостности и шероховатости
документации (раздел 4): нестрогая нормализация пробельных символов
(`btrim` режет только пробел), уникальность категорий без trim, возможность
подмены `created_by` участником семьи, отсутствие DB-гарда на
`csv_import` без `external_id`, неограниченный по колонкам `UPDATE families`
владельцем. Ни один из них не даёт доступа к чужой семье и не ломает основной
сценарий; фронтенд от них не страдает (он тримит имена, всегда шлёт
`external_id`, не меняет `created_by`/`family_id`/`source`).

## 3. Чек-лист проверок (pass/fail)

| # | Проверка | Результат |
|---|---|---|
| 1 | Чистое применение миграции с нуля, `ON_ERROR_STOP=1`, в т.ч. при Supabase-подобных default privileges | PASS |
| 2 | Повторное применение миграции падает ожидаемо (`already exists`), как описано в README | PASS (не идемпотентна по дизайну) |
| 3 | RLS включён на 5/5 таблицах; 15 политик (2+1+4×3) | PASS |
| 4 | `anon`: нет SELECT/INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER ни на одной таблице; нет EXECUTE ни на одной функции; RPC/таблицы/хелперы → `42501` | PASS |
| 5 | `PUBLIC` (grantee=0): нет табличных и функциональных грантов (при эмуляции Supabase default privileges) | PASS |
| 6 | `authenticated`: точная матрица грантов (families SELECT/UPDATE; family_members SELECT; accounts/categories/transactions SELECT/INSERT/UPDATE/DELETE; нет TRUNCATE); EXECUTE только на 4 RPC + 2 хелпера; `generate_invite_code`/`set_updated_at` недоступны | PASS |
| 7 | `security definer`: у всех функций в `public` есть фиксированный `search_path`; ACL не NULL (нет дефолтного PUBLIC EXECUTE) | PASS |
| 8 | `create_family`: возвращает корректную строку `families` (trim, RUB, `created_by=auth.uid()`, код `^[A-Z0-9]{8}$`), создаёт владельца, 2 счёта («Карта»/«Наличные»), 16 категорий (11 расходов + 5 доходов) с именами по контракту | PASS |
| 9 | `create_family`: пустые/NULL/слишком длинные name и display_name отклоняются `22023`; границы 80/60 приняты | PASS для пробелов; см. F1 про табы/переводы строк |
| 10 | `join_family`: нормализация `upper(btrim(code))` (нижний регистр + пробелы), ошибки `P0002`/`22023` на неверный/пустой/NULL код, trim display_name, повторный вход не дублирует и не меняет имя/роль | PASS; см. F1 про `\t`/`\n` |
| 11 | `join_family`: гонка/повтор — `ON CONFLICT (family_id, user_id) DO NOTHING`; возвращается та же семья | PASS |
| 12 | `regenerate_invite_code`: только владелец; не-владелец (`member` / без семей) → `42501`; обновляет только свою семью; старый код перестаёт работать; при нескольких семьях-владельцах берётся первая по `created_at` | PASS; см. заметку F9 о равных timestamp |
| 13 | `update_my_display_name`: обновляет имя во всех семьях пользователя; пустое/NULL/61+ → `22023`; без семей → `P0002` | PASS |
| 14 | Прямые записи: INSERT/DELETE `families` → `42501`; INSERT/UPDATE/DELETE `family_members` (включая попытку `role='owner'`) → `42501`; TRUNCATE → `42501` | PASS |
| 15 | `families` UPDATE: владелец может переименовать; CHECK-и (имя/формат кода) работают; смена `id` блокируется `WITH CHECK` (`42501`); не-владелец/чужой → 0 строк | PASS |
| 16 | Изоляция семей (SELECT): чужой пользователь видит 0 строк во всех 5 таблицах; участник видит только свои семьи; вложенный select `family_members + families(*)` совместим с политиками | PASS |
| 17 | Изоляция семей (запись): INSERT в чужую семью → `42501` (в т.ч. `ON CONFLICT DO NOTHING`); UPDATE/DELETE чужих строк → 0 строк; перенос `family_id` в чужую семью → `42501` | PASS |
| 18 | FK межсемейные (INSERT и UPDATE): чужой `account_id`, чужая `category_id`, категория не того `kind`, `paid_by` не участник семьи / случайный uuid → `23503` | PASS |
| 19 | Смена `type` при категории другого вида → `23503`; `category_id=NULL + type` одним UPDATE и `category+type` одним UPDATE работают | PASS |
| 20 | Удаление счёта/категории участником: `ON DELETE SET NULL` обнуляет только свою колонку, `family_id`/остальные ссылки сохраняются, `updated_at` обновляется | PASS |
| 21 | Дедупликация: `UNIQUE (family_id, source, external_id)` в нужном порядке; batch-вставка с `ON CONFLICT DO NOTHING` (4 строки, 2 дубля) вставляет 2; повторно 0; `RETURNING` возвращает только вставленные; NULL `external_id` не конфликтуют; тот же `external_id` в другом `source` допустим; прямой дубль → `23505` | PASS; см. F4 про `csv_import` с NULL |
| 22 | `updated_at`: триггер BEFORE UPDATE перезаписывает клиентское значение `now()`; `created_by` по умолчанию = `auth.uid()` | PASS |
| 23 | CHECK/типы: `amount_minor > 0`, bigint max, выход за bigint → `22003`, дробная строка → `22P02`, плохой `type`/`source`/`currency` → `23514`, плохая дата → `22008`, NULL description → `23502` | PASS |
| 24 | `authenticated` без `sub`/claims: `auth.uid() IS NULL`; SELECT → 0 строк; хелперы возвращают `false` (не NULL); RPC → `28000` | PASS |
| 25 | Каскады (superuser): удаление семьи чистит `transactions`/`accounts`/`categories`/`family_members`, не трогает другие семьи; удаление auth-пользователя-участника чистит членство и обнуляет `paid_by`; удаление создателя семьи ограничено FK `23503` (как в README) | PASS |
| 26 | Сверка SQL/README с `ARCHITECTURE.md` | В основном PASS; расхождения/устаревшие места — раздел 5 |

## 4. Находки (все Low / Info; критичных и высоких нет)

Воспроизведение всех проб P1–P10: `bash tests/sql/qa_backend_run.sh`
(блок `PROBE P1..P10` в `tests/sql/qa_backend_rls.sql`, секция 16). Для ручного
репро в SQL Editor/psql: `set local role authenticated; select
set_config('request.jwt.claims', '{"sub":"<uuid>","role":"authenticated"}', true);`
далее SQL из находки.

### F1 (Low) — валидация «непустых» имён и нормализация кода режут только пробел

Где: `supabase/migrations/20261231000000_init.sql:14,28,41,54` (CHECK
`char_length(btrim(...))`), `:336-337,344-349` (`create_family`),
`:403-404,410-415` (`join_family`), `:482,487-489` (`update_my_display_name`).
`btrim(x)` без второго аргумента удаляет только ASCII-пробел, но не `\t`,
`\n`, `\r`, NBSP.

Repro (подтверждено, P1/P2/P3/P9):
```sql
select public.create_family(E'\t', 'Таб');          -- создаёт семью с названием из таба
select public.create_family('P2', E'\n');           -- display_name = перевод строки
-- join_family(E'\t' || '<валидный_код>' || E'\n', 'X') -> P0002, хотя код валиден
insert into public.categories (family_id, name, kind) values ('<family>', E'\t', 'expense');
```
Ожидалось: имена из одних пробельных символов отклоняются `22023`/`23514`;
код приглашения с обрамляющими `\t`/`\n` нормализуется. Фактически: принимаются
(длина после `btrim` = 1), а код с `\t`/`\n` не находится. На фронтенде не
проявляется (`.trim()` в JS режет все whitespace). Рекомендация: проверять
`name ~ '\S'` или `btrim(name, E' \t\r\n\f\v')` + `CHECK (name = btrim(...))`,
в RPC — `btrim(coalesce(...), E' \t\r\n\f\v')` (или `regexp_replace`).

### F2 (Low) — уникальность категорий обходится пробелами вокруг имени

Где: `supabase/migrations/20261231000000_init.sql:54,63-65` (уникальный индекс
`(family_id, kind, lower(name))` + CHECK `char_length(btrim(name)) >= 1`).
`'  Продукты  '` проходит CHECK и `lower()` не совпадает с `'продукты'`.

Repro (P4): в своей семье
```sql
insert into public.categories (family_id, name, kind) values ('<family>', '  Продукты  ', 'expense');
-- INSERT 0 1, хотя категория «Продукты» уже есть
```
Ожидалось: дубль по имени без учёта регистра отклоняется `23505` (контракт:
уникальность `(family_id, kind, lower(name))`; по смыслу — без пробелов).
Фактически: дубль создаётся. Фронтенд тримит имя перед insert, так что это
API-only edge. Рекомендация: уникальный индекс по
`lower(btrim(name, E' \t\r\n'))` и/или `CHECK (name = btrim(name, ...))`.

### F3 (Low) — `transactions.created_by` можно подменить; `created_at`/`updated_at` задать при INSERT

Где: `supabase/migrations/20261231000000_init.sql:84-86` (`created_by uuid
default auth.uid()` без FK/триггера, `created_at`/`updated_at`), политики
`:245-260` (полный INSERT/UPDATE участнику). Триггер `:141-143` работает
только на UPDATE и не защищает `created_by`.

Repro (P5):
```sql
insert into public.transactions (family_id, type, amount_minor, created_by)
values ('<своя_семья>', 'expense', 1, '<uuid_любого_пользователя>')
returning created_by;  -- принимается
```
Также участник может `UPDATE transactions SET created_by = ...` у любой
операции своей семьи. Ожидалось: автор фиксируется как `auth.uid()` (или
минимум не может быть произвольным/несуществующим uuid). Фактически:
аудит-атрибуция подделывается внутри семьи; на межсемейную изоляцию не влияет
(семья и так общая). Рекомендация: BEFORE INSERT/UPDATE триггер
`new.created_by := auth.uid()` на insert и `new.created_by := old.created_by`
на update (либо отозвать column-level UPDATE). На фронтенде `created_by`
всегда передаётся как текущий пользователь, но для импорта это тоже `userId`.

### F4 (Low) — нет DB-гарантии `external_id` для `csv_import`; NULL/пустой обходят дедупликацию

Где: `supabase/migrations/20261231000000_init.sql:88-93` (обычный UNIQUE
`(family_id, source, external_id)`), README `supabase/README.md:183-193`
(требование «`rows` должны содержать ... непустой `external_id`» — только на
словах).

Repro (P6):
```sql
insert into public.transactions (family_id, type, amount_minor, source, external_id)
values ('<семья>', 'expense', 10, 'csv_import', null),
       ('<семья>', 'expense', 10, 'csv_import', null)
on conflict (family_id, source, external_id) do nothing;
-- вставлены обе строки
```
Ожидалось (по README): строки `csv_import` без `external_id` не проходят или
как минимум это явно задокументировано как ответственность клиента. Фактически:
DB пропускает; при `external_id = ''` наоборот все строки с пустым ID
склеиваются в один ключ и молча пропускаются (`ignoreDuplicates`). Фронтенд
`statementImport.ts:364-366` всегда подставляет `rawId || buildExternalId(...)`
(непустая строка), поэтому UI не затронут. Рекомендация:
`CHECK (source <> 'csv_import' OR nullif(external_id, '') IS NOT NULL)` или
явная пометка в README, что это клиентский инвариант.

### F5 (Low/Info) — `UPDATE families` владельцем не ограничен по колонкам

Где: `supabase/migrations/20261231000000_init.sql:198-201` (политика UPDATE
`using/with check (is_family_owner(id))`), `:285` (`grant select, update on
families`); README `:203-205` предупреждает про отсутствие column-level
ограничений (пример: имя/код).

Repro (P7/P8):
```sql
update public.families set invite_code = 'AAAAAAAA' where id = '<своя_семья>'; -- OK
update public.families set created_by = '<uuid_другого_пользователя>' where id = '<своя_семья>'; -- OK
update public.families set currency = 'xxx' where id = '<своя_семья>'; -- OK (CHECK только длина 3)
```
Последствия: владелец может задать предсказуемый/слабый код приглашения в
обход RPC (README это допускает), а также переназначить `created_by` — после
этого удаление исходного создателя в Auth перестаёт блокироваться, зато
блокируется удаление нового `created_by` (README §7 описывает ограничение
удаления создателя, но не мутацию `created_by`). Плюс unique-индекс по
`invite_code` даёт владельцу оракул существования кода (проверить кандидата
через update своей семьи), но перебор 36^8 практически неосуществим, а
валидный код всё равно даёт вход через `join_family`. Рекомендация:
`revoke update on families from authenticated; grant update (name, currency,
invite_code) on families to authenticated;` (или триггер, запрещающий менять
`id/created_by/created_at`), и/или убрать `invite_code` из прямого UPDATE,
оставив только RPC.

### F6 (Info) — `search_path = public` у security definer функций (defense-in-depth)

Где: `supabase/migrations/20261231000000_init.sql:154,169,296,332,399,436,478`
против `set search_path = ''` у `set_updated_at` (`:133`).
На Supabase по умолчанию `anon`/`authenticated` не имеют `CREATE` на схему
`public`, все таблицы и `auth.uid()` квалифицированы, а `pg_catalog` при
неявном поиске идёт первым — эксплуатируемого вектора нет, и это соответствует
`ARCHITECTURE.md:124`. Но для единообразия и защиты от будущих изменений прав
на схему лучше `set search_path = ''` + полная квалификация (как в
`set_updated_at`) для всех definer-функций.

### F7 (Low, документация) — команда `psql` в README без `ON_ERROR_STOP` и без транзакции

Где: `supabase/README.md:36-41` (Вариант В). `psql ... -f migration.sql` по
умолчанию продолжает выполнение после ошибки и работает в autocommit; при
сбое в середине скрипта (например, конфликт объекта/прав) можно получить
частично применённую схему. На чистой БД и при повторном запуске первая же
ошибка (`create table ... already exists`) останавливает смысл, но формально
скрипт продолжит слать запросы. Рекомендация:
`psql "..." -v ON_ERROR_STOP=1 -1 -f migrations/20261231000000_init.sql`.
Проверено: с `-1` и без `-1` на чистой БД миграция применяется успешно;
повторный запуск с `ON_ERROR_STOP=1` падает на `already exists` (как и описано
в README `:43-45`).

### F8 (Low, документация) — README §9 устарел

Где: `supabase/README.md:534-545` утверждает, что миграция не применялась к
живому Postgres (в окружении не было psql/CLI/Docker). На текущем этапе
миграция применена и проверена на локальном PostgreSQL 17 (этот отчёт +
`tests/sql/`). Стоит обновить раздел, добавив ссылку на `docs/QA_BACKEND.md`
и `tests/sql/qa_backend_run.sh` / `run_local_smoke.sh`, либо убрать устаревшую
оговорку. (Сам README не редактировался — владелец backend.)

### F9 (Info) — `regenerate_invite_code` при равных `created_at` выбирает семью недетерминированно

Где: `supabase/migrations/20261231000000_init.sql:447-452` (`order by
fm.created_at limit 1`). `created_at` по умолчанию `now()` — это время начала
транзакции, поэтому две семьи, созданные одним пользователем в одной
транзакции (batch RPC / SQL Editor), получают одинаковый `created_at`, и
«первая» семья не определена (порядок строк не гарантирован). В обычном
приложении каждый `create_family` — отдельная транзакция (время различается),
и UI создаёт одну семью, так что на практике не проявляется; проверено, что
даже при равных timestamp обновляется ровно одна семья. При желании:
`order by fm.created_at, fm.family_id` или отдельный монотонный счётчик.

## 5. Сверка SQL / README с `ARCHITECTURE.md`

- Структура таблиц, колонок, дефолтов, PK/FK, индексов и RPC совпадает с
  разделом 3 контракта; имена и количество категорий по умолчанию — совпадают.
- Составные FK в миграции строже контракта: `transactions.paid_by` ссылается
  на `family_members(family_id,user_id)` (а не напрямую на `auth.users`),
  `account_id`/`category_id` — на `(family_id,id)` / `(family_id,id,kind)`.
  Это реализует требование контракта (строки 120, 129-131: «должны
  гарантировать, что ... относятся к той же семье», плюс проверка kind) и
  задокументировано в README §5/§7; расхождением не является. Побочный эффект
  (нельзя сменить `type`/`kind` при ссылках) описан в README §7.
- Дополнительные CHECK-и миграции сверх контракта: длина имени счёта/категории
  1..60, `currency` ровно 3 символа, `family_members.display_name` 1..60 (в
  контракте уже есть), `families.name` 1..80 (есть в контракте). Ограничения
  разумные, но в README не перечислены как «дополнительные» — косметика.
- RLS-политики соответствуют контракту (families: SELECT участникам, UPDATE
  владельцу; family_members: только SELECT; accounts/categories/transactions:
  CRUD участникам с `USING`+`WITH CHECK` по `family_id`). `WITH CHECK` не даёт
  перенести запись в чужую семью; перенос между двумя *своими* семьями
  возможен (обе семьи доступны пользователю — не нарушение изоляции).
- RPC и сообщения об ошибках соответствуют контракту (коды `28000`, `22023`,
  `P0002`, `42501`; тексты на русском). `join_family` не перезаписывает
  `display_name` при повторном входе; `create_family` не падает при уже
  существующей семье (many-to-many) — как и разрешает контракт.
- README §6 (формат ответа `supabase.rpc`): `create_family`/`join_family`
  возвращают композитный тип (объект), `regenerate_invite_code` — скаляр
  (строка), `update_my_display_name` — void/null. В фронтенде
  `src/lib/api.ts:103-137` ответы нормализуются и на объект, и на массив
  (`normalizeFamily` / `Array.isArray(data) ? data[0] : data`), так что
  расхождение формы ответа PostgREST не сломает UI. `onConflict:
  'family_id,source,external_id'` в `api.ts:234` точно совпадает с колонками
  и порядком уникального ограничения (проверено по каталогу).
- Фронтенд передаёт `created_by = userId`, `updated_at = new Date()
  .toISOString()` при update (`api.ts:212`), `source: 'manual'`,
  `external_id: null` для ручных операций — совместимо с триггером и
  ограничениями. При импорте `statementImport.ts:364-366` всегда формирует
  непустой `external_id`; `paid_by` выбирается из участников семьи
  (`TransactionModal.tsx:53-54`), что совпадает с составным FK.

## 6. Заметки для проверки на реальном Supabase

1. **Реальный `auth.uid()`/PostgREST.** Локальный тест использует мок
   `auth.uid()` (как в Supabase: `request.jwt.claim.sub`, затем
   `request.jwt.claims->>'sub'`) и `SET LOCAL ROLE authenticated`. На реальном
   проекте стоит прогнать README §8.1 в SQL Editor (или приложение под двумя
   реальными пользователями) — транзакция с `ROLLBACK` оставит БД чистой.
2. **Дефолтные привилегии.** В локальном тесте они эмулированы для
   `postgres`: `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON
   TABLES/FUNCTIONS/SEQUENCES TO anon, authenticated` — миграция всё корректно
   отзывает. На реальном проекте проверить после применения:
   ```sql
   select has_table_privilege('anon','public.transactions','SELECT'); -- false
   select has_table_privilege('authenticated','public.family_members','INSERT'); -- false
   select has_function_privilege('anon','public.create_family(text,text)','EXECUTE'); -- false
   select has_function_privilege('authenticated','public.generate_invite_code()','EXECUTE'); -- false
   select count(*) from pg_policies where schemaname='public'; -- 15
   ```
   Убедиться, что миграцию применяет роль-владелец `postgres` (SQL Editor или
   `supabase db push`), иначе `SECURITY DEFINER` функции и RLS-обход owner'ом
   будут привязаны к другой роли.
3. **Кэш схемы PostgREST.** В конце миграции есть `notify pgrst, 'reload
   schema'`; если после применения через psql RPC ещё не видны, перезагрузить
   схему в Dashboard (Settings → API → Reload schema) или повторить `NOTIFY
   pgrst, 'reload schema'`.
4. **Форма ответа RPC.** Проверить в браузере/консоли, что `create_family` и
   `join_family` возвращают объект семьи (фронтенд устойчив и к массиву), а
   `regenerate_invite_code` — строку; ошибки приходят с русским
   `error.message` и кодами `P0002`/`42501`/`22023`.
5. **Подтверждение email / лимиты писем.** Настройки Auth из README §3
   (Confirm email, min password length 6, Redirect URLs на GitHub Pages)
   нужно проверить на реальном проекте; это не проверяется SQL-тестами.
6. **PostgreSQL 15+.** Миграция использует column-scoped `ON DELETE SET NULL
   (col)` (PG15+) и `gen_random_uuid()`/`uuid_send` (PG13+). На Supabase
   (PG15/17) доступно; проверено на PostgreSQL 17.12.
7. **Удаление пользователей Auth.** Удаление пользователя-создателя семьи
   блокируется FK `families.created_by` (README §7); при необходимости
   удаления аккаунта сначала удалить семью через SQL Editor/service_role.
   Обычный участник удаляется каскадно (`family_members`), его `paid_by`
   обнуляется — проверено.
8. **Что не проверялось локально:** реальный PostgREST/PostgREST schema cache,
   Supabase Auth (signUp/signIn/JWT), RLS через настоящий anon key, Edge
   Functions/Realtime (в MVP нет), производительность под нагрузкой и лимиты
   Free-плана. Для RPC-конкурентности (одновременный `join_family`/`regenerate`)
   проверена логика `ON CONFLICT DO NOTHING`/цикл по `unique_violation`, но не
   стресс-тест.
