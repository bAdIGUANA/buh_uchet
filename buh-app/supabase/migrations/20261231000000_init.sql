-- =============================================================================
-- Семейный бюджет — начальная схема (MVP)
-- Применяется на чистом проекте Supabase (Postgres 15+).
-- Содержит: таблицы, ограничения, индексы, RLS-политики, хелперы и RPC.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Таблицы
-- -----------------------------------------------------------------------------

create table public.families (
  id          uuid primary key default gen_random_uuid(),
  name        text not null
              check (char_length(btrim(name)) between 1 and 80),
  currency    text not null default 'RUB'
              check (char_length(currency) = 3),
  invite_code text not null
              check (invite_code ~ '^[A-Z0-9]{8}$'),
  created_by  uuid not null references auth.users (id),
  created_at  timestamptz not null default now(),
  constraint families_invite_code_key unique (invite_code)
);

create table public.family_members (
  family_id    uuid not null references public.families (id) on delete cascade,
  user_id      uuid not null references auth.users (id) on delete cascade,
  display_name text not null
               check (char_length(btrim(display_name)) between 1 and 60),
  role         text not null default 'member'
               check (role in ('owner', 'member')),
  created_at   timestamptz not null default now(),
  primary key (family_id, user_id)
);

create index family_members_user_id_idx on public.family_members (user_id);

create table public.accounts (
  id         uuid primary key default gen_random_uuid(),
  family_id  uuid not null references public.families (id) on delete cascade,
  name       text not null
             check (char_length(btrim(name)) between 1 and 60),
  kind       text not null default 'card'
             check (kind in ('cash', 'card', 'bank', 'other')),
  archived   boolean not null default false,
  created_at timestamptz not null default now(),
  -- цель составного FK из transactions: (family_id, account_id)
  constraint accounts_family_id_id_key unique (family_id, id)
);

create table public.categories (
  id         uuid primary key default gen_random_uuid(),
  family_id  uuid not null references public.families (id) on delete cascade,
  name       text not null
             check (char_length(btrim(name)) between 1 and 60),
  kind       text not null check (kind in ('expense', 'income')),
  color      text not null default '#64748b',
  sort_order integer not null default 0,
  -- цели составных FK из transactions
  constraint categories_family_id_id_key unique (family_id, id),
  constraint categories_family_id_id_kind_key unique (family_id, id, kind)
);

-- уникальность имени категории в семье среди категорий одного вида (без учёта регистра)
create unique index categories_family_kind_lower_name_key
  on public.categories (family_id, kind, lower(name));

create table public.transactions (
  id           uuid primary key default gen_random_uuid(),
  family_id    uuid not null references public.families (id) on delete cascade,
  account_id   uuid,
  category_id  uuid,
  type         text not null check (type in ('expense', 'income')),
  amount_minor bigint not null check (amount_minor > 0),
  currency     text not null default 'RUB'
               check (char_length(currency) = 3),
  occurred_on  date not null default current_date,
  description  text not null default '',
  paid_by      uuid,
  source       text not null default 'manual'
               check (source in ('manual', 'csv_import', 'notification')),
  external_id  text,
  raw_text     text,
  needs_review boolean not null default false,
  created_by   uuid default auth.uid(),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),

  -- Дедупликация импорта. Обычный (не частичный) UNIQUE: NULL-значения
  -- считаются различными, поэтому ручные операции (external_id IS NULL)
  -- не конфликтуют. Порядок колонок важен для PostgREST upsert:
  -- onConflict: 'family_id,source,external_id'.
  constraint transactions_family_source_external_key
    unique (family_id, source, external_id),

  -- Составные FK гарантируют, что счёт/категория/плательщик принадлежат той же
  -- семье, что и операция. ON DELETE SET NULL (колонка) требует Postgres 15+
  -- (Supabase поддерживает); при удалении счёта/категории/участника обнуляется
  -- только соответствующая ссылка, family_id не трогается.
  constraint transactions_account_fkey
    foreign key (family_id, account_id)
    references public.accounts (family_id, id)
    on delete set null (account_id),

  -- Заодно гарантирует совпадение вида категории с типом операции.
  constraint transactions_category_fkey
    foreign key (family_id, category_id, type)
    references public.categories (family_id, id, kind)
    on delete set null (category_id),

  constraint transactions_paid_by_fkey
    foreign key (family_id, paid_by)
    references public.family_members (family_id, user_id)
    on delete set null (paid_by)
);

