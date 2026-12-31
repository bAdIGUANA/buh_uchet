# Семейный бюджет (BUH_UCHET)

Устанавливаемое веб-приложение (PWA) для семейного учёта расходов и доходов.

- Стек: Vite + React + TypeScript, Supabase (Postgres/Auth/RLS), GitHub Pages.
- Стоимость: 0 ₽ (бесплатные тарифы Supabase Free и GitHub Pages).
- Доступ: iPhone (Safari → «Поделиться» → «На экран „Домой“»), Mac и Windows (браузер).

## Что умеет

- Вход по email/паролю; семья создаётся за минуту или подключается по коду приглашения.
- Общий семейный журнал: счета, категории расходов/доходов, кто потратил.
- Ручной ввод и редактирование операций, фильтры и поиск по операциям.
- Обзор и отчёты за месяц: итоги, категории, участники, график по дням.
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
npm test -- --run            # unit-тесты (Vitest)
npm run build                # tsc --noEmit + production-сборка в dist/
npm run preview              # локальный просмотр production-сборки
```

Дополнительные проверки (опционально, см. `docs/QA_REPORT.md`):

```sh
bash tests/sql/run_local_smoke.sh      # RLS/RPC/ограничения на локальном PostgreSQL 17 (mock auth, временная БД)
node tests/e2e/qa-browser-smoke.mjs    # собранное приложение в headless Chrome с mock Supabase (нужен Chrome)
```

Первый запуск SQL-smoke требует локальный PostgreSQL 17 на `PGHOST`/`PGPORT` (по умолчанию — сокет и порт 55432 из QA-окружения; переопределяются переменными `PGHOST`, `PGPORT`, `PG_BIN`). Результаты независимой проверки, известные ограничения и что ещё нужно проверить на реальном Supabase/iPhone — в [docs/QA_REPORT.md](docs/QA_REPORT.md).

## База данных (Supabase)

1. Создайте бесплатный проект на https://supabase.com.
2. Выполните `supabase/migrations/20261231000000_init.sql` в SQL Editor.
3. В **Project Settings → API** возьмите `Project URL` и `anon public key`.
4. Для простоты можно выключить `Confirm email` в **Authentication → Providers → Email**.
5. Подробности, проверка RLS и RPC — в [supabase/README.md](supabase/README.md).

`service_role` key никогда не используется во фронтенде. Anon key публичный, доступ ограничен RLS.

## Деплой на GitHub Pages

Пошаговая инструкция — в [docs/DEPLOY.md](docs/DEPLOY.md). Коротко: публичный репозиторий GitHub, Pages → Source: GitHub Actions, Variables `VITE_SUPABASE_URL` и `VITE_SUPABASE_ANON_KEY`, push в `main`.

## Структура

```
buh-app/
  docs/ARCHITECTURE.md   контракт MVP: модель данных, RLS/RPC, экраны, CSV
  docs/DEPLOY.md         настройка Supabase и GitHub Pages
  docs/QA_REPORT.md      отчёт независимой проверки
  supabase/              SQL-миграция и README по базе
  src/                   React-приложение
  tests/                 unit-тесты (Vitest), tests/sql (SQL-smoke), tests/e2e (браузерный smoke)
  public/                manifest, service worker, иконки
```
