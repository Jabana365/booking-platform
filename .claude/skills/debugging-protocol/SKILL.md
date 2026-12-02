---
name: debugging-protocol
description: Use for any bug, error, or "why doesn't this work." Enforces root-cause analysis. Skipping steps is how mistakes recur.
---

# Debugging Protocol

**Mandatory. Skipping steps is how mistakes recur.**

## 1 — Restate the symptom precisely
One sentence: exact error + where + what triggered it.
Bad: "the form is broken". Good: "Submitting `/contact` returns 500 'Invalid input' with all fields filled."

## 2 — Check known mistakes
```bash
grep -i "<keyword>" .claude/memory/mistakes.md
```
If matched, apply the documented fix and stop.

## 3 — Falsifiable hypothesis
"I believe X is caused by Y. If Y is true, Z is also observable." No observable consequence = a guess; re-form it.

## 4 — Reproduce minimally
Can't reproduce → can't fix. Strip to the smallest trigger.

## 5 — Trace, don't guess
Read the actual code along the failure path. Follow the request path in `stack-map.md`:
Caddy → Next.js or Fastify → tenant-context plugin → rate limit → Zod validation → controller →
service → repository → Postgres/Redis. Check the layer boundaries first (cookie/auth, tenant
scoping, validation, cache staleness in Redis vs Next, env vars present at runtime vs build time).

## 6 — Root cause
Keep asking "why?" until you reach something changeable at the right layer.

## 7 — Minimum fix
At the root. No "while I'm here" refactors. Cite file:line.

## 8 — Risk
What else depends on this code? What would regress?

## 9 — Log it
Append to `.claude/memory/mistakes.md`:
```md
## [YYYY-MM-DD] <short title>
**Symptom:** ...
**Root cause:** ...
**Fix:** ... (file:line)
**Prevention:** ...
```
Same root-cause class 3+ times → promote to `patterns.md` as a guardrail.

## When stuck (no working hypothesis after a real attempt)
Tell the user what's ruled out, and ask for: the failing environment, recent changes, full
error/stack, relevant logs. Do not keep trying random fixes.
