#!/usr/bin/env bash
# Proves on a running local stack that a backup is made, encrypted and restores, and that a run that
# fails deletes nothing. Nothing leaves the machine: a throwaway volume stands in for the bucket.
#   COMPOSE="docker compose -p <project> --env-file <file>" ops/test-backup.sh
set -euo pipefail
cd "$(dirname "$0")/.."

read -r -a compose <<<"${COMPOSE:-docker compose}"
volume=booking-backup-test
keys=$(mktemp -d)
seen="$keys/output"
cleanup() {
  docker volume rm "$volume" >/dev/null 2>&1 || true
  rm -r "$keys"
}
trap cleanup EXIT
docker volume rm "$volume" >/dev/null 2>&1 || true

fail() { echo "FAIL: $*" >&2; tail -20 "$seen" >&2 || true; exit 1; }
ok() { echo "ok: $*"; }

tool() { "${compose[@]}" run --rm -T "$@"; }
run() { tool -v "$volume:/backups" -e BACKUP_REMOTE=/backups/pg -e "BACKUP_AGE_RECIPIENT=$recipient" "$@"; }
said() { "$@" >>"$seen" 2>&1; }
# Fails, and for the reason given.
refused() {
  local reason=$1 out
  shift
  if out=$("$@" 2>&1); then
    echo "$out" >>"$seen"
    return 1
  fi
  echo "$out" >>"$seen"
  grep -qF "$reason" <<<"$out"
}
inside() { run backup bash -c "$1"; }
exists() { inside "test -e /backups/pg/$1" >/dev/null 2>&1; }
aged() { inside "mkdir -p /backups/pg && touch -d @\$(( \$(date +%s) - $2 * 86400 )) /backups/pg/$1"; }
live() {
  "${compose[@]}" exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "$0"' "
    select 'AuditLog ' || count(*) from \"AuditLog\" union all
    select 'Booking ' || count(*) from \"Booking\" union all
    select 'Inquiry ' || count(*) from \"Inquiry\" union all
    select 'Tenant ' || count(*) from \"Tenant\" order by 1"
}
databases() {
  "${compose[@]}" exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "select datname from pg_database"'
}

for pair in key other; do
  tool --no-deps backup age-keygen >"$keys/$pair" 2>>"$seen" || fail "the backup tool does not run"
  # Throwaway keys, readable by the tool's own user on any host.
  chmod 644 "$keys/$pair"
done
chmod 755 "$keys"
recipient=$(sed -n 's/^# public key: //p' "$keys/key")
[ -n "$recipient" ] || fail "no key pair was made"

refused 'backup failed: BACKUP_AGE_RECIPIENT is not set' run -e BACKUP_AGE_RECIPIENT= backup ||
  fail "a run without a recipient was not refused by name"
ok "refuses to run without a recipient, naming it"

said run backup || fail "the first backup failed"
inside 'head -c 18 /backups/pg/booking-*.dump.age' | grep -q '^age-encryption.org' || fail "the backup is not encrypted"
ok "makes an encrypted backup"

old=booking-20000101T000000Z.dump.age
recent=booking-20000102T000000Z.dump.age
aged "$old" 15
aged "$recent" 13
aged notes.txt 30
said run backup || fail "the second backup failed"
exists "$old" && fail "a backup 15 days old was kept"
exists "$recent" || fail "a backup 13 days old was deleted"
exists notes.txt || fail "something that is no backup was deleted"
ok "deletes backups past their age, and nothing else"

aged "$old" 15
wrong=a-wrong-secret-that-must-not-be-shown
refused 'backup failed: encryption failed' run -e BACKUP_AGE_RECIPIENT=age1notakey backup ||
  fail "a bad recipient was not refused"
refused 'backup failed: the database could not be dumped' run -e "PGPASSWORD=$wrong" backup ||
  fail "a wrong database password was not refused"
refused 'backup failed: the upload failed' run -e RCLONE_MAX_TRANSFER=1B backup ||
  fail "an upload cut off was not refused"
