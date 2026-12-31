-- =============================================================================
-- QA backend: independent security / edge-case verification
-- Runs after the migration on a throwaway PostgreSQL 17 DB (see qa_backend_run.sh).
-- Whole file is wrapped in BEGIN ... ROLLBACK; all checks run as role
-- `authenticated` with `request.jwt.claims` set (mirrors PostgREST), with
-- explicit role resets for catalog checks and superuser-only cascade tests.
-- =============================================================================

begin;

create schema qa_tmp;
grant usage on schema qa_tmp to authenticated, anon;

create function qa_tmp.expect_error(p_sql text, p_state text) returns void
language plpgsql as $$
begin
  begin
    execute p_sql;
  exception when others then
    if sqlstate <> p_state then
      raise exception 'FAIL: expected SQLSTATE %, got % (%) for: %', p_state, sqlstate, sqlerrm, p_sql;
    end if;
    return;
  end;
  raise exception 'FAIL: statement succeeded, expected SQLSTATE %: %', p_state, p_sql;
end;
$$;
grant execute on function qa_tmp.expect_error(text, text) to authenticated, anon;

-- -----------------------------------------------------------------------------
-- 0. Catalog: RLS, policies, constraints, grants, SECURITY DEFINER hardening
-- -----------------------------------------------------------------------------
do $cat$
declare
  n integer;
  v_text text;
  v_tbl text;
  v_fn text;
  v_list text[] := array[
    'families', 'family_members', 'accounts', 'categories', 'transactions'
  ];
begin
  -- RLS enabled on all 5 tables
  select count(*) into n
  from pg_class c
  join pg_namespace ns on ns.oid = c.relnamespace
  where ns.nspname = 'public'
    and c.relname = any (v_list)
    and c.relkind = 'r'
    and c.relrowsecurity;
  if n <> 5 then raise exception 'FAIL: RLS enabled on % of 5 tables', n; end if;

  -- exactly 15 policies, distributed as expected
  select count(*) into n from pg_policies
   where schemaname = 'public' and tablename = any (v_list);
  if n <> 15 then raise exception 'FAIL: expected 15 policies, found %', n; end if;
  select count(*) into n from pg_policies
   where schemaname = 'public' and tablename = 'families';
  if n <> 2 then raise exception 'FAIL: families policies = % (expected SELECT+UPDATE)', n; end if;
  select count(*) into n from pg_policies
   where schemaname = 'public' and tablename = 'family_members';
  if n <> 1 then raise exception 'FAIL: family_members policies = % (expected SELECT only)', n; end if;
  foreach v_tbl in array array['accounts', 'categories', 'transactions'] loop
    select count(*) into n from pg_policies
     where schemaname = 'public' and tablename = v_tbl;
    if n <> 4 then raise exception 'FAIL: % policies = % (expected 4)', v_tbl, n; end if;
  end loop;

  -- Composite FKs with column-scoped ON DELETE SET NULL (PG15+)
  select pg_get_constraintdef(oid) into v_text from pg_constraint where conname = 'transactions_account_fkey';
  if position('set null (account_id)' in lower(v_text)) = 0 then
    raise exception 'FAIL: account FK not column-scoped SET NULL: %', v_text;
  end if;
  select pg_get_constraintdef(oid) into v_text from pg_constraint where conname = 'transactions_category_fkey';
  if position('set null (category_id)' in lower(v_text)) = 0 then
    raise exception 'FAIL: category FK not column-scoped SET NULL: %', v_text;
  end if;
  select pg_get_constraintdef(oid) into v_text from pg_constraint where conname = 'transactions_paid_by_fkey';
  if position('set null (paid_by)' in lower(v_text)) = 0 then
    raise exception 'FAIL: paid_by FK not column-scoped SET NULL: %', v_text;
  end if;

  -- Dedupe unique constraint column order (PostgREST onConflict string)
  select string_agg(a.attname, ',' order by k.ord) into v_text
  from pg_constraint c
  cross join lateral unnest(c.conkey) with ordinality as k(attnum, ord)
  join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum
  where c.conname = 'transactions_family_source_external_key';
  if v_text is distinct from 'family_id,source,external_id' then
    raise exception 'FAIL: dedupe unique columns = %, expected family_id,source,external_id', v_text;
  end if;

  -- Expected indexes
  select count(*) into n from pg_indexes
   where schemaname = 'public' and tablename = 'transactions'
     and indexname in ('transactions_family_occurred_idx', 'transactions_family_category_idx',
                       'transactions_family_account_idx', 'transactions_family_paid_by_idx');
  if n <> 4 then raise exception 'FAIL: expected 4 transactions indexes, found %', n; end if;
  select count(*) into n from pg_indexes
   where schemaname = 'public' and tablename = 'family_members'
     and indexname = 'family_members_user_id_idx';
  if n <> 1 then raise exception 'FAIL: family_members(user_id) index missing'; end if;

  -- updated_at trigger present and BEFORE UPDATE
  select count(*) into n
  from pg_trigger t
  join pg_class c on c.oid = t.tgrelid
  join pg_namespace ns on ns.oid = c.relnamespace
  where ns.nspname = 'public' and c.relname = 'transactions'
    and t.tgname = 'transactions_set_updated_at'
    and not t.tgisinternal
    and (t.tgtype & 2) = 2; -- BEFORE
  if n <> 1 then raise exception 'FAIL: updated_at trigger missing'; end if;

  -- Every SECURITY DEFINER function in public must pin search_path
  select count(*) into n
  from pg_proc p
  join pg_namespace ns on ns.oid = p.pronamespace
  where ns.nspname = 'public'
    and p.prosecdef
    and not exists (
      select 1 from unnest(coalesce(p.proconfig, array[]::text[])) cfg
      where cfg like 'search_path=%'
    );
  if n <> 0 then raise exception 'FAIL: % SECURITY DEFINER function(s) without fixed search_path', n; end if;

  -- All 8 functions must have explicit ACL (no NULL default = PUBLIC EXECUTE)
  select count(*) into n
  from pg_proc p
  join pg_namespace ns on ns.oid = p.pronamespace
  where ns.nspname = 'public'
    and p.proname in ('set_updated_at', 'is_family_member', 'is_family_owner',
                      'generate_invite_code', 'create_family', 'join_family',
                      'regenerate_invite_code', 'update_my_display_name')
    and p.proacl is null;
  if n <> 0 then raise exception 'FAIL: % function(s) have default NULL ACL (PUBLIC EXECUTE)', n; end if;

  -- No PUBLIC (grantee = 0) table or function privileges
  select count(*) into n
  from pg_class c
  join pg_namespace ns on ns.oid = c.relnamespace
  cross join lateral aclexplode(c.relacl) a
  where ns.nspname = 'public' and c.relname = any (v_list) and a.grantee = 0;
  if n <> 0 then raise exception 'FAIL: PUBLIC has % table privilege grant(s)', n; end if;

  select count(*) into n
  from pg_proc p
  join pg_namespace ns on ns.oid = p.pronamespace
  cross join lateral aclexplode(p.proacl) a
  where ns.nspname = 'public'
    and p.proname in ('set_updated_at', 'is_family_member', 'is_family_owner',
                      'generate_invite_code', 'create_family', 'join_family',
                      'regenerate_invite_code', 'update_my_display_name')
    and a.grantee = 0;
  if n <> 0 then raise exception 'FAIL: PUBLIC has % function privilege grant(s)', n; end if;

  -- anon: zero table privileges
  foreach v_tbl in array v_list loop
    if has_table_privilege('anon', 'public.' || v_tbl, 'SELECT')
       or has_table_privilege('anon', 'public.' || v_tbl, 'INSERT')
       or has_table_privilege('anon', 'public.' || v_tbl, 'UPDATE')
       or has_table_privilege('anon', 'public.' || v_tbl, 'DELETE')
       or has_table_privilege('anon', 'public.' || v_tbl, 'TRUNCATE')
       or has_table_privilege('anon', 'public.' || v_tbl, 'REFERENCES')
       or has_table_privilege('anon', 'public.' || v_tbl, 'TRIGGER') then
      raise exception 'FAIL: anon has a privilege on public.%', v_tbl;
    end if;
  end loop;

  -- authenticated: exact table privilege matrix
  foreach v_tbl in array array['families', 'family_members', 'accounts', 'categories', 'transactions'] loop
    if not has_table_privilege('authenticated', 'public.' || v_tbl, 'SELECT') then
      raise exception 'FAIL: authenticated lacks SELECT on %', v_tbl;
    end if;
    if has_table_privilege('authenticated', 'public.' || v_tbl, 'TRUNCATE') then
      raise exception 'FAIL: authenticated has TRUNCATE on %', v_tbl;
    end if;
  end loop;
  if has_table_privilege('authenticated', 'public.families', 'INSERT')
     or has_table_privilege('authenticated', 'public.families', 'DELETE') then
    raise exception 'FAIL: authenticated has INSERT/DELETE on families';
  end if;
  if has_table_privilege('authenticated', 'public.family_members', 'INSERT')
     or has_table_privilege('authenticated', 'public.family_members', 'UPDATE')
     or has_table_privilege('authenticated', 'public.family_members', 'DELETE') then
    raise exception 'FAIL: authenticated has direct write privileges on family_members';
  end if;
  if not has_table_privilege('authenticated', 'public.families', 'UPDATE') then
    raise exception 'FAIL: authenticated lacks UPDATE on families (owner policy relies on it)';
  end if;
  foreach v_tbl in array array['accounts', 'categories', 'transactions'] loop
    if not (has_table_privilege('authenticated', 'public.' || v_tbl, 'INSERT')
            and has_table_privilege('authenticated', 'public.' || v_tbl, 'UPDATE')
            and has_table_privilege('authenticated', 'public.' || v_tbl, 'DELETE')) then
      raise exception 'FAIL: authenticated lacks DML privilege on %', v_tbl;
    end if;
  end loop;

  -- authenticated: function EXECUTE matrix (anon: none)
  foreach v_fn in array array[
    'public.is_family_member(uuid)', 'public.is_family_owner(uuid)',
    'public.create_family(text,text)', 'public.join_family(text,text)',
    'public.regenerate_invite_code()', 'public.update_my_display_name(text)'
  ] loop
    if not has_function_privilege('authenticated', v_fn, 'EXECUTE') then
      raise exception 'FAIL: authenticated lacks EXECUTE on %', v_fn;
    end if;
    if has_function_privilege('anon', v_fn, 'EXECUTE') then
      raise exception 'FAIL: anon has EXECUTE on %', v_fn;
    end if;
  end loop;
  foreach v_fn in array array['public.generate_invite_code()', 'public.set_updated_at()'] loop
    if has_function_privilege('authenticated', v_fn, 'EXECUTE') then
      raise exception 'FAIL: authenticated must not have EXECUTE on %', v_fn;
    end if;
    if has_function_privilege('anon', v_fn, 'EXECUTE') then
      raise exception 'FAIL: anon must not have EXECUTE on %', v_fn;
    end if;
  end loop;

  raise notice 'OK section 0: catalog / privileges / hardening';
