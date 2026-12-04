# Phase 1 Booking Engine (Plan 3a, Brief Step 4, API) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A business sets up packages and time slots, the public books or enquires through the business's slug, staff manage the results, and a slot can never be oversold.

**Architecture:** New tenant-scoped modules `packages`, `slots`, `bookings`, `inquiries` follow controller → service → repository, modelled on `modules/staff`. A `storefront` module turns a public slug into a `TenantScope` and reuses those repositories. Every change to a slot goes through a version-guarded `updateMany` with a bounded retry, with the database CHECK as the backstop.

**Tech Stack:** Plan 2 stack. No new dependencies.

**Spec:** `docs/BRIEF.md` (also read `CLAUDE.md`, `.claude/agents/{backend-api,database,qa-testing}.md`, `.claude/memory/{decisions,mistakes}.md`). Phase roadmap: `docs/superpowers/plans/2026-12-02-phase-1-foundation.md`. Plan 3b (web app) is written after this one is built.

## Global Constraints

- TypeScript strict; no `any`, no `@ts-ignore`. No new dependencies.
- `tenantId` comes only from the authenticated user's database record (dashboard) or from the tenant found by the public slug. Never from a body, query or path id.
- Tenant repositories take a `TenantScope` or `TenantContext` at construction; no method accepts a tenant. Another tenant's id answers 404 with the same body as a missing one.
- Every route declares Zod schemas from `@booking/shared` for its params, body **and query string** (`noQuerySchema` when it takes none); objects reject unknown keys. A body or query that fails is 400, never 500.
- Every state change writes an `AuditLog` row in the same transaction. Metadata never contains customer names, emails, phones, notes or messages. A change to the current state writes nothing and answers 200.
- Slot writes: `updateMany` conditional on `{ id, tenantId, version }` that also increments `version`; `count !== 1` is a lost race; the whole transaction is retried, at most 8 attempts. No runtime raw SQL; DDL Prisma cannot express goes in migration files.
- Public routes live under `/api/t/:tenantSlug`. They keep the CSRF and Origin checks (no route opts out). An unknown or suspended business answers 404.
- Public responses never contain internal tenant ids, `capacity`, `booked`, `version`, or the business contact email.
- Money is an integer in the currency's minor unit. `totalCents = priceCents × partySize`, computed server-side; currency is the tenant's.
- Roles: owners and staff read everything in their tenant and manage slots, bookings and inquiries. Only owners create or edit packages and the business profile. Services check the role as well as the route guard.
- Rate limiting, idempotency keys, catalog cache and email outbox are **plan 4**. Phase 1 is not merged or deployed before then.
- Error shape `{ "error": { "code", "message" } }`.
- Branch `phase-1-mvp`, already pushed: add commits, never rewrite pushed ones. Conventional Commits. Commit only after the user approves this plan's commit list. Never push. Every commit builds and passes the checks.

## Review Focus

1. Many people take the last places at once: exactly the places that exist are sold, everyone else is told it is full, nobody gets a 500 (Task 7).
2. The same booking is cancelled twice at once: places are released once, one audit row, both callers get 200 (Task 8).
3. An owner lowers capacity while a booking is landing: `booked` never exceeds `capacity`, and the loser gets a clear refusal (Task 4).
4. A public request names another business's slot or package through this business's slug, or a past slot, unpublished package or suspended business: 404 and nothing written (Tasks 6, 7).
5. Odd input from the public form (NUL byte, line breaks in notes, party of 0 or 10 000, a date without offset): line breaks kept, the rest 400 (Tasks 1, 7).

## File Structure

```
packages/shared/src/       catalog.ts (text, packages, slots, profile), bookings.ts (bookings, inquiries) + tests
apps/api/prisma/           migrations/<ts>_booking_constraints/
apps/api/src/
  plugins/auth.ts          adds TenantScope, publicScope
  modules/packages/        controller, service, repository
  modules/slots/           controller, service, repository, race.ts
  modules/bookings/        controller, service, repository, reference.ts
  modules/inquiries/       controller, service, repository
  modules/storefront/      controller, service, repository      (public, by slug)
  modules/staff/           gains PATCH /tenant
apps/api/test/             packages, slots, profile, storefront, booking-create, booking-lifecycle, inquiries
```

