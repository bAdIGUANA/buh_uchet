-- Minimal mock of Supabase's `auth` schema, used ONLY for local SQL smoke on plain PostgreSQL.
-- NOT part of the app / migration. On real Supabase this schema already exists.

create schema if not exists auth;

create table auth.users (
  id    uuid primary key,
  email text
);

-- Same lookup order as Supabase auth.uid(): current_setting('request.jwt.claim.sub')
-- then request.jwt.claims->>'sub'. Returns NULL when unauthenticated.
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
