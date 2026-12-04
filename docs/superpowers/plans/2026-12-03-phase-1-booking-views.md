# Phase 1 Booking Views (Plan 3b, API) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The API answers what the web screens ask: who is coming on which day, what is waiting for the business, where is a given booking, how to open a weekly series of dates, and which times a visitor can book in a month.

**Architecture:** New read routes and one bulk write inside the existing `slots`, `bookings` and `storefront` modules, with the same tenant-scoped repositories. All calendar arithmetic in a business's time zone happens in the API, in one small file built on `Temporal`.

**Tech Stack:** Plan 3a stack. No new dependencies, no migration.

**Spec:** `docs/superpowers/specs/2026-12-03-web-app-design.md` (screens) and `docs/BRIEF.md` (also read `CLAUDE.md`, `.claude/agents/{backend-api,qa-testing}.md`, `.claude/memory/{decisions,mistakes}.md`). Roadmap: `docs/superpowers/plans/2026-12-02-phase-1-foundation.md`; the web app, called 3b there, becomes plan 3c.

## Global Constraints

- TypeScript strict; no `any`, no `@ts-ignore`. No new dependencies. No runtime raw SQL.
- `tenantId` comes only from the authenticated user's database record or the tenant found by the public slug. Never from a body, query or path id.
- Tenant repositories take a `TenantScope` or `TenantContext` at construction; no method accepts a tenant. Another tenant's id answers 404 with the same body as a missing one; a foreign cursor answers 400 `'Unknown cursor'`.
- Every route declares Zod schemas from `@booking/shared` for params, body and query string (`noQuerySchema` when it takes none); objects reject unknown keys. Bad input is 400, never 500.
- Every state change writes an `AuditLog` row in the same transaction, without customer data.
- Customer names and emails never travel in a URL: URLs are logged.
- Public responses never contain internal tenant ids, `capacity`, `booked`, `version` or the contact email.
- Owners and staff may use every `/api/tenant` route in this plan.
- Calendar dates are `YYYY-MM-DD` and months `YYYY-MM` in the business's time zone. Instants are ISO strings with an offset.
- Error shape `{ "error": { "code", "message" } }`.
- Branch `phase-1-mvp`, already pushed: add commits, never rewrite pushed ones. Commit only after the user approves this plan's commit list. Never push. Every commit builds and passes the checks.

## Review Focus

1. A day on which the clocks change (23 or 25 hours): each departure appears once, under its local date, and a weekly series keeps its local time (Tasks 2, 3, 6).
2. A business far from UTC: "today" is its today, and a departure at 23:30 local is listed under that day (Tasks 2, 3).
3. Search text containing `%`, `_`, `\` or `'`: matched literally, never an error, never another business's booking (Task 5).
4. The same weekly series sent twice, or twice at once: no duplicate dates, no 500 (Task 6).
5. Departures with the same start time at a page boundary: none repeated, none skipped, and a departure's parties are never split across pages (Task 3).

## File Structure

```
packages/shared/src/        views.ts + views.test.ts (new schemas and DTOs), bookings.ts (started filter)
apps/api/src/modules/slots/ zone.ts (new), departures.ts (new), series.ts (new); repository, controller
apps/api/src/modules/bookings/   repository, service, controller (counts, search)
apps/api/src/modules/storefront/ service, controller (availability)
apps/api/test/              zone, departures, booking-counts, booking-search, slot-series, availability
```

---

### Task 1: Shared schemas and types

**Files:** Create `packages/shared/src/{views.ts,views.test.ts}`; modify `src/bookings.ts`, `src/index.ts`.

**Interfaces (Produces):**
- `localDateSchema`: `z.iso.date()`, years 2000 to 2099. `monthSchema`: `/^20\d{2}-(0[1-9]|1[0-2])$/`. `timeSchema`: `/^([01]\d|2[0-3]):[0-5]\d$/`.
- `listDeparturesQuerySchema { from?: localDateSchema, days: coerced int 1..14 default 7, cursor?: uuid, limit: coerced int 1..50 default 50 }`
- `listBookingsQuerySchema` gains `started?: 'true'` (only bookings whose slot has started).
- `searchBookingsSchema { q: trimmed string 2..100 without control characters or lone surrogates, cursor?: uuid, limit: int 1..100 default 25 }`
- `repeatSlotsSchema { weekdays: array of int 1..7 (1 = Monday), 1..7 entries, no repeats, time: timeSchema, from: localDateSchema, until: localDateSchema, capacity: int 1..10_000 }`, refined: `until >= from` and at most 366 days later.
- `availabilityQuerySchema { month?: monthSchema }`
- DTOs:
  - `DepartureDto { date: string, slot: { id, startsAt, capacity, booked, packageId, packageTitle }, bookings: BookingDto[] }`
  - `DepartureListDto { timezone: string, today: string, from: string, departures: DepartureDto[], nextCursor: string | null }`
  - `BookingCountsDto { pending: number, toComplete: number }`
  - `SeriesResultDto { created: number, skipped: number }`
  - `AvailabilityDto { month: string, firstMonth: string | null, lastMonth: string | null, slots: PublicSlotDto[] }`

