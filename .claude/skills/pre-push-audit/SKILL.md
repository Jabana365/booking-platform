---
name: pre-push-audit
description: Use before every `git push`. Runs secrets scan, typecheck, lint, tests, build, and dependency audit. The PreToolUse hook blocks `git push` until this passes and the user pushes manually.
---

# Pre-Push Audit

Run every step; report each result. Any BLOCK → stop and fix.

## 1 — Scan
```bash
bash .claude/scripts/pre-push-scan.sh
```
Covers: tracked/staged `.env`, secret patterns in the outgoing diff, debug output, new type escapes.

## 2 — Project checks
```bash
pnpm typecheck
pnpm lint
docker compose -f docker-compose.test.yml up -d   # Postgres + Redis for integration tests
pnpm test
pnpm build
pnpm audit --prod --audit-level=high
```
All must pass with zero errors. Fix — never suppress (`@ts-ignore`, skipped tests, ignore-build-errors flags).
Also confirm the tenant-isolation and booking-concurrency suites ran and were not skipped.

## 3 — Diff review
```bash
git log --oneline @{u}..HEAD 2>/dev/null || git log --oneline -10
git diff --stat @{u}..HEAD 2>/dev/null
```
Confirm every changed file belongs to the work being pushed. No stray debug files, screenshots, dumps or `.claude/settings.local.json`. Any new migration is committed with the code that needs it.

## 4 — Report
```
Scan: PASS/BLOCK · Typecheck · Lint · Tests (n passed) · Build · Audit
Ready to push: yes/no — the user runs `git push` themselves.
```
