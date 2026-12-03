# Phase 1 Cache and Email (Plan 4b) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Public reads come from a cache that every change clears; a booking or question reaches the business by email, and a customer hears that a booking was requested, confirmed or cancelled.

**Architecture:** A small Redis cache in the API for the public catalog, used by reading routes only. Mail is a row in `EmailOutbox`, written in the booking's or question's transaction and sent by a worker in the API process through Resend's HTTP API.

**Tech Stack:** Plan 4a stack. No new dependencies (Resend is called with `fetch`). One migration.

**Spec:** `docs/superpowers/specs/2026-12-03-protection-cache-email-design.md` and `docs/BRIEF.md` (also read `CLAUDE.md`, `.claude/agents/{backend-api,database,security-gate,devops}.md`, `.claude/memory/{decisions,mistakes}.md`). Builds on plan 4a.

## Global Constraints

- TypeScript strict; no `any`, no `@ts-ignore`. No new dependencies. No runtime raw SQL.
- Only what any visitor may read is cached. Never places left, dates, or anything authenticated. Every Redis key has a TTL.
- A cache or mail failure never fails a request that would otherwise succeed.
- Mail to a customer carries no text the customer typed. Every value put into HTML is escaped. Subjects carry no visitor text.
- Email addresses, message bodies and the Resend key never reach a log line, an audit row or `lastError`.
- Every state change writes an `AuditLog` row in the same transaction; a mail's final outcome is `email.sent` or `email.failed`.
- Env: `CATALOG_CACHE_TTL_SECONDS` int 0..3600, default 300 (0 turns the cache off). `RESEND_API_KEY` and `EMAIL_FROM`: both or neither. `REVALIDATE_SECRET` is removed from `.env.example`: the web server caches nothing.
- Branch `phase-1-mvp`, already pushed: add commits, never rewrite pushed ones. Commit only after the user approves this plan's commit list. Never push. Every commit builds and passes the checks.
- Tests never call Resend: the sender is handed a fake `fetch`.

## Review Focus

1. A price changed or a tour unpublished: visitors see it at once; a business suspended while Redis misbehaves still takes no booking (Task 2).
2. Redis restarted or unreachable: storefronts read the database, with no stall per request (Tasks 1, 2).
3. A visitor's name, notes or message with markup, line breaks or a link: harmless in the business's mail, absent from the customer's (Task 3).
4. The API stopped in the middle of sending: the mail is neither lost nor sent twice (Task 5).
5. A wrong or missing Resend key: bookings succeed, mail waits or is retried, the log says why without an address (Tasks 5, 6).

## File Structure

```
apps/api/src/plugins/cache.ts                    new
apps/api/src/modules/storefront|packages|staff|tenants   reading through, clearing
apps/api/src/modules/email/                      templates, repository, sender, worker (new)
apps/api/prisma/                                 migration: EmailOutbox.replyTo
apps/api/test/                                   cache, catalog-cache, email-templates, outbox, email-worker
apps/api/src/{server.ts,config/env.ts}  docker-compose.yml  .env.example
```

---

### Task 1: The cache

**Files:** Create `apps/api/src/plugins/cache.ts`, `apps/api/test/cache.test.ts`; modify `config/env.ts`.

**Interfaces (Produces):**
- `createCache(redis: Redis, ttlSeconds: number, warn: (error: unknown) => void)`:
  - `read<T>(group: string, field: string, load: () => Promise<T | null>): Promise<T | null>`; `T` is plain JSON. `null` is not stored.
  - `forget(group: string): Promise<void>`; never throws.
- A group has a random generation (`cache:gen:<group>`, 7 days, made with `SET NX`); its values live in one hash `cache:<group>:<generation>` that expires `ttlSeconds` after it is made. `forget` writes a new generation, so a value read from the database before the change cannot land where it will be seen.
- Redis not ready, a failed command or `ttlSeconds` 0 → `load()`.

- [ ] **Step 1:** Failing tests:

```ts
// second read does not call load; another field and another group do
// after forget the next read calls load
// a load held open across forget: its value is not served afterwards
// null is loaded again each time
// both keys have a TTL
// disconnected client: read returns load() in under 100 ms; forget resolves and warns
```

- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Suite, typecheck, lint → pass.
- [ ] **Step 5:** Commit `feat(api): add a Redis cache that changes can clear`.

### Task 2: A cached catalog

