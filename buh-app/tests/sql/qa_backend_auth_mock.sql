-- QA backend: minimal independent mock of Supabase auth schema for plain PostgreSQL.
-- Used only by qa_backend_run.sh; not part of the app or migration.

create schema if not exists auth;

create table auth.users (
  id         uuid primary key,
  email      text,
  created_at timestamptz not null default now()
);

-- Mirrors Supabase auth.uid(): first request.jwt.claim.sub, then request.jwt.claims->>'sub'.
create or replace function auth.uid()
returns uuid
language sql
stable
as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'
  )::uuid;
$$;

grant usage on schema auth to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
