#!/usr/bin/env bash
# One encrypted dump of the database, stored off the server. Older backups are deleted only once the
# new one is stored.
set -euo pipefail

fail() { echo "backup failed: $*" >&2; exit 1; }
need() { [ -n "${!1:-}" ] || fail "$2 is not set"; }

for name in PGHOST PGUSER PGPASSWORD PGDATABASE; do need "$name" "$name"; done
need BACKUP_AGE_RECIPIENT BACKUP_AGE_RECIPIENT
days=${BACKUP_RETENTION_DAYS:-14}
[[ $days =~ ^[1-9][0-9]*$ ]] || fail "BACKUP_RETENTION_DAYS must be a whole number of days, at least 1"

remote=${BACKUP_REMOTE:-}
if [ -z "$remote" ]; then
  need BACKUP_SPACES_BUCKET BACKUP_SPACES_BUCKET
  need RCLONE_CONFIG_SPACES_ENDPOINT SPACES_ENDPOINT
  need RCLONE_CONFIG_SPACES_ACCESS_KEY_ID SPACES_KEY
  need RCLONE_CONFIG_SPACES_SECRET_ACCESS_KEY SPACES_SECRET
  remote="spaces:$BACKUP_SPACES_BUCKET/pg"
fi

work=$(mktemp -d)
trap 'rm -r "$work"' EXIT
name="booking-$(date -u +%Y%m%dT%H%M%SZ).dump.age"

pg_dump --format=custom --file="$work/db.dump" || fail "the database could not be dumped"
pg_restore --list "$work/db.dump" >/dev/null || fail "the dump cannot be read back"
age --recipient "$BACKUP_AGE_RECIPIENT" --output "$work/$name" "$work/db.dump" ||
  fail "encryption failed: is BACKUP_AGE_RECIPIENT an age public key?"
rm "$work/db.dump"

bytes=$(stat -c %s "$work/$name")
rclone copyto "$work/$name" "$remote/$name" || fail "the upload failed"
stored=$(rclone lsf --format s "$remote/$name") || fail "the stored backup cannot be listed"
[ "$stored" = "$bytes" ] || fail "the stored backup is $stored bytes, not $bytes"

rclone delete --min-age "${days}d" --include 'booking-*.dump.age' "$remote" ||
  fail "the new backup is stored, but older ones could not be deleted"
echo "backup ok $name $bytes"
