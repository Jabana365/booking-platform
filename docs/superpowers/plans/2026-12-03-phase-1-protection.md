# Phase 1 Protection (Plan 4a) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The branch is safe to expose: requests are limited, a resent booking counts once, the recorded auth and input defects are closed, and two gaps in the web app are filled.

**Architecture:** One Redis sliding-window limiter applied by route configuration in a root hook; a request key stored on `Booking` and `Inquiry`; the web server passes the visitor's address to the API. No new service.

**Tech Stack:** Plans 3a to 3c. No new dependencies. One migration.

**Spec:** `docs/superpowers/specs/2026-12-03-protection-cache-email-design.md` and `docs/BRIEF.md` (also read `CLAUDE.md`, `.claude/agents/{backend-api,database,security-gate,qa-testing}.md`, `.claude/memory/{decisions,mistakes,patterns}.md`).

## Global Constraints

- TypeScript strict; no `any`, no `@ts-ignore`. No new dependencies. No runtime raw SQL (a Redis script is allowed in the limiter only).
- `tenantId` comes only from the authenticated user's database record or the tenant found by the public slug.
- Tenant repositories take a `TenantScope` or `TenantContext` at construction; no method accepts a tenant.
- Every route validates params, query and body with Zod; unknown keys are refused. Bad input is 400, never 500.
- Every state change writes an `AuditLog` row in the same transaction, without customer data. A replayed request changes nothing and writes none.
- Every Redis key has a TTL. No Redis command is attempted while the client is not ready.
- Customer names, emails, passwords and request keys never travel in a URL or a log line.
- Error shape `{ "error": { "code", "message" } }`. A limit answers 429 `RATE_LIMITED`, message `Too many requests, please try again later`, with `Retry-After` in seconds.
- Defaults: `RATE_LIMIT_IP_PER_MIN=300`, `RATE_LIMIT_TENANT_PER_MIN=600`, `RATE_LIMIT_AUTH_PER_MIN=10`, `RATE_LIMIT_BOOKING_PER_MIN=10`.
- Branch `phase-1-mvp`, already pushed: add commits, never rewrite pushed ones. Commit only after the user approves this plan's commit list. Never push. Every commit builds and passes the checks.

## Review Focus

1. A business whose staff share one office address, using the dashboard normally with several tabs: never limited (Tasks 4, 5).
2. Redis stopped: pages, dashboard and bookings keep working without a stall on each request; sign-in says the service is busy (Tasks 3, 4).
3. A visitor sending their own `X-Forwarded-For` to dodge a limit or frame another address: ignored (Tasks 4, 5).
4. The same request key twice at once: one booking, places taken once, both answered alike (Task 6).
5. Sending again after an unknown outcome, with the details changed: told the first arrived, never two bookings (Tasks 6, 7).

## File Structure

```
apps/api/src/plugins/       limiter.ts (new), limits.ts (new); validation, errors, security, auth
apps/api/src/modules/       auth (races), bookings + inquiries (request key), storefront + staff (route limits)
apps/api/prisma/            migration: idempotencyKey on Booking and Inquiry
apps/api/test/              input, sessions, limiter, limits, resend, compose-env
packages/shared/src/        bookings.ts (header schema), auth.ts (noBodySchema)
apps/web/                   lib/api/server.ts, lib/visitor.ts (new), lib/outcome.ts, lib/picker.ts,
                            components/storefront/*, app/admin/account/page.tsx (new), components/admin/frame.tsx
docker-compose.yml  .env.example  .github/workflows/ci.yml
```

---

### Task 1: Refuse unknown input everywhere

**Files:** Modify `apps/api/src/{app.ts,plugins/validation.ts,plugins/errors.ts}`, every `controller.ts` that guards a route, `packages/shared/src/auth.ts`; create `apps/api/test/input.test.ts`.

**Interfaces (Produces):**
- `registerValidation` adds an `onRoute` hook giving every route except `OPTIONS` the schema `querystring: noQuerySchema` unless it declares its own.
- `noBodySchema`: accepts no body and `{}`; declared on `/api/auth/refresh` and `/api/auth/logout`.
- Guards move from `preHandler` to `onRequest`: `requireAuth`, `memberOnly`, `ownerOnly`, and the admin guard.
- `frameworkErrors` handler in `buildApp`: the API error shape, `cache-control: no-store`, `x-content-type-options: nosniff`.

- [ ] **Step 1:** Failing tests:

