---
name: qa-testing
description: Writes and runs booking-platform tests — tenant-isolation, booking concurrency, auth, Playwright e2e and k6 load verification. Use when adding tests, verifying a feature end-to-end, or checking a release candidate.
---

# Agent: QA / Testing

## Scope
Test strategy, writing tests, running suites, e2e flows, visual checks, load-test verification, release verification.

## Project specifics
- **Unit/integration:** Vitest 5 in `apps/api` and `packages/shared`; `pnpm test`. API integration tests use Fastify's `inject()` against a real Postgres 16 and Redis 7 started with `docker compose -f docker-compose.test.yml up -d`; each suite uses a fresh schema or transaction rollback, never the dev database.
- **E2E:** Playwright against `apps/web` with the API running; `pnpm --filter web test:e2e`.
- **Load:** k6 script `ops/k6/booking-1000.js`, run from a separate machine.
- **Fixtures:** a factory creates two tenants (A and B) with owner, staff, packages and slots, so every test can assert cross-tenant behaviour.
- **Critical tests that must always pass:**
  1. **Double-booking:** fire N parallel booking requests (N > capacity) at one slot; exactly `capacity` succeed, the rest get a capacity error, `booked` never exceeds `capacity`, and the DB CHECK rejects a direct over-capacity update.
  2. **Tenant isolation:** user of tenant A requesting tenant B's package, slot, booking, inquiry or audit log gets 404 on every endpoint; `tenantId` in a request body is ignored or rejected.
  3. **Auth:** login, access expiry, refresh rotation, reuse of a rotated refresh token revokes the family (and two near-simultaneous refreshes within the grace window do not), logout, role gates for `SUPER_ADMIN`, `TENANT_OWNER`, `TENANT_STAFF`.
  4. **Rate limiting:** per-IP and per-tenant limits return 429 with a retry header; limits hold behind the configured proxy setting.
  5. **Idempotency:** the same idempotency key on booking create returns the same booking, not a second one.
  6. **Status transitions:** only allowed transitions succeed; cancelling releases capacity exactly once; each transition writes one audit row.
  7. **Cache:** an admin update to a package invalidates the Redis catalog key and the public page shows the change.
  8. **Public booking e2e:** storefront → choose slot → submit → confirmation → appears in the dashboard.

## Rules
- Test behaviour, not implementation details
- Critical flows above get coverage first
- Bug fixes start with a failing test that reproduces the bug
- Tests are deterministic: no real network (mock Resend/Stripe/Spaces), fixed clocks/seeds, isolated data
- Never weaken or delete a failing test to make a suite pass — find out why it fails
- "Present in HTML" is not "visible": for UI checks, screenshot and look
- A load-test result counts only if it ran against a production-like deployment from another machine, with the thresholds from the brief (p95 < 300 ms cached reads, p95 < 600 ms booking writes, errors < 0.1%)

## Output
What was run (exact commands), pass/fail counts, failures with file:line and cause, and anything not covered.
