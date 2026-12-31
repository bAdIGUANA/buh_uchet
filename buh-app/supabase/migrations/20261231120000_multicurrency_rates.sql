-- =============================================================================
-- v1.1: базовая валюта BYN, мультивалютные операции, курсы myfin.by
-- Инкрементальная миграция поверх 20261231000000_init.sql.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Семьи: базовая валюта BYN
-- -----------------------------------------------------------------------------

update public.families
set currency = 'BYN'
where currency <> 'BYN';

alter table public.families
  alter column currency set default 'BYN';

alter table public.families
  drop constraint if exists families_currency_check;

alter table public.families
  add constraint families_currency_check
  check (currency in ('BYN', 'USD', 'EUR', 'RUB'));

-- -----------------------------------------------------------------------------
-- 2. Операции: поля базовой суммы, курса и источника курса
-- -----------------------------------------------------------------------------

alter table public.transactions
  add column base_currency      text not null default 'BYN',
  add column base_amount_minor  bigint,
  add column exchange_rate      numeric(18, 8),
  add column rate_date          date not null default current_date,
  add column rate_source        text not null default 'manual';

-- Существующие операции (продакшена нет) переводим в BYN 1:1.
update public.transactions
set currency          = 'BYN',
    base_currency     = 'BYN',
    base_amount_minor = amount_minor,
    exchange_rate     = 1,
    rate_date         = occurred_on,
    rate_source       = 'base';

alter table public.transactions
  alter column currency set default 'BYN',
  alter column base_amount_minor set not null,
  alter column exchange_rate set not null;

alter table public.transactions
  drop constraint if exists transactions_currency_check;

alter table public.transactions
  add constraint transactions_currency_check
    check (currency in ('BYN', 'USD', 'EUR', 'RUB')),
  add constraint transactions_base_currency_check
    check (base_currency = 'BYN'),
  add constraint transactions_base_amount_minor_check
    check (base_amount_minor > 0),
  add constraint transactions_exchange_rate_check
    check (exchange_rate > 0),
  add constraint transactions_rate_source_check
    check (rate_source in ('base', 'myfin.by', 'manual')),
  -- Формула: base_amount_minor = round(amount_minor * exchange_rate)
  add constraint transactions_base_amount_formula_check
    check (base_amount_minor = round(amount_minor * exchange_rate)),
  -- Для BYN: курс 1, базовая сумма равна сумме, источник 'base'
  add constraint transactions_byn_rules_check
    check (
      currency <> 'BYN'
      or (exchange_rate = 1 and base_amount_minor = amount_minor and rate_source = 'base')
    );

-- Для BYN необязательные поля можно не передавать: триггер подставит
-- производные значения до проверки CHECK. Явно неверные значения (exchange_rate
-- <> 1, base_amount_minor <> amount_minor, rate_source <> 'base') отклоняются CHECK.
create or replace function public.normalize_transaction_base()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.currency = 'BYN' then
    if new.exchange_rate is null then
      new.exchange_rate := 1;
    end if;
    if new.base_amount_minor is null then
      new.base_amount_minor := new.amount_minor;
    end if;
    if new.rate_source is null or new.rate_source = 'manual' then
      new.rate_source := 'base';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.normalize_transaction_base() from public, anon, authenticated;

drop trigger if exists transactions_normalize_base on public.transactions;
create trigger transactions_normalize_base
  before insert or update on public.transactions
  for each row execute function public.normalize_transaction_base();

-- -----------------------------------------------------------------------------
-- 3. Курсы валют (кэш Edge Function rates, доступ только service_role)
-- -----------------------------------------------------------------------------

create table public.exchange_rates (
  id            uuid primary key default gen_random_uuid(),
  rate_date     date not null,
  currency      text not null check (currency in ('USD', 'EUR', 'RUB')),
  base_currency text not null default 'BYN' check (base_currency = 'BYN'),
  buy_rate      numeric(18, 8) not null check (buy_rate > 0),
  sell_rate     numeric(18, 8) not null check (sell_rate > 0),
  raw_unit      integer not null default 1 check (raw_unit > 0),
  source        text not null default 'myfin.by',
  fetched_at    timestamptz not null default now(),
  constraint exchange_rates_rate_date_currency_source_key
    unique (rate_date, currency, source)
);

-- Последний сохранённый курс по валютам (fallback stale:true).
create index exchange_rates_source_rate_date_idx
  on public.exchange_rates (source, rate_date desc, currency);

alter table public.exchange_rates enable row level security;

-- Прямого доступа клиентам нет: RLS включён, политик нет, привилегии отозваны.
-- Чтение/запись делает Edge Function через service_role (обходит RLS).
revoke all on table public.exchange_rates from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant select, insert, update, delete on table public.exchange_rates to service_role';
  end if;
end;
$$;

-- Сообщить PostgREST (Supabase API) о новых колонках/таблице.
notify pgrst, 'reload schema';