- [ ] **Step 1:** Failing tests:

```ts
// localDate accepts '2027-02-28'; rejects '2027-02-29', '2027-2-3', '1999-01-01', '2027-01-01T00:00Z'
// month accepts '2027-12'; rejects '2027-13', '2027-00', '27-01'
// time accepts '00:00', '23:59'; rejects '24:00', '9:00', '09:60'
// departures query {} -> days 7, limit 50; '14' ok; '15', '0', unknown key rejected
// search: ' ab ' -> 'ab'; 'a', 101 chars, 'a\u0000b', a lone surrogate, { q, tenantId } rejected
// repeat: rejects [] weekdays, [1,1], [0], [8], until before from, a 367-day span, capacity 0
// bookings query accepts started 'true' and rejects 'false'
```

- [ ] **Step 2:** `pnpm test` → FAIL on the new tests only.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `pnpm test && pnpm typecheck && pnpm lint` → pass.
- [ ] **Step 5:** Commit `feat(shared): add schemas for the booking views`.

### Task 2: Time zone arithmetic

**Files:** Create `apps/api/src/modules/slots/zone.ts`, `apps/api/test/zone.test.ts`.

**Interfaces (Produces),** all on `Temporal`, zone = a stored IANA name or `UTC`:
- `localDate(instant: Date, zone: string): string`
- `addDays(date: string, days: number): string`
- `weekdayOf(date: string): number` (1 = Monday)
- `dayStart(date: string, zone: string): Date`
- `monthOf(instant: Date, zone: string): string`
- `monthRange(month: string, zone: string): { from: Date; to: Date }` (`to` exclusive)
- `instantAt(date: string, time: string, zone: string): Date`: a time the clocks skip moves forward by the gap; a time that happens twice is the first one (`disambiguation: 'compatible'`).

- [ ] **Step 1:** Failing tests:

```ts
// instantAt('2027-03-26','15:00','Europe/Lisbon') -> 2027-03-26T15:00Z; ('2027-04-02', …) -> 14:00Z
// instantAt('2027-03-28','01:30','Europe/Lisbon') -> 01:30Z (skipped); ('2027-10-31', …) -> 00:30Z (first)
// dayStart of 2027-03-28 and 2027-03-29 in Lisbon are 23 h apart; 2027-10-31 and 11-01 are 25 h apart
// dayStart('2027-01-01','Pacific/Auckland') -> 2026-12-31T11:00Z
// dayStart('2027-09-05','America/Santiago') -> 2027-09-05T04:00Z (midnight does not exist)
// localDate(2026-12-31T23:30Z): Auckland '2027-01-01', Los_Angeles '2026-12-31', UTC '2026-12-31'
// monthRange('2026-12','Europe/Lisbon') -> 2026-12-01T00:00Z .. 2027-01-01T00:00Z
// weekdayOf('2027-03-26') = 5
```

- [ ] **Step 2:** `pnpm test` → FAIL.
- [ ] **Step 3:** Implement, with `/// <reference lib="esnext.temporal" />` as in `packages/shared/src/tenants.ts`.
- [ ] **Step 4:** `pnpm test && pnpm typecheck && pnpm lint` → pass.
- [ ] **Step 5:** Commit `feat(api): reckon days in a business's time zone`.

### Task 3: Departures by day

**Files:** Create `apps/api/src/modules/slots/departures.ts`, `apps/api/test/departures.test.ts`; modify `slots/{repository,controller}.ts`, `bookings/{repository,service}.ts` (export `toBookingDto`).