---

### Task 1: Shared schemas and types

**Files:** Create `packages/shared/src/{catalog.ts,bookings.ts,catalog.test.ts,bookings.test.ts}`; modify `src/index.ts`.

**Interfaces (Produces):**
- `textSchema(max: number)`: trimmed, 1..max, allows tab, CR and LF, refuses other control characters and lone surrogates.
- `phoneSchema`: `/^\+?[0-9 ().-]{5,31}$/` after trim. `instantSchema`: `z.iso.datetime({ offset: true })` → `Date`. `noQuerySchema`: empty strict object.
- `createPackageSchema { slug: slugSchema, title: nameSchema, description: textSchema(5000), priceCents: int 0..10_000_000, durationMinutes: int 1..43_200 | null (default null), isPublished: boolean (default false) }`
- `updatePackageSchema`: every field above except `slug`, all optional, **no defaults** (Zod's `.partial()` keeps defaults, so declare it separately), at least one key.
- `createSlotSchema { startsAt: instantSchema, capacity: int 1..10_000 }`; `updateSlotSchema { capacity: int 0..10_000 }`; `listSlotsQuerySchema { from?: instantSchema, limit: coerced int 1..200, default 100 }`
- `updateProfileSchema { name?: nameSchema, contactEmail?: emailSchema, brandColor?: '#rrggbb' lowercased | null }`, at least one key.
- `tenantSlugParamsSchema { tenantSlug: slugSchema }`; `publicPackageParamsSchema { tenantSlug, packageSlug: slugSchema }`
- `createBookingSchema { slotId: uuid, partySize: int 1..100, customerName: nameSchema, customerEmail: emailSchema, customerPhone?: phoneSchema, notes?: textSchema(1000) }`
- `updateBookingStatusSchema { status: 'CONFIRMED' | 'CANCELLED' | 'COMPLETED' }`
- `createInquirySchema { packageSlug?: slugSchema, name: nameSchema, email: emailSchema, phone?: phoneSchema, message: textSchema(2000) }`; `updateInquiryStatusSchema { status: inquiryStatusSchema }`
- `listBookingsQuerySchema` / `listInquiriesQuerySchema { status?, cursor?: uuid, limit: coerced int 1..100, default 25 }`
- DTOs (timestamps are ISO strings):
  - `PackageDto { id, slug, title, description, priceCents, durationMinutes: number | null, isPublished, createdAt }`
  - `SlotDto { id, packageId, startsAt, capacity, booked }`
  - `StorefrontDto { slug, name, timezone, currency, brandColor: string | null, logoUrl: string | null }`
  - `PublicPackageDto { slug, title, description, priceCents, durationMinutes }`; `PublicSlotDto { id, startsAt, remaining }`
  - `BookingConfirmationDto { reference, status, packageTitle, startsAt, partySize, totalCents, currency }`
  - `BookingDto { id, reference, status, partySize, totalCents, currency, customerName, customerEmail, customerPhone, notes (the four nullable), createdAt, slot: { id, startsAt, packageId, packageTitle } }`
  - `InquiryDto { id, status, packageId: string | null, packageTitle: string | null, name, email, phone, message (the four nullable), createdAt }`

- [ ] **Step 1:** Failing tests:

```ts
// textSchema: keeps 'a\nb\tc'; rejects 'a\u0000b', '\u001b', lone '\ud800', '   ', over max
// updatePackageSchema.parse({ title: 'New' }) equals { title: 'New' }  (no isPublished, no durationMinutes)
// updatePackageSchema / updateProfileSchema reject {}; update rejects { slug } and unknown keys
// priceCents rejects -1, 1.5, 10_000_001, '500'; partySize rejects 0, 101, 10_000
// instantSchema accepts '2030-01-01T10:00:00+04:00' -> 06:00Z; rejects '2030-01-01T10:00:00', '2030-01-01'
// brandColor accepts '#A1B2C3' -> '#a1b2c3', null; rejects 'red', '#fff', 'url(x)'
// listBookingsQuerySchema: {} -> limit 25; '100' -> 100; '101', 'abc', unknown key rejected
// createBookingSchema rejects tenantId, status, totalCents as unknown keys
```

- [ ] **Step 2:** `pnpm test` → FAIL on the new files only.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `pnpm test && pnpm typecheck && pnpm lint` → pass.
- [ ] **Step 5:** Commit `feat(shared): add catalog, booking and inquiry schemas`.

### Task 2: Database constraints and list indexes

**Files:** Modify `apps/api/prisma/schema.prisma`, `apps/api/test/schema.test.ts`; create the migration.

**Interfaces (Produces):** `@@index([tenantId, createdAt])` on `Booking` and `Inquiry`; CHECKs `Package_slug_format` (same pattern as `Tenant_slug_format`) and `Booking_total_not_negative` (`"totalCents" >= 0`).

- [ ] **Step 1:** Failing tests: a package slug `Bad Slug` is rejected by `/Package_slug_format/`; `totalCents: -1` by `/Booking_total_not_negative/`.
- [ ] **Step 2:** `pnpm test` → FAIL on those two.
- [ ] **Step 3:** Add the indexes to the schema, create with `prisma migrate dev --name booking_constraints --create-only` against the test database, append the CHECKs.
- [ ] **Step 4:** `pnpm test && pnpm typecheck` → pass; then `DATABASE_URL=postgresql://postgres@127.0.0.1:55432/booking_test pnpm --filter api exec prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code` against the migrated test database → exit 0.
- [ ] **Step 5:** Commit `feat(db): constrain package slugs and totals, index tenant lists`.

### Task 3: Packages

**Files:** Create `apps/api/src/modules/packages/{controller,service,repository}.ts`, `apps/api/test/packages.test.ts`; modify `app.ts`, `plugins/auth.ts`, `test/helpers.ts`, `test/staff.test.ts`.

**Interfaces:**
- Produces in `plugins/auth.ts`: `interface TenantScope { readonly tenantId: string }`; `TenantContext extends TenantScope { readonly userId: string }`.
- Produces `new PackageRepository(db: PrismaClient | Prisma.TransactionClient, scope: TenantScope)` with `list()`, `find(id)`, `create(data)`, `update(id, data)`.
- Produces in `test/helpers.ts`: `signedIn(app, prisma, role, tenantId)` and `business(app, prisma): { tenant, owner, staff }`, moved from `staff.test.ts` (third use).
- Routes (prefix `/api`): `GET /tenant/packages`, `GET /tenant/packages/:id` (members) → `{ packages }`, `{ package }`; `POST /tenant/packages` (owner) → 201; `PATCH /tenant/packages/:id` (owner).

- [ ] **Step 1:** Failing tests:

```ts
// owner creates -> 201, PackageDto, audit 'package.created' with the owner as actor
// staff can list and read; staff POST and PATCH -> 403, nothing written
// duplicate slug in one tenant -> 409 'Slug already in use'; same slug in another tenant -> 201
// PATCH { title } leaves isPublished and price as they were; audit 'package.updated' metadata { fields: ['title'] }
// PATCH with the current values -> 200, no audit row
// business B reading or patching A's package -> 404 'Package not found', A's row unchanged
// list of B never contains A's packages; unauthenticated -> 401; SUPER_ADMIN -> 403
// body with tenantId -> 400; ?tenantId=... on the list -> 400
// the service refuses a staff context for create even without the route guard
```

- [ ] **Step 2:** `pnpm test` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `pnpm test && pnpm typecheck && pnpm lint && pnpm build` → pass.
- [ ] **Step 5:** Commit `feat(api): let owners manage packages`.

### Task 4: Availability slots

**Files:** Create `apps/api/src/modules/slots/{controller,service,repository,race.ts}`, `apps/api/test/slots.test.ts`; modify `app.ts`.

**Interfaces:**
- Produces `race.ts`: `class LostRace extends Error`; `retryOnLostRace<T>(attempt: () => Promise<T>): Promise<T>` runs at most 8 times, waits `randomInt(1, 10 * n)` ms after the nth loss, then throws 409 `'This slot is busy, please try again'`. Other errors pass through at once.
- Produces `new SlotRepository(db, scope)` with `find(id)`, `listForPackage(packageId, from, limit)`, `create(data)`, `setCapacity(slot: { id; version }, capacity): Promise<boolean>`, `adjustBooked(slot: { id; version }, delta): Promise<boolean>`, `remove(slot: { id; version }): Promise<boolean>`.
- Routes (members): `GET` and `POST /tenant/packages/:id/slots` → `{ slots }`, 201 `{ slot }`; `PATCH /tenant/slots/:id`; `DELETE /tenant/slots/:id` → 204.
- Rules: `startsAt` later than now and at most 5 years ahead, else 400. Same package and start twice → 409. Capacity below `booked` → 409 `'Capacity cannot be below the places already booked'`. Delete only a slot with no bookings of any status, else 409 `'This slot has bookings'` (the foreign key is the backstop; map its violation to the same answer). List defaults `from` to now, ascending.

- [ ] **Step 1:** Failing tests:

```ts
// retryOnLostRace: succeeds on 8th attempt; gives up with the 409 after 8; a plain error is not retried
// staff create -> 201, audit 'slot.created'; past start and 6 years ahead -> 400; duplicate -> 409
// create under another tenant's package -> 404, nothing written
// capacity change -> version + 1, audit 'slot.capacity_changed' { from, to }; same value -> 200, no audit
// capacity below booked -> 409, row unchanged
// held transaction (whileUncommitted) books the last places while a PATCH lowers capacity:
//   the PATCH waited, then answers 409, and booked <= capacity
// delete: empty slot -> 204 + audit 'slot.deleted'; with a CANCELLED booking -> 409
// held transaction inserts a booking while DELETE runs: DELETE answers 409, not 500
// B on every slot route with A's ids -> 404
```

- [ ] **Step 2:** `pnpm test` → FAIL.
- [ ] **Step 3:** Implement. `setCapacity` and `remove` run inside `retryOnLostRace`, one transaction per attempt, reading the slot again each time.
- [ ] **Step 4:** `pnpm test && pnpm typecheck && pnpm lint && pnpm build` → pass.
- [ ] **Step 5:** Commit `feat(api): manage availability slots`.

### Task 5: Business profile and branding

**Files:** Modify `apps/api/src/modules/staff/{controller,service,repository}.ts`, `modules/tenants/{service,repository}.ts`, `packages/shared/src/tenants.ts` (`TenantDto.brandColor: string | null`); create `apps/api/test/profile.test.ts`.

**Interfaces:** `PATCH /api/tenant` (owner), body `updateProfileSchema` → `{ tenant: TenantDto }`. Slug, status, time zone and currency are not editable.

- [ ] **Step 1:** Failing tests: owner changes name and colour, audit `tenant.profile_updated` with `{ fields }` and no values; `brandColor: null` clears it; current values → 200, no audit; staff → 403; `slug`, `status`, `currency`, `tenantId` in the body → 400; the other business is unchanged.
- [ ] **Step 2:** `pnpm test` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `pnpm test && pnpm typecheck && pnpm lint && pnpm build` → pass.
- [ ] **Step 5:** Commit `feat(api): let owners edit their business profile`.

### Task 6: Public storefront

**Files:** Create `apps/api/src/modules/storefront/{controller,service,repository}.ts`, `apps/api/test/storefront.test.ts`; modify `app.ts`, `plugins/auth.ts`, `modules/packages/repository.ts`, `modules/slots/repository.ts`, `test/factories.ts` (`createPackage` takes `isPublished`).

**Interfaces:**
- Produces `publicScope(tenantId: string | null | undefined): TenantScope`, throwing unless it is a non-empty string.
- Produces `resolveStorefront(prisma, slug): Promise<{ scope: TenantScope; storefront: StorefrontDto }>`; only an `ACTIVE` tenant, else 404 `'Business not found'`.
- `PackageRepository`: `listPublished(limit = 100)`, `findPublished(slug)`.
- Routes (prefix `/api/t/:tenantSlug`, no auth): `GET /` → `{ storefront }`; `GET /packages` → `{ packages }`; `GET /packages/:packageSlug` → `{ package, slots }` with the next 200 slots after now.

- [ ] **Step 1:** Failing tests:

```ts
// publicScope(undefined), (null), ('') throw
// profile returns exactly the StorefrontDto keys; no id, contactEmail or status
// unknown and suspended business -> the same 404 on every public route
// only published packages are listed; unpublished or unknown slug -> 404 'Package not found'
// A's package slug under B's business slug -> 404; two businesses with the same package slug each get their own
// slots: past ones absent, remaining = capacity - booked, no capacity/booked/version keys
// malformed tenant slug -> 400; unknown query key -> 400
// signed-in cookies of another business change nothing about the answer
```

- [ ] **Step 2:** `pnpm test` → FAIL.
- [ ] **Step 3:** Implement. The slug lookup is the only query without a scope; it selects the public fields and the id.
- [ ] **Step 4:** `pnpm test && pnpm typecheck && pnpm lint && pnpm build` → pass.
- [ ] **Step 5:** Commit `feat(api): serve a public storefront by business slug`.

### Task 7: Booking a slot

**Files:** Create `apps/api/src/modules/bookings/{service,repository,reference.ts}`, `apps/api/test/booking-create.test.ts`; modify `modules/storefront/controller.ts`, `modules/slots/repository.ts`.

**Interfaces:**
- `newReference(): string`: 8 characters from `ABCDEFGHJKMNPQRSTVWXYZ23456789`, using `crypto.randomInt`.
- `SlotRepository.findBookable(id, now)`: starts after `now`, package published; returns capacity, booked, version, startsAt, package title and price.
- `createBooking(prisma, scope: TenantScope, currency: string, input): Promise<BookingConfirmationDto>`
- Route: `POST /api/t/:tenantSlug/bookings` → 201 `{ booking }`.

- [ ] **Step 1:** Failing tests:

```ts
// success: PENDING, totalCents = price * party, tenant currency, booked and version grow,
//   audit 'booking.created' with actorUserId null and no customer data anywhere in it
// response has exactly the BookingConfirmationDto keys (no id, no customer data)
// too many for the places left -> 409 'Not enough places left', nothing written
// 20 parallel requests of 1 on capacity 5: exactly five 201, fifteen 409 'Not enough places left',
//   booked = 5, 5 bookings, 5 audit rows
// 10 parallel requests of 3 on capacity 7: exactly two 201, booked = 6
// other business's slot id, past slot, unpublished package, suspended business -> 404, nothing written
// customer notes keep line breaks; NUL byte, partySize 0 and 101, totalCents in the body -> 400
// missing CSRF token or foreign Origin -> 403, nothing written
// a reference collision (newReference stubbed to repeat once) still ends in 201
```

- [ ] **Step 2:** `pnpm test` → FAIL.
- [ ] **Step 3:** Implement. One attempt is one transaction:

```ts
const slot = await slots.findBookable(input.slotId, new Date());
if (!slot) throw slotNotFound();                          // 404 'Slot not found'
if (slot.capacity - slot.booked < input.partySize) throw noPlaces();
if (!(await slots.adjustBooked(slot, input.partySize))) throw new LostRace();
// insert the booking (a duplicate reference also becomes LostRace), then writeAudit
```

Eight attempts are enough for the tests to be deterministic: each loss means another booking took a place, and neither test has more than five winners.

- [ ] **Step 4:** `pnpm test && pnpm typecheck && pnpm lint && pnpm build` → pass. Run `booking-create.test.ts` 10 times in a row → 10 passes.
- [ ] **Step 5:** Commit `feat(api): book a slot without overselling`.

### Task 8: Booking lifecycle in the dashboard

**Files:** Create `apps/api/src/modules/bookings/controller.ts`, `apps/api/test/booking-lifecycle.test.ts`; modify `bookings/{service,repository}.ts`, `app.ts`.

**Interfaces:**
- Routes (members): `GET /tenant/bookings` → `{ bookings, nextCursor }`; `GET /tenant/bookings/:id` → `{ booking }`; `PATCH /tenant/bookings/:id` → `{ booking }`.
- Allowed moves: `PENDING → CONFIRMED | CANCELLED`; `CONFIRMED → CANCELLED | COMPLETED` (completion only once the slot has started). Anything else → 409 `'Booking cannot move from X to Y'`; early completion → 409 `'This slot has not started yet'`.
- List: newest first by `(createdAt, id)`. `cursor` is the last id of the previous page, looked up **within the tenant**; an unknown one → 400 `'Unknown cursor'`. `nextCursor` is null on the last page.

- [ ] **Step 1:** Failing tests:

```ts
// each allowed move works and writes one 'booking.status_changed' { from, to }
// every disallowed move -> 409, booking and slot unchanged; current status -> 200, no audit
// COMPLETED before the slot starts -> 409
// cancel releases exactly partySize and bumps the slot version
// two cancels at once: both 200, booked reduced once, one audit row
// held transaction books on the same slot while a cancel runs: both effects land
// pagination: 5 bookings, limit 2 -> 2, 2, 1 with no repeats, including equal createdAt values
// status filter; B's id as cursor -> 400; B reading or patching A's booking -> 404 'Booking not found'
```

- [ ] **Step 2:** `pnpm test` → FAIL.
- [ ] **Step 3:** Implement. Inside `retryOnLostRace`: read the booking, check the move, `updateMany` conditional on the old status (0 → `LostRace`), on cancel release places through `adjustBooked` (false → `LostRace`), then audit. Throwing rolls the status change back.
- [ ] **Step 4:** `pnpm test && pnpm typecheck && pnpm lint && pnpm build` → pass.
- [ ] **Step 5:** Commit `feat(api): manage the booking lifecycle`.

### Task 9: Inquiries

**Files:** Create `apps/api/src/modules/inquiries/{controller,service,repository}.ts`, `apps/api/test/inquiries.test.ts`; modify `modules/storefront/controller.ts`, `app.ts`.

**Interfaces:**
- `POST /api/t/:tenantSlug/inquiries` → 201 `{ received: true }`. A `packageSlug` must name a published package of this business, else 404.
- Members: `GET /tenant/inquiries` (same paging rules as bookings) → `{ inquiries, nextCursor }`; `GET /tenant/inquiries/:id`; `PATCH /tenant/inquiries/:id` → any status to any other.

- [ ] **Step 1:** Failing tests: general and package inquiry are stored under the right tenant with audit `inquiry.created` (actor null, no name, email, phone or message in it); another business's or an unpublished package → 404, nothing written; suspended business → 404; status change audits `inquiry.status_changed` `{ from, to }`, repeat writes nothing; filter and paging; B reading or patching A's inquiry → 404 `'Inquiry not found'`; unknown keys → 400.
- [ ] **Step 2:** `pnpm test` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `pnpm test && pnpm typecheck && pnpm lint && pnpm build` → pass.
- [ ] **Step 5:** Commit `feat(api): take and manage inquiries`.

### Task 10: Stack check and project memory

**Files:** Modify `CLAUDE.md` (status), `.claude/memory/{decisions,stack-map,patterns}.md`, and `mistakes.md` if something was learned.

- [ ] **Step 1:** As `COMPOSE_PROJECT_NAME=booking-verify` with throwaway values: build, migrate, seed, `up -d --wait`; through Caddy create a business, sign in as its owner, publish a package with a slot, read it publicly, book it, confirm and cancel it; then `down -v` for that project only. Expected: every call answers as in the tests and the slot ends with `booked` 0.
- [ ] **Step 2:** Run the `EXPLAIN` of the dashboard booking list (with and without status) and of the public slot list on the test database, with enough rows for the planner to choose; record whether the tenant indexes are used.
- [ ] **Step 3:** Record in `decisions.md`: role permissions; the third place that queries without a scope; the 8-attempt limit and its busy answer; paging by cursor; lifecycle rules; open items (no rate limit or idempotency on public writes, so a double submit books twice; a booking can commit just as a business is suspended; time zone and currency not editable; no audit read API; no PII deletion path yet). Update `stack-map.md`, add the tenant-scoped module pattern to `patterns.md`, update the status line in `CLAUDE.md`.
- [ ] **Step 4:** `bash .claude/scripts/pre-push-scan.sh && pnpm test && pnpm typecheck && pnpm lint && pnpm build && pnpm audit --prod --audit-level=high` → pass.
- [ ] **Step 5:** Commit `docs(repo): record booking engine decisions`.