create index transactions_family_occurred_idx
  on public.transactions (family_id, occurred_on desc);
create index transactions_family_category_idx
  on public.transactions (family_id, category_id);
-- индексы под составные FK (ускоряют ON DELETE SET NULL / проверки)
create index transactions_family_account_idx
  on public.transactions (family_id, account_id);
create index transactions_family_paid_by_idx
  on public.transactions (family_id, paid_by);

-- -----------------------------------------------------------------------------
-- 2. Триггер updated_at
-- -----------------------------------------------------------------------------

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := pg_catalog.now();
  return new;
end;
$$;

create trigger transactions_set_updated_at
  before update on public.transactions
  for each row execute function public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 3. Хелперы RLS (security definer, чтобы читать family_members в обход RLS)
-- -----------------------------------------------------------------------------

create or replace function public.is_family_member(family_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.family_members fm
    where fm.family_id = is_family_member.family_id
      and fm.user_id = (select auth.uid())
  );
$$;

create or replace function public.is_family_owner(family_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.family_members fm
    where fm.family_id = is_family_owner.family_id
      and fm.user_id = (select auth.uid())
      and fm.role = 'owner'
  );
$$;

-- exists() никогда не возвращает NULL, поэтому при auth.uid() IS NULL оба
-- хелпера возвращают false — анонимный/неаутентифицированный доступ закрыт.

-- -----------------------------------------------------------------------------
-- 4. RLS
-- -----------------------------------------------------------------------------

alter table public.families enable row level security;
alter table public.family_members enable row level security;
alter table public.accounts enable row level security;
alter table public.categories enable row level security;
alter table public.transactions enable row level security;

-- families: читают участники, обновляет владелец; INSERT/DELETE — только через RPC
create policy families_select_members on public.families
  for select to authenticated
  using (public.is_family_member(id));

create policy families_update_owners on public.families
  for update to authenticated
  using (public.is_family_owner(id))
  with check (public.is_family_owner(id));

-- family_members: только чтение участникам; изменения — через RPC
create policy family_members_select_members on public.family_members
  for select to authenticated
  using (public.is_family_member(family_id));

-- accounts
create policy accounts_select_members on public.accounts
  for select to authenticated
  using (public.is_family_member(family_id));

create policy accounts_insert_members on public.accounts
  for insert to authenticated
  with check (public.is_family_member(family_id));

create policy accounts_update_members on public.accounts
  for update to authenticated
  using (public.is_family_member(family_id))
  with check (public.is_family_member(family_id));

create policy accounts_delete_members on public.accounts
  for delete to authenticated
  using (public.is_family_member(family_id));

-- categories
create policy categories_select_members on public.categories
  for select to authenticated
  using (public.is_family_member(family_id));

create policy categories_insert_members on public.categories
  for insert to authenticated
  with check (public.is_family_member(family_id));

create policy categories_update_members on public.categories
  for update to authenticated
  using (public.is_family_member(family_id))
  with check (public.is_family_member(family_id));

create policy categories_delete_members on public.categories
  for delete to authenticated
  using (public.is_family_member(family_id));

-- transactions
create policy transactions_select_members on public.transactions
  for select to authenticated
  using (public.is_family_member(family_id));

create policy transactions_insert_members on public.transactions
  for insert to authenticated
  with check (public.is_family_member(family_id));

create policy transactions_update_members on public.transactions
  for update to authenticated
  using (public.is_family_member(family_id))
  with check (public.is_family_member(family_id));

create policy transactions_delete_members on public.transactions
  for delete to authenticated
  using (public.is_family_member(family_id));

-- -----------------------------------------------------------------------------
-- 5. Права доступа
--    anon не имеет доступа к таблицам; authenticated получает только нужное.
--    (В Supabase default privileges выдают таблицы anon/authenticated,
--    поэтому явно отзываем и выдаём заново.)
-- -----------------------------------------------------------------------------

