-- =============================================================================
-- QA smoke: schema, RLS, RPC, constraints, dedupe (local PostgreSQL 17, mocked auth)
--
-- Run with:  bash tests/sql/run_local_smoke.sh
-- The script runs inside BEGIN ... ROLLBACK: no test data is left behind.
-- All checks act as role `authenticated` with `request.jwt.claims` set, which
-- mirrors how PostgREST calls the database. Any failed check raises an exception
-- with a `FAIL: ...` message and psql exits non-zero (ON_ERROR_STOP=1).
-- =============================================================================

begin;

-- Calls p_sql and asserts that it fails with SQLSTATE p_state.
create function pg_temp.expect_error(p_sql text, p_state text) returns void
language plpgsql as $$
begin
  begin
    execute p_sql;
  exception when others then
    if sqlstate <> p_state then
      raise exception 'FAIL: ожидалась ошибка %, получена % (%) при: %', p_state, sqlstate, sqlerrm, p_sql;
    end if;
    return;
  end;
  raise exception 'FAIL: операция прошла без ошибки, ожидалась %: %', p_state, p_sql;
end;
$$;

do $$
declare
  u1 uuid := '00000000-0000-4000-8000-000000000001';
  u2 uuid := '00000000-0000-4000-8000-000000000002';
  u3 uuid := '00000000-0000-4000-8000-000000000003';
  u4 uuid := '00000000-0000-4000-8000-000000000004';
  u5 uuid := '00000000-0000-4000-8000-000000000005';
  u6 uuid := '00000000-0000-4000-8000-000000000006';

  fa public.families;
  fb public.families;
  fc1 public.families;
  fc2 public.families;
  f5 public.families;
  fam_a uuid;
  fam_b uuid;
  fam_c1 uuid;
  fam_c2 uuid;

  v_code text;
  v_code_a text;
  v_code_a0 text;
  v_code_b0 text;
  v_code_b text;
  v_before text;
  v_after text;

  va uuid;
  vb uuid;
  ca uuid;
  cb uuid;
  v_tmp_acc uuid;
  v_tmp_cat uuid;
  v_tx uuid;
  v_tx2 uuid;
  v_created_by uuid;
  v_ts timestamptz;
  v_big bigint;
  v_bool boolean;

  n integer;
