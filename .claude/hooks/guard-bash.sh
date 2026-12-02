#!/usr/bin/env bash
# PreToolUse guard for Bash. Hook input arrives as JSON on stdin; exit 2 blocks the call and shows stderr to Claude.
#
# This is a speed bump against accidental destructive commands, NOT a security boundary: a shell
# command can always be obfuscated ($(...), variables, eval, scripts it writes). The real controls
# are the permissions.deny rules in settings.json and the user running `git push` themselves with
# credentials only they hold.
block() { echo "BLOCKED: $1" >&2; exit 2; }

raw=$(jq -r '.tool_input.command // empty') || block "could not parse hook input; refusing to guess."
# Treat shell metacharacters as command boundaries (one command per line) and collapse tabs and
# repeated spaces, so `git push;ls`, `(git push)`, `$(git push)` and `git  push` are all seen.
cmd=$(printf '%s' "$raw" | tr ';&|()<>`{}' '\n' | tr '\t' ' ' | tr -s ' ')

# `git` followed by any global options (-C <dir>, -c k=v, --no-pager, ...) before the subcommand.
GIT='git( +-[^ ]+( +[^- ][^ ]*)?)*'

grep -Eq "$GIT +push( |\$)" <<<"$cmd" && block "run the pre-push-audit skill first; the user pushes manually."
grep -Eq "$GIT +reset( +[^ ]+)* +--hard( |\$)" <<<"$cmd" && block "destructive git command — ask the user first."
grep -Eq "$GIT +clean( +[^ ]+)* +(--force|-[a-zA-Z]*f[a-zA-Z]*)( |\$)" <<<"$cmd" && block "destructive git command — ask the user first."

# rm: block when the same command carries both a recursive and a force flag, in any form or order.
rm_cmds=$(grep -oE '(^|[^[:alnum:]_.-])rm( +[^ ]+)*' <<<"$cmd")
if [ -n "$rm_cmds" ] \
  && grep -Eq ' (-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)( |$)' <<<"$rm_cmds" \
  && grep -Eq ' (-[a-zA-Z]*f[a-zA-Z]*|--force)( |$)' <<<"$rm_cmds"; then
  block "recursive force delete disallowed. Delete specific files, or ask the user."
fi
exit 0
