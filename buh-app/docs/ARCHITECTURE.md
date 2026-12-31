# Семейный бухгалтерский учёт — архитектура и контракт MVP

## 1. Цель и рамки MVP

Веб-приложение (устанавливаемая PWA) для учёта семейных финансов. Одна семья, общая база, доступ с iPhone (Safari / «На экран Домой»), Mac и Windows (браузер). Полностью бесплатный стек: GitHub Pages + Supabase Free.

**Входит в MVP:**
- регистрация/вход по email + паролю (Supabase Auth);
- онбординг: создать семью или присоединиться по коду приглашения;
- семья из нескольких участников (владелец + участники), отображение «кто потратил»;
- счета (наличные/карта/банк/другое), категории расходов и доходов (стартовый набор + свои);
- ручной ввод расхода/дохода: сумма, дата, категория, счёт, кто потратил, описание;
- быстрый ввод и шаблоны частых трат (можно просто предзаполнять последние/частые, без отдельной таблицы шаблонов);
- список операций: фильтры по месяцу, типу, категории, участнику, поиск по описанию; редактирование и удаление;
- обзор за месяц: расходы, доходы, баланс, структура расходов по категориям, последние операции;
- отчёты за месяц: по категориям, по участникам, простой график по дням;
- импорт банковской выписки **CSV** (сопоставление колонок, предпросмотр, дедупликация);
- экспорт операций в CSV;
- настройки: семья, код приглашения, участники, счета, категории, выход;
- адаптивный интерфейс на русском, светлая/тёмная тема (auto), установка PWA на iPhone;
- подготовка БД под будущий автоимпорт уведомлений (поля `source`, `external_id`, `raw_text`, `needs_review`), но **без** Edge Function и Shortcuts в MVP.

**Не входит в MVP (следующие этапы):**
- автоимпорт push-уведомлений банков (iOS Shortcuts / iOS 27), SMS/email;
- импорт PDF/XLSX (сначала CSV; формат PDF зависит от банка);
- банковские API, скрейпинг банковских приложений (не делаем из соображений безопасности);
- бюджеты/лимиты, цели накоплений, долги, регулярные платежи, фото чеков, мультивалютность, Push-уведомления, офлайн-синхронизация;
- нативное приложение App Store.

**Рабочая папка:** `buh-app/` в корне проекта. НЕ трогать посторонние файлы в корне (`*.docx`, `*.xlsx`, `connect-guide/`, картинки) — они исключены из git локально.

## 2. Стек и структура

- Frontend: Vite + React + TypeScript, обычный CSS (без UI-библиотек), `@supabase/supabase-js`. Node 22+.
- Backend: Supabase (Postgres, RLS, Auth, RPC). Миграции в `buh-app/supabase/migrations/`.
- Деплой: GitHub Actions → GitHub Pages; `base: './'` в Vite, относительные пути, чтобы работало в подпапке `/<repo>/`. Роутинг не нужен (табы на состоянии), поэтому обход fallback для SPA не требуется.
- Тесты: Vitest для чистых модулей (парсер CSV/сумм/дат, аналитика). Команды: `npm test`, `npm run build`, `npm run dev`.

```
buh-app/
  docs/ARCHITECTURE.md
  supabase/migrations/    (backend agent)
  supabase/README.md      (backend agent: как применить)
  src/                    (frontend agent)
    lib/                  (supabaseClient, types, format, csv, statementImport, analytics)
    components/ pages/
    styles.css
  public/                 (manifest.webmanifest, icons)
  tests/                  (vitest)
  .env.example
  README.md               (запуск/настройка/деплой; заполняет lead/QA)
```