**Files:** Modify `modules/storefront/{service,controller}.ts`, `modules/{packages,staff,tenants}/{service,controller}.ts`, `app.ts`, `.env.example`, `docker-compose.yml`; create `apps/api/test/catalog-cache.test.ts`.

**Interfaces (Consumes):** `createCache` (Task 1).
**Interfaces (Produces):**
- Group `business:<slug>` holds the business behind a slug (id and public fields). Group `catalog:<tenantId>` holds `list` and `package:<slug>` (id and public fields).
- GET storefront routes read through the cache. The two POST routes call the uncached `resolveStorefront`.
- After commit: package created or updated → `forget('catalog:<tenantId>')`; profile updated or tenant status changed → `forget('business:<slug>')`.

- [ ] **Step 1:** Failing tests through the HTTP routes:

```ts
// a row changed behind the API's back is still served (proof of the cache)
// price changed, tour published, unpublished, created through the API -> next public read shows it
// brand colour changed -> storefront shows it; suspended -> 404 at once; reactivated -> 200
// remaining places are right straight after a booking, a cancellation and a resize
// a stale cached business that is suspended in the database: GET may answer, booking and question -> 404
// two businesses with a tour of the same slug never see each other's
// public responses still hold no id, capacity, booked or contact email
```

- [ ] **Step 2:** Run → the first FAILS (nothing cached).
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Suite, typecheck, lint → pass.
- [ ] **Step 5:** Commit `feat(api): cache the public catalog and clear it on every change`.

### Task 3: What the mail says

**Files:** Create `apps/api/src/modules/email/templates.ts`, `apps/api/test/email-templates.test.ts`.