refused 'backup failed: the upload failed' run -e BACKUP_REMOTE= -e BACKUP_SPACES_BUCKET=example \
  -e RCLONE_CONFIG_SPACES_ENDPOINT=http://127.0.0.1:9 -e RCLONE_CONFIG_SPACES_ACCESS_KEY_ID=example \
  -e "RCLONE_CONFIG_SPACES_SECRET_ACCESS_KEY=$wrong" -e RCLONE_RETRIES=1 -e RCLONE_LOW_LEVEL_RETRIES=1 backup ||
  fail "an unreachable store was not refused"
refused 'backup failed: BACKUP_RETENTION_DAYS' run -e BACKUP_RETENTION_DAYS=0 backup ||
  fail "a retention of no days was accepted"
exists "$old" || fail "a failed run deleted an old backup"
ok "a run that fails says so and deletes nothing"

# The settings a server uses, against an S3 store on the container's own loopback. A key limited to
# one bucket may not create buckets, so no run may try to.
sent=$(run -e BACKUP_REMOTE= -e BACKUP_SPACES_BUCKET=example -e RCLONE_DUMP=headers \
  -e RCLONE_CONFIG_SPACES_ENDPOINT=http://127.0.0.1:9000 -e RCLONE_CONFIG_SPACES_ACCESS_KEY_ID=example \
  -e "RCLONE_CONFIG_SPACES_SECRET_ACCESS_KEY=$wrong" backup bash -c '
    mkdir -p /tmp/s3/example
    RCLONE_DUMP= rclone serve s3 /tmp/s3 --addr 127.0.0.1:9000 \
      --auth-key "example,$RCLONE_CONFIG_SPACES_SECRET_ACCESS_KEY" >/dev/null 2>&1 &
    for _ in $(seq 100); do nc -z 127.0.0.1 9000 && break; sleep 0.1; done
    backup-pg.sh' 2>&1) || { echo "$sent" >>"$seen"; fail "a backup to an S3 store failed"; }
echo "$sent" >>"$seen"
grep -q '^backup ok ' <<<"$sent" || fail "a backup to an S3 store did not report success"
grep -qE ' PUT /example/pg/booking-' <<<"$sent" || fail "no upload was seen"
if grep -qE ' PUT /example/?(\?[^ ]*)? HTTP' <<<"$sent"; then fail "the backup tried to create the bucket"; fi
ok "stores a backup in an S3 store without trying to create the bucket"

before=$(live)
restored=$(run -v "$keys/key:/key:ro" backup restore-check.sh latest 2>>"$seen") || fail "the restore failed"
echo "$restored" >>"$seen"
for line in AuditLog Booking Inquiry Tenant; do
  want=$(grep "^$line " <<<"$before")
  grep -qx "$want" <<<"$restored" || fail "restored rows differ from the live ones: wanted $want"
done
ok "restores the latest backup with the live row counts"

refused 'restore failed: decryption failed' run -v "$keys/other:/key:ro" backup restore-check.sh latest ||
  fail "the wrong key was not refused"
latest=$(inside 'ls /backups/pg | grep ^booking- | sort | tail -1' | tr -d '\r')
inside "truncate -s \$((\$(stat -c %s /backups/pg/$latest) - 200)) /backups/pg/$latest"
refused 'restore failed: decryption failed' run -v "$keys/key:/key:ro" backup restore-check.sh "$latest" ||
  fail "a cut-off file was not refused"
refused 'restore failed: mount the private key' run backup restore-check.sh latest ||
  fail "a restore without a key was not refused"
[ "$(live)" = "$before" ] || fail "the live database changed"
databases | grep -qx restore_check && fail "a copy of the data was left behind"
ok "a restore that cannot be done fails and leaves the live database alone"

grep -q "$wrong" "$seen" && fail "a password or a secret key was shown"
grep -q 'AGE-SECRET-KEY' "$seen" && fail "a private key was shown"
ok "shows no password, secret or private key"