Переменные окружения фронтенда (Vite):
- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_ANON_KEY`

Anon key публичный (защита через RLS), service_role нигде во фронтенде не используется.

## 3. Модель данных (Supabase / Postgres)

Все суммы — целые в копейках: `amount_minor bigint > 0` (никогда не float). Валюта MVP — `RUB` (поле `currency text not null default 'RUB'`). Даты операций — `occurred_on date`. Все таблицы с `family_id`, RLS включён.

### Таблицы

**families**
- `id uuid pk default gen_random_uuid()`
- `name text not null` (1..80)
- `currency text not null default 'RUB'`
- `invite_code text not null unique` (8 символов A-Z0-9)
- `created_by uuid not null references auth.users(id)`
- `created_at timestamptz not null default now()`

**family_members**
- `family_id uuid not null references families(id) on delete cascade`
- `user_id uuid not null references auth.users(id) on delete cascade`
- `display_name text not null` (1..60)
- `role text not null default 'member' check (role in ('owner','member'))`
- `created_at timestamptz not null default now()`
- PK `(family_id, user_id)`, индекс по `user_id`.
- Для одного пользователя в MVP достаточно одной семьи (UI берёт первую), но схема many-to-many допустима.

**accounts**
- `id uuid pk default gen_random_uuid()`
- `family_id uuid not null references families(id) on delete cascade`
- `name text not null`
- `kind text not null default 'card' check (kind in ('cash','card','bank','other'))`
- `archived boolean not null default false`
- `created_at timestamptz not null default now()`

**categories**
- `id uuid pk default gen_random_uuid()`
- `family_id uuid not null references families(id) on delete cascade`
- `name text not null`
- `kind text not null check (kind in ('expense','income'))`
- `color text not null default '#64748b'`
- `sort_order int not null default 0`
- уникальность `(family_id, kind, lower(name))`.

**transactions**
- `id uuid pk default gen_random_uuid()`
- `family_id uuid not null references families(id) on delete cascade`
- `account_id uuid references accounts(id) on delete set null` (nullable)
- `category_id uuid references categories(id) on delete set null` (nullable = «Без категории»)
- `type text not null check (type in ('expense','income'))`
- `amount_minor bigint not null check (amount_minor > 0)`
- `currency text not null default 'RUB'`
- `occurred_on date not null default current_date`
- `description text not null default ''`
- `paid_by uuid references auth.users(id) on delete set null`
- `source text not null default 'manual' check (source in ('manual','csv_import','notification'))`
- `external_id text` (для дедупликации импорта; NULL для ручных)
- `raw_text text` (резерв под автоимпорт)
- `needs_review boolean not null default false`
- `created_by uuid default auth.uid()`
- `created_at timestamptz not null default now()`
- `updated_at timestamptz not null default now()`
- Уникальный индекс `(family_id, source, external_id)` — частичный/обычный (NULL допускаются многократно).
- Индексы: `(family_id, occurred_on desc)`, `(family_id, category_id)`.
- Внешние ключи/триггеры должны гарантировать, что `account_id`/`category_id`/`paid_by` относятся к той же семье (категория также подходит по kind? желательно проверять, но UI не даст выбрать чужой тип; можно не усложнять).

### RLS и безопасность

Включить RLS на всех таблицах. Хелперы `security definer` с `set search_path = public`:
- `is_family_member(family_id uuid) returns boolean` — есть ли `auth.uid()` в `family_members` этой семьи; `grant execute to authenticated`.
- `is_family_owner(family_id uuid) returns boolean`.

Политики:
- `families`: SELECT — участникам (`is_family_member(id)`); UPDATE — владельцу; INSERT/DELETE — нет прямых политик (только через RPC).
- `family_members`: SELECT — участникам семьи; INSERT/UPDATE/DELETE — нет прямых политик (через RPC). (Можно разрешить пользователю менять только свой `display_name` через RPC `update_my_display_name`.)
- `accounts`, `categories`, `transactions`: SELECT/INSERT/UPDATE/DELETE — участникам семьи; для INSERT/UPDATE `with check` проверяет `is_family_member(family_id)`. Нельзя менять `family_id` на чужую (with check не пройдёт).
- `anon` не имеет доступа к таблицам.

### RPC (security definer, `grant execute to authenticated`)

1. `create_family(p_name text, p_display_name text) returns families` (или запись с id/name/invite_code/currency):
   - создаёт семью с уникальным `invite_code` (8 символов A-Z0-9, генерировать в цикле до уникального);
   - вставляет создателя в `family_members` с `role='owner'`, `display_name = trim(p_display_name)`;
   - создаёт счета по умолчанию: «Карта» (`card`) и «Наличные» (`cash`);
   - создаёт категории по умолчанию:
     - расходы: Жильё, Продукты, Транспорт, Здоровье, Дети, Развлечения, Одежда, Связь и интернет, Кафе и рестораны, Подарки, Прочее;
     - доходы: Зарплата, Премия, Подарки, Проценты, Прочее.
   - валидировать непустые name/display_name; вернуть созданную семью.
   - Если у пользователя уже есть семья — можно всё равно создать (UI не предлагает), но RPC не должен падать.
2. `join_family(p_code text, p_display_name text) returns families`:
   - ищет семью по `upper(trim(p_code))`; если нет — exception с понятным сообщением;
   - если уже участник — вернуть семью без дубля;
   - иначе вставить `role='member'`;
   - вернуть семью.
3. `regenerate_invite_code() returns text`: только владелец своей семьи (найти его семью; если несколько — первую, где owner), сгенерировать новый уникальный код, обновить, вернуть.
4. `update_my_display_name(p_name text) returns void` (необязательно, но полезно): обновить display_name текущего пользователя во всех/своей семье.

Ошибки RPC — с русскими/понятными сообщениями, чтобы UI мог показать `error.message`.

## 4. Поведение фронтенда

### Аутентификация и онбординг
- Экран входа: вкладки «Вход» / «Регистрация», email, пароль (мин. 6), кнопка, сообщение об ошибке, индикатор загрузки. После `signUp`:
  - если сессия сразу есть (email confirmation выключен) — идём в онбординг;
  - если сессии нет — показать сообщение «Проверьте почту и подтвердите регистрацию» (или предложить войти, если подтверждение отключено в настройках Supabase).
- После входа: загрузить `family_members` текущего пользователя с вложенной `families(*)`.
  - если семьи нет — онбординг: «Создать семью» (название семьи, ваше имя) / «Присоединиться» (код приглашения, ваше имя) → вызвать RPC → перезагрузить контекст.
- Если RLS/конфиг недоступны — понятный экран ошибки.
- Выход из аккаунта в настройках.

### Контекст приложения
Загружаются: семья, участники (`family_members`), счета, категории, операции за нужный период. Все данные family-scoped через RLS. После мутаций — обновление состояния (можно перезапросом).

### Навигация (без URL-роутера)
- Мобильный нижний таб-бар, десктоп — боковое/верхнее меню: **Обзор**, **Операции**, **Добавить** (акцентная кнопка), **Отчёты**, **Настройки**.
- «Добавить» открывает модалку/шит добавления операции (или отдельный экран на мобильном).
- Импорт CSV — кнопка на экране «Операции» (и пустом состоянии обзора).

### Обзор (Dashboard)
- Выбор месяца: ‹ Месяц Год › (по умолчанию текущий).
- Карточки: Расходы, Доходы, Баланс (доходы − расходы) за месяц.
- Топ категорий расходов: горизонтальные полосы/доли (топ-5 + «Прочее»), суммы.
- Последние 5 операций месяца (или за всё время, если в месяце пусто — показать пустое состояние).
- Кнопки быстрого действия: «Добавить трату», «Импорт выписки».

### Операции
- Переключатель периода: месяц (как в обзоре) или «Все» (ограничить разумно, e.g. 1000 последних).
- Фильтры: тип (все/расходы/доходы), категория, участник, поиск по описанию (клиентская фильтрация).
- Список, сгруппированный по датам, с суммой, категорией, счётом, автором/описанием.
- Клик по операции — редактирование; удаление с подтверждением.
- Кнопка «Импорт CSV» и «Экспорт CSV» (экспортирует текущий отфильтрованный список; формат ниже).

### Добавление/редактирование операции
- Поля: тип (Расход/Доход), сумма (крупное поле, `inputmode="decimal"`, принимает `1234,56`, `1 234.56`), дата (`input type="date"`, по умолчанию сегодня, локальная дата, не UTC-сдвиг), категория (фильтруется по типу; «Без категории» допустима), счёт (select, по умолчанию последний использованный/первый), «Кто потратил» (select участников, по умолчанию текущий пользователь), описание (textarea/input, необязательно).
- Валидация: сумма > 0, дата валидна. Сохранение создаёт запись с `source='manual'`, `amount_minor` целым.
- При редактировании импортированной записи `source` и `external_id` не менять; `needs_review` сбрасывать в false при сохранении.

### Отчёты
- Месяц.
- Итоги: расходы, доходы, баланс.
- Таблица категорий расходов: сумма, доля %, полоса; сортировка по сумме.
- Расходы по участникам (если `paid_by` указан; «Не указано»).
- Простой SVG/CSS бар-чарт по дням месяца (расходы).
- Кнопка «Экспорт CSV».

### Настройки
- Семья: название, код приглашения (кнопка «Скопировать», «Обновить код» — RPC regenerate).
- Участники: имена, роли.
- Счета: добавить (название, вид), переименовать, архивировать/удалить (если есть операции — FK set null; предупреждение).
- Категории: расходные/доходные, добавить (название, цвет из палитры), удалить (операции станут «Без категории»); переименование — по возможности.
- Экспорт CSV, выход из аккаунта.

### PWA/дизайн
- `manifest.webmanifest`: name «Семейный бюджет», short_name «Бюджет», display standalone, start_url `./`, scope `./`, theme_color, background_color, icons 192/512 (png). Иконки сгенерировать (простые, без внешних сервисов); `apple-touch-icon` 180x180.
- `index.html`: viewport с `viewport-fit=cover`, apple-mobile-web-app-capable, apple-mobile-web-app-title, theme-color, favicon, manifest.
- Тёмная/светлая тема через CSS `prefers-color-scheme` + CSS-переменные. Без внешних CDN, шрифтов и картинок (работает при ограниченном доступе к интернету).
- Русские подписи, аккуратные пустые состояния, ошибки, загрузка. Доступность: labels у полей, кнопки с текстом/aria-label, нормальный контраст, тап-зоны ≥44px.
- Стиль: современный минимализм, карточки, радиусы 14–18, максимум контента ~980px на десктопе, на мобильном — одна колонка и фиксированный нижний бар с `env(safe-area-inset-bottom)`.

## 5. CSV: экспорт и импорт

### Экспорт
Колонки: `Дата;Тип;Сумма;Валюта;Категория;Счёт;Кто;Описание;Источник`.
- Кодировка UTF-8 с BOM, разделитель `;`, кавычки по RFC4180, дата `YYYY-MM-DD`, сумма с копейками через запятую (или как удобно Excel RU; главное — импорт должен съесть собственный экспорт).
- Тип: `Расход`/`Доход`; источник: `manual`/`csv_import`/`notification`.

### Импорт CSV (MVP)
- Парсер: поддержка `;`, `,`, `\t` (автоопределение), кавычки, переносы в кавычках, BOM; декодирование UTF-8, при невалидном UTF-8 — fallback `TextDecoder('windows-1251')`.
- После загрузки файла: выбрать колонки (автоопределение по заголовкам + ручные селекты): **Дата\*** (обязательно), **Сумма\*** (обязательно), **Описание** (опционально), **Категория** (опционально), **ID операции** (опционально). Заголовок таблицы: если в первой строке нет распознанных названий — считать первой строкой данные и дать ручной выбор (селекты по номеру колонки). Для MVP достаточно ручного выбора из списка заголовков/колонок.
- Настройки импорта: счёт (select), правило типа: «По знаку суммы: минус — расход, плюс — доход» (по умолчанию) или «Все суммы — расходы»; категория по умолчанию (select, опционально).
- Парсинг сумм: пробелы/nbsp, символы ₽/$/€, `−`, `(123,45)` = отрицательная, `1 234,56`, `1,234.56`; в целые копейки без float-ошибок.
- Парсинг дат: `DD.MM.YYYY`, `DD.MM.YY`, `YYYY-MM-DD`, `DD/MM/YYYY`, с временем (отбросить время); вернуть `YYYY-MM-DD`; невалидные строки — в ошибки строк.
- Тип: для правила «по знаку» `amount < 0 → expense`, `amount > 0 → income`, `0 → ошибка строки`.
- Категория: совпадение с существующей категорией семьи по имени (trim + lower, тот же kind); если нет/не указана — `category_id=null`, `needs_review=true`.
- `external_id`: колонка ID, иначе стабильный хэш нормализованных `date|amount_minor|description|balance` (если колонка баланса не выбрана — `date|amount_minor|description`; добавить в маппинг опционально «Баланс» для снижения ложных дублей). Не использовать случайный UUID.
- Дедупликация: `upsert` с `onConflict: 'family_id,source,external_id'`, `ignoreDuplicates: true`, `source='csv_import'`; перед импортом можно показать, сколько строк валидных/ошибочных; после — сколько вставлено/пропущено (или сообщение об успехе). Не падать на дублях.
- Предпросмотр: таблица первых 20–50 строк (дата, тип, сумма, описание, категория), ошибки списком; кнопка «Импортировать N».
- Строки с ошибками не импортируются; пустые строки пропускаются; строки-итоги без даты/суммы — ошибки/пропуск (лучше считать ошибками, но не блокировать остальные).
- Ограничение: колонки «Приход»/«Расход» отдельно — не в MVP (банк-специфичные парсеры добавим по реальным выпискам).

## 6. Тестирование и Definition of Done

- `npm run build` без ошибок TypeScript; `npm test` зелёный.
- Unit-тесты: parseCsv (разделители, кавычки, BOM/1251), parseAmountToMinor, parseDateRu, buildTransactionsFromRows (знак, ошибки, дедуп-ID, категории, правило «все расходы»), analytics (итоги за месяц, по категориям/участникам).
- SQL: миграция применяется на чистом Supabase проекте; RLS не даёт чужой семье читать/писать; RPC create/join работают; повторный join не дублирует; invite_code уникален.
- Ручная проверка: регистрация → создание семьи → приглашение второго пользователя → добавить расход/доход → отчёт → импорт CSV → повторный импорт не дублирует → экспорт → установка на iPhone.
- Деплой на GitHub Pages проверен на `https://<user>.github.io/<repo>/` (относительные пути).