end
$cat$;

-- -----------------------------------------------------------------------------
-- 1..16. Behaviour as authenticated users (mirrors PostgREST)
-- -----------------------------------------------------------------------------
do $main$
declare
  u1 uuid := '11111111-1111-4111-8111-111111111111';
  u2 uuid := '22222222-2222-4222-8222-222222222222';
  u3 uuid := '33333333-3333-4333-8333-333333333333';
  u4 uuid := '44444444-4444-4444-8444-444444444444';
  u5 uuid := '55555555-5555-4555-8555-555555555555';
  u6 uuid := '66666666-6666-4666-8666-666666666666';
  u7 uuid := '77777777-7777-4777-8777-777777777777';

  fa public.families;
  fb public.families;
  fc1 public.families;
  fc2 public.families;
  f_tmp public.families;
  code_a text;
  code_a0 text;
  code_b text;
  code_b0 text;
  code_tmp text;
  code_tmp2 text;

  va uuid;
  vb uuid;
  vc uuid;
  ca uuid;
  cb uuid;
  v_acc_tmp uuid;
  v_cat_tmp uuid;
  v_tx uuid;
  v_tx2 uuid;
  v_created_by uuid;
  v_ts timestamptz;
  v_ts_before timestamptz;
  v_text text;
  v_text2 text;
  v_bool boolean;
  v_big bigint;
  n integer;
