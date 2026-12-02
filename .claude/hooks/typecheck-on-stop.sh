#!/usr/bin/env bash
# Stop gate: block the turn once if uncommitted .ts/.tsx changes have type errors.
# Monorepo variant: runs tsc in each workspace that has a tsconfig and local tsc, and only counts
# errors in changed files, so pre-existing errors elsewhere never trap a session.
input=$(cat)
[ "$(jq -r '.stop_hook_active // false' <<<"$input")" = "true" ] && exit 0
cd "${CLAUDE_PROJECT_DIR:-.}" || exit 0

changed=$(git status --porcelain --untracked-files=all -- '*.ts' '*.tsx' 2>/dev/null | awk '{print $NF}')
[ -z "$changed" ] && exit 0

errors=""
for ws in apps/api apps/web packages/shared; do
  tsc="$ws/node_modules/.bin/tsc"
  [ -x "$tsc" ] && [ -f "$ws/tsconfig.json" ] || continue
  # Tsc prints paths relative to the workspace; changed paths are relative to the repo root.
  ws_changed=$(printf '%s\n' $changed | grep "^$ws/" | sed "s#^$ws/##")
  [ -z "$ws_changed" ] && continue
  out=$(cd "$ws" && "./node_modules/.bin/tsc" --noEmit -p . 2>&1 | grep -F -f <(printf '%s\n' $ws_changed))
  [ -n "$out" ] && errors+="$(sed "s#^#$ws/#" <<<"$out")"$'\n'
done

[ -z "$errors" ] && exit 0
echo "Type errors in files changed this session — fix them before finishing:" >&2
echo "$errors" | head -30 >&2
exit 2
