# Семейный бюджет (BUH_UCHET)

Устанавливаемое веб-приложение (PWA) для семейного учёта расходов и доходов.

- Стек: Vite + React + TypeScript, Supabase (Postgres/Auth/RLS), GitHub Pages.
- Стоимость: 0 ₽ (бесплатные тарифы Supabase Free и GitHub Pages).
- Доступ: iPhone (Safari → «Поделиться» → «На экран „Домой“»), Mac и Windows (браузер).

## Что умеет

- Вход по email/паролю; семья создаётся за минуту или подключается по коду приглашения.
- Общий семейный журнал: счета, категории расходов/доходов, кто потратил.
- Ручной ввод и редактирование операций, фильтры и поиск по операциям; в форме операции можно на ходу добавить свою категорию (кнопка «+ Своя категория»).
- Базовая валюта — белорусский рубль (BYN). Наличные можно вносить в BYN, USD, EUR или RUB: сумма пересчитывается в BYN по лучшему курсу «сдать» с myfin.by, курс и дата курса сохраняются в операции. При открытии приложения курсы обновляются автоматически (Edge Function `rates` с кэшем на 15 минут и резервным последним курсом).
- Учётный месяц начинается 25-го числа: январь — это 25 декабря–24 января, 25 января уже относится к февралю. Границы периода видны в переключателе месяца.
- Отчёты за неделю и месяц: общий отчёт и разбивка по каждому участнику (кто сколько потратил), категории, график по дням.
- Импорт банковской выписки CSV с сопоставлением колонок, предпросмотром и защитой от дублей.
- Экспорт операций в CSV (открывается в Excel и импортируется обратно).
- Устанавливается как приложение на iPhone, работает в светлой и тёмной теме.

## Локальный запуск

Нужен Node.js 22.12+ (проверено на Node 26.15.1).

```sh
cd buh-app
cp .env.example .env.local   # вписать VITE_SUPABASE_URL и VITE_SUPABASE_ANON_KEY
npm install
npm run dev                  # http://localhost:5173
```

Без `.env.local` приложение покажет экран настройки, а не упадёт.

Проверки:

```sh
npm test -- --run            # unit-тесты (Vitest, 8 файлов / 238 тестов)
npm run build                # tsc --noEmit + production-сборка в dist/
npm run preview              # локальный просмотр production-сборки
```

Дополнительные проверки (опционально, см. `docs/QA_V1_1.md`):

```sh
bash tests/sql/run_local_smoke.sh      # RLS/RPC/ограничения на локальном PostgreSQL 17 (mock auth, временная БД)
node tests/e2e/qa-browser-smoke.mjs    # собранное приложение в headless Chrome с mock Supabase (нужен Chrome)
```

Первый запуск SQL-smoke требует локальный PostgreSQL 17 на `PGHOST`/`PGPORT` (по умолчанию — сокет и порт 55432 из QA-окружения; переопределяются переменными `PGHOST`, `PGPORT`, `PG_BIN`). Результаты независимой проверки v1.1, известные ограничения и что ещё нужно проверить на реальном Supabase/iPhone — в [docs/QA_V1_1.md](docs/QA_V1_1.md); отчёты по MVP — [docs/QA_REPORT.md](docs/QA_REPORT.md) и [docs/QA_UI.md](docs/QA_UI.md), по backend — [docs/QA_BACKEND.md](docs/QA_BACKEND.md).

## База данных (Supabase)

1. Создайте бесплатный проект на https://supabase.com.
2. В SQL Editor выполните по порядку:
   - `supabase/migrations/20261231000000_init.sql`
   - `supabase/migrations/20261231120000_multicurrency_rates.sql`
3. Задеплойте Edge Function курсов (нужен [Supabase CLI](https://supabase.com/docs/guides/cli), один раз):
   ```sh
   supabase login
   supabase link --project-ref <project-ref>
   supabase functions deploy rates
   ```
   Отдельные секреты не нужны: `SUPABASE_URL` и `SUPABASE_SERVICE_ROLE_KEY` Edge Runtime подставляет сам. Function вызывает `https://myfin.by/currency/minsk` и кэширует курсы в таблице `exchange_rates`.
4. В **Project Settings → API** возьмите `Project URL` и `anon public key`.
5. В **Authentication → URL Configuration** укажите `Site URL` и `Redirect URLs` (адрес GitHub Pages и `http://localhost:5173/` для локальной разработки). Если включён `Confirm email`, ссылка из письма после подтверждения возвращает в приложение с активной сессией. Для простоты можно выключить `Confirm email` в **Authentication → Providers → Email**.
6. Подробности, проверка RLS/RPC и Edge Function — в [supabase/README.md](supabase/README.md).

`service_role` key никогда не используется во фронтенде. Anon key публичный, доступ ограничен RLS.

## Деплой на GitHub Pages

Пошаговая инструкция — в [docs/DEPLOY.md](docs/DEPLOY.md). Коротко: публичный репозиторий GitHub, Pages → Source: GitHub Actions, Variables `VITE_SUPABASE_URL` и `VITE_SUPABASE_ANON_KEY`, push в `main`.

## Структура

```
buh-app/
  docs/ARCHITECTURE.md   контракт: модель данных, RLS/RPC, экраны, CSV, мультивалютность и отчёты
  docs/DEPLOY.md         настройка Supabase и GitHub Pages
  docs/QA_V1_1.md        отчёт независимой проверки v1.1 (актуальный)
  docs/QA_BACKEND.md     отчёт по SQL/RLS/RPC
  docs/QA_REPORT.md      отчёт независимой проверки MVP + статус исправлений v1.1
  docs/QA_UI.md          отчёт по интерфейсу/PWA (скриншоты удалены по запросу пользователя)
  supabase/              SQL-миграции, Edge Function rates и README по базе
  src/                   React-приложение
    lib/rates.ts         клиент курсов myfin.by (кэш, валидация, пересчёт в BYN)
    lib/useRates.ts      хук загрузки/обновления курсов
    components/RatesBlock.tsx  блок курсов USD/EUR/RUB на Обзоре и в Настройках
  tests/                 unit-тесты (Vitest), tests/sql (SQL-smoke), tests/e2e (браузерный smoke)
  public/                manifest, service worker, иконки
```
