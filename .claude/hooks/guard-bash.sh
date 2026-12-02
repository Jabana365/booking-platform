#!/usr/bin/env bash
# PreToolUse guard for Bash. Hook input arrives as JSON on stdin; exit 2 blocks the call and shows stderr to Claude.
#
# This is a speed bump against accidental destructive commands, NOT a security boundary. Shell
# syntax can always be obfuscated faster than a regex can follow it. Known gaps: command
# substitution that builds the word (`$(echo git) push`), variables (`$G push`), `eval`, scripts the
# command writes and then runs, and `git -C "dir with spaces" push`. The real controls are the
# permissions.deny rules in settings.json and the user running `git push` themselves with
# credentials only they hold.
block() { echo "BLOCKED: $1" >&2; exit 2; }

raw=$(jq -r '.tool_input.command // empty') || block "could not parse hook input; refusing to guess."
# Join backslash-newline continuations first, the way bash does.
raw=${raw//$'\\\n'/}

# Two views of the command; a rule fires if either matches.
#  segmented: shell metacharacters become command boundaries (one command per line), so
#             `git push;ls`, `(git push)` and `$(git push)` are seen exactly.
#  flat:      quotes and backslashes removed and everything on one line, so `git "push"`,
#             `g"i"t push`, `git pu\sh` and `rm -r "a;b" -f` are seen too.
segmented=$(printf '%s' "$raw" | tr ';&|()<>`{}' '\n' | tr '\t' ' ' | tr -s ' ')
flat=$(printf '%s' "$raw" | tr -d "\"'\\\\" | tr ';&|()<>`{}\n\t' ' ' | tr -s ' ')

# `git` followed by any global options (-C <dir>, -c k=v, --no-pager, ...) before the subcommand.
GIT='git( +-[^ ]+( +[^- ][^ ]*)?)*'

for view in "$segmented" "$flat"; do
  grep -Eq "$GIT +push( |\$)" <<<"$view" && block "run the pre-push-audit skill first; the user pushes manually."
  grep -Eq "$GIT +reset( +[^ ]+)* +--hard( |\$)" <<<"$view" && block "destructive git command — ask the user first."
  grep -Eq "$GIT +clean( +[^ ]+)* +(--force|-[a-zA-Z]*f[a-zA-Z]*)( |\$)" <<<"$view" && block "destructive git command — ask the user first."

  # rm: block when the same command carries both a recursive and a force flag, in any form or order.
  # The flat view checks flags across the whole command, so it can over-block, e.g. `rm -r x; ls -f`.
  rm_cmds=$(grep -oE '(^|[^[:alnum:]_.-])rm( +[^ ]+)*' <<<"$view")
  if [ -n "$rm_cmds" ] \
    && grep -Eq ' (-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)( |$)' <<<"$rm_cmds" \
    && grep -Eq ' (-[a-zA-Z]*f[a-zA-Z]*|--force)( |$)' <<<"$rm_cmds"; then
    block "recursive force delete disallowed. Delete specific files, or ask the user."
  fi
done
exit 0