```ts
// GET /api/health?x=1, GET /api/auth/me?x=1, GET /api/tenant/packages?x=1 (signed in) -> 400
// POST /api/auth/refresh and /logout with {"x":1} -> 400; with {} or no body -> as before
// anonymous POST /api/tenant/packages with an invalid body -> 401
// signed-in staff POST /api/tenant/packages with an invalid body -> 403
// GET '/api/%' -> 400 and GET `/api/t/${'a'.repeat(300)}` -> 414, both in the error shape with no-store
```

- [ ] **Step 2:** `pnpm --filter api test input` → FAIL on each for the reason named.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `pnpm test && pnpm typecheck && pnpm lint` → pass.
- [ ] **Step 5:** Commit `fix(api): refuse unknown input and guard before validating`.

### Task 2: Sessions end when they should

**Files:** Modify `apps/api/src/modules/auth/{service,repository,controller}.ts`; create `apps/api/test/sessions.test.ts`.

**Interfaces (Produces):**
- `changePassword`: inside its transaction, after `holdAccount`, writes the caller's own family's unrevoked rows (so it waits for a logout in progress), then reads `findAccountInSession` again in a new statement; no live session → 401 and nothing changes.
- `logout(refreshToken, accessSession)`: without a usable refresh token it ends the session named by a valid access cookie (`auth.logout`).

- [ ] **Step 1:** Failing tests, the first with `whileUncommitted`:

```ts
// a logout held uncommitted, then a password change in that session:
//   waited === true, response 401, password unchanged, no new live family
// a reuse revocation held uncommitted: the same
// a password change with no competing logout still answers 200 and keeps the caller signed in
// logout with only the access cookie -> 204, then GET /api/auth/me with the old cookies -> 401
// logout with neither cookie -> 204, no audit row
```

- [ ] **Step 2:** Run → the held-logout cases FAIL with 200.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Suite, typecheck, lint → pass.
- [ ] **Step 5:** Commit `fix(api): end sessions reliably on logout and password change`.

### Task 3: The limiter

**Files:** Create `apps/api/src/plugins/limiter.ts`, `apps/api/test/limiter.test.ts`.

**Interfaces (Produces):**
- `type Verdict = { allowed: true } | { allowed: false; retryAfterSeconds: number }`
- `createLimiter(redis: Redis): { take(key: string, limit: number, windowMs?: number): Promise<Verdict> }`, window default 60 000. Throws `LimiterUnavailable` when `redis.status !== 'ready'` or the command fails.
- One script, atomic, using Redis's clock: a sorted set per key; drop entries older than the window; if fewer than `limit` remain, add one and allow; else refuse with the seconds until the oldest leaves (at least 1). Refused tries are not added. The key expires after the window. Keys start with `limit:`.

- [ ] **Step 1:** Failing tests against the test Redis, each with a random key:

```ts
// limit 3: three allowed, the fourth refused with 1 <= retryAfterSeconds <= 60
// windowMs 300: after 3 + a refusal, waiting 350 ms allows again
// sliding: takes at t=0 and t=200 (limit 2, window 300): at t=320 one is allowed, not two
// 20 concurrent takes with limit 5 -> exactly 5 allowed
// the key has a TTL (PTTL > 0)
// a disconnected client -> rejects with LimiterUnavailable in under 100 ms
```

- [ ] **Step 2:** Run → FAIL (module missing).
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Suite, typecheck, lint → pass.
- [ ] **Step 5:** Commit `feat(api): add a sliding window limiter on Redis`.

### Task 4: Limit the API

**Files:** Create `apps/api/src/plugins/limits.ts`, `apps/api/test/{limits,compose-env}.test.ts`; modify `config/env.ts`, `app.ts`, `plugins/{security,auth}.ts`, `modules/{auth,staff,storefront}/controller.ts`, `test/helpers.ts`, `docker-compose.yml`, `.env.example`.

**Interfaces (Consumes):** `createLimiter` (Task 3); guards in `onRequest` (Task 1).
**Interfaces (Produces):**
- Env: the four `RATE_LIMIT_*`, coerced int 1..1 000 000, with the defaults above; `envNames: string[]` exported.
- Route config `limit?: 'credentials' | 'session' | 'public-write'`.
  - `credentials` (`/api/auth/login`, `/api/auth/password`): `RATE_LIMIT_AUTH_PER_MIN` per route and address; 503 `UNAVAILABLE` when the limiter is unavailable. `/password` is also counted per account, after `requireAuth`.
  - `session` (`/api/auth/refresh`, `POST /api/tenant/staff`): the same count, allowed when unavailable.
  - `public-write` (public booking and inquiry): `RATE_LIMIT_BOOKING_PER_MIN`, one counter per address for both.
