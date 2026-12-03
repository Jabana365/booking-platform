#!/usr/bin/env bash
# Proves that a backup restores: into a database of its own, which is dropped again, never the live
# one.   restore-check.sh <name|latest>, with the private key mounted at /key
set -euo pipefail

fail() { echo "restore failed: $*" >&2; exit 1; }
need() { [ -n "${!1:-}" ] || fail "$2 is not set"; }

wanted=${1:-}
[ -n "$wanted" ] || fail "say which backup: its name, or latest"
for name in PGHOST PGUSER PGPASSWORD PGDATABASE; do need "$name" "$name"; done
[ -r /key ] || fail "mount the private key at /key"
target=restore_check
[ "$PGDATABASE" != "$target" ] || fail "PGDATABASE must not be $target"

remote=${BACKUP_REMOTE:-}
if [ -z "$remote" ]; then
  need BACKUP_SPACES_BUCKET BACKUP_SPACES_BUCKET
  remote="spaces:$BACKUP_SPACES_BUCKET/pg"
fi

if [ "$wanted" = latest ]; then
  # The names sort by the time they were made.
  wanted=$(rclone lsf --files-only --include 'booking-*.dump.age' "$remote" | sort | tail -n 1) ||
    fail "the backups cannot be listed"
  [ -n "$wanted" ] || fail "there is no backup"
fi

work=$(mktemp -d)
# Holds every customer's data in the clear, so none of it outlives the check.
trap 'rm -r "$work"; dropdb --if-exists "$target"' EXIT

rclone copyto "$remote/$wanted" "$work/backup.age" || fail "the backup cannot be fetched"
age --decrypt --identity /key --output "$work/db.dump" "$work/backup.age" ||
  fail "decryption failed: is this the right private key, and the file whole?"

dropdb --if-exists "$target"
createdb "$target"
pg_restore --no-owner --exit-on-error --dbname="$target" "$work/db.dump" || fail "the dump does not restore"

tables=$(psql -d "$target" -Atc "select tablename from pg_tables where schemaname = 'public' order by 1")
[ -n "$tables" ] || fail "the restored database holds no table"
for table in $tables; do
  rows=$(psql -d "$target" -Atc "select count(*) from \"$table\"")
  echo "$table $rows"
done
echo "restore ok $wanted"