revoke all on table
  public.families,
  public.family_members,
  public.accounts,
  public.categories,
  public.transactions
from public, anon, authenticated;

grant usage on schema public to authenticated;

grant select, insert, update, delete on table
  public.accounts,
  public.categories,
  public.transactions
to authenticated;

grant select, update on table public.families to authenticated;
grant select on table public.family_members to authenticated;

-- -----------------------------------------------------------------------------
-- 6. Генератор кода приглашения (внутренний; снаружи не вызывается)
-- -----------------------------------------------------------------------------

create or replace function public.generate_invite_code()
returns text
language plpgsql
volatile
set search_path = public
as $$
declare
  v_alphabet constant text := 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  v_bytes bytea;
  v_code  text := '';
  v_b     integer;
begin
  -- Берём случайные байты из gen_random_uuid() (CSPRNG Postgres).
  -- Отбраковка байтов >= 216 (= 36 * 6) исключает смещение по модулю.
  while char_length(v_code) < 8 loop
    v_bytes := uuid_send(gen_random_uuid());
    for i in 0..15 loop
      exit when char_length(v_code) = 8;
      v_b := get_byte(v_bytes, i);
      if v_b < 216 then
        v_code := v_code || substr(v_alphabet, (v_b % 36) + 1, 1);
      end if;
    end loop;
  end loop;
  return v_code;
end;
$$;

revoke all on function public.generate_invite_code() from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 7. RPC
-- -----------------------------------------------------------------------------

-- create_family: создаёт семью, владельца, счета и категории по умолчанию.
-- Возвращает одну строку public.families => в supabase-js data — объект.
create or replace function public.create_family(p_name text, p_display_name text)
returns public.families
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid     uuid := auth.uid();
  v_name    text := btrim(coalesce(p_name, ''));
  v_display text := btrim(coalesce(p_display_name, ''));
  v_code    text;
  v_family  public.families;
begin
  if v_uid is null then
    raise exception 'Требуется вход в аккаунт' using errcode = '28000';
  end if;
  if char_length(v_name) not between 1 and 80 then
    raise exception 'Укажите название семьи (от 1 до 80 символов)' using errcode = '22023';
  end if;
  if char_length(v_display) not between 1 and 60 then
    raise exception 'Укажите имя (от 1 до 60 символов)' using errcode = '22023';
  end if;

  -- Генерируем код в цикле до уникального; гонку ловим по unique_violation.
  loop
    v_code := public.generate_invite_code();
    begin
      insert into public.families (name, invite_code, created_by)
      values (v_name, v_code, v_uid)
      returning * into v_family;
      exit;
    exception when unique_violation then
      null; -- коллизия кода приглашения — пробуем ещё раз
    end;
  end loop;

  insert into public.family_members (family_id, user_id, display_name, role)
  values (v_family.id, v_uid, v_display, 'owner');

  insert into public.accounts (family_id, name, kind) values
    (v_family.id, 'Карта', 'card'),
    (v_family.id, 'Наличные', 'cash');

  insert into public.categories (family_id, name, kind, color, sort_order) values
    (v_family.id, 'Жильё',             'expense', '#ef4444', 10),
    (v_family.id, 'Продукты',          'expense', '#f97316', 20),
    (v_family.id, 'Транспорт',         'expense', '#eab308', 30),
    (v_family.id, 'Здоровье',          'expense', '#22c55e', 40),
    (v_family.id, 'Дети',              'expense', '#06b6d4', 50),
    (v_family.id, 'Развлечения',       'expense', '#3b82f6', 60),
    (v_family.id, 'Одежда',            'expense', '#8b5cf6', 70),
    (v_family.id, 'Связь и интернет',  'expense', '#ec4899', 80),
    (v_family.id, 'Кафе и рестораны',  'expense', '#f43f5e', 90),
    (v_family.id, 'Подарки',           'expense', '#d946ef', 100),
    (v_family.id, 'Прочее',            'expense', '#64748b', 110),
    (v_family.id, 'Зарплата',          'income',  '#16a34a', 10),
    (v_family.id, 'Премия',            'income',  '#22c55e', 20),
    (v_family.id, 'Подарки',           'income',  '#10b981', 30),
    (v_family.id, 'Проценты',          'income',  '#14b8a6', 40),
    (v_family.id, 'Прочее',            'income',  '#64748b', 50);

  return v_family;