begin
  -- preload test users (fictional auth identities; cleaned by rollback)
  insert into auth.users (id, email) values
    (u1, 'qa-backend-u1@test.local'),
    (u2, 'qa-backend-u2@test.local'),
    (u3, 'qa-backend-u3@test.local'),
    (u4, 'qa-backend-u4@test.local'),
    (u5, 'qa-backend-u5@test.local'),
    (u6, 'qa-backend-u6@test.local'),
    (u7, 'qa-backend-u7@test.local');

  execute 'set local role authenticated';

  -- =========================================================================
  -- 1. create_family, defaults, validation
  -- =========================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', u1, 'role', 'authenticated')::text, true);

  fa := public.create_family('  Семья А (QA)  ', '  Аня  ');
  code_a := fa.invite_code;
  if fa.id is null or fa.name <> 'Семья А (QA)' or fa.currency <> 'RUB'
     or fa.created_by <> u1 or fa.created_at is null then
    raise exception 'FAIL: create_family returned bad row: %', fa;
  end if;
  if fa.invite_code !~ '^[A-Z0-9]{8}$' then
    raise exception 'FAIL: invite_code % bad format', fa.invite_code;
  end if;

  select count(*) into n from public.accounts where family_id = fa.id;
  if n <> 2 then raise exception 'FAIL: default accounts = % (expected 2)', n; end if;
  select count(*) into n from public.accounts where family_id = fa.id and name = 'Карта' and kind = 'card';
  if n <> 1 then raise exception 'FAIL: card account missing'; end if;
  select count(*) into n from public.accounts where family_id = fa.id and name = 'Наличные' and kind = 'cash';
  if n <> 1 then raise exception 'FAIL: cash account missing'; end if;
  select count(*) into n from public.categories where family_id = fa.id and kind = 'expense';
  if n <> 11 then raise exception 'FAIL: default expense categories = % (expected 11)', n; end if;
  select count(*) into n from public.categories where family_id = fa.id and kind = 'income';
  if n <> 5 then raise exception 'FAIL: default income categories = % (expected 5)', n; end if;
  select count(*) into n from public.categories
   where family_id = fa.id and kind = 'expense'
     and name in ('Жильё','Продукты','Транспорт','Здоровье','Дети','Развлечения','Одежда',
                  'Связь и интернет','Кафе и рестораны','Подарки','Прочее');
  if n <> 11 then raise exception 'FAIL: expense category names mismatch (%)', n; end if;
  select count(*) into n from public.categories
   where family_id = fa.id and kind = 'income'
     and name in ('Зарплата','Премия','Подарки','Проценты','Прочее');
  if n <> 5 then raise exception 'FAIL: income category names mismatch (%)', n; end if;
  select count(*) into n from public.family_members
   where family_id = fa.id and user_id = u1 and role = 'owner' and display_name = 'Аня';
  if n <> 1 then raise exception 'FAIL: owner membership wrong'; end if;

  -- create_family validation
  perform qa_tmp.expect_error($q$select public.create_family('   ', 'Аня')$q$, '22023');
  perform qa_tmp.expect_error(format($q$select public.create_family(%L, 'Аня')$q$, repeat('я', 81)), '22023');
  perform qa_tmp.expect_error($q$select public.create_family('', 'Аня')$q$, '22023');
  perform qa_tmp.expect_error($q$select public.create_family(null, 'Аня')$q$, '22023');
  perform qa_tmp.expect_error($q$select public.create_family('Семья', '   ')$q$, '22023');
  perform qa_tmp.expect_error(format($q$select public.create_family('Семья', %L)$q$, repeat('я', 61)), '22023');
  perform qa_tmp.expect_error($q$select public.create_family('Семья', '')$q$, '22023');
  perform qa_tmp.expect_error($q$select public.create_family('Семья', null)$q$, '22023');

  select public.is_family_member(fa.id) into v_bool;
  if v_bool is not true then raise exception 'FAIL: is_family_member(owner) = %', v_bool; end if;
  select public.is_family_owner(fa.id) into v_bool;
  if v_bool is not true then raise exception 'FAIL: is_family_owner(owner) = %', v_bool; end if;
  select public.is_family_member(gen_random_uuid()) into v_bool;
  if v_bool is not false then raise exception 'FAIL: is_family_member(random uuid) = %', v_bool; end if;

  -- =========================================================================
  -- 2. Direct-write lockdown, owner policies, column-level behaviour
  -- =========================================================================
  perform qa_tmp.expect_error($q$insert into public.families (name, invite_code, created_by) values ('Хак', 'HACKCODE', '11111111-1111-4111-8111-111111111111')$q$, '42501');
  perform qa_tmp.expect_error(format($q$delete from public.families where id = %L$q$, fa.id), '42501');
  perform qa_tmp.expect_error(format($q$insert into public.family_members (family_id, user_id, display_name) values (%L, %L, 'X')$q$, fa.id, u2), '42501');
  perform qa_tmp.expect_error(format($q$update public.family_members set display_name = 'X' where family_id = %L$q$, fa.id), '42501');
  perform qa_tmp.expect_error(format($q$delete from public.family_members where family_id = %L$q$, fa.id), '42501');
  perform qa_tmp.expect_error(format($q$update public.family_members set role = 'owner' where family_id = %L and user_id = %L$q$, fa.id, u1), '42501');
  perform qa_tmp.expect_error('truncate public.transactions', '42501');
  perform qa_tmp.expect_error('truncate public.families cascade', '42501');

  -- owner can rename; CHECKs still enforced
  update public.families set name = 'Семья А' where id = fa.id;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'FAIL: owner rename failed'; end if;
  perform qa_tmp.expect_error(format($q$update public.families set name = '   ' where id = %L$q$, fa.id), '23514');
  perform qa_tmp.expect_error(format($q$update public.families set name = %L where id = %L$q$, repeat('я', 81), fa.id), '23514');
  perform qa_tmp.expect_error(format($q$update public.families set invite_code = 'abcdefgh' where id = %L$q$, fa.id), '23514');
  perform qa_tmp.expect_error(format($q$update public.families set invite_code = 'SHORT' where id = %L$q$, fa.id), '23514');
  -- owner cannot change primary key: WITH CHECK is_family_owner(new id) fails
  perform qa_tmp.expect_error(format($q$update public.families set id = gen_random_uuid() where id = %L$q$, fa.id), '42501');

  -- owner CAN update invite_code directly (documented); regenerate overrides it and kills old code
  update public.families set invite_code = 'DIRECT01' where id = fa.id;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'FAIL: owner direct invite_code update failed'; end if;
  select invite_code into v_text from public.families where id = fa.id;
  if v_text <> 'DIRECT01' then raise exception 'FAIL: direct invite_code update did not persist'; end if;
  code_a := public.regenerate_invite_code();
  if code_a !~ '^[A-Z0-9]{8}$' or code_a = 'DIRECT01' then
    raise exception 'FAIL: regenerate after direct update returned %', code_a;
  end if;
  select invite_code into v_text from public.families where id = fa.id;
  if v_text <> code_a then raise exception 'FAIL: regenerate did not persist code'; end if;
  code_a0 := code_a; -- current valid code for family A

  -- regenerate_invite_code returns a fresh code; generate_invite_code internal is blocked
  perform qa_tmp.expect_error('select public.generate_invite_code()', '42501');
  perform qa_tmp.expect_error('select public.set_updated_at()', '42501');

  -- =========================================================================
  -- 3. Transactions: defaults, checks, updated_at trigger
  -- =========================================================================
  select id into va from public.accounts where family_id = fa.id and kind = 'card';
  select id into ca from public.categories where family_id = fa.id and kind = 'expense' and name = 'Продукты';
  select id into cb from public.categories where family_id = fa.id and kind = 'income' and name = 'Зарплата';

  insert into public.transactions (family_id, account_id, category_id, type, amount_minor, description, paid_by)
  values (fa.id, va, ca, 'expense', 12345, 'Тест A', u1)
  returning id, created_by into v_tx, v_created_by;
  if v_created_by <> u1 then raise exception 'FAIL: created_by default = %, expected %', v_created_by, u1; end if;
  select count(*) into n from public.transactions
   where id = v_tx and currency = 'RUB' and source = 'manual' and external_id is null
     and needs_review = false and occurred_on = current_date
     and account_id = va and category_id = ca and paid_by = u1;
  if n <> 1 then raise exception 'FAIL: transaction defaults wrong'; end if;

  -- trigger overrides client supplied updated_at (and gets now())
  update public.transactions set description = 'Тест A (изм.)', updated_at = '2000-01-01T00:00:00Z'
   where id = v_tx returning updated_at into v_ts;
  if v_ts <> now() then raise exception 'FAIL: updated_at trigger did not override with now(): % vs %', v_ts, now(); end if;

  -- amount bigint edges
  insert into public.transactions (family_id, type, amount_minor) values (fa.id, 'income', 9223372036854775807)
  returning id, amount_minor into v_tx2, v_big;
  if v_big <> 9223372036854775807 then raise exception 'FAIL: bigint max corrupted: %', v_big; end if;
  delete from public.transactions where id = v_tx2;
  perform qa_tmp.expect_error(format($q$insert into public.transactions (family_id, type, amount_minor) values (%L, 'expense', 9223372036854775808)$q$, fa.id), '22003');
  perform qa_tmp.expect_error(format($q$insert into public.transactions (family_id, type, amount_minor) values (%L, 'expense', 0)$q$, fa.id), '23514');
  perform qa_tmp.expect_error(format($q$insert into public.transactions (family_id, type, amount_minor) values (%L, 'expense', -5)$q$, fa.id), '23514');
  perform qa_tmp.expect_error(format($q$insert into public.transactions (family_id, type, amount_minor) values (%L, 'transfer', 100)$q$, fa.id), '23514');
  perform qa_tmp.expect_error(format($q$insert into public.transactions (family_id, type, amount_minor, source) values (%L, 'expense', 100, 'foo')$q$, fa.id), '23514');
  perform qa_tmp.expect_error(format($q$insert into public.transactions (family_id, type, amount_minor, currency) values (%L, 'expense', 100, 'RUBLES')$q$, fa.id), '23514');
  perform qa_tmp.expect_error(format($q$insert into public.transactions (family_id, type, amount_minor, currency) values (%L, 'expense', 100, 'RU')$q$, fa.id), '23514');
  perform qa_tmp.expect_error(format($q$insert into public.transactions (family_id, type, amount_minor, occurred_on) values (%L, 'expense', 100, '2026-02-30')$q$, fa.id), '22008');
  perform qa_tmp.expect_error(format($q$insert into public.transactions (family_id, type, amount_minor, description) values (%L, 'expense', 100, null)$q$, fa.id), '23502');
  perform qa_tmp.expect_error(format($q$insert into public.transactions (family_id, type, amount_minor) values (%L, 'expense', '12.5')$q$, fa.id), '22P02');
  perform qa_tmp.expect_error(format($q$insert into public.transactions (family_id, type, amount_minor, paid_by) values (%L, 'expense', 100, 'not-a-uuid')$q$, fa.id), '22P02');
  perform qa_tmp.expect_error(format($q$insert into public.transactions (family_id, type, amount_minor, category_id) values (%L, 'income', 100, %L)$q$, fa.id, ca), '23503');
  perform qa_tmp.expect_error(format($q$insert into public.transactions (family_id, type, amount_minor, category_id) values (%L, 'expense', 100, %L)$q$, fa.id, cb), '23503');

  -- =========================================================================
  -- 4. Accounts / categories constraints + uniqueness quirks
  -- =========================================================================
  perform qa_tmp.expect_error(format($q$insert into public.accounts (family_id, name, kind) values (%L, '   ', 'cash')$q$, fa.id), '23514');
  perform qa_tmp.expect_error(format($q$insert into public.accounts (family_id, name, kind) values (%L, %L, 'cash')$q$, fa.id, repeat('я', 61)), '23514');
  perform qa_tmp.expect_error(format($q$insert into public.accounts (family_id, name, kind) values (%L, 'X', 'crypto')$q$, fa.id), '23514');
  perform qa_tmp.expect_error(format($q$insert into public.categories (family_id, name, kind) values (%L, 'продукты', 'expense')$q$, fa.id), '23505');
  perform qa_tmp.expect_error(format($q$insert into public.categories (family_id, name, kind) values (%L, '   ', 'expense')$q$, fa.id), '23514');
  perform qa_tmp.expect_error(format($q$insert into public.categories (family_id, name, kind) values (%L, 'X', 'other')$q$, fa.id), '23514');
  perform qa_tmp.expect_error(format($q$insert into public.categories (family_id, name, kind) values (%L, %L, 'expense')$q$, fa.id, repeat('я', 61)), '23514');

  -- same name is allowed across different kinds (default set has Подарки/Прочее in both)
  insert into public.categories (family_id, name, kind) values (fa.id, 'QA-расход', 'expense'), (fa.id, 'QA-расход', 'income');
  -- case-only rename of the same row is allowed
  update public.categories set name = 'ПРОДУКТЫ' where id = ca;
  update public.categories set name = 'Продукты' where id = ca;
  -- self-row same name is fine
  update public.categories set name = 'Продукты' where id = ca;

  -- =========================================================================
  -- 5. CSV dedupe (PostgREST upsert equivalent + NULL external_id)
  -- =========================================================================
  insert into public.transactions (family_id, type, amount_minor, source, external_id)
  values (fa.id, 'expense', 1000, 'csv_import', 'ext-1');
  perform qa_tmp.expect_error(format($q$insert into public.transactions (family_id, type, amount_minor, source, external_id) values (%L, 'expense', 1000, 'csv_import', 'ext-1')$q$, fa.id), '23505');

  with ins as (
    insert into public.transactions (family_id, type, amount_minor, source, external_id)
    values (fa.id, 'expense', 2000, 'csv_import', 'ext-1'),
           (fa.id, 'expense', 3000, 'csv_import', 'ext-2'),
           (fa.id, 'expense', 3001, 'csv_import', 'ext-2'),
           (fa.id, 'income',  4000, 'csv_import', 'ext-3')
    on conflict (family_id, source, external_id) do nothing
    returning id
  )
  select count(*) into n from ins;
  if n <> 2 then raise exception 'FAIL: batch upsert inserted % rows, expected 2', n; end if;

  with ins as (
    insert into public.transactions (family_id, type, amount_minor, source, external_id)
    values (fa.id, 'expense', 2000, 'csv_import', 'ext-1'),
           (fa.id, 'expense', 3000, 'csv_import', 'ext-2'),
           (fa.id, 'income',  4000, 'csv_import', 'ext-3')
    on conflict (family_id, source, external_id) do nothing
    returning id
  )
  select count(*) into n from ins;
  if n <> 0 then raise exception 'FAIL: re-upsert inserted % rows, expected 0', n; end if;

  -- manual rows with NULL external_id never conflict
  insert into public.transactions (family_id, type, amount_minor)
  values (fa.id, 'expense', 11), (fa.id, 'expense', 12), (fa.id, 'expense', 13);
  select count(*) into n from public.transactions where family_id = fa.id and external_id is null;
  if n <> 4 then raise exception 'FAIL: NULL external_id count = % (expected 4 including v_tx)', n; end if;

  -- same external_id under a different source is allowed
  insert into public.transactions (family_id, type, amount_minor, source, external_id)
  values (fa.id, 'expense', 111, 'manual', 'ext-1');
  select count(*) into n from public.transactions where family_id = fa.id and external_id = 'ext-1';
  if n <> 2 then raise exception 'FAIL: ext-1 should exist for csv_import and manual (%)', n; end if;

  -- =========================================================================
  -- 6. Account/category deletion as member -> column-scoped SET NULL
  -- =========================================================================
  insert into public.accounts (family_id, name, kind) values (fa.id, 'QA-счёт', 'other') returning id into v_acc_tmp;
  insert into public.categories (family_id, name, kind) values (fa.id, 'QA-категория', 'expense') returning id into v_cat_tmp;
  insert into public.transactions (family_id, account_id, category_id, type, amount_minor, paid_by)
  values (fa.id, v_acc_tmp, v_cat_tmp, 'expense', 555, u1)
  returning id, updated_at into v_tx2, v_ts_before;

  delete from public.accounts where id = v_acc_tmp;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'FAIL: member could not delete own family account'; end if;
  select count(*) into n from public.transactions
   where id = v_tx2 and account_id is null and category_id = v_cat_tmp and family_id = fa.id and paid_by = u1
     and updated_at >= v_ts_before;
  if n <> 1 then raise exception 'FAIL: account ON DELETE SET NULL behaviour wrong'; end if;

  delete from public.categories where id = v_cat_tmp;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'FAIL: member could not delete own family category'; end if;
  select count(*) into n from public.transactions
   where id = v_tx2 and account_id is null and category_id is null and family_id = fa.id and paid_by = u1;
  if n <> 1 then raise exception 'FAIL: category ON DELETE SET NULL behaviour wrong'; end if;

  delete from public.transactions where id = v_tx2;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'FAIL: member could not delete own family transaction'; end if;

  -- =========================================================================
  -- 7. User B: isolation before joining, own family, join edge cases, cross-family FKs
  -- =========================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', u2, 'role', 'authenticated')::text, true);

  select count(*) into n from public.families;
  if n <> 0 then raise exception 'FAIL: B sees % families before joining', n; end if;
  select count(*) into n from public.family_members;
  if n <> 0 then raise exception 'FAIL: B sees % members before joining', n; end if;
  select count(*) into n from public.accounts;
  if n <> 0 then raise exception 'FAIL: B sees % accounts before joining', n; end if;
  select count(*) into n from public.categories;
  if n <> 0 then raise exception 'FAIL: B sees % categories before joining', n; end if;
  select count(*) into n from public.transactions;
  if n <> 0 then raise exception 'FAIL: B sees % transactions before joining', n; end if;

  perform qa_tmp.expect_error(format($q$insert into public.transactions (family_id, type, amount_minor) values (%L, 'expense', 100)$q$, fa.id), '42501');
  perform qa_tmp.expect_error(format($q$insert into public.accounts (family_id, name, kind) values (%L, 'Чужой', 'cash')$q$, fa.id), '42501');
  perform qa_tmp.expect_error(format($q$insert into public.categories (family_id, name, kind) values (%L, 'Чужая', 'expense')$q$, fa.id), '42501');
  perform qa_tmp.expect_error(format($q$insert into public.transactions (family_id, type, amount_minor, source, external_id) values (%L, 'expense', 1, 'csv_import', 'hack') on conflict (family_id, source, external_id) do nothing$q$, fa.id), '42501');
  update public.transactions set description = 'hack' where family_id = fa.id;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL: B updated % foreign rows', n; end if;
  delete from public.transactions where family_id = fa.id;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL: B deleted % foreign rows', n; end if;
  update public.accounts set name = 'hack' where family_id = fa.id;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL: B updated foreign accounts'; end if;
  delete from public.categories where family_id = fa.id;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL: B deleted foreign categories'; end if;
  update public.families set name = 'hack' where id = fa.id;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL: B updated foreign family'; end if;

  -- join validation / errors
  perform qa_tmp.expect_error($q$select public.join_family('ZZZZZZZZ', 'Боря')$q$, 'P0002');
  perform qa_tmp.expect_error($q$select public.join_family('', 'Боря')$q$, '22023');
  perform qa_tmp.expect_error($q$select public.join_family('   ', 'Боря')$q$, '22023');
  perform qa_tmp.expect_error($q$select public.join_family(null, 'Боря')$q$, '22023');
  perform qa_tmp.expect_error($q$select public.join_family('ABCD1234', '   ')$q$, '22023');
  perform qa_tmp.expect_error($q$select public.join_family('ABCD1234', null)$q$, '22023');
  perform qa_tmp.expect_error(format($q$select public.join_family('ABCD1234', %L)$q$, repeat('я', 61)), '22023');
  perform qa_tmp.expect_error($q$select public.regenerate_invite_code()$q$, '42501');
  perform qa_tmp.expect_error($q$select public.update_my_display_name('Имя')$q$, 'P0002');

  -- own family B
  fb := public.create_family('Семья Б (QA)', 'Боря');
  code_b0 := fb.invite_code;
  select count(*) into n from public.families;
  if n <> 1 then raise exception 'FAIL: B sees % families after creating own (expected 1)', n; end if;
  select count(*) into n from public.families where id = fa.id;
  if n <> 0 then raise exception 'FAIL: B still sees family A'; end if;

  -- join A: lower case + surrounding spaces, trimmed display name
  fa := public.join_family('  ' || lower(code_a0) || '  ', '  Боря-в-А  ');
  if fa.id is null then raise exception 'FAIL: join_family returned null'; end if;
  perform 1 from public.families where id = fa.id; -- ensure lookup still sees fa
  if not found then raise exception 'FAIL: joined family not visible'; end if;
  select count(*) into n from public.family_members where family_id = fa.id and user_id = u2;
  if n <> 1 then raise exception 'FAIL: B membership in A not created'; end if;
  select count(*) into n from public.family_members
   where family_id = fa.id and user_id = u2 and display_name = 'Боря-в-А' and role = 'member';
  if n <> 1 then raise exception 'FAIL: B membership display_name/role wrong'; end if;
  select count(*) into n from public.family_members where user_id = u2;
  if n <> 2 then raise exception 'FAIL: B memberships = % (expected 2)', n; end if;

  -- repeated join with different display name / case: no duplicate, no overwrite
  f_tmp := public.join_family(code_a0, 'Другое имя');
  if f_tmp.id <> fa.id then raise exception 'FAIL: repeated join returned other family'; end if;
  select count(*) into n from public.family_members where family_id = fa.id and user_id = u2;
  if n <> 1 then raise exception 'FAIL: repeated join duplicated membership'; end if;
  select count(*) into n from public.family_members
   where family_id = fa.id and user_id = u2 and display_name = 'Боря-в-А' and role = 'member';
  if n <> 1 then raise exception 'FAIL: repeated join changed display_name/role'; end if;

  -- B now sees A + B data, still not other families
  select count(*) into n from public.families;
  if n <> 2 then raise exception 'FAIL: B sees % families after joining A (expected 2)', n; end if;
  select count(*) into n from public.family_members where family_id = fa.id;
  if n <> 2 then raise exception 'FAIL: B sees % members in A (expected 2)', n; end if;
  select count(*) into n from public.transactions where family_id = fa.id;
  if n < 1 then raise exception 'FAIL: B cannot see A transactions'; end if;
  update public.families set name = 'Взлом' where id = fa.id;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL: member B renamed family A'; end if;

  -- regenerate as B updates B's own family only, not A
  code_b := public.regenerate_invite_code();
  select invite_code into v_text from public.families where id = fb.id;
  if v_text <> code_b or code_b = code_b0 then raise exception 'FAIL: regenerate for B did not update B (% -> % / %)', code_b0, v_text, code_b; end if;
  select invite_code into v_text from public.families where id = fa.id;
  if v_text <> code_a0 then raise exception 'FAIL: regenerate for B changed A invite_code'; end if;

  -- update_my_display_name hits all B's memberships
  perform public.update_my_display_name('  Борис  ');
  select count(*) into n from public.family_members where user_id = u2 and display_name = 'Борис';
  if n <> 2 then raise exception 'FAIL: update_my_display_name updated % rows, expected 2', n; end if;
  perform qa_tmp.expect_error($q$select public.update_my_display_name('   ')$q$, '22023');
  perform qa_tmp.expect_error($q$select public.update_my_display_name(null)$q$, '22023');
  perform qa_tmp.expect_error(format($q$select public.update_my_display_name(%L)$q$, repeat('я', 61)), '22023');
  perform public.update_my_display_name(repeat('я', 60));
  perform public.update_my_display_name('Борис');

  -- cross-family references while B is a member of both A and B
  select id into vb from public.accounts where family_id = fb.id limit 1;
  select id into vc from public.categories where family_id = fb.id and kind = 'expense' limit 1;

  perform qa_tmp.expect_error(format($q$insert into public.transactions (family_id, account_id, type, amount_minor) values (%L, %L, 'expense', 100)$q$, fa.id, vb), '23503');
  perform qa_tmp.expect_error(format($q$insert into public.transactions (family_id, category_id, type, amount_minor) values (%L, %L, 'expense', 100)$q$, fa.id, vc), '23503');
  perform qa_tmp.expect_error(format($q$insert into public.transactions (family_id, category_id, type, amount_minor) values (%L, %L, 'income', 100)$q$, fa.id, ca), '23503');
  perform qa_tmp.expect_error(format($q$insert into public.transactions (family_id, type, amount_minor, paid_by) values (%L, 'expense', 100, %L)$q$, fb.id, u1), '23503');
  perform qa_tmp.expect_error(format($q$insert into public.transactions (family_id, type, amount_minor, paid_by) values (%L, 'expense', 100, gen_random_uuid())$q$, fa.id), '23503');

  perform qa_tmp.expect_error(format($q$update public.transactions set account_id = %L where id = %L$q$, vb, v_tx), '23503');
  perform qa_tmp.expect_error(format($q$update public.transactions set category_id = %L where id = %L$q$, vc, v_tx), '23503');
  perform qa_tmp.expect_error(format($q$update public.transactions set type = 'income' where id = %L$q$, v_tx), '23503');
  perform qa_tmp.expect_error(format($q$update public.transactions set family_id = %L where id = %L$q$, fb.id, v_tx), '23503');

  -- type switch: null category first works; matching category+type in one UPDATE works
  update public.transactions set category_id = null, type = 'income' where id = v_tx;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'FAIL: type switch with null category failed'; end if;
  update public.transactions set category_id = ca, type = 'expense' where id = v_tx;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'FAIL: type+category switch in one UPDATE failed'; end if;

  -- member can write in A (family-scoped, intended)
  insert into public.transactions (family_id, type, amount_minor, paid_by)
  values (fa.id, 'expense', 777, u2) returning id into v_tx2;
  delete from public.transactions where id = v_tx2;

  -- outsider A (u1) still cannot see or write B
  perform set_config('request.jwt.claims', json_build_object('sub', u1, 'role', 'authenticated')::text, true);
  select count(*) into n from public.families where id = fb.id;
  if n <> 0 then raise exception 'FAIL: A sees family B'; end if;
  select count(*) into n from public.family_members where family_id = fb.id;
  if n <> 0 then raise exception 'FAIL: A sees B members'; end if;
  select count(*) into n from public.accounts where family_id = fb.id;
  if n <> 0 then raise exception 'FAIL: A sees B accounts'; end if;
  select count(*) into n from public.categories where family_id = fb.id;
  if n <> 0 then raise exception 'FAIL: A sees B categories'; end if;
  select count(*) into n from public.transactions where family_id = fb.id;
  if n <> 0 then raise exception 'FAIL: A sees B transactions'; end if;
  perform qa_tmp.expect_error(format($q$insert into public.transactions (family_id, type, amount_minor) values (%L, 'expense', 1)$q$, fb.id), '42501');
  perform qa_tmp.expect_error(format($q$insert into public.accounts (family_id, name, kind) values (%L, 'Чужой', 'cash')$q$, fb.id), '42501');
  perform qa_tmp.expect_error(format($q$insert into public.categories (family_id, name, kind) values (%L, 'Чужая', 'expense')$q$, fb.id), '42501');
  update public.families set name = 'hack' where id = fb.id;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL: A renamed family B'; end if;
  delete from public.accounts where family_id = fb.id;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL: A deleted B accounts'; end if;

  -- A cannot move own account/category/bare transaction to B (WITH CHECK)
  insert into public.accounts (family_id, name, kind) values (fa.id, 'QA-move', 'cash') returning id into v_acc_tmp;
  insert into public.categories (family_id, name, kind) values (fa.id, 'QA-move', 'expense') returning id into v_cat_tmp;
  perform qa_tmp.expect_error(format($q$update public.accounts set family_id = %L where id = %L$q$, fb.id, v_acc_tmp), '42501');
  perform qa_tmp.expect_error(format($q$update public.categories set family_id = %L where id = %L$q$, fb.id, v_cat_tmp), '42501');
  delete from public.accounts where id = v_acc_tmp;
  delete from public.categories where id = v_cat_tmp;

  insert into public.transactions (family_id, type, amount_minor) values (fa.id, 'expense', 1) returning id into v_tx2;
  perform qa_tmp.expect_error(format($q$update public.transactions set family_id = %L where id = %L$q$, fb.id, v_tx2), '42501');
  delete from public.transactions where id = v_tx2;

  -- A sees 2 members in A after B joined
  select count(*) into n from public.family_members where family_id = fa.id;
  if n <> 2 then raise exception 'FAIL: A sees % members, expected 2', n; end if;

  -- =========================================================================
  -- 8. User C: pure outsider
  -- =========================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', u3, 'role', 'authenticated')::text, true);
  select count(*) into n from public.families;
  if n <> 0 then raise exception 'FAIL: outsider C sees % families', n; end if;
  select count(*) into n from public.transactions;
  if n <> 0 then raise exception 'FAIL: outsider C sees % transactions', n; end if;
  perform qa_tmp.expect_error(format($q$insert into public.transactions (family_id, type, amount_minor) values (%L, 'expense', 1)$q$, fa.id), '42501');
  perform qa_tmp.expect_error($q$select public.regenerate_invite_code()$q$, '42501');
  perform qa_tmp.expect_error($q$select public.update_my_display_name('C')$q$, 'P0002');
  -- paid_by using pure outsider in family A (as u1)
  perform set_config('request.jwt.claims', json_build_object('sub', u1, 'role', 'authenticated')::text, true);
  perform qa_tmp.expect_error(format($q$insert into public.transactions (family_id, type, amount_minor, paid_by) values (%L, 'expense', 1, %L)$q$, fa.id, u3), '23503');

  -- =========================================================================
  -- 9. User D: multiple owner families + regenerate ordering
  -- =========================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', u4, 'role', 'authenticated')::text, true);
  fc1 := public.create_family('Семья Г1 (QA)', 'Гоша');
  -- make membership order deterministic within this transaction (now() is txn-stable)
  execute 'reset role';
  update public.family_members set created_at = created_at - interval '1 hour'
   where family_id = fc1.id and user_id = u4;
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', u4, 'role', 'authenticated')::text, true);
  fc2 := public.create_family('Семья Г2 (QA)', 'Гоша');
  if fc2.id = fc1.id or fc2.invite_code = fc1.invite_code then
    raise exception 'FAIL: two families share id or invite_code';
  end if;
  code_tmp := public.regenerate_invite_code();
  select invite_code into v_text from public.families where id = fc1.id;
  if v_text <> code_tmp then raise exception 'FAIL: regenerate did not pick earliest owner membership'; end if;
  select invite_code into v_text from public.families where id = fc2.id;
  if v_text <> fc2.invite_code then raise exception 'FAIL: regenerate touched second owner family'; end if;

  -- D sees only its 2 families; B sees only A+B (not D's families)
  perform set_config('request.jwt.claims', json_build_object('sub', u2, 'role', 'authenticated')::text, true);
  select count(*) into n from public.families;
  if n <> 2 then raise exception 'FAIL: B sees % families after D created 2 more (expected 2)', n; end if;
  select count(*) into n from public.families where id in (fc1.id, fc2.id);
  if n <> 0 then raise exception 'FAIL: B sees D family'; end if;

  -- =========================================================================
  -- 10. User E: member-only (no owned family)
  -- =========================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', u5, 'role', 'authenticated')::text, true);
  perform public.join_family(code_a0, '  Егор  ');
  perform qa_tmp.expect_error($q$select public.regenerate_invite_code()$q$, '42501');
  perform public.update_my_display_name('  Егор-2  ');
  select count(*) into n from public.family_members where user_id = u5 and display_name = 'Егор-2';
  if n <> 1 then raise exception 'FAIL: member update_my_display_name failed'; end if;
  -- member (not owner) cannot update family row
  update public.families set name = 'hack' where id = fa.id;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL: member E updated family A'; end if;
  -- member can create transaction, then we will test auth user deletion
  insert into public.transactions (family_id, type, amount_minor, paid_by)
  values (fa.id, 'expense', 650, u5) returning id into v_tx2;

  -- =========================================================================
  -- 11. User F: no family, boundary lengths
  -- =========================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', u6, 'role', 'authenticated')::text, true);
  select count(*) into n from public.families;
  if n <> 0 then raise exception 'FAIL: no-family user sees % families', n; end if;
  perform qa_tmp.expect_error($q$select public.regenerate_invite_code()$q$, '42501');
  perform qa_tmp.expect_error($q$select public.update_my_display_name('Имя')$q$, 'P0002');
  f_tmp := public.create_family(repeat('я', 80), repeat('я', 60));
  if char_length(f_tmp.name) <> 80 then raise exception 'FAIL: 80-char family name not stored'; end if;
  perform qa_tmp.expect_error(format($q$select public.create_family(%L, 'X')$q$, repeat('я', 81)), '22023');
  perform public.update_my_display_name(repeat('я', 60));
  perform qa_tmp.expect_error(format($q$select public.update_my_display_name(%L)$q$, repeat('я', 61)), '22023');

  -- =========================================================================
  -- 12. User G: two families created in the same transaction (timestamp tie)
  -- =========================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', u7, 'role', 'authenticated')::text, true);
  fc1 := public.create_family('Тай-1', 'Тай');
  fc2 := public.create_family('Тай-2', 'Тай');
  select count(*) into n from public.family_members
   where user_id = u7 and family_id in (fc1.id, fc2.id) and created_at = fc1.created_at;
  if n <> 2 then
    -- only informational: if now() differs, tie probe not applicable
    raise notice 'INFO section 12: created_at differs between two same-txn families (n=%)', n;
  end if;
  code_tmp2 := public.regenerate_invite_code();
  select count(*) into n from public.families where id in (fc1.id, fc2.id) and invite_code = code_tmp2;
  if n <> 1 then raise exception 'FAIL: regenerate updated % of tied families (expected exactly 1)', n; end if;

  -- =========================================================================
  -- 13. anon: no table / function / sequence access
  -- =========================================================================
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
  execute 'set local role anon';
  perform qa_tmp.expect_error('select count(*) from public.families', '42501');
  perform qa_tmp.expect_error('select count(*) from public.family_members', '42501');
  perform qa_tmp.expect_error('select count(*) from public.accounts', '42501');
  perform qa_tmp.expect_error('select count(*) from public.categories', '42501');
  perform qa_tmp.expect_error('select count(*) from public.transactions', '42501');
  perform qa_tmp.expect_error(format($q$insert into public.transactions (family_id, type, amount_minor) values (%L, 'expense', 1)$q$, fa.id), '42501');
  perform qa_tmp.expect_error($q$select public.create_family('X', 'Y')$q$, '42501');
  perform qa_tmp.expect_error($q$select public.join_family('ABCD1234', 'Y')$q$, '42501');
  perform qa_tmp.expect_error($q$select public.regenerate_invite_code()$q$, '42501');
  perform qa_tmp.expect_error($q$select public.update_my_display_name('Y')$q$, '42501');
  perform qa_tmp.expect_error(format($q$select public.is_family_member(%L)$q$, fa.id), '42501');
  perform qa_tmp.expect_error(format($q$select public.is_family_owner(%L)$q$, fa.id), '42501');
  perform qa_tmp.expect_error('select public.generate_invite_code()', '42501');
  perform qa_tmp.expect_error('select public.set_updated_at()', '42501');
  perform qa_tmp.expect_error(format($q$delete from public.transactions where family_id = %L$q$, fa.id), '42501');

  -- =========================================================================
  -- 14. authenticated without sub claim: auth.uid() IS NULL -> closed
  -- =========================================================================
  execute 'reset role';
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', '{}', true);
  select count(*) into n from public.families;
  if n <> 0 then raise exception 'FAIL: authenticated without sub sees % families', n; end if;
  select count(*) into n from public.accounts;
  if n <> 0 then raise exception 'FAIL: authenticated without sub sees % accounts', n; end if;
  select count(*) into n from public.transactions;
  if n <> 0 then raise exception 'FAIL: authenticated without sub sees % transactions', n; end if;
  select public.is_family_member(fa.id) into v_bool;
  if v_bool is not false then raise exception 'FAIL: is_family_member without sub = %', v_bool; end if;
  select public.is_family_owner(fa.id) into v_bool;
  if v_bool is not false then raise exception 'FAIL: is_family_owner without sub = %', v_bool; end if;
  perform qa_tmp.expect_error($q$select public.create_family('X', 'Y')$q$, '28000');
  perform qa_tmp.expect_error($q$select public.join_family('ABCD1234', 'Y')$q$, '28000');
  perform qa_tmp.expect_error($q$select public.regenerate_invite_code()$q$, '28000');
  perform qa_tmp.expect_error($q$select public.update_my_display_name('Y')$q$, '28000');
  perform qa_tmp.expect_error($q$select public.generate_invite_code()$q$, '42501');

  -- also empty-string sub in request.jwt.claim.sub with valid claims fallback is null -> closed
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  select count(*) into n from public.families;
  if n <> 0 then raise exception 'FAIL: empty claims/sub sees % families', n; end if;
  perform set_config('request.jwt.claim.sub', '', true);

  -- =========================================================================
  -- 15. Superuser: auth user deletion / cascade behaviour
  -- =========================================================================
  execute 'reset role';
  -- deleting a non-creator member (u5, member only of A, paid_by on one tx)
  select count(*) into n from public.transactions where id = v_tx2 and paid_by = u5;
  if n <> 1 then raise exception 'FAIL: setup for u5 deletion wrong'; end if;
  delete from auth.users where id = u5;
  select count(*) into n from public.family_members where user_id = u5;
  if n <> 0 then raise exception 'FAIL: auth user delete did not cascade family_members'; end if;
  select count(*) into n from public.transactions where id = v_tx2 and paid_by is null and family_id = fa.id;
  if n <> 1 then raise exception 'FAIL: auth user delete did not SET NULL paid_by (or deleted tx)'; end if;
  delete from public.transactions where id = v_tx2;

  -- deleting the creator of a family is restricted by families.created_by FK
  perform qa_tmp.expect_error(format($q$delete from auth.users where id = %L$q$, u1), '23503');

  -- deleting family A cascades its children, leaves family B intact
  select count(*) into n from public.transactions where family_id = fa.id;
  if n = 0 then raise exception 'FAIL: expected transactions in A before cascade'; end if;
  delete from public.families where id = fa.id;
  select count(*) into n from public.transactions where family_id = fa.id;
  if n <> 0 then raise exception 'FAIL: cascade left % transactions', n; end if;
  select count(*) into n from public.accounts where family_id = fa.id;
  if n <> 0 then raise exception 'FAIL: cascade left % accounts', n; end if;
  select count(*) into n from public.categories where family_id = fa.id;
  if n <> 0 then raise exception 'FAIL: cascade left % categories', n; end if;
  select count(*) into n from public.family_members where family_id = fa.id;
  if n <> 0 then raise exception 'FAIL: cascade left % members', n; end if;
  select count(*) into n from public.families where id = fb.id;
  if n <> 1 then raise exception 'FAIL: cascade of A affected family B'; end if;
  -- now u1 (no families) can be deleted
  delete from auth.users where id = u1;

  -- =========================================================================
  -- 16. Characterisation probes for suspected edge-case defects (notices only)
  -- =========================================================================
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', u6, 'role', 'authenticated')::text, true);

  -- base probe family owned by u6 (created in section 11), plus its first expense category
  select id into v_acc_tmp from public.families where created_by = u6 order by created_at limit 1;
  select id into v_cat_tmp from public.categories where family_id = v_acc_tmp and kind = 'expense' limit 1;

  -- P1: whitespace-only name made of tab / newline (btrim strips spaces only)
  begin
    f_tmp := public.create_family(E'\t', 'Таб');
    raise notice 'PROBE P1 create_family(tab-only name): ACCEPTED length=%', char_length(f_tmp.name);
  exception when others then
    raise notice 'PROBE P1 create_family(tab-only name): REJECTED sqlstate=% (%)', sqlstate, sqlerrm;
  end;

  -- P2: newline-only display name
  begin
    f_tmp := public.create_family('P2 семья', E'\n');
    select display_name into v_text from public.family_members where family_id = f_tmp.id and user_id = u6;
    raise notice 'PROBE P2 create_family(newline-only display_name): ACCEPTED length=%', char_length(v_text);
  exception when others then
    raise notice 'PROBE P2 create_family(newline-only display_name): REJECTED sqlstate=% (%)', sqlstate, sqlerrm;
  end;

  -- P3: valid invite code wrapped in tabs/newlines is not trimmed (btrim = spaces only)
  select invite_code into code_tmp from public.families where id = v_acc_tmp;
  begin
    perform public.join_family(E'\t' || code_tmp || E'\n', 'Тест P3');
    raise notice 'PROBE P3 join_family(tab/newline around code): ACCEPTED';
  exception when others then
    raise notice 'PROBE P3 join_family(tab/newline around code): REJECTED sqlstate=% (%)', sqlstate, sqlerrm;
  end;

  -- P4: category name with leading/trailing spaces bypasses lower(name) uniqueness
  begin
    insert into public.categories (family_id, name, kind)
    values (v_acc_tmp, '  Продукты  ', 'expense');
    raise notice 'PROBE P4 duplicate category with surrounding spaces: ACCEPTED';
  exception when others then
    raise notice 'PROBE P4 duplicate category with surrounding spaces: REJECTED sqlstate=% (%)', sqlstate, sqlerrm;
  end;

  -- P5: created_by spoofing (no FK / no default enforcement)
  begin
    insert into public.transactions (family_id, type, amount_minor, created_by)
    values (v_acc_tmp, 'expense', 1, u3)
    returning id, created_by into v_tx2, v_created_by;
    raise notice 'PROBE P5 insert transactions with spoofed created_by: ACCEPTED (created_by=%)', v_created_by;
    delete from public.transactions where id = v_tx2;
  exception when others then
    raise notice 'PROBE P5 created_by spoof: REJECTED sqlstate=% (%)', sqlstate, sqlerrm;
  end;

  -- P6: csv_import with NULL external_id duplicates (dedupe bypass by malformed client rows)
  begin
    insert into public.transactions (family_id, type, amount_minor, source, external_id)
    values (v_acc_tmp, 'expense', 10, 'csv_import', null),
           (v_acc_tmp, 'expense', 10, 'csv_import', null)
    on conflict (family_id, source, external_id) do nothing;
    raise notice 'PROBE P6 csv_import rows with NULL external_id: ACCEPTED (no DB guard)';
  exception when others then
    raise notice 'PROBE P6 csv_import NULL external_id: REJECTED sqlstate=% (%)', sqlstate, sqlerrm;
  end;

  -- P7: owner can set an arbitrary weak/predictable invite_code directly
  begin
    update public.families set invite_code = 'AAAAAAAA' where id = v_acc_tmp;
    raise notice 'PROBE P7 owner direct UPDATE invite_code=AAAAAAAA: ACCEPTED';
  exception when others then
    raise notice 'PROBE P7 owner direct invite_code update: REJECTED sqlstate=% (%)', sqlstate, sqlerrm;
  end;

  -- P8: owner can change created_by column to another auth user
  begin
    update public.families set created_by = u2 where id = v_acc_tmp;
    raise notice 'PROBE P8 owner direct UPDATE created_by: ACCEPTED';
  exception when others then
    raise notice 'PROBE P8 owner direct UPDATE created_by: REJECTED sqlstate=% (%)', sqlstate, sqlerrm;
  end;

  -- P9: category name that is only a tab passes CHECK
  begin
    insert into public.categories (family_id, name, kind) values (v_acc_tmp, E'\t', 'expense');
    raise notice 'PROBE P9 tab-only category name: ACCEPTED';
  exception when others then
    raise notice 'PROBE P9 tab-only category name: REJECTED sqlstate=% (%)', sqlstate, sqlerrm;
  end;

  -- P10: role escalation via direct table write is impossible
  begin
    update public.family_members set role = 'owner' where user_id = u6;
    raise notice 'PROBE P10 role self-escalation UNEXPECTEDLY ALLOWED';
  exception when others then
    raise notice 'PROBE P10 role self-escalation blocked: sqlstate=% (%)', sqlstate, sqlerrm;
  end;

  execute 'reset role';
  raise notice 'OK: all qa_backend checks passed';
end
$main$;

rollback;