begin
  -- Test users live in the mocked auth.users table (inside this transaction).
  insert into auth.users (id, email) values
    (u1, 'qa-u1@test.local'),
    (u2, 'qa-u2@test.local'),
    (u3, 'qa-u3@test.local'),
    (u4, 'qa-u4@test.local'),
    (u5, 'qa-u5@test.local'),
    (u6, 'qa-u6@test.local');

  -- -------------------------------------------------------------------------
  -- 0. Schema sanity (as superuser, before switching role)
  -- -------------------------------------------------------------------------
  select count(*) into n
  from pg_class c
  join pg_namespace ns on ns.oid = c.relnamespace
  where ns.nspname = 'public'
    and c.relname in ('families', 'family_members', 'accounts', 'categories', 'transactions')
    and c.relrowsecurity;
  if n <> 5 then
    raise exception 'FAIL: RLS включён только на % из 5 таблиц', n;
  end if;

  select count(*) into n
  from pg_policies
  where schemaname = 'public'
    and tablename in ('families', 'family_members', 'accounts', 'categories', 'transactions');
  -- 2 (families: select/update) + 1 (family_members: select) + 4*3 (accounts/categories/transactions)
  if n <> 15 then
    raise exception 'FAIL: политик RLS найдено %, ожидалось 15', n;
  end if;

  -- =========================================================================
  -- 1. Пользователь A: create_family, значения по умолчанию, ограничения
  -- =========================================================================
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', u1, 'role', 'authenticated')::text, true);

  fa := public.create_family('  Семья А (QA)  ', '  Аня  ');
  fam_a := fa.id;
  v_code_a0 := fa.invite_code;

  if fa.id is null or fa.name <> 'Семья А (QA)' or fa.currency <> 'RUB'
     or fa.created_by <> u1 or fa.created_at is null then
    raise exception 'FAIL: create_family вернул некорректную семью: %', fa;
  end if;
  if fa.invite_code !~ '^[A-Z0-9]{8}$' then
    raise exception 'FAIL: invite_code % не соответствует ^[A-Z0-9]{8}$', fa.invite_code;
  end if;

  -- default accounts
  select count(*) into n from public.accounts where family_id = fam_a;
  if n <> 2 then raise exception 'FAIL: счетов по умолчанию %, ожидалось 2', n; end if;
  select count(*) into n from public.accounts where family_id = fam_a and name = 'Карта' and kind = 'card';
  if n <> 1 then raise exception 'FAIL: нет счёта «Карта» (card)'; end if;
  select count(*) into n from public.accounts where family_id = fam_a and name = 'Наличные' and kind = 'cash';
  if n <> 1 then raise exception 'FAIL: нет счёта «Наличные» (cash)'; end if;

  -- default categories: 11 expense + 5 income, exact names per contract
  select count(*) into n from public.categories where family_id = fam_a and kind = 'expense';
  if n <> 11 then raise exception 'FAIL: расходных категорий %, ожидалось 11', n; end if;
  select count(*) into n from public.categories where family_id = fam_a and kind = 'income';
  if n <> 5 then raise exception 'FAIL: доходных категорий %, ожидалось 5', n; end if;
  select count(*) into n from public.categories
   where family_id = fam_a and kind = 'expense'
     and name in ('Жильё', 'Продукты', 'Транспорт', 'Здоровье', 'Дети', 'Развлечения', 'Одежда',
                  'Связь и интернет', 'Кафе и рестораны', 'Подарки', 'Прочее');
  if n <> 11 then raise exception 'FAIL: названия расходных категорий не совпадают с контрактом (%)', n; end if;
  select count(*) into n from public.categories
   where family_id = fam_a and kind = 'income'
     and name in ('Зарплата', 'Премия', 'Подарки', 'Проценты', 'Прочее');
  if n <> 5 then raise exception 'FAIL: названия доходных категорий не совпадают с контрактом (%)', n; end if;

  select count(*) into n from public.family_members
   where family_id = fam_a and user_id = u1 and role = 'owner' and display_name = 'Аня';
  if n <> 1 then raise exception 'FAIL: владелец семьи не создан или имя не обрезано'; end if;

  -- create_family validation
  perform pg_temp.expect_error($q$select public.create_family('   ', 'Аня')$q$, '22023');
  perform pg_temp.expect_error(format($q$select public.create_family(%L, 'Аня')$q$, repeat('я', 81)), '22023');
  perform pg_temp.expect_error($q$select public.create_family('Семья', '   ')$q$, '22023');
  perform pg_temp.expect_error(format($q$select public.create_family('Семья', %L)$q$, repeat('я', 61)), '22023');
  perform pg_temp.expect_error($q$select public.create_family(null, 'Аня')$q$, '22023');
  perform pg_temp.expect_error($q$select public.create_family('Семья', null)$q$, '22023');

  -- helper getters
  select id into va from public.accounts where family_id = fam_a and kind = 'card';
  select id into ca from public.categories where family_id = fam_a and kind = 'expense' and name = 'Продукты';
  select id into cb from public.categories where family_id = fam_a and kind = 'income' and name = 'Зарплата';

  -- insert transaction: defaults + bigint amount
  insert into public.transactions (family_id, account_id, category_id, type, amount_minor, description, paid_by)
  values (fam_a, va, ca, 'expense', 12345, 'Тест A', u1)
  returning id, created_by into v_tx, v_created_by;

  if v_created_by <> u1 then raise exception 'FAIL: created_by по умолчанию = %, ожидалось %', v_created_by, u1; end if;
  select count(*) into n from public.transactions
   where id = v_tx and currency = 'RUB' and source = 'manual' and external_id is null
     and needs_review = false and occurred_on = current_date and account_id = va and category_id = ca;
  if n <> 1 then raise exception 'FAIL: значения по умолчанию операции неверны'; end if;

  -- updated_at trigger overrides client-supplied value
  update public.transactions set description = 'Тест A (изм.)', updated_at = '2000-01-01T00:00:00Z' where id = v_tx
  returning updated_at into v_ts;
  if v_ts <= '2000-01-01T00:00:00Z'::timestamptz then
    raise exception 'FAIL: триггер updated_at не обновил дату (%)', v_ts;
  end if;

  -- bigint (не int4): 5 трлн копеек
  insert into public.transactions (family_id, type, amount_minor) values (fam_a, 'income', 5000000000000)
  returning id into v_tx2;
  select amount_minor into v_big from public.transactions where id = v_tx2;
  if v_big <> 5000000000000 then raise exception 'FAIL: bigint сумма исказилась: %', v_big; end if;
  delete from public.transactions where id = v_tx2;

  -- CHECK / NOT NULL / type errors
  perform pg_temp.expect_error(format($q$insert into public.transactions (family_id, type, amount_minor) values (%L, 'expense', 0)$q$, fam_a), '23514');
  perform pg_temp.expect_error(format($q$insert into public.transactions (family_id, type, amount_minor) values (%L, 'expense', -100)$q$, fam_a), '23514');
  perform pg_temp.expect_error(format($q$insert into public.transactions (family_id, type, amount_minor) values (%L, 'transfer', 100)$q$, fam_a), '23514');
  perform pg_temp.expect_error(format($q$insert into public.transactions (family_id, type, amount_minor, source) values (%L, 'expense', 100, 'foo')$q$, fam_a), '23514');
  perform pg_temp.expect_error(format($q$insert into public.transactions (family_id, type, amount_minor, currency) values (%L, 'expense', 100, 'RUBLES')$q$, fam_a), '23514');
  perform pg_temp.expect_error(format($q$insert into public.transactions (family_id, type, amount_minor, occurred_on) values (%L, 'expense', 100, '2026-02-30')$q$, fam_a), '22008');
  perform pg_temp.expect_error(format($q$insert into public.transactions (family_id, type, amount_minor, description) values (%L, 'expense', 100, null)$q$, fam_a), '23502');
  perform pg_temp.expect_error(format($q$insert into public.transactions (family_id, type, amount_minor) values (%L, 'expense', '123.45')$q$, fam_a), '22P02');

  -- direct INSERT/DELETE on families is not allowed (RPC only)
  perform pg_temp.expect_error(format($q$insert into public.families (name, invite_code, created_by) values ('Хак', 'ZZZZZZZZ', %L)$q$, u1), '42501');
  perform pg_temp.expect_error(format($q$delete from public.families where id = %L$q$, fam_a), '42501');

  -- owner can rename own family; column CHECKs still apply
  update public.families set name = 'Семья А' where id = fam_a;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'FAIL: владелец не смог переименовать семью'; end if;
  perform pg_temp.expect_error(format($q$update public.families set name = '   ' where id = %L$q$, fam_a), '23514');
  perform pg_temp.expect_error(format($q$update public.families set invite_code = 'abcdefgh' where id = %L$q$, fam_a), '23514');
  perform pg_temp.expect_error(format($q$update public.families set name = %L where id = %L$q$, repeat('я', 81), fam_a), '23514');

  -- direct writes to family_members are not allowed
  perform pg_temp.expect_error(format($q$insert into public.family_members (family_id, user_id, display_name) values (%L, %L, 'X')$q$, fam_a, u2), '42501');
  perform pg_temp.expect_error(format($q$update public.family_members set display_name = 'X' where family_id = %L and user_id = %L$q$, fam_a, u1), '42501');
  perform pg_temp.expect_error(format($q$delete from public.family_members where family_id = %L and user_id = %L$q$, fam_a, u1), '42501');

  -- internal helpers are not callable by clients
  perform pg_temp.expect_error($q$select public.generate_invite_code()$q$, '42501');
  perform pg_temp.expect_error($q$select public.set_updated_at()$q$, '42501');
  select public.is_family_member(fam_a) into v_bool;
  if v_bool is not true then raise exception 'FAIL: is_family_member(fam_a) для владельца = %', v_bool; end if;
  select public.is_family_owner(fam_a) into v_bool;
  if v_bool is not true then raise exception 'FAIL: is_family_owner(fam_a) для владельца = %', v_bool; end if;

  -- regenerate_invite_code as owner
  v_code := public.regenerate_invite_code();
  if v_code !~ '^[A-Z0-9]{8}$' then raise exception 'FAIL: regenerate вернул %', v_code; end if;
  v_code_a := v_code;
  select invite_code into v_before from public.families where id = fam_a;
  if v_before <> v_code_a then raise exception 'FAIL: regenerate не сохранил новый код в семьях'; end if;

  -- -------------------------------------------------------------------------
  -- 1b. Дедупликация импорта (PostgREST-эквивалент upsert + ignoreDuplicates)
  -- -------------------------------------------------------------------------
  insert into public.transactions (family_id, type, amount_minor, source, external_id)
  values (fam_a, 'expense', 1000, 'csv_import', 'ext-1');

  with ins as (
    insert into public.transactions (family_id, type, amount_minor, source, external_id)
    values (fam_a, 'expense', 2000, 'csv_import', 'ext-1'),   -- дубль существующей
           (fam_a, 'expense', 3000, 'csv_import', 'ext-2'),
           (fam_a, 'expense', 3001, 'csv_import', 'ext-2'),   -- дубль внутри пачки
           (fam_a, 'income',  4000, 'csv_import', 'ext-3')
    on conflict (family_id, source, external_id) do nothing
    returning 1
  )
  select count(*) into n from ins;
  if n <> 2 then raise exception 'FAIL: upsert (ignore duplicates) вставил % строк, ожидалось 2', n; end if;

  -- повторный импорт той же пачки → 0 вставок
  with ins as (
    insert into public.transactions (family_id, type, amount_minor, source, external_id)
    values (fam_a, 'expense', 2000, 'csv_import', 'ext-1'),
           (fam_a, 'expense', 3000, 'csv_import', 'ext-2'),
           (fam_a, 'income',  4000, 'csv_import', 'ext-3')
    on conflict (family_id, source, external_id) do nothing
    returning 1
  )
  select count(*) into n from ins;
  if n <> 0 then raise exception 'FAIL: повторный upsert вставил % строк, ожидалось 0', n; end if;

  select count(*) into n from public.transactions
   where family_id = fam_a and source = 'csv_import' and external_id in ('ext-1', 'ext-2', 'ext-3');
  if n <> 3 then raise exception 'FAIL: csv_import строк с ext-1..3 = %, ожидалось 3', n; end if;

  -- ручные операции с external_id IS NULL не конфликтуют между собой
  insert into public.transactions (family_id, type, amount_minor) values (fam_a, 'expense', 11), (fam_a, 'expense', 22);
  -- тот же external_id в другом source допустим
  insert into public.transactions (family_id, type, amount_minor, source, external_id)
  values (fam_a, 'expense', 111, 'manual', 'ext-1');
  select count(*) into n from public.transactions where family_id = fam_a and external_id is null;
  if n <> 3 then raise exception 'FAIL: ручных операций с external_id IS NULL = %, ожидалось 3', n; end if;

  -- =========================================================================
  -- 2. Пользователь B: изоляция до входа, своя семья, join, RLS участника
  -- =========================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', u2, 'role', 'authenticated')::text, true);

  select count(*) into n from public.families;
  if n <> 0 then raise exception 'FAIL: B видит % чужих семей до входа', n; end if;
  select count(*) into n from public.accounts;
  if n <> 0 then raise exception 'FAIL: B видит % чужих счетов', n; end if;
  select count(*) into n from public.categories;
  if n <> 0 then raise exception 'FAIL: B видит % чужих категорий', n; end if;
  select count(*) into n from public.transactions;
  if n <> 0 then raise exception 'FAIL: B видит % чужих операций', n; end if;
  select count(*) into n from public.family_members;
  if n <> 0 then raise exception 'FAIL: B видит % чужих участников', n; end if;
  select count(*) into n from public.families where id = fam_a;
  if n <> 0 then raise exception 'FAIL: B читает семью A по id'; end if;

  perform pg_temp.expect_error(format($q$insert into public.transactions (family_id, type, amount_minor) values (%L, 'expense', 100)$q$, fam_a), '42501');
  perform pg_temp.expect_error(format($q$insert into public.accounts (family_id, name, kind) values (%L, 'Чужой', 'cash')$q$, fam_a), '42501');
  perform pg_temp.expect_error(format($q$insert into public.categories (family_id, name, kind) values (%L, 'Чужая', 'expense')$q$, fam_a), '42501');

  update public.transactions set description = 'hack' where family_id = fam_a;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL: B изменил % чужих операций', n; end if;
  delete from public.transactions where family_id = fam_a;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL: B удалил % чужих операций', n; end if;
  update public.accounts set name = 'hack' where family_id = fam_a;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL: B изменил чужие счета'; end if;
  update public.categories set name = 'hack' where family_id = fam_a;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL: B изменил чужие категории'; end if;

  -- join: ошибки
  perform pg_temp.expect_error($q$select public.join_family('ZZZZZZZZ', 'Боря')$q$, 'P0002');
  perform pg_temp.expect_error($q$select public.join_family('', 'Боря')$q$, '22023');
  perform pg_temp.expect_error($q$select public.join_family('ABCD1234', '   ')$q$, '22023');

  -- своя семья B
  fb := public.create_family('Семья Б (QA)', 'Боря');
  fam_b := fb.id;
  v_code_b0 := fb.invite_code;
  select count(*) into n from public.families;
  if n <> 1 then raise exception 'FAIL: B видит % семей после создания своей (ожидалась 1)', n; end if;
  select count(*) into n from public.accounts where family_id = fam_a;
  if n <> 0 then raise exception 'FAIL: B видит счёт семьи A после создания своей (%)', n; end if;

  -- join по коду в нижнем регистре с пробелами
  fa := public.join_family('  ' || lower(v_code_a) || '  ', '  Боря  ');
  if fa.id <> fam_a then raise exception 'FAIL: join_family вернул не ту семью'; end if;
  select count(*) into n from public.family_members where family_id = fam_a and user_id = u2;
  if n <> 1 then raise exception 'FAIL: B не добавлен в семью A'; end if;
  select count(*) into n from public.family_members where user_id = u2;
  if n <> 2 then raise exception 'FAIL: у B % членств, ожидалось 2', n; end if;
  select count(*) into n from public.family_members
   where family_id = fam_a and user_id = u2 and display_name = 'Боря' and role = 'member';
  if n <> 1 then raise exception 'FAIL: имя/роль B при join неверны'; end if;

  -- повторный join не дублирует и не меняет имя/роль
  fa := public.join_family(v_code_a, 'Другое имя');
  if fa.id <> fam_a then raise exception 'FAIL: повторный join вернул не ту семью'; end if;
  select count(*) into n from public.family_members where family_id = fam_a and user_id = u2;
  if n <> 1 then raise exception 'FAIL: повторный join создал дубль'; end if;
  select count(*) into n from public.family_members
   where family_id = fam_a and user_id = u2 and display_name = 'Боря' and role = 'member';
  if n <> 1 then raise exception 'FAIL: повторный join изменил имя/роль'; end if;

  -- B теперь участник: видит данные семьи A
  select count(*) into n from public.families where id = fam_a;
  if n <> 1 then raise exception 'FAIL: участник не видит семью'; end if;
  select count(*) into n from public.transactions where family_id = fam_a;
  if n < 1 then raise exception 'FAIL: участник не видит операции семьи'; end if;
  select count(*) into n from public.family_members where family_id = fam_a;
  if n <> 2 then raise exception 'FAIL: участник не видит состав семьи (%)', n; end if;

  -- участник может создать операцию в семье A (paid_by = сам участник)
  insert into public.transactions (family_id, type, amount_minor, paid_by)
  values (fam_a, 'expense', 777, u2)
  returning id into v_tx2;
  delete from public.transactions where id = v_tx2;
  update public.accounts set name = 'Карта' where id = va;

  -- но не переименовать семью A
  update public.families set name = 'Взлом' where id = fam_a;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL: не-владелец изменил семью A'; end if;

  -- regenerate у B меняет только его семью B, а не A
  v_code := public.regenerate_invite_code();
  v_code_b := v_code;
  select invite_code into v_after from public.families where id = fam_b;
  if v_after <> v_code or v_after = v_code_b0 then
    raise exception 'FAIL: regenerate не обновил семью B (было %, стало %, вернул %)', v_code_b0, v_after, v_code;
  end if;
  select invite_code into v_after from public.families where id = fam_a;
  if v_after <> v_code_a then raise exception 'FAIL: regenerate B изменил код чужой семьи A'; end if;

  -- межсемейные ссылки запрещены (B — участник обеих семей)
  select id into vb from public.accounts where family_id = fam_b limit 1;
  perform pg_temp.expect_error(format($q$insert into public.transactions (family_id, account_id, type, amount_minor) values (%L, %L, 'expense', 100)$q$, fam_a, vb), '23503');
  perform pg_temp.expect_error(format($q$insert into public.transactions (family_id, category_id, type, amount_minor) select %L, id, 'expense', 100 from public.categories where family_id = %L and kind = 'expense' limit 1$q$, fam_a, fam_b), '23503');
  perform pg_temp.expect_error(format($q$insert into public.transactions (family_id, category_id, type, amount_minor) values (%L, %L, 'income', 100)$q$, fam_a, ca), '23503');
  perform pg_temp.expect_error(format($q$insert into public.transactions (family_id, type, amount_minor, paid_by) values (%L, 'expense', 100, %L)$q$, fam_a, u3), '23503');
  perform pg_temp.expect_error(format($q$insert into public.transactions (family_id, type, amount_minor, paid_by) values (%L, 'expense', 100, gen_random_uuid())$q$, fam_a), '23503');

  perform pg_temp.expect_error(format($q$update public.transactions set account_id = %L where id = %L$q$, vb, v_tx), '23503');
  perform pg_temp.expect_error(format($q$update public.transactions set family_id = %L where id = %L$q$, fam_b, v_tx), '23503');
  perform pg_temp.expect_error(format($q$update public.transactions set type = 'income' where id = %L$q$, v_tx), '23503');
  perform pg_temp.expect_error(format($q$update public.transactions set category_id = %L where id = %L$q$, cb, v_tx), '23503');

  -- корректная смена типа: категория и тип в одном UPDATE
  update public.transactions set category_id = null, type = 'income' where id = v_tx;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'FAIL: корректная смена типа (category_id=null + type) не прошла'; end if;
  -- и обратно: сразу доходная категория + расход
  update public.transactions set category_id = ca, type = 'expense' where id = v_tx;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'FAIL: смена type+category одним UPDATE не прошла'; end if;
  -- type-only при NULL-категории допустим
  update public.transactions set category_id = null where id = v_tx;
  update public.transactions set type = 'income' where id = v_tx;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'FAIL: смена типа без категории не прошла'; end if;
  update public.transactions set type = 'expense', category_id = ca where id = v_tx;

  -- внешние ключи при удалении счёта/категории → SET NULL только нужной колонки
  insert into public.accounts (family_id, name, kind) values (fam_a, 'QA-счёт', 'other') returning id into v_tmp_acc;
  insert into public.categories (family_id, name, kind) values (fam_a, 'QA-категория', 'expense') returning id into v_tmp_cat;
  insert into public.transactions (family_id, account_id, category_id, type, amount_minor, paid_by)
  values (fam_a, v_tmp_acc, v_tmp_cat, 'expense', 555, u2)
  returning id into v_tx2;

  delete from public.accounts where id = v_tmp_acc;
  select count(*) into n from public.transactions
   where id = v_tx2 and account_id is null and category_id = v_tmp_cat and family_id = fam_a;
  if n <> 1 then raise exception 'FAIL: ON DELETE SET NULL для счёта сработал неверно'; end if;

  delete from public.categories where id = v_tmp_cat;
  select count(*) into n from public.transactions
   where id = v_tx2 and category_id is null and account_id is null and family_id = fam_a and paid_by = u2;
  if n <> 1 then raise exception 'FAIL: ON DELETE SET NULL для категории сработал неверно'; end if;

  delete from public.transactions where id = v_tx2;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'FAIL: участник не смог удалить операцию своей семьи'; end if;

  -- уникальность категорий: lower(name) в пределах (family, kind)
  perform pg_temp.expect_error(format($q$insert into public.categories (family_id, name, kind) values (%L, 'продукты', 'expense')$q$, fam_a), '23505');
  perform pg_temp.expect_error(format($q$update public.categories set name = 'премия' where id = %L$q$, cb), '23505');
  insert into public.categories (family_id, name, kind) values (fam_a, 'QA-доход', 'income');
  perform pg_temp.expect_error(format($q$insert into public.categories (family_id, name, kind) values (%L, '   ', 'expense')$q$, fam_a), '23514');
  perform pg_temp.expect_error(format($q$insert into public.categories (family_id, name, kind) values (%L, %L, 'other')$q$, fam_a, repeat('я', 61)), '23514');
  perform pg_temp.expect_error(format($q$insert into public.accounts (family_id, name, kind) values (%L, '   ', 'cash')$q$, fam_a), '23514');
  perform pg_temp.expect_error(format($q$insert into public.accounts (family_id, name, kind) values (%L, 'X', 'crypto')$q$, fam_a), '23514');
  perform pg_temp.expect_error(format($q$insert into public.accounts (family_id, name, kind) values (%L, %L, 'cash')$q$, fam_a, repeat('я', 61)), '23514');

  -- =========================================================================
  -- 3. Пользователь C: две семьи; regenerate выбирает первую по created_at
  -- =========================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', u3, 'role', 'authenticated')::text, true);

  fc1 := public.create_family('Семья В1 (QA)', 'Вася');
  fam_c1 := fc1.id;
  -- состарим членство в первой семье, чтобы порядок выбора был детерминирован
  execute 'reset role';
  update public.family_members set created_at = created_at - interval '1 hour'
   where family_id = fam_c1 and user_id = u3;
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', u3, 'role', 'authenticated')::text, true);

  fc2 := public.create_family('Семья В2 (QA)', 'Вася');
  fam_c2 := fc2.id;
  -- повторное создание семьи (второй вызов) не падает
  if fam_c2 = fam_c1 then raise exception 'FAIL: две семьи получили одинаковый id'; end if;
  if fc2.invite_code = fc1.invite_code then raise exception 'FAIL: две семьи получили одинаковый invite_code'; end if;

  v_code := public.regenerate_invite_code();
  select invite_code into v_after from public.families where id = fam_c1;
  if v_after <> v_code then raise exception 'FAIL: regenerate выбрал не первую семью-владельца'; end if;
  select invite_code into v_after from public.families where id = fam_c2;
  if v_after <> fc2.invite_code then raise exception 'FAIL: regenerate изменил вторую семью-владельца'; end if;

  -- C не участник A/B
  select count(*) into n from public.families where id = fam_a;
  if n <> 0 then raise exception 'FAIL: C видит семью A'; end if;
  perform pg_temp.expect_error(format($q$insert into public.transactions (family_id, type, amount_minor) values (%L, 'expense', 100)$q$, fam_a), '42501');

  -- =========================================================================
  -- 4. Пользователь D: вошёл по новому коду, не владелец; старый код мёртв
  -- =========================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', u4, 'role', 'authenticated')::text, true);

  perform pg_temp.expect_error(format($q$select public.join_family(%L, 'Гена')$q$, v_code_a0), 'P0002');
  perform pg_temp.expect_error(format($q$select public.join_family(%L, 'Гена')$q$, v_code_b0), 'P0002'); -- старый код B после regenerate B
  fa := public.join_family(v_code_a, '  Гена  ');
  if fa.id <> fam_a then raise exception 'FAIL: D вошёл не в ту семью'; end if;
  perform pg_temp.expect_error($q$select public.regenerate_invite_code()$q$, '42501');

  perform public.update_my_display_name('  Гена (изм.)  ');
  select count(*) into n from public.family_members where user_id = u4 and display_name = 'Гена (изм.)';
  if n <> 1 then raise exception 'FAIL: update_my_display_name не обновил имя'; end if;
  perform pg_temp.expect_error($q$select public.update_my_display_name('   ')$q$, '22023');
  perform pg_temp.expect_error(format($q$select public.update_my_display_name(%L)$q$, repeat('я', 61)), '22023');
  perform public.update_my_display_name(repeat('я', 60));
  perform public.update_my_display_name('Гена');

  -- =========================================================================
  -- 5. Пользователь E: граничные длины; Пользователь F: без семьи
  -- =========================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', u5, 'role', 'authenticated')::text, true);
  f5 := public.create_family(repeat('я', 80), repeat('я', 60));
  if char_length(f5.name) <> 80 then raise exception 'FAIL: семья с названием 80 символов не создана'; end if;
  perform public.update_my_display_name(repeat('я', 60));

  perform set_config('request.jwt.claims', json_build_object('sub', u6, 'role', 'authenticated')::text, true);
  perform pg_temp.expect_error($q$select public.update_my_display_name('Имя')$q$, 'P0002');
  perform pg_temp.expect_error($q$select public.regenerate_invite_code()$q$, '42501');
  select count(*) into n from public.families;
  if n <> 0 then raise exception 'FAIL: F без семьи видит % семей', n; end if;

  -- =========================================================================
  -- 6. Пользователь A: чужая семья B не видна и не пишется
  -- =========================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', u1, 'role', 'authenticated')::text, true);

  select count(*) into n from public.families where id = fam_b;
  if n <> 0 then raise exception 'FAIL: A видит семью B'; end if;
  select count(*) into n from public.accounts where family_id = fam_b;
  if n <> 0 then raise exception 'FAIL: A видит счета семьи B'; end if;
  select count(*) into n from public.categories where family_id = fam_b;
  if n <> 0 then raise exception 'FAIL: A видит категории семьи B'; end if;
  select count(*) into n from public.transactions where family_id = fam_b;
  if n <> 0 then raise exception 'FAIL: A видит операции семьи B'; end if;
  select count(*) into n from public.family_members where family_id = fam_b;
  if n <> 0 then raise exception 'FAIL: A видит участников семьи B'; end if;

  perform pg_temp.expect_error(format($q$insert into public.transactions (family_id, type, amount_minor) values (%L, 'expense', 100)$q$, fam_b), '42501');
  perform pg_temp.expect_error(format($q$insert into public.accounts (family_id, name, kind) values (%L, 'Чужой', 'cash')$q$, fam_b), '42501');
  perform pg_temp.expect_error(format($q$insert into public.categories (family_id, name, kind) values (%L, 'Чужая', 'expense')$q$, fam_b), '42501');

  update public.families set name = 'Взлом' where id = fam_b;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL: A переименовал семью B'; end if;
  delete from public.accounts where family_id = fam_b;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL: A удалил счета семьи B'; end if;
  delete from public.categories where family_id = fam_b;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL: A удалил категории семьи B'; end if;
  update public.transactions set description = 'hack' where family_id = fam_b;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL: A изменил операции семьи B'; end if;

  -- A видит в семье A трёх участников (A, B, D)
  select count(*) into n from public.family_members where family_id = fam_a;
  if n <> 3 then raise exception 'FAIL: в семье A % участников, ожидалось 3', n; end if;

  -- =========================================================================
  -- 7. anon: нет доступа к таблицам и RPC
  -- =========================================================================
  perform set_config('request.jwt.claims', '', true);
  execute 'set local role anon';
  perform pg_temp.expect_error('select count(*) from public.families', '42501');
  perform pg_temp.expect_error('select count(*) from public.family_members', '42501');
  perform pg_temp.expect_error('select count(*) from public.accounts', '42501');
  perform pg_temp.expect_error('select count(*) from public.categories', '42501');
  perform pg_temp.expect_error('select count(*) from public.transactions', '42501');
  perform pg_temp.expect_error($q$select public.create_family('X', 'Y')$q$, '42501');
  perform pg_temp.expect_error($q$select public.join_family('ABCD1234', 'Y')$q$, '42501');
  perform pg_temp.expect_error($q$select public.regenerate_invite_code()$q$, '42501');
  perform pg_temp.expect_error($q$select public.update_my_display_name('Y')$q$, '42501');
  perform pg_temp.expect_error(format($q$select public.is_family_member(%L)$q$, fam_a), '42501');
  execute 'reset role';

  -- =========================================================================
  -- 8. authenticated без sub (нет входа): auth.uid() IS NULL → пусто/28000
  -- =========================================================================
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', '{}', true);
  select count(*) into n from public.families;
  if n <> 0 then raise exception 'FAIL: без sub видно % семей', n; end if;
  select count(*) into n from public.transactions;
  if n <> 0 then raise exception 'FAIL: без sub видно % операций', n; end if;
  select public.is_family_member(fam_a) into v_bool;
  if v_bool is not false then raise exception 'FAIL: is_family_member без sub = % (ожидалось false)', v_bool; end if;
  perform pg_temp.expect_error($q$select public.create_family('X', 'Y')$q$, '28000');
  perform pg_temp.expect_error($q$select public.join_family('ABCD1234', 'Y')$q$, '28000');
  perform pg_temp.expect_error($q$select public.regenerate_invite_code()$q$, '28000');
  perform pg_temp.expect_error($q$select public.update_my_display_name('Y')$q$, '28000');

  -- =========================================================================
  -- 9. Каскадное удаление семьи (как superuser)
  -- =========================================================================
  execute 'reset role';
  select count(*) into n from public.transactions where family_id = fam_a;
  if n = 0 then raise exception 'FAIL: в семье A нет операций перед проверкой каскада'; end if;

  delete from public.families where id = fam_a;
  select count(*) into n from public.transactions where family_id = fam_a;
  if n <> 0 then raise exception 'FAIL: каскад не удалил операции (%)', n; end if;
  select count(*) into n from public.accounts where family_id = fam_a;
  if n <> 0 then raise exception 'FAIL: каскад не удалил счета (%)', n; end if;
  select count(*) into n from public.categories where family_id = fam_a;
  if n <> 0 then raise exception 'FAIL: каскад не удалил категории (%)', n; end if;
  select count(*) into n from public.family_members where family_id = fam_a;
  if n <> 0 then raise exception 'FAIL: каскад не удалил участников (%)', n; end if;

  -- у семьи B данные на месте
  select count(*) into n from public.families where id = fam_b;
  if n <> 1 then raise exception 'FAIL: удаление семьи A затронуло семью B'; end if;

  raise notice 'OK: все проверки QA SQL smoke пройдены';
exception
  when others then
    -- Сбросить роль, чтобы сообщение об ошибке было читаемым, и пробросить ошибку.
    raise;
end
$$;

rollback;