**Interfaces:**
- Consumes: Tasks 1 and 2.
- Produces `SlotRepository.listBetween({ from, to, after, take })` ordered `(startsAt, id)` ascending, including the package title; `SlotRepository.findPosition(id)`; `BookingRepository.listForSlots(slotIds)` without `CANCELLED`, ordered `(createdAt, id)`.
- Produces `listDepartures(prisma, context, query): Promise<DepartureListDto>`.
- Route (members): `GET /api/tenant/departures`. The range is `days` local days from `from`, which defaults to today in the business's zone. Departures already started that day are included, as are those of unpublished packages and those with no booking. `limit` counts departures; each comes with all its parties.

- [ ] **Step 1:** Failing tests:

```ts
// two departures in range with parties, one empty, one outside -> three, ascending, empty has []
// cancelled bookings are absent and slot.booked is what the slot says
// business zone Pacific/Auckland: a slot at 2030-01-01T10:30Z (23:30 local) with from=2030-01-01, days=1
//   is listed with date '2030-01-01'; with from=2030-01-02 it is not
// Lisbon, from=2027-03-28 days=1: slots at 03-28T00:00Z and 22:59Z are listed, 23:00Z is not
// no from: a slot starting now is listed and `today` equals localDate(new Date(), zone)
// limit=2 over five departures, three sharing startsAt: pages give each exactly once
// B's slot id as cursor -> 400; B's departures and bookings never appear
// staff 200; unauthenticated 401; SUPER_ADMIN 403; ?tenantId=x, days=15 -> 400
```

- [ ] **Step 2:** `pnpm test` → FAIL.
- [ ] **Step 3:** Implement. The business's zone comes from its own record, read through the context. The cursor is the last slot id, looked up within the tenant; the next page is `startsAt` greater, or equal with a greater id.
- [ ] **Step 4:** `pnpm test && pnpm typecheck && pnpm lint && pnpm build` → pass.
- [ ] **Step 5:** Commit `feat(api): list departures and who is coming`.

### Task 4: What is waiting for the business

**Files:** Modify `bookings/{repository,service,controller}.ts`; create `apps/api/test/booking-counts.test.ts`.

**Interfaces:**
- `GET /api/tenant/booking-counts` → `{ counts: BookingCountsDto }`: `pending` is every `PENDING` booking; `toComplete` is every `CONFIRMED` booking whose slot has started.
- `GET /api/tenant/bookings?started=true` keeps only bookings whose slot has started, combined with `status`, cursor and limit as before.

- [ ] **Step 1:** Failing tests: counts over a mix of statuses on started and future slots are exact; confirming and completing move them; another business's bookings are not counted; `status=CONFIRMED&started=true` lists exactly the `toComplete` ones across two pages; roles as in Task 3.
- [ ] **Step 2:** `pnpm test` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `pnpm test && pnpm typecheck && pnpm lint && pnpm build` → pass.
- [ ] **Step 5:** Commit `feat(api): count bookings waiting for the business`.

### Task 5: Finding a booking

**Files:** Modify `bookings/{repository,service,controller}.ts`; create `apps/api/test/booking-search.test.ts`.

**Interfaces:** `POST /api/tenant/bookings/search`, body `searchBookingsSchema` → `{ bookings, nextCursor }`, newest first as the list. A booking matches if its reference starts with `q` in upper case, or its customer name contains `q` ignoring case, or its email contains `q` in lower case. It changes nothing and writes no audit row. It is a POST so that names and emails stay out of logged URLs.

- [ ] **Step 1:** Failing tests:

```ts
// by full reference, by its first four characters in lower case, by part of a name in another case,
//   by part of an email
// q = '%%', '__', 'a\\', "o'b": only literal matches; a name containing '100%' is found by '0%'
// B searching A's customer -> empty list; B's id as cursor -> 400
// paging over three matches with limit 2; roles; unknown keys and ?q= in the URL -> 400
// without CSRF token or with a foreign Origin -> 403
```

