#!/usr/bin/env bash
# Repeatable QA smoke for buh-app migration on plain PostgreSQL 17 (no Supabase CLI/Docker).
# Creates a throwaway database, mocks Supabase's auth schema, applies the migration,
# runs qa_rls_smoke.sql and drops the database. Does not touch existing databases (e.g. buh_test).
#
# Usage:
#   bash tests/sql/run_local_smoke.sh
# Env overrides: PGHOST, PGPORT (default 55432), PG_BIN (default Homebrew postgresql@17).
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "$DIR/../.." && pwd)"
PG_BIN="${PG_BIN:-/opt/homebrew/opt/postgresql@17/bin}"
PSQL="${PSQL:-$PG_BIN/psql}"
CREATEDB="${CREATEDB:-$PG_BIN/createdb}"
DROPDB="${DROPDB:-$PG_BIN/dropdb}"
export PGHOST="${PGHOST:-/private/var/folders/g1/f5nbbd5s44n3jfsmx36m5jbw0000gn/T/opencode}"
export PGPORT="${PGPORT:-55432}"
DB="buh_qa_$$"

cleanup() {
  "$DROPDB" -p "$PGPORT" --if-exists "$DB" >/dev/null 2>&1 || true
}
trap cleanup EXIT

"$CREATEDB" -p "$PGPORT" "$DB"

# Supabase has roles anon/authenticated; plain Postgres may not. Create them once if missing (cluster-wide, harmless).
"$PSQL" -p "$PGPORT" -d postgres -v ON_ERROR_STOP=1 -q <<'SQL'
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
end $$;
SQL

"$PSQL" -p "$PGPORT" -d "$DB" -v ON_ERROR_STOP=1 -q -f "$DIR/00_local_auth_mock.sql"
"$PSQL" -p "$PGPORT" -d "$DB" -v ON_ERROR_STOP=1 -q -f "$APP_DIR/supabase/migrations/20261231000000_init.sql"
"$PSQL" -p "$PGPORT" -d "$DB" -v ON_ERROR_STOP=1 -q -f "$DIR/qa_rls_smoke.sql"

echo "OK: SQL smoke passed (throwaway DB $DB)"