## 7. Процесс и роли

- Лид (я): контракт, координация, ревью, интеграция, деплой, коммуникация с пользователем.
- `backend`: `buh-app/supabase/**`.
- `frontend`: `buh-app/` приложение и тесты, кроме `supabase/**`.
- `qa` (подключается после первой интеграции): независимая проверка, тесты, приёмка.
- Все работают только в `buh-app/`; не трогают файлы корня. Общение через `team_message`, задачи через общий борд. После завершения — отчёт лиду с перечнем файлов и команд проверки.

## 8. Изменения v1.1: базовая валюта BYN, курсы myfin.by, недельные и персональные отчёты

### 8.1 Базовая валюта и мультивалютные операции

- Базовая валюта семьи — **BYN** (белорусский рубль). `families.currency` по умолчанию `'BYN'`; `create_family` создаёт семью в BYN. Все итоги, графики и отчёты считаются по `base_amount_minor` в BYN.
- Поддерживаемые валюты операции: `BYN`, `USD`, `EUR`, `RUB` (`BYN` — базовая, без конвертации).
- В `transactions` добавляются поля:
  - `base_currency text not null default 'BYN' check (base_currency = 'BYN')`
  - `base_amount_minor bigint not null check (base_amount_minor > 0)` — сумма в копейках BYN
  - `exchange_rate numeric(18,8) not null check (exchange_rate > 0)` — BYN за 1 единицу валюты операции
  - `rate_date date not null default current_date` — дата курса
  - `rate_source text not null default 'manual' check (rate_source in ('base','myfin.by','manual'))`
  - `currency` ограничить `('BYN','USD','EUR','RUB')`, default `'BYN'`.
  - Формула: `base_amount_minor = round(amount_minor * exchange_rate)`. Для BYN: `exchange_rate = 1`, `base_amount_minor = amount_minor`, `rate_source = 'base'`. Желательно CHECK-констрейнтом/триггером гарантировать формулу и правило BYN.
  - Миграция существующих данных (продакшена нет): перевести существующие семьи/операции в BYN 1:1 (`base_amount_minor = amount_minor`, `exchange_rate = 1`, `base_currency = 'BYN'`, `rate_source = 'migration'` или `'base'`); новые дефолты — BYN.
  - Импорт CSV: операции считаются в BYN (`currency='BYN'`, `base_*`, `rate=1`, `rate_date=occurred_on`, `rate_source='base'`).
  - При редактировании иностранной операции, если сумма или валюта не изменились — сохранять текущий сохранённый курс; если изменились — пересчитать по актуальному курсу (сегодняшняя дата).

