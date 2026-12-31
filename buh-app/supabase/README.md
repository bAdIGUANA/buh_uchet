# Backend: Supabase для «Семейного бюджета»

Здесь лежат миграции:
- `migrations/20261231000000_init.sql` — базовая схема MVP: таблицы, ограничения,
  индексы, RLS, хелперы и RPC из `docs/ARCHITECTURE.md` (раздел 3);
- `migrations/20261231120000_multicurrency_rates.sql` — v1.1: базовая валюта
  BYN, поля `base_amount_minor`/`exchange_rate`/`rate_date`/`rate_source` в
  `transactions` и таблица `exchange_rates` для Edge Function `rates`
  (`docs/ARCHITECTURE.md`, §8.1–8.2). Применяется **поверх** `init`.

Всё бесплатно: достаточно проекта Supabase на плане Free (Edge Functions
доступны и на Free — см. раздел 10).

## 1. Создание проекта

1. Зайдите на [supabase.com](https://supabase.com) → **New project** (удобно через GitHub).
2. Укажите имя (например, `family-budget`), пароль БД (сохраните его), регион
   ближе к пользователям (для РФ обычно `eu-central-1` / `eu-west-1`) и план **Free**.
3. Подождите 1–2 минуты, пока проект поднимется.

## 2. Применение миграции

### Вариант А — SQL Editor (быстрее всего, без CLI)

1. В проекте откройте **SQL Editor → New query**.
2. Скопируйте туда всё содержимое `migrations/20261231000000_init.sql`.
3. Нажмите **Run**. Должно появиться `Success. No rows returned`.
4. Затем тем же способом выполните `migrations/20261231120000_multicurrency_rates.sql`
   (если база уже на v1.1 — пропустите; повторно `init` на существующей схеме не запускайте).
5. Проверьте: **Table Editor** должен показать таблицы `families`, `family_members`,
   `accounts`, `categories`, `transactions`, `exchange_rates`.

### Вариант Б — Supabase CLI

```bash
npx supabase login
npx supabase link --project-ref <project-ref>      # ref из URL проекта
npx supabase db push                               # применит migrations/*.sql к проекту
```

Локально (нужен Docker): `npx supabase start`, затем `npx supabase db reset` —
поднимет локальный стек и применит миграцию с нуля.

### Вариант В — psql

```bash
psql "postgresql://postgres:<DB_PASSWORD>@db.<project-ref>.supabase.co:5432/postgres" \
  -f migrations/20261231000000_init.sql \
  -f migrations/20261231120000_multicurrency_rates.sql
```

Порядок важен: `20261231120000_multicurrency_rates.sql` — инкрементальная
миграция, она опирается на таблицы из `init`. На существующей базе v1.0
достаточно применить только её.

Миграция рассчитана на **чистый** проект (повторный запуск на уже применённой
схеме упадёт на `create table`). Для чистой переустановки в тестовом проекте
проще создать новый проект или удалить таблицы вручную.

## 3. Настройка Auth

**Authentication → Sign In / Providers → Email**:

- `Enable email provider` — включён;
- `Confirm email`:
  - **выключить** — для быстрого старта и тестов: после `signUp` сразу есть сессия;
  - **включить** — для продакшена: пользователь получает письмо и должен
    подтвердить email (фронтенд показывает «Проверьте почту…»). На бесплатном
    тарифе встроенный SMTP Supabase имеет жёсткие лимиты писем — для семьи из
    2–3 человек этого достаточно; при проблемах с доставкой можно выключить
    подтверждение или подключить свой SMTP.
- Минимальная длина пароля — `6` (Authentication → Providers → Email → Min password length).
- Если подтверждение включено, в **Authentication → URL Configuration** укажите
  `Site URL` и `Redirect URLs` — адрес приложения на GitHub Pages
  (`https://<user>.github.io/<repo>/`).

Для ручных тестов можно создать пользователей без почты:
**Authentication → Users → Add user → Create new user** (включите `Auto Confirm User`).

## 4. URL и anon key

**Project Settings → API** (в новом дашборде — **Project Settings → API Keys**):

- `Project URL` → `VITE_SUPABASE_URL`;
- `anon` / `public` key → `VITE_SUPABASE_ANON_KEY`.

Положите их в `buh-app/.env.local` (не коммитить) и в секреты GitHub Actions
для сборки:

```
VITE_SUPABASE_URL=https://<project-ref>.supabase.co
VITE_SUPABASE_ANON_KEY=<anon public key>
```

`anon` key публичный — безопасность обеспечивается RLS. **`service_role` key
во фронтенде не используется никогда.**

## 5. Что создаётся

Таблицы: `families`, `family_members`, `accounts`, `categories`, `transactions`
(+ `exchange_rates` в v1.1) — колонки и значения по умолчанию совпадают с
контрактом. Суммы — целые копейки (`amount_minor bigint > 0`). В v1.1 базовая
валюта — `BYN` (`families.currency default 'BYN'`), поддержаны валюты операций
`BYN/USD/EUR/RUB`; подробности и проверка — в разделе 10.

Ключевые ограничения:

- `families.invite_code` — `UNIQUE`, формат `^[A-Z0-9]{8}$`;
- `family_members` — PK `(family_id, user_id)`, `role in ('owner','member')`;
- `categories` — уникальность `(family_id, kind, lower(name))`;
- `transactions` — `UNIQUE (family_id, source, external_id)` (обычный, не
  частичный: NULL в `external_id` не конфликтуют между собой, поэтому ручные
  операции с `external_id IS NULL` можно вставлять сколько угодно);
- составные внешние ключи (нужен Postgres 15+, в Supabase он и так):
  - `(family_id, account_id) → accounts(family_id, id) ON DELETE SET NULL (account_id)`;
  - `(family_id, category_id, type) → categories(family_id, id, kind) ON DELETE SET NULL (category_id)`
    — заодно гарантирует, что вид категории совпадает с типом операции;
  - `(family_id, paid_by) → family_members(family_id, user_id) ON DELETE SET NULL (paid_by)`
    — плательщик обязан быть участником этой же семьи;
- `updated_at` в `transactions` обновляется триггером `set_updated_at()` при каждом `UPDATE`.

Индексы: `family_members(user_id)`, `transactions(family_id, occurred_on desc)`,
`transactions(family_id, category_id)`, а также `(family_id, account_id)` и
`(family_id, paid_by)` под составные FK.

### RLS и права

- RLS включён на всех пяти таблицах. `anon` не имеет ни табличных привилегий, ни
  политик; `authenticated` получает только необходимое (см. ниже).
- `families`: `SELECT` — участникам, `UPDATE` — владельцу. Прямых `INSERT`/`DELETE`
  нет: создание только через `create_family`, удаление семьи в MVP не предусмотрено
  (при необходимости — вручную из SQL Editor/дашборда).
- `family_members`: только `SELECT` участникам семьи. Изменения — через RPC
  (`join_family`, `update_my_display_name`).
- `accounts`, `categories`, `transactions`: `SELECT`/`INSERT`/`UPDATE`/`DELETE`
  для участников семьи; `USING` и `WITH CHECK` проверяют `is_family_member(family_id)`,
  поэтому перенести запись в чужую семью нельзя.
- Хелперы `is_family_member(uuid)` и `is_family_owner(uuid)` — `security definer`,
  `stable`, `set search_path = public`, `EXECUTE` только у `authenticated`.
  При отсутствии `auth.uid()` возвращают `false`.
- Все RPC — `security definer`, `set search_path = public`, без динамического SQL,
  `EXECUTE` только у `authenticated` (у `public`/`anon` отозван). Внутри каждой
  RPC проверяется `auth.uid()`, ошибки — на русском языке.

## 6. RPC и формат ответа в supabase-js

| RPC | Аргументы | Возврат SQL | `data` в `supabase.rpc(...)` |
|---|---|---|---|
| `create_family` | `{ p_name, p_display_name }` | `public.families` (одна строка) | **объект** `{ id, name, currency, invite_code, created_by, created_at }` — не массив, `.single()` не нужен |
| `join_family` | `{ p_code, p_display_name }` | `public.families` (одна строка) | **объект** `{ id, name, currency, invite_code, created_by, created_at }` |
| `regenerate_invite_code` | — | `text` | **строка** — новый код (8 символов) |
| `update_my_display_name` | `{ p_name }` | `void` | `null` (успех, если `error === null`) |

```ts
const { data: family, error } = await supabase.rpc('create_family', {
  p_name: 'Семья Ивановых',
  p_display_name: 'Аня',
});
if (error) showError(error.message); // сообщение уже на русском
// family — объект families, family.id, family.invite_code ...
```

Что делает `create_family`: валидирует непустые `name` (1..80) и `display_name`
(1..60) после `trim`, создаёт семью со случайным уникальным кодом (8 символов
`A-Z0-9`, генератор на `gen_random_uuid()` с отбраковкой, коллизия кода
обрабатывается повтором), добавляет создателя владельцем (`role='owner'`),
создаёт счета «Карта» (`card`) и «Наличные» (`cash`) и 16 категорий:
расходы — Жильё, Продукты, Транспорт, Здоровье, Дети, Развлечения, Одежда,
Связь и интернет, Кафе и рестораны, Подарки, Прочее; доходы — Зарплата, Премия,
Подарки, Проценты, Прочее. Если у пользователя уже есть семья — можно создать
ещё одну, RPC не падает (схема many-to-many, UI берёт первую).

`join_family`: код нормализуется `upper(trim(p_code))`, регистр не важен. Если
кода нет — исключение `P0002` «Семья с таким кодом приглашения не найдена»
(текст в `error.message`). Повторный вызов и одновременная гонка не создают
дубль (`INSERT ... ON CONFLICT (family_id, user_id) DO NOTHING`), возвращается
та же семья; уже сохранённое `display_name` не перезаписывается.

`regenerate_invite_code`: только для владельца; если пользователь владелец
нескольких семей — берётся первая по дате вступления (`family_members.created_at`).
Если пользователь нигде не владелец — ошибка `42501`. Старый код сразу
перестаёт работать.

`update_my_display_name`: обновляет имя текущего пользователя во всех его
семьях; пустое/слишком длинное имя — ошибка `22023`.

Коды ошибок (`error.code`): `28000` — нет входа, `22023` — невалидные данные,
`P0002` — не найдено, `42501` — нет прав / RLS, `23503` — нарушение внешнего
ключа, `23505` — нарушение уникальности.

## 7. Важные особенности и ограничения

- **Смена типа операции.** Из-за FK `(family_id, category_id, type) → categories(family_id, id, kind)`
  нельзя поменять `type` у операции, у которой стоит категория другого вида.
  Сначала обнулите `category_id` (или поставьте категорию нового вида) и в том же
  `UPDATE` смените `type`. По той же причине нельзя изменить `kind` у категории,
  на которую ссылаются операции, — сначала переназначьте/обнулите категорию у них.
- **Дедупликация CSV.** Уникальность полная: `(family_id, source, external_id)`
  именно в таком порядке колонок. Для импорта:
  ```ts
  await supabase.from('transactions').upsert(rows, {
    onConflict: 'family_id,source,external_id',
    ignoreDuplicates: true,
  });
  ```
  `rows` должны содержать `family_id`, `source: 'csv_import'` и непустой
  `external_id`. У ручных операций `external_id` = `NULL` — они не конфликтуют.
  У `notification`-записей без `external_id` дедупликации нет (NULL).
- **`paid_by`** ссылается на `family_members(family_id, user_id)`, а не напрямую
  на `auth.users`: плательщиком может быть только участник семьи. Если участника
  удалить из семьи (в MVP RPC выхода нет), `paid_by` станет `NULL`.
- **`families.created_by`** ссылается на `auth.users(id)` без каскада: удалить
  пользователя-создателя семьи через Auth нельзя, пока существует семья
  (сначала удалите семью из SQL Editor).
- **Одна семья на пользователя не форсируется БД** — это правило UI (берёт первую
  запись `family_members`). `update_my_display_name` меняет имя во всех семьях,
  `regenerate_invite_code` — код первой семьи, где пользователь владелец.
- **Владелец может напрямую обновлять `families`** (имя, код и т.д.) — RLS
  разграничивает строки, но не колонки. Для кода приглашения UI использует RPC
  `regenerate_invite_code`.
- **Нет RPC выхода из семьи/удаления участника/удаления семьи** — контрактом MVP
  не предусмотрены; при необходимости делаются отдельной миграцией.
- **`transactions.created_by`** по умолчанию `auth.uid()`; при импорте CSV
  можно не передавать — подставится текущий пользователь.

## 8. Ручная проверка RLS и RPC

### 8.1. Автотест одним блоком (рекомендуется)

1. Создайте в **Authentication → Users → Add user** двух пользователей с
   паролем и включённым `Auto Confirm User`:
   `rls-a@example.com` и `rls-b@example.com`.
2. Вставьте в **SQL Editor** скрипт ниже целиком и нажмите **Run**.

Скрипт выполняется от имени `postgres`, но переключает роль на `authenticated`
и подставляет `request.jwt.claims` как это делает Supabase API, поэтому RLS и
`auth.uid()` работают по-настоящему. Всё обёрнуто в `BEGIN … ROLLBACK`: тестовые
семьи не остаются в базе. Успех = `Success. No rows returned`; при ошибке
появится сообщение `FAIL: …`.

```sql
begin;

do $$
declare
  ua uuid;
  ub uuid;
  fa public.families;
  fb public.families;
  va uuid;   -- счёт семьи А
  ca uuid;   -- категория расходов семьи А
  vb uuid;   -- счёт семьи Б
  code text;
  n integer;
begin
  select id into ua from auth.users where email = 'rls-a@example.com';
  select id into ub from auth.users where email = 'rls-b@example.com';
  if ua is null or ub is null then
    raise exception 'Сначала создайте пользователей rls-a@example.com и rls-b@example.com (Auto Confirm)';
  end if;

  -- Дальше всё как в API: роль authenticated + JWT-claims.
  execute 'set local role authenticated';

  -- ===================== Пользователь A =====================
  perform set_config('request.jwt.claims',
    json_build_object('sub', ua, 'role', 'authenticated')::text, true);

  fa := public.create_family('  Семья А (тест)  ', '  Аня  ');
  if fa.id is null or fa.name <> 'Семья А (тест)' or fa.invite_code !~ '^[A-Z0-9]{8}$' then
    raise exception 'FAIL create_family: %', fa;
  end if;

  select count(*) into n from public.accounts where family_id = fa.id;
  if n <> 2 then raise exception 'FAIL: счетов по умолчанию %, ожидалось 2', n; end if;
  select count(*) into n from public.categories where family_id = fa.id and kind = 'expense';
  if n <> 11 then raise exception 'FAIL: расходных категорий %, ожидалось 11', n; end if;
  select count(*) into n from public.categories where family_id = fa.id and kind = 'income';
  if n <> 5 then raise exception 'FAIL: доходных категорий %, ожидалось 5', n; end if;
  select count(*) into n from public.family_members
    where family_id = fa.id and user_id = ua and role = 'owner' and display_name = 'Аня';
  if n <> 1 then raise exception 'FAIL: владелец не создан'; end if;

  -- Пустые/слишком длинные имена отклоняются
  begin
    perform public.create_family('   ', 'Аня');
    raise exception 'FAIL: create_family принял пустое название';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.create_family('Семья', '');
    raise exception 'FAIL: create_family принял пустое имя';
  exception when invalid_parameter_value then null; end;

  -- A добавляет операцию
  select id into va from public.accounts where family_id = fa.id and kind = 'card';
  select id into ca from public.categories
    where family_id = fa.id and kind = 'expense' and name = 'Продукты';
  insert into public.transactions (family_id, account_id, category_id, type, amount_minor, description, paid_by)
  values (fa.id, va, ca, 'expense', 12345, 'Тест A', ua);
  select count(*) into n from public.transactions where family_id = fa.id;
  if n <> 1 then raise exception 'FAIL: A не видит свою операцию'; end if;

  -- Ограничения суммы и типа
  begin
    insert into public.transactions (family_id, type, amount_minor) values (fa.id, 'expense', 0);
    raise exception 'FAIL: принята сумма 0';
  exception when check_violation then null; end;
  begin
    insert into public.transactions (family_id, type, amount_minor) values (fa.id, 'transfer', 100);
    raise exception 'FAIL: принят недопустимый тип';
  exception when check_violation then null; end;

  -- Прямой INSERT в families запрещён (нет политики)
  begin
    insert into public.families (name, invite_code, created_by)
    values ('Хак', 'AAAAAAAA', ua);
    raise exception 'FAIL: прямой INSERT в families прошёл';
  exception when insufficient_privilege then null; end;

  -- Владелец может переименовать семью и обновить код приглашения
  update public.families set name = 'Семья А' where id = fa.id;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'FAIL: владелец не смог переименовать семью'; end if;
  code := public.regenerate_invite_code();
  if code !~ '^[A-Z0-9]{8}$' then raise exception 'FAIL: regenerate вернул %', code; end if;

  -- ===================== Пользователь B =====================
  perform set_config('request.jwt.claims',
    json_build_object('sub', ub, 'role', 'authenticated')::text, true);

  -- B ещё не в семье A — ничего не видно
  select count(*) into n from public.families where id = fa.id;
  if n <> 0 then raise exception 'FAIL: B видит чужую семью'; end if;
  select count(*) into n from public.accounts where family_id = fa.id;
  if n <> 0 then raise exception 'FAIL: B видит чужие счета'; end if;

  -- B не может писать в чужую семью
  begin
    insert into public.transactions (family_id, type, amount_minor) values (fa.id, 'expense', 100);
    raise exception 'FAIL: B вставил операцию в чужую семью';
  exception when insufficient_privilege then null; end;

  -- Своя семья B (нужна для проверок межсемейных ссылок)
  fb := public.create_family('Семья Б (тест)', 'Боря');

  -- Неверный код
  begin
    perform public.join_family('ZZZZZZZZ', 'Боря');
    raise exception 'FAIL: join с неверным кодом прошёл';
  exception when sqlstate 'P0002' then null; end;

  -- Вход по коду в нижнем регистре; повторный вход не дублирует
  fa := public.join_family(lower(code), 'Боря');
  if fa.id is null then raise exception 'FAIL: join_family не вернул семью'; end if;
  select count(*) into n from public.family_members where family_id = fa.id and user_id = ub;
  if n <> 1 then raise exception 'FAIL: участник не добавлен'; end if;
  select count(*) into n from public.family_members where user_id = ub;
  if n <> 2 then raise exception 'FAIL: ожидалось 2 членства (A и B), получено %', n; end if;
  fa := public.join_family(code, 'Другое имя');
  select count(*) into n from public.family_members where family_id = fa.id and user_id = ub;
  if n <> 1 then raise exception 'FAIL: повторный join создал дубль'; end if;
  select count(*) into n from public.family_members
    where family_id = fa.id and user_id = ub and display_name = 'Боря' and role = 'member';
  if n <> 1 then raise exception 'FAIL: повторный join изменил имя/роль'; end if;

  -- Теперь B — участник и видит данные семьи A
  select count(*) into n from public.families where id = fa.id;
  if n <> 1 then raise exception 'FAIL: участник не видит семью'; end if;
  select count(*) into n from public.transactions where family_id = fa.id;
  if n <> 1 then raise exception 'FAIL: участник не видит операции семьи'; end if;
  select count(*) into n from public.family_members where family_id = fa.id;
  if n <> 2 then raise exception 'FAIL: участник не видит состав семьи'; end if;

  -- B — не владелец семьи A: UPDATE не меняет строку
  update public.families set name = 'Взлом' where id = fa.id;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL: не-владелец изменил семью'; end if;

  -- regenerate у B меняет только его собственную семью B
  code := public.regenerate_invite_code();
  select * into fb from public.families where id = fb.id;
  if fb.invite_code <> code then raise exception 'FAIL: regenerate не обновил семью B'; end if;
  select * into fa from public.families where id = fa.id;

  -- Межсемейные ссылки запрещены (B — участник обеих семей)
  select id into vb from public.accounts where family_id = fb.id limit 1;
  begin
    insert into public.transactions (family_id, account_id, type, amount_minor)
    values (fa.id, vb, 'expense', 100);
    raise exception 'FAIL: принят счёт чужой семьи';
  exception when foreign_key_violation then null; end;

  begin
    insert into public.transactions (family_id, category_id, type, amount_minor)
    values (fa.id, ca, 'income', 100);
    raise exception 'FAIL: принята категория расходов для дохода';
  exception when foreign_key_violation then null; end;

  begin
    insert into public.transactions (family_id, type, amount_minor, paid_by)
    values (fa.id, 'expense', 100, gen_random_uuid());
    raise exception 'FAIL: принят плательщик не из семьи';
  exception when foreign_key_violation then null; end;

  begin
    update public.transactions set account_id = vb where family_id = fa.id;
    raise exception 'FAIL: принят счёт чужой семьи при UPDATE';
  exception when foreign_key_violation then null; end;

  begin
    update public.transactions set family_id = fb.id where family_id = fa.id;
    raise exception 'FAIL: перенос операции в другую семью с чужим счётом прошёл';
  exception when foreign_key_violation then null; end;

  -- Смена типа без смены категории тоже отклоняется
  begin
    update public.transactions set type = 'income' where family_id = fa.id;
    raise exception 'FAIL: тип изменён при категории другого вида';
  exception when foreign_key_violation then null; end;

  -- Корректный UPDATE: сначала категория, потом тип
  update public.transactions set category_id = null, type = 'income' where family_id = fa.id;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'FAIL: корректная смена типа не прошла'; end if;

  -- update_my_display_name меняет имя во всех семьях B
  perform public.update_my_display_name('  Борис  ');
  select count(*) into n from public.family_members
    where user_id = ub and display_name = 'Борис';
  if n <> 2 then raise exception 'FAIL: update_my_display_name обновил % строк, ожидалось 2', n; end if;

  -- A не видит и не может писать в семью B
  perform set_config('request.jwt.claims',
    json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  select count(*) into n from public.families where id = fb.id;
  if n <> 0 then raise exception 'FAIL: A видит семью B'; end if;
  begin
    insert into public.transactions (family_id, type, amount_minor) values (fb.id, 'expense', 100);
    raise exception 'FAIL: A вставил операцию в семью B';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.accounts (family_id, name, kind) values (fb.id, 'Чужой', 'cash');
    raise exception 'FAIL: A создал счёт в семье B';
  exception when insufficient_privilege then null; end;

  -- anon не имеет доступа к таблицам
  execute 'set local role anon';
  begin
    perform count(*) from public.families;
    raise exception 'FAIL: anon читает families';
  exception when insufficient_privilege then null; end;
  begin
    perform count(*) from public.transactions;
    raise exception 'FAIL: anon читает transactions';
  exception when insufficient_privilege then null; end;

  raise notice 'OK: все проверки RLS/RPC пройдены';
  -- Намеренная ошибка, чтобы откатить тестовые данные (ловится ниже).
  raise exception 'ROLLBACK_TEST_DATA' using errcode = 'P0001';
exception
  when sqlstate 'P0001' then
    if sqlerrm <> 'ROLLBACK_TEST_DATA' then
      raise; -- настоящий FAIL или иная ошибка — пробрасываем
    end if;
end
$$;

rollback;
```

> Примечание: `ROLLBACK_TEST_DATA` в конце — намеренный откат всех тестовых
> данных (вместо `ROLLBACK` после `DO`, чтобы роль/claims точно не утекли в
> соединение SQL Editor). Если что-то упало с другим текстом — вы увидите
> `FAIL: …`, а транзакция откатится сама.
> Если в вашей версии SQL Editor `set local role` внутри `DO` вдруг недоступен,
> используйте ручные сниппеты из 8.2.

### 8.2. Ручные проверки по шагам (SQL Editor, от имени пользователя)

UUID пользователей видны в **Authentication → Users**. Каждый сниппет — в
отдельной транзакции с `rollback` (или `commit`, если хотите оставить данные).

```sql
-- Пользователь A: создать семью и посмотреть стартовый набор
begin;
select set_config('request.jwt.claims', '{"sub":"<UUID_A>","role":"authenticated"}', true);
set local role authenticated;
select * from public.create_family('Семья А', 'Аня');   -- запомните invite_code
select name, kind from public.accounts order by name;     -- Карта (card), Наличные (cash)
select kind, count(*) from public.categories group by kind; -- expense 11, income 5
select * from public.family_members;
rollback;
```

```sql
-- Пользователь B: до входа в семью чужие данные не видны
begin;
select set_config('request.jwt.claims', '{"sub":"<UUID_B>","role":"authenticated"}', true);
set local role authenticated;
select count(*) from public.families;      -- 0 (если у B ещё нет своей семьи)
select count(*) from public.transactions;  -- 0
rollback;
```

```sql
-- Пользователь B: неверный код -> ошибка; верный код -> семья; повтор -> без дубля
begin;
select set_config('request.jwt.claims', '{"sub":"<UUID_B>","role":"authenticated"}', true);
set local role authenticated;
select public.join_family('ZZZZZZZZ', 'Боря');                 -- ERROR: Семья с таким кодом приглашения не найдена
select * from public.join_family('<КОД_ИЗ_ШАГА_1>', 'Боря');   -- объект families
select * from public.join_family('<КОД_ИЗ_ШАГА_1>', 'Боря');   -- снова та же семья
select user_id, display_name, role from public.family_members; -- B ровно один раз, role = member
rollback;
```

```sql
-- B (не владелец) не может менять семью A; владелец A может
begin;
select set_config('request.jwt.claims', '{"sub":"<UUID_B>","role":"authenticated"}', true);
set local role authenticated;
update public.families set name = 'Взлом';  -- UPDATE 0
select public.regenerate_invite_code();      -- ERROR 42501, если B не владелец ни одной семьи
rollback;
```

```sql
-- anon не имеет доступа (ожидается ERROR: permission denied for table families)
begin;
set local role anon;
select count(*) from public.families;
rollback;
```

### 8.3. Чек-лист ручной проверки через приложение

- [ ] Регистрация email + пароль; при включённом Confirm email — письмо приходит, после подтверждения вход работает.
- [ ] Онбординг: «Создать семью» → в семье 2 счёта (Карта, Наличные) и 16 категорий (11 расходов, 5 доходов).
- [ ] Код приглашения — 8 символов `A-Z0-9`; кнопка «Обновить код» меняет его, старый код больше не принимается.
- [ ] Второй пользователь входит по коду (можно в нижнем регистре) → видит ту же семью, счета, категории, операции; в списке участников оба, у создателя роль `owner`.
- [ ] Повторный ввод того же кода не создаёт дублей и не ломает вход.
- [ ] Расход/доход создаётся, редактируется, удаляется; после редактирования `updated_at` изменился.
- [ ] Пользователь не из семьи (третий аккаунт без кода) не видит чужих данных и не может их создать (RLS).
- [ ] Нельзя выбрать счёт/категорию/плательщика из другой семьи (если пользователь состоит в двух семьях — через API/консоль это отклонится FK).
- [ ] Импорт CSV: повторный импорт того же файла не дублирует операции (upsert по `family_id,source,external_id`); ручные операции не конфликтуют.
- [ ] Смена типа операции: UI сначала сбрасывает/меняет категорию, затем тип; иначе ошибка FK `23503`.
- [ ] «Выйти» в настройках завершает сессию.

## 9. Что проверено локально, а что нет

В окружении разработки не было `psql`, `supabase` CLI и Docker, поэтому
миграция **не применялась к живому Postgres** — это нужно сделать по разделу 2
и прогнать раздел 8 на реальном проекте Supabase. Статически проверено:

- синтаксис всех DDL/политик/грантов — парсером PostgreSQL (libpg_query через
  `pglast`), 60 инструкций;
- синтаксис всех PL/pgSQL-функций — PL/pgSQL-парсером libpg_query;
- вручную: RLS включён на всех таблицах, у `anon` нет прав, `EXECUTE` на RPC и
  хелперах только у `authenticated`, все `security definer` функции имеют
  фиксированный `search_path`, составные FK соответствуют уникальным ключам.

## 10. v1.1: BYN, мультивалютные операции и Edge Function `rates`

### 10.1 Что меняет миграция `20261231120000_multicurrency_rates.sql`

- `families.currency`: default `'BYN'`, существующие семьи переводятся в `BYN`.
- `transactions.currency`: default `'BYN'`, допустимы только `BYN`, `USD`, `EUR`, `RUB`.
- Новые колонки `transactions`:
  - `base_currency` — всегда `'BYN'` (`CHECK base_currency = 'BYN'`);
  - `base_amount_minor bigint > 0` — сумма в копейках BYN;
  - `exchange_rate numeric(18,8) > 0` — BYN за 1 единицу валюты операции;
  - `rate_date date not null default current_date`;
  - `rate_source text not null default 'manual'`, допустимо `base` / `myfin.by` / `manual`.
- Существующие операции (продакшена нет) переводятся 1:1 в BYN:
  `currency='BYN'`, `base_currency='BYN'`, `base_amount_minor=amount_minor`,
  `exchange_rate=1`, `rate_date=occurred_on`, `rate_source='base'`.
- Формула проверяется CHECK-констрейнтом:
  `base_amount_minor = round(amount_minor * exchange_rate)`.
  Для BYN дополнительно: `exchange_rate = 1`, `base_amount_minor = amount_minor`,
  `rate_source = 'base'`. Триггер `normalize_transaction_base` подставляет эти
  значения для BYN, если колонки не переданы (явно неверные значения отклоняются
  CHECK-ом). Для иностранной валюты `base_amount_minor`, `exchange_rate` и
  `rate_source` обязательны.
- `create_family` не менялся — создаёт семью с `currency='BYN'` через default.
- Новая таблица `public.exchange_rates`: `id`, `rate_date`, `currency`
  (`USD/EUR/RUB`), `base_currency` (`BYN`), `buy_rate`, `sell_rate`
  (`numeric(18,8)`), `raw_unit` (1 или 100), `source` (`myfin.by`),
  `fetched_at`, `UNIQUE (rate_date, currency, source)`. RLS включён, политик нет,
  у `anon`/`authenticated` привилегий нет; `SELECT/INSERT/UPDATE/DELETE` выданы
  только `service_role` (если роль есть в кластере — в Supabase есть).
- Права `authenticated` на `transactions` (SELECT/INSERT/UPDATE/DELETE) не
  менялись — новые колонки доступны через те же табличные гранты.

### 10.2 Edge Function `rates` (курсы myfin.by)

Файлы: `supabase/functions/rates/index.ts` (Deno, `Deno.serve`, supabase-js через
`npm:@supabase/supabase-js@2`) и `supabase/functions/rates/parse.ts` (чистый
парсер без Deno API, тестируется Vitest в `tests/rates.test.ts`).

- Источник: `https://myfin.by/currency/minsk`, блок
  `course-brief-info--best-courses`; для USD/EUR/RUB берутся первые два
  `<span class="accent">` строки валюты: первый — «Сдать» (`buy`), второй —
  «Купить» (`sell`). Для RUB страница котирует за 100 RUB (`raw_unit: 100`),
  значения делятся на 100 (BYN за 1 RUB). Запрос идёт с браузерным
  `User-Agent`, `Accept-Language: ru` и таймаутом 10 с.
- Дата курса — сегодня в `Europe/Minsk` (`YYYY-MM-DD`).
- Кэш в `exchange_rates`: если за сегодня по Минску есть все три валюты со
  свежестью ≤ 15 минут — возвращаются они (`stale: false`); иначе запрос на
  myfin.by, upsert по `(rate_date, currency, source)` и ответ. При ошибке
  сети/парсинга возвращается последний сохранённый полный день с `stale: true`;
  если сохранённых курсов нет — HTTP 502 `{ "error": "..." }`.
- CORS: `OPTIONS` → 204, `Access-Control-Allow-Origin: *`,
  `Access-Control-Allow-Methods: POST, OPTIONS`,
  `Access-Control-Allow-Headers: authorization, apikey, x-apikey, content-type, x-client-info`.
- JWT-проверка включена (Supabase `verify_jwt` по умолчанию `true`) — фронтенд
  вызывает `supabase.functions.invoke('rates')` с access token пользователя.
- Секреты не хранятся в коде: `SUPABASE_URL` и `SUPABASE_SERVICE_ROLE_KEY`
  Edge Runtime подставляет сам; service role используется только внутри функции
  для чтения/записи `exchange_rates`.

Формат успешного ответа:

```json
{
  "base": "BYN",
  "source": "myfin.by",
  "source_url": "https://myfin.by/currency/minsk",
  "date": "2026-12-31",
  "fetched_at": "2026-12-31T10:00:00.000Z",
  "stale": false,
  "rates": {
    "USD": { "buy": 3.028, "sell": 3.039, "raw_unit": 1 },
    "EUR": { "buy": 3.201, "sell": 3.212, "raw_unit": 1 },
    "RUB": { "buy": 0.034713, "sell": 0.03636, "raw_unit": 100 }
  }
}
```

Деплой (из `buh-app/`):

```bash
npx supabase login
npx supabase link --project-ref <project-ref>
npx supabase db push                         # применит обе миграции по порядку
npx supabase functions deploy rates          # verify_jwt = true по умолчанию
```

Локальный запуск (нужен Docker):

```bash
# .env.local / .env для функции: SUPABASE_URL и SUPABASE_SERVICE_ROLE_KEY
npx supabase functions serve rates --env-file .env.local
# проверка (нужен JWT пользователя в Authorization, т.к. verify_jwt=true):
curl -i -X POST http://localhost:54321/functions/v1/rates \
  -H "Authorization: Bearer <USER_ACCESS_TOKEN>" -H "apikey: <ANON_KEY>"
```

`SUPABASE_SERVICE_ROLE_KEY` — секрет: не коммитить, не класть во фронтенд
(`VITE_*`), при локальной проверке хранить только в `.env.local`.

### 10.3 SQL-проверка v1.1 (SQL Editor / psql)

```sql
-- 1) Дефолты и create_family: семья в BYN, операция BYN заполняется триггером.
begin;
select set_config('request.jwt.claim.sub', '<USER_UUID>', true);
set local role authenticated;
select id as family_id, currency from public.create_family('Тест', 'Я') \gset
-- currency должен быть 'BYN'; family_id используется ниже
insert into public.transactions (family_id, type, amount_minor)
values (:'family_id', 'expense', 12345);
select currency, base_currency, amount_minor, base_amount_minor,
       exchange_rate, rate_source
from public.transactions where family_id = :'family_id';
-- ожидается: BYN | BYN | 12345 | 12345 | 1 | base

-- 2) Иностранная валюта: формула base_amount_minor = round(amount_minor * exchange_rate).
insert into public.transactions
  (family_id, type, amount_minor, currency, base_amount_minor, exchange_rate, rate_date, rate_source)
values (:'family_id', 'expense', 10000, 'USD', 30280, 3.028, date '2026-12-31', 'myfin.by');
-- Ошибка CHECK transactions_base_amount_formula_check (ожидаемо):
insert into public.transactions
  (family_id, type, amount_minor, currency, base_amount_minor, exchange_rate, rate_date, rate_source)
values (:'family_id', 'expense', 10000, 'USD', 99999, 3.028, date '2026-12-31', 'myfin.by');

-- 3) exchange_rates: authenticated не имеет доступа (permission denied),
--    service_role/postgres — имеет.
select count(*) from public.exchange_rates;  -- ERROR: permission denied
rollback;
```

```sql
-- 4) От имени service_role/postgres (SQL Editor под postgres):
insert into public.exchange_rates (rate_date, currency, buy_rate, sell_rate, raw_unit)
values (current_date, 'USD', 3.028, 3.039, 1)
on conflict (rate_date, currency, source) do update
  set buy_rate = excluded.buy_rate, sell_rate = excluded.sell_rate,
      raw_unit = excluded.raw_unit, fetched_at = now();
select * from public.exchange_rates order by rate_date desc, currency;
```

### 10.4 Что проверено локально, а что нет (v1.1)

- Миграция проверена на PostgreSQL 17 (локальный кластер, mock `auth`):
  применение поверх `init` с существующими RUB-семьями/операциями
  (конвертация в BYN 1:1) и на чистой БД; `create_family` возвращает `BYN`;
  вставка BYN (по умолчанию и явно), USD и RUB от `authenticated` с корректной
  формулой; отклонение неверной формулы, неверных BYN-правил, неподдерживаемой
  валюты, `base_currency <> 'BYN'`, неизвестного `rate_source`; `UPDATE` с
  пересчётом; `authenticated` не читает и не пишет `exchange_rates`;
  `service_role` — читает/пишет.
- Парсер `parse.ts` проверен Vitest на фикстуре и на реальном сохранённом HTML
  `https://myfin.by/currency/minsk` (2026-12-31): USD 3.028 / 3.039,
  EUR 3.201 / 3.212, RUB 3.4713 / 3.636 за 100 → 0.034713 / 0.03636 за 1.
- **Не проверено локально:** запуск Edge Function в Deno/Supabase Runtime
  (в окружении нет Docker/Deno/Supabase CLI), реальный вызов
  `functions/v1/rates` с JWT, сетевой доступ к myfin.by из Supabase (регион
  функции), фактический upsert через supabase-js и поведение CORS в браузере.
  Это нужно проверить после деплоя на реальном проекте Supabase.
