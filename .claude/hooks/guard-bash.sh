#!/usr/bin/env bash
# PreToolUse guard for Bash. Hook input arrives as JSON on stdin; exit 2 blocks the call and shows stderr to Claude.
cmd=$(jq -r '.tool_input.command // empty')
case "$cmd" in
  *"git push"*) echo "BLOCKED: run the pre-push-audit skill first; the user pushes manually." >&2; exit 2 ;;
  *"rm -rf"*|*"rm -fr"*) echo "BLOCKED: rm -rf disallowed. Delete specific files, or ask the user." >&2; exit 2 ;;
  *"git reset --hard"*|*"git clean -f"*) echo "BLOCKED: destructive git command — ask the user first." >&2; exit 2 ;;
esac
exit 0