### 8.2 Курсы myfin.by

- Источник: `https://myfin.by/currency/minsk`, блок `course-brief-info--best-courses` (лучшие курсы). Для USD/EUR/RUB: значения «Сдать» (банк покупает валюту — используется для оценки наличной валюты) и «Купить». Для RUB на странице курс за 100 RUB (`multiplier: 100`) → нормализуем к BYN за 1 единицу (делим на 100).
- Таблица `exchange_rates`:
  - `id uuid pk`, `rate_date date not null`, `currency text not null check (currency in ('USD','EUR','RUB'))`, `base_currency text not null default 'BYN'`, `buy_rate numeric(18,8) not null`, `sell_rate numeric(18,8) not null`, `raw_unit integer not null default 1`, `source text not null default 'myfin.by'`, `fetched_at timestamptz not null default now()`, `unique (rate_date, currency, source)`.
  - RLS включён; прямой доступ клиентам не нужен (чтение/запись делает Edge Function через service role). При необходимости можно разрешить SELECT authenticated.
- Edge Function `supabase/functions/rates/index.ts` (Deno, Supabase Edge Functions, JWT-проверка включена):
  - парсит HTML myfin.by с браузерным User-Agent; чистая функция парсинга в `supabase/functions/rates/parse.ts` (тестируемая без Deno API);
  - дата курса — сегодня в `Europe/Minsk` (`YYYY-MM-DD`);
  - кэш: если за сегодня в `exchange_rates` есть запись со свежестью ≤ 15 минут — вернуть из БД; иначе запросить myfin.by (таймаут ~10 с), upsert в БД, вернуть; при ошибке сети/парсинга — вернуть последний сохранённый курс с `stale: true`, если совсем нет данных — HTTP 502 с `{error}`;
  - CORS: `OPTIONS` + `Access-Control-Allow-Origin: *`, методы `POST, OPTIONS`, заголовки `authorization, apikey, x-apikey, content-type, x-client-info`;
  - успешный ответ JSON:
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
    `buy`/`sell` — числа BYN за 1 единицу валюты; `buy` используется для конвертации (сдать валюту).
