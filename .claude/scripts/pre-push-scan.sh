#!/usr/bin/env bash
# Stack-neutral pre-push scan. Run from the project root: bash .claude/scripts/pre-push-scan.sh
# Stack-specific checks (typecheck, tests, build) live in the pre-push-audit skill.
set -uo pipefail
ERRORS=0; WARNINGS=0
red()    { echo -e "\033[31m[BLOCK]\033[0m $1"; ERRORS=$((ERRORS+1)); }
yellow() { echo -e "\033[33m[WARN]\033[0m  $1"; WARNINGS=$((WARNINGS+1)); }
green()  { echo -e "\033[32m[OK]\033[0m    $1"; }

echo "=== Pre-push scan: $(basename "$PWD") ==="

# Outgoing diff: commits not yet on upstream, else last commit; plus anything staged.
if git rev-parse '@{u}' >/dev/null 2>&1; then RANGE='@{u}..HEAD'; else RANGE='HEAD~1..HEAD'; fi
DIFF=$( { git diff "$RANGE" 2>/dev/null; git diff --cached; } | grep '^+' | grep -v '^+++' )

# 1. env files
TRACKED_ENV=$(git ls-files | grep -E '(^|/)\.env' | grep -vE '\.env\.(example|sample|template)$' || true)
if [ -n "$TRACKED_ENV" ]; then red "env file tracked: $TRACKED_ENV — git rm --cached it"; else green "no .env tracked"; fi

# 2. secrets in outgoing diff (assignments of long literal values, and well-known key formats)
SECRET_RE='((password|passwd|secret|api[_-]?key|token|private[_-]?key)["'\'']?\s*[:=]\s*["'\''][^"'\'' ]{12,}|sk_live_[0-9a-zA-Z]{10,}|sk-[A-Za-z0-9_-]{20,}|re_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{30,}|xox[bp]-[A-Za-z0-9-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)'
HITS=$(grep -iE "$SECRET_RE" <<<"$DIFF" | grep -viE 'process\.env|os\.environ|getenv|example|placeholder|your[_-]' || true)
if [ -n "$HITS" ]; then red "possible secret in outgoing changes:"; echo "$HITS" | cut -c1-160; else green "no secret patterns in outgoing diff"; fi

# 3. key/dump files. Prisma migrations are schema source and must be tracked; any other .sql still blocks.
BAD=$(git ls-files | grep -E '\.(pem|key|p12|pfx|sql|dump|sqlite|db)$' \
  | grep -vE '^apps/api/prisma/migrations/[^/]+/migration\.sql$' || true)
[ -n "$BAD" ] && red "sensitive file types tracked: $BAD" || green "no key/dump files tracked"

# 4. local Claude settings
git ls-files | grep -q '\.claude/settings\.local\.json' && red ".claude/settings.local.json is tracked"

# 5. debug output + type escapes added
grep -E 'console\.log\(|debugger;|print\(.*DEBUG' <<<"$DIFF" >/dev/null && yellow "debug output added (console.log/debugger)"
grep -E ':\s*any\b|as any\b|@ts-ignore|@ts-nocheck|# type: ignore' <<<"$DIFF" >/dev/null && yellow "type escape added (any / ts-ignore)"
grep -E 'TODO|FIXME|lorem ipsum' <<<"$DIFF" >/dev/null && yellow "TODO/FIXME/placeholder text added"

echo; echo "=== $ERRORS blocker(s), $WARNINGS warning(s) ==="
[ "$ERRORS" -gt 0 ] && { echo "Push BLOCKED."; exit 1; }
echo "Scan passed — continue with the pre-push-audit skill's project checks."