- Every request but `/api/health` and `/api/ready`: `RATE_LIMIT_IP_PER_MIN` per `request.ip`. Routes with a `tenantSlug` param: `RATE_LIMIT_TENANT_PER_MIN` per slug. `memberOnly` and `ownerOnly`: the same figure per `tenantId`, a separate counter.
- The root hook is registered after helmet, CORS and cookies and before the CSRF check, so a refusal carries the security headers and a refused CSRF try is counted.
- `testEnv` sets all four limits to 1 000 000; `client(app, origin, address?)` sends from `address`.

- [ ] **Step 1:** Failing tests, each with its own random address and business:

```ts
// IP limit 3: the 4th GET /api/auth/me -> 429, code RATE_LIMITED, retry-after, security headers;
//   another address still answered; /api/health and /api/ready never limited
// auth limit 2: 3rd wrong login -> 429; the right password from that address -> 429 too;
//   refresh has its own count
// password change: 3rd try -> 429 even from a fresh address (per account)
// booking limit 2: booking, question, then either -> 429, no row written
// tenant limit 3: the public side of one business -> 429 on the 4th; its owner's dashboard and
//   another business still answered; and the other way round
// POSTs without a CSRF token are counted: with IP limit 3 the 4th answers 429, not 403
// forged x-forwarded-for from an untrusted address does not change the counter
// with a disconnected Redis: login -> 503 UNAVAILABLE; storefront GET, booking POST, /me -> 2xx, each under 300 ms
// compose-env: every name in envNames appears under services.api.environment in docker-compose.yml
```

- [ ] **Step 2:** Run → FAIL (no limits).
- [ ] **Step 3:** Implement; pass the four variables in Compose as `${NAME:-}`; correct the figure and comment in `.env.example`.
- [ ] **Step 4:** Suite, typecheck, lint → pass.
- [ ] **Step 5:** Commit `feat(api): limit requests by address, account and business`.

### Task 5: The visitor's address

**Files:** Create `apps/web/lib/visitor.ts`, `visitor.test.ts`; modify `apps/web/lib/api/server.ts`, `docker-compose.yml`, `.github/workflows/ci.yml`.

**Interfaces (Produces):**
- `visitorAddress(header: string | null): string | undefined`: the last entry of `X-Forwarded-For`, if it is an IP address.
- `publicGet` sends that as `x-forwarded-for`.
- Compose: `web` gets the fixed address `172.28.0.11` on `edge`; `TRUST_PROXY: 172.28.0.10/32,172.28.0.11/32`.
- CI `.env`: `RATE_LIMIT_AUTH_PER_MIN=1000`, `RATE_LIMIT_BOOKING_PER_MIN=1000`, `RATE_LIMIT_IP_PER_MIN=10000`.

- [ ] **Step 1:** Failing tests: `null`, `''`, `'x'`, `'203.0.113.7:80'` → undefined; `'203.0.113.7'`, `'2001:db8::1'` → themselves; `'10.0.0.1, 203.0.113.7'` → `203.0.113.7`.
- [ ] **Step 2:** `pnpm --filter web test visitor` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** On the `booking-verify` stack with default limits: load a tour page and read the API log: its reads carry the browser's address, not `172.28.0.11`, with and without a forged `X-Forwarded-For` on the page request. Count the API requests of one booking journey and of ten calendar clicks, and record both: at the default limits neither may come within a third of a limit.
- [ ] **Step 5:** Commit `feat(infra): pass the visitor's address from the web server to the API`.

### Task 6: A resent request counts once

**Files:** Modify `apps/api/prisma/schema.prisma` (+ migration `request_keys`), `packages/shared/src/bookings.ts`, `modules/{bookings,inquiries}/{service,repository}.ts`, `modules/storefront/controller.ts`; create `apps/api/test/resend.test.ts`.

**Interfaces (Produces):**
- `Booking.idempotencyKey` and `Inquiry.idempotencyKey`: `String? @db.Uuid`, `@@unique([tenantId, idempotencyKey])`.
- `requestKeyHeadersSchema`: a loose object with optional `'idempotency-key'`: UUID.
- `createBooking(prisma, scope, currency, input, key?)`, `createInquiry(prisma, scope, input, key?)`. Inside the transaction, first: a row of this business with the key → same details: answer as before (booking: its confirmation with its present status), write nothing; other details: 422, `This request was already sent with different details`. A lost race on the key reads again.