- Frontend: при загрузке приложения/обновлении страницы вызывает `supabase.functions.invoke('rates')` (нужен access token); кэширует последний ответ в `localStorage` (BYN-операции работают и без курсов); при недоступности показывает предупреждение и дату последнего курса, поля иностранной валюты блокирует, если курса нет; можно добавить кнопку «Обновить курс». В форме операции выбор валюты `BYN/USD/EUR/RUB`, для иностранной — предпросмотр `≈ X BYN по курсу myfin.by на DD.MM.YYYY`. В интерфейсе — компактный блок курсов (сдать) на дашборде/в настройках.
- Отображение: `formatMoney(minor, currency='BYN')`; BYN отображать как `Br`/`BYN` (русские числа), суммы в списках — исходная валюта, для иностранных дополнительно `≈ BYN`; итоги/отчёты — BYN.

### 8.3 Отчёты по участникам и недельный совместный отчёт

- `src/lib/dates.ts`: функции недели (понедельник–воскресенье, локальные даты): `startOfWeekIso(date)`, `endOfWeekIso(date)`, `weekRangeLabel(start,end)` («28 дек 2026 — 3 янв 2027»), `currentWeekRange(now)`, `shiftWeek(start, delta)`.
- `Reports.tsx`: переключатель периода **Неделя / Месяц** (навигация ‹ ›, по умолчанию «Неделя»); переключатель отчёта **Совместный отчёт** + каждый участник семьи (+ «Без автора», если есть операции без `paid_by`). Для выбранного участника — только его итоги/категории/график; для совместного — итоги семьи, категории, разбивка по участникам, график по дням (для недели — 7 дней Пн–Вс).
- Ежедневный график: для месяца — по дням месяца; для недели — 7 столбцов Пн–Вс.
- Итоги и все агрегации в `analytics.ts` — по `base_amount_minor`; экспорт CSV тоже должен корректен для BYN (см. ограничения в DEPLOY/README).
- На дашборде желателен компактный блок «Итоги недели» (расходы/доходы/баланс за текущую неделю) с переходом в отчёт за неделю.
- Тесты: обновить существующие unit/e2e-тесты под BYN/base_amount_minor; добавить тесты конвертации, недельных диапазонов, отчётов по участникам, парсера myfin.by (фикстура HTML), обновить mock Supabase в e2e (поле курсов `functions/v1/rates`).
