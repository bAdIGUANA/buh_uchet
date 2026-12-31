#!/usr/bin/env bash
# Independent QA backend verification for buh-app on plain PostgreSQL 17.
# Creates its own throwaway DB, mimics Supabase default privileges (so the
# migration's REVOKEs are actually exercised), applies the migration from
# scratch with ON_ERROR_STOP=1, then runs qa_backend_rls.sql.
# Also checks that re-running the migration fails cleanly (documented as non-idempotent).
#
# Usage: bash tests/sql/qa_backend_run.sh
# Env: PGHOST, PGPORT (default 55432), PG_BIN (default Homebrew postgresql@17)
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "$DIR/../.." && pwd)"
PG_BIN="${PG_BIN:-/opt/homebrew/opt/postgresql@17/bin}"
PSQL="${PSQL:-$PG_BIN/psql}"
CREATEDB="${CREATEDB:-$PG_BIN/createdb}"
DROPDB="${DROPDB:-$PG_BIN/dropdb}"
export PGHOST="${PGHOST:-/private/var/folders/g1/f5nbbd5s44n3jfsmx36m5jbw0000gn/T/opencode}"
export PGPORT="${PGPORT:-55432}"
DB="qa_backend_$$"
MIGR="$APP_DIR/supabase/migrations/20261231000000_init.sql"

cleanup() {
  "$DROPDB" -p "$PGPORT" --if-exists "$DB" >/dev/null 2>&1 || true
}
trap cleanup EXIT

"$CREATEDB" -p "$PGPORT" "$DB"

# Roles that Supabase projects have (cluster-wide, harmless if already present).
"$PSQL" -p "$PGPORT" -d postgres -v ON_ERROR_STOP=1 -q <<'SQL'
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin;
  end if;
end $$;
SQL

# Mimic Supabase's default privileges in public for the migration role (postgres):
# new tables/functions/sequences would be granted to anon + authenticated unless
# the migration explicitly revokes them. This makes the privilege assertions real.
"$PSQL" -p "$PGPORT" -d "$DB" -v ON_ERROR_STOP=1 -q <<'SQL'
alter default privileges in schema public grant all on tables to anon, authenticated;
alter default privileges in schema public grant all on functions to anon, authenticated;
alter default privileges in schema public grant all on sequences to anon, authenticated;
SQL

"$PSQL" -p "$PGPORT" -d "$DB" -v ON_ERROR_STOP=1 -q -f "$DIR/qa_backend_auth_mock.sql"
"$PSQL" -p "$PGPORT" -d "$DB" -v ON_ERROR_STOP=1 -q -1 -f "$MIGR"
"$PSQL" -p "$PGPORT" -d "$DB" -v ON_ERROR_STOP=1 -q -f "$DIR/qa_backend_rls.sql"

# Re-run migration on already-migrated schema: must fail (documented non-idempotent).
set +e
RERUN_OUT="$("$PSQL" -p "$PGPORT" -d "$DB" -v ON_ERROR_STOP=1 -q -f "$MIGR" 2>&1)"
RERUN_RC=$?
set -e
if [ "$RERUN_RC" -eq 0 ]; then
  echo "FAIL: migration re-run unexpectedly succeeded" >&2
  exit 1
fi
if ! printf '%s' "$RERUN_OUT" | grep -q 'already exists'; then
  echo "FAIL: migration re-run failed for an unexpected reason: $RERUN_OUT" >&2
  exit 1
fi
echo "OK: migration re-run rejected as documented (already exists)"

# Apply in a fresh DB without the -1 wrapper to confirm psql without --single-transaction
# also succeeds cleanly (not an assertion, just a sanity check).
DB2="qa_backend_$$_b"
"$CREATEDB" -p "$PGPORT" "$DB2"
trap '"$DROPDB" -p "$PGPORT" --if-exists "$DB2" >/dev/null 2>&1 || true; cleanup' EXIT
"$PSQL" -p "$PGPORT" -d "$DB2" -v ON_ERROR_STOP=1 -q -f "$DIR/qa_backend_auth_mock.sql"
"$PSQL" -p "$PGPORT" -d "$DB2" -v ON_ERROR_STOP=1 -q -f "$MIGR"
echo "OK: migration applies cleanly on fresh DB (with and without --single-transaction)"
