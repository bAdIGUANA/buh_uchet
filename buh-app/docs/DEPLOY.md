# Деплой: Supabase + GitHub Pages (бесплатно)

## 1. Supabase (база и вход)

1. Зарегистрируйтесь на https://supabase.com и создайте бесплатный проект (регион ближе к вам, например Frankfurt).
2. В **SQL Editor** выполните содержимое `buh-app/supabase/migrations/20261231000000_init.sql` (подробности и проверки — в `buh-app/supabase/README.md`).
3. В **Project Settings → API** скопируйте:
   - `Project URL` → `VITE_SUPABASE_URL`
   - `anon public key` → `VITE_SUPABASE_ANON_KEY`
   - `service_role` НИКОГДА не вставляйте во фронтенд и GitHub.
4. **Authentication → Providers → Email**: включён. Для простоты можно выключить `Confirm email` (тогда вход сразу после регистрации). Если подтверждение включено, придётся подтверждать почту по ссылке из письма.
5. **Authentication → URL Configuration**: добавьте `Site URL` и `Redirect URLs` вида `https://<username>.github.io/<repo>/`.

Бесплатный проект Supabase засыпает после ~7 дней без активности. Разбудить: зайти в дашборд проекта. Данные при этом сохраняются. Для страховки периодически делайте экспорт CSV в приложении.

## 2. GitHub (код и хостинг PWA)

1. Создайте **публичный** репозиторий на GitHub (на бесплатном тарифе GitHub Pages доступен только для публичных репозиториев). Например, `buh-uchet`. Не добавляйте в репозиторий посторонние файлы из корня рабочей папки — только `buh-app/` и `.github/`.
2. Запушьте код:
   ```sh
   git remote add origin https://github.com/<username>/buh-uchet.git
   git push -u origin main
   ```
3. В репозитории: **Settings → Pages → Build and deployment → Source: GitHub Actions**.
4. **Settings → Secrets and variables → Actions → Variables** (именно Variables, не Secrets — anon key публичный):
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY`
5. Каждый push в `main` запускает `.github/workflows/deploy.yml`: установка зависимостей, тесты, сборка и деплой на `https://<username>.github.io/<repo>/`.
6. Проверьте деплой на Mac/Windows в браузере и на iPhone: Safari → «Поделиться» → «На экран „Домой“». Приложение откроется в полноэкранном режиме как обычное.

## 3. Локальный запуск

```sh
cd buh-app
export PATH="/opt/homebrew/bin:$PATH"
cp .env.example .env.local   # вписать свои Supabase URL и anon key
npm install
npm run dev
```

## 4. Чек-лист приёмки

- [ ] Регистрация первого пользователя → создание семьи → видны счета «Карта»/«Наличные» и стартовые категории.
- [ ] Второй пользователь регистрируется и присоединяется по коду приглашения → видит те же операции.
- [ ] Добавление расхода и дохода, редактирование, удаление.
- [ ] Обзор и отчёты за месяц считают суммы корректно (включая копейки).
- [ ] Импорт CSV: предпросмотр, ошибки строк, импорт; повторный импорт того же файла не создаёт дублей.
- [ ] Экспорт CSV открывается в Excel/Народном и импортируется обратно без потерь.
- [ ] Установка PWA на iPhone, работа в тёмной теме, мобильная навигация.
- [ ] Чужой пользователь (не участник семьи) не видит данные (RLS).