**Interfaces (Produces):**
- `interface Mail { toEmail: string; replyTo: string; subject: string; html: string; text: string }`
- `bookingReceived(business, booking, customerEmail): Mail`, `bookingConfirmed(…)` and `bookingCancelled(…)` with the same arguments, `bookingForBusiness(business, booking, customer, link): Mail`, `inquiryForBusiness(business, inquiry): Mail`, where `business = { name, contactEmail, timezone }`, `booking = { reference, packageTitle, startsAt: Date, partySize, totalCents, currency }`.
- Date and time with `Intl` (`en-GB`, the business's zone, the zone named). Money with `Intl.NumberFormat` and the currency.
- Subjects: `We received your booking request <ref>`, `Your booking is confirmed <ref>`, `Your booking was cancelled <ref>`, `New booking request <ref>`, `New question from your page`.

- [ ] **Step 1:** Failing tests:

```ts
// each of the three customer mails: to the customer, reply to the business; holds reference, tour,
//   time, party and total; holds none of the customer's name, phone or notes
// received says the business will confirm; cancelled says the places are no longer held
// business mail: to contactEmail, reply to the customer; holds name, email, phone, notes and link
// '<script>' and '"' in name, notes, message, tour title -> escaped in html, literal in text
// 23:30 UTC for Pacific/Auckland shows the next day's date
// a subject never contains a line break or any visitor value
```

- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Suite, typecheck, lint → pass.
- [ ] **Step 5:** Commit `feat(api): write the mails for bookings and questions`.

### Task 4: Mail written with what caused it

**Files:** Modify `prisma/schema.prisma` (+ migration `outbox_reply_to`: `EmailOutbox.replyTo String?`), `modules/{bookings,inquiries}/service.ts` (creating, and `setStatus` of a booking); create `modules/email/repository.ts`, `apps/api/test/outbox.test.ts`.

**Interfaces (Consumes):** templates (Task 3); the request key (plan 4a).
**Interfaces (Produces):**
- `new OutboxRepository(db, scope)`: `business()` (name, contact email, time zone of the scope's tenant) and `add(mail: Mail)`.
- A booking adds two rows and a question one, inside the same transaction. A move to `CONFIRMED` or `CANCELLED` adds one row for the customer in the status change's transaction; `COMPLETED` adds none, nor does a booking whose customer has been erased. The link is `<APP_ORIGIN>/dashboard/bookings?booking=<id>`, so the signature becomes `createBooking(prisma, scope, { currency, origin }, input, key?)`.

- [ ] **Step 1:** Failing tests:

```ts
// booking -> two PENDING rows of that tenant, addressed and replying as the spec's table says
// question -> one row
// a refused booking (full, bad input, lost race that gives up) -> no row
// a replayed request key -> no further row
// confirm -> one row to the customer; cancel -> one; complete -> none
// the same status again, or two cancels at once -> one row; a refused move -> none
// a booking without a customer address changes status and adds no row
// a failure while adding the row rolls the booking back
// two businesses: each row carries its own tenant and its own contact address
```

- [ ] **Step 2:** Run → FAIL (no rows).
- [ ] **Step 3:** Write the migration, implement.
- [ ] **Step 4:** Suite, typecheck, lint → pass.
- [ ] **Step 5:** Commit `feat(db): let a mail name who gets the reply`, then `feat(api): queue mail with each booking, question and status change`.

### Task 5: Sending

**Files:** Create `modules/email/{sender,worker}.ts`, `apps/api/test/email-worker.test.ts`; extend `modules/email/repository.ts` with the worker's own queries, which act across businesses.

**Interfaces (Produces):**
- `type SendResult = { ok: true } | { ok: false; permanent: boolean; reason: string }`
- `createResendSender({ apiKey, from, fetch }): (mail: Mail & { id: string }) => Promise<SendResult>`: `POST https://api.resend.com/emails`, bearer key, `Idempotency-Key: outbox/<id>`, JSON `{ from, to: [toEmail], reply_to, subject, html, text }`, 5 s timeout. Check the field names against Resend's API reference before writing the test. Worth retrying: network failure, timeout, 401, 403, 429, 5xx, and a 409 saying the same key is in progress. Anything else is permanent. `reason` is the status and Resend's error name only.
- `createEmailWorker({ prisma, send, log, now? })`: `runOnce()`, `start(intervalMs = 5000)`, `stop()`.
  - Claims one due `PENDING` row at a time by a conditional update to `SENDING`; at most 10 a run.
  - Success → `SENT`, `sentAt`. Permanent → `FAILED`. Otherwise `attempts + 1`, back to `PENDING` after 1 min, 5 min, 30 min, 2 h, 12 h; the sixth failure → `FAILED`.
  - Each run first: `SENDING` untouched for 5 minutes → `PENDING`; `PENDING` made over 48 hours ago → `FAILED` (`expired`); `SENT` or `FAILED` over 30 days old → deleted.
  - `stop()` lets the mail in hand finish and starts no other.

- [ ] **Step 1:** Failing tests with a fake `fetch`, a fake clock and the real database:

```ts
// request: URL, method, headers and body exactly as above
// 200 -> SENT with sentAt and one email.sent audit row without an address
// 422 -> FAILED at once; 429, 500, 401, a thrown error, a timeout -> retried at the listed delays,
//   FAILED on the sixth
// two workers on one outbox: each row sent once
// a row left SENDING 6 minutes ago is sent again with the same idempotency key
// a 49-hour-old PENDING row is not sent; a 31-day-old SENT row is gone
// no log line or lastError holds an address, a body or the key
// stop() during a slow send resolves after it, and no second send starts
```

- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Suite, typecheck, lint → pass.
- [ ] **Step 5:** Commit `feat(api): send queued mail through Resend with retries`.

### Task 6: Turning it on

**Files:** Modify `config/env.ts`, `server.ts`, `docker-compose.yml`, `.env.example`, `apps/api/test/env.test.ts`.

**Interfaces (Produces):**
- Both variables set → `server.ts` starts the worker before listening and stops it in an `onClose` hook, so that it ends before the database closes. Neither → one warning: `email is not configured; messages wait in the outbox`.

- [ ] **Step 1:** Failing tests: one variable without the other is refused, naming both and printing neither value; empty values count as unset.
- [ ] **Step 2:** Run → FAIL. - [ ] **Step 3:** Implement; pass both to the `api` service.
- [ ] **Step 4:** Suite, typecheck, lint, build → pass. On `booking-verify` without a key: a booking succeeds, two rows wait, the warning is logged once. Sending is proved by Task 5's tests only: no check calls Resend.
- [ ] **Step 5:** Commit `feat(infra): send mail when Resend is configured`.

### Task 7: Notes

**Files:** Modify `.claude/memory/{decisions,stack-map,patterns,mistakes}.md`, `CLAUDE.md`.

- [ ] **Step 1:** `pnpm --filter web e2e` on the `booking-verify` stack → all pass; record the containers' memory afterwards.
- [ ] **Step 2:** Record: the cache and its generations; the outbox worker as another place that reads tenant-owned rows without a scope; customer data kept in outbox rows and for how long; mail waits without a key. Correct the cache line in `CLAUDE.md` (no Next revalidation tag) and its status.
- [ ] **Step 3:** Run the `pre-push-audit` checks.
- [ ] **Step 4:** Commit `docs(repo): record the cache and email`.