end;
$$;

-- join_family: присоединяет к семье по коду. Повторный вызов (и гонка)
-- не создаёт дубль: ON CONFLICT DO NOTHING, возвращается та же семья.
create or replace function public.join_family(p_code text, p_display_name text)
returns public.families
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid     uuid := auth.uid();
  v_code    text := upper(btrim(coalesce(p_code, '')));
  v_display text := btrim(coalesce(p_display_name, ''));
  v_family  public.families;
begin
  if v_uid is null then
    raise exception 'Требуется вход в аккаунт' using errcode = '28000';
  end if;
  if char_length(v_display) not between 1 and 60 then
    raise exception 'Укажите имя (от 1 до 60 символов)' using errcode = '22023';
  end if;
  if v_code = '' then
    raise exception 'Введите код приглашения' using errcode = '22023';
  end if;

  select * into v_family from public.families where invite_code = v_code;
  if not found then
    raise exception 'Семья с таким кодом приглашения не найдена' using errcode = 'P0002';
  end if;

  insert into public.family_members (family_id, user_id, display_name, role)
  values (v_family.id, v_uid, v_display, 'member')
  on conflict (family_id, user_id) do nothing;

  return v_family;
end;
$$;

-- regenerate_invite_code: только владелец; если семей-владельца несколько —
-- берётся первая (по дате вступления). Возвращает новый код (строка).
create or replace function public.regenerate_invite_code()
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid       uuid := auth.uid();
  v_family_id uuid;
  v_code      text;
begin
  if v_uid is null then
    raise exception 'Требуется вход в аккаунт' using errcode = '28000';
  end if;

  select fm.family_id into v_family_id
  from public.family_members fm
  where fm.user_id = v_uid
    and fm.role = 'owner'
  order by fm.created_at
  limit 1;

  if v_family_id is null then
    raise exception 'Только владелец семьи может обновить код приглашения'
      using errcode = '42501';
  end if;

  loop
    v_code := public.generate_invite_code();
    begin
      update public.families set invite_code = v_code where id = v_family_id;
      exit;
    exception when unique_violation then
      null; -- коллизия — пробуем ещё раз
    end;
  end loop;

  return v_code;
end;
$$;

-- update_my_display_name: имя текущего пользователя во всех его семьях.
create or replace function public.update_my_display_name(p_name text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid  uuid := auth.uid();
  v_name text := btrim(coalesce(p_name, ''));
begin
  if v_uid is null then
    raise exception 'Требуется вход в аккаунт' using errcode = '28000';
  end if;
  if char_length(v_name) not between 1 and 60 then
    raise exception 'Укажите имя (от 1 до 60 символов)' using errcode = '22023';
  end if;

  update public.family_members
  set display_name = v_name
  where user_id = v_uid;

  if not found then
    raise exception 'Вы не состоите ни в одной семье' using errcode = 'P0002';
  end if;
end;
$$;

-- Права на RPC: только authenticated (public/anon отзываем).
revoke all on function public.create_family(text, text) from public, anon, authenticated;
revoke all on function public.join_family(text, text) from public, anon, authenticated;
revoke all on function public.regenerate_invite_code() from public, anon, authenticated;
revoke all on function public.update_my_display_name(text) from public, anon, authenticated;
revoke all on function public.is_family_member(uuid) from public, anon, authenticated;
revoke all on function public.is_family_owner(uuid) from public, anon, authenticated;
revoke all on function public.set_updated_at() from public, anon, authenticated;

grant execute on function public.create_family(text, text) to authenticated;
grant execute on function public.join_family(text, text) to authenticated;
grant execute on function public.regenerate_invite_code() to authenticated;
grant execute on function public.update_my_display_name(text) to authenticated;
grant execute on function public.is_family_member(uuid) to authenticated;
grant execute on function public.is_family_owner(uuid) to authenticated;

-- Сообщить PostgREST (Supabase API) о новой схеме.
notify pgrst, 'reload schema';