- [ ] **Step 1:** Failing tests:

```ts
// same key and body twice -> 201 twice, same reference, one row, places taken once, one audit row
// 10 concurrent sends of one key -> one row, ten 201 with one reference
// same key, another party size / name / slot -> 422 UNPROCESSABLE, nothing written
// omitted optional field and the stored null count as the same details
// the replay still answers after the slot filled up or passed
// the same key at two businesses -> two bookings; neither learns of the other's
// no key -> as before; 'idempotency-key: abc' -> 400
// inquiry: same key twice -> one row; other message -> 422; tour unpublished in between -> still 201
```

- [ ] **Step 2:** Run → FAIL (two rows).
- [ ] **Step 3:** Write the migration (`prisma migrate dev --name request_keys`), implement.
- [ ] **Step 4:** Suite, typecheck, lint → pass.
- [ ] **Step 5:** Commit `feat(db): store a request key on bookings and inquiries`, then `feat(api): count a resent booking or question once`.

### Task 7: The web app sends again safely

**Files:** Modify `apps/web/lib/{outcome,outcome.test,api/browser,api/browser.test}.ts`, `components/storefront/{booking-draft,booking-form,inquiry-form}.tsx`.

**Interfaces (Produces):**
- `api(method, path, body?, headers?)`: extra headers are sent on every try of the call.
- The draft keeps one key per slot (`keyFor(slotId)`), made with `crypto.randomUUID()`, forgotten only on success. In memory only. The inquiry form keeps one until success. `unsure` goes.
- `requestProblem`: unknown outcome → `next: 'retry'`, `We could not tell whether your request arrived. You can send it again: it will not book twice.` (question: `…whether your message arrived. You can send it again: it will not be sent twice.`). 422 → `next: 'ask'`, `Your earlier request arrived with other details. Ask the business to change it.`

- [ ] **Step 1:** Update the tests first: the unknown-outcome cases expect `retry` and the new words; add 422 → `ask`; `browser.test`: the header is present on the first try and on the retry after a refused CSRF token.
- [ ] **Step 2:** `pnpm --filter web test` → FAIL on those.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Web tests, typecheck, lint, build → pass; browser check at 375 px: drop the connection after the API took the booking, send again, one booking exists.
- [ ] **Step 5:** Commit `feat(web): let a visitor safely send again`.

### Task 8: Two gaps in the web app

**Files:** Create `apps/web/app/admin/account/page.tsx`; modify `components/admin/frame.tsx`, `lib/{picker,picker.test}.ts`, `components/storefront/party.tsx`, `app/t/[tenantSlug]/[packageSlug]/page.tsx`.

**Interfaces (Produces):**
- `/admin/account`: the heading `Your account` and the existing `PasswordForm`; the admin header links `Businesses` and `Account`.
- `Choice` gains `lowered: boolean`: a time is chosen and the party wished for (or the default 2) is above its places. The picker then shows `Only 1 place is left at this time.` / `Only N places are left at this time.`

- [ ] **Step 1:** Failing picker tests: 5 wished with 3 places → `lowered`, party 3; 2 wished with 3 → not; no wish with 1 place → lowered; no time chosen → not.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement both.
- [ ] **Step 4:** Web tests, typecheck, lint, build → pass; browser check: super admin changes the password and signs in with it; the notice appears at 375 px without sideways scroll.
- [ ] **Step 5:** Commit `feat(web): let the platform admin change their password`, then `feat(web): say why the party size dropped`.

### Task 9: Journeys and notes

**Files:** Modify `apps/web/e2e/{visitor,admin}.spec.ts`, `.claude/memory/{decisions,patterns,stack-map,mistakes}.md`, `CLAUDE.md`.

- [ ] **Step 1:** Journeys: the connection drops after the API took a booking, the visitor presses `Request booking` again, one booking exists; the super admin changes their password (and changes it back, so the run can repeat).
- [ ] **Step 2:** `pnpm --filter web e2e` on the `booking-verify` stack with the CI limits → all pass.
- [ ] **Step 3:** On the same stack with default limits: the 11th wrong login in a minute answers 429 and the sign-in screen says so; with Redis stopped a booking succeeds and sign-in says the service is busy.
- [ ] **Step 4:** Record in `decisions.md`: the limiter and its table, the request key in the database (departing from the brief's list), behaviour without Redis; close the matching open items. Run the `pre-push-audit` checks.
- [ ] **Step 5:** Commit `test(web): cover resending and the admin password`, then `docs(repo): record the protections`.