- [ ] **Step 2:** `pnpm test` → FAIL.
- [ ] **Step 3:** Implement with Prisma filters. If the wildcard test fails, escape `\`, `%` and `_` before the filter.
- [ ] **Step 4:** `pnpm test && pnpm typecheck && pnpm lint && pnpm build` → pass.
- [ ] **Step 5:** Commit `feat(api): search bookings by reference, name or email`.

### Task 6: A weekly series of dates

**Files:** Create `apps/api/src/modules/slots/series.ts`, `apps/api/test/slot-series.test.ts`; modify `slots/{repository,service,controller}.ts`.

**Interfaces:**
- Produces `seriesInstants(rule, zone): Date[]`: `instantAt` for every date from `from` to `until` whose weekday is listed.
- Produces `SlotRepository.createMany(packageId, startsAt: Date[], capacity): Promise<number>` using `skipDuplicates`.
- `POST /api/tenant/packages/:id/slots/repeat` (members), body `repeatSlotsSchema` → 201 `{ series: SeriesResultDto }`. More than 200 instants → 400 `'body: makes more than 200 dates, shorten the range'`. Instants not in the future or more than five years ahead, and dates that exist already, count as `skipped`. One audit row `slot.series_created` on the package, metadata `{ weekdays, time, from, until, capacity, created }`, only when `created > 0`.

- [ ] **Step 1:** Failing tests:

```ts
// Fridays 2027-03-19..2027-04-09 at 15:00 in Lisbon: 15:00Z, 15:00Z, 14:00Z, 14:00Z
// sent again -> created 0, skipped 4, no second audit row
// two identical requests at once -> both 201, four rows, created sums to 4
// a range reaching into the past creates only the future ones
// from = until with that day's weekday adds exactly one date (how the web adds a single date)
// every day for 201 days -> 400, nothing written
// B with A's package id -> 404 'Package not found', nothing written; roles; unknown keys -> 400
```

- [ ] **Step 2:** `pnpm test` → FAIL.
- [ ] **Step 3:** Implement: package check, insert and audit in one transaction.
- [ ] **Step 4:** `pnpm test && pnpm typecheck && pnpm lint && pnpm build` → pass.
- [ ] **Step 5:** Commit `feat(api): open a weekly series of dates`.

### Task 7: A month of availability

**Files:** Modify `storefront/{service,controller}.ts`, `slots/repository.ts`; create `apps/api/test/availability.test.ts`.

**Interfaces:**
- `GET /api/t/:tenantSlug/packages/:packageSlug/availability?month=YYYY-MM` → `AvailabilityDto` (not wrapped).
- `slots`: future slots whose local date is in `month`, ascending, full ones included with `remaining: 0`, at most 1000. `firstMonth` and `lastMonth`: months of the first and last future slot, or null. Without `month`: the month of the first future slot with a place, else of the first future slot, else the current month.
- Produces `SlotRepository.firstUpcoming(packageId, now, { withPlaces })` and `lastUpcoming(packageId, now)`; "with places" is `booked < capacity`, through Prisma's field reference.

- [ ] **Step 1:** Failing tests:

```ts
// exact AvailabilityDto keys; slot keys are id, startsAt, remaining
// default month skips a sold-out first month; all sold out -> the first month; none -> current, nulls
// past slots absent; a month without dates -> [] with firstMonth and lastMonth still set
// Auckland: a slot at 2029-12-31T11:00Z belongs to 2030-01
// unpublished package, unknown package, other business's slug, suspended business -> the usual 404s
// month=2030-13, unknown query key -> 400
```

- [ ] **Step 2:** `pnpm test` → FAIL.
- [ ] **Step 3:** Implement. The existing package route keeps its answer.
- [ ] **Step 4:** `pnpm test && pnpm typecheck && pnpm lint && pnpm build` → pass.
- [ ] **Step 5:** Commit `feat(api): serve a month of availability`.

### Task 8: Stack check and project memory

**Files:** Modify `CLAUDE.md` (status), `.claude/memory/{decisions,stack-map}.md`, `docs/superpowers/plans/2026-12-02-phase-1-foundation.md` (roadmap: 3b is this plan, 3c the web app), `mistakes.md` if something was learned.

- [ ] **Step 1:** As `COMPOSE_PROJECT_NAME=booking-verify` with throwaway values: build, migrate, seed, `up -d --wait`; through Caddy create a business, open a weekly series, read a month of availability, book, list departures, counts and search; then `down -v` for that project only. Expected: answers as in the tests.
- [ ] **Step 2:** `EXPLAIN` the departures query, the pending count and the search on the test database with 160,000 bookings; record which indexes are used and how long the search takes.
- [ ] **Step 3:** Record in `decisions.md`: search is a POST and scans the business's bookings; calendar arithmetic lives in `slots/zone.ts`; skipped and doubled local times; one audit row per series. Update `stack-map.md` and the status line.
- [ ] **Step 4:** `bash .claude/scripts/pre-push-scan.sh && pnpm test && pnpm typecheck && pnpm lint && pnpm build && pnpm audit --prod --audit-level=high` → pass.
- [ ] **Step 5:** Commit `docs(repo): record the booking views`.
