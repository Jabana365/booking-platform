# Dashboard Filters Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An owner or staff member narrows the bookings list by departure date range, tour and payment state, and the questions list by tour and date asked, with the choice kept in the page's address.

**Architecture:** The list routes gain optional query fields, validated by the shared schemas (strict, as now). Dates are days in the business's time zone and become instants in the one place that reckons days (`slots/zone.ts`). Repositories add the conditions to their existing tenant-scoped `where`; nothing is read without the business's `tenantId`. On the web, a pure module reads the address into a validated query (invalid values are dropped, never an error page), and one filter bar component edits the address.

**Tech Stack:** Fastify 5, Prisma 7, Zod 4 (shared), Temporal (`zone.ts`), Next.js 16, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-05-phase-2-design.md` (section "Dashboard filters", Verification)

## Global Constraints

- Filters live **in the page's address**; the text search stays out of it (it is often a customer's name or email) and stays a POST.
- Added to bookings: departure date range, tour, payment state (paid, awaiting payment, refunded, refund failed, none). Added to questions: tour, date asked. Nothing else.
- "None" means no payment at all (the request flow). An expired payment's booking is cancelled and is found by status, so "expired" is not a payment filter.
- Every new query field is validated by the shared Zod schemas (`z.strictObject`, unknown keys rejected); `tenantId` comes only from the verified token, never from a filter.
- Days are the business's own: a date `YYYY-MM-DD` means that day in the stored IANA time zone of the business.
- Zero string-built SQL. Prisma query API only.
- Tests ship in the same commit as the code they cover; every commit passes the checks that exist then.
- Commit messages end with the two trailer lines in the session's attribution reminder. Commits are the plan's commit steps, covered by the user's approval of this plan; nothing is pushed.
- Node via `export PATH="$HOME/.nvm/versions/node/v26.14.0/bin:$PATH"`. Integration tests need `docker compose -f docker-compose.test.yml up -d --wait`.

## Review Focus

Most likely first. Each line names the Task whose test pins it.

1. **Day edges in the business's zone.** For a business in `Asia/Dubai` (UTC+4), a departure at 2030-01-01T21:00Z is 2 January 01:00 local: `from=2030-01-02` includes it, `to=2030-01-01` excludes it; a departure at 2029-12-31T20:00Z (midnight local) is on 1 January. Task 1.
2. **`from` after `to`, or a date that is not a date** (`2030-02-30`, `x`): refused 400 by the API; the web drops it and shows the unfiltered list instead of an error. Tasks 1, 3.
3. **A tour id that is another business's or does not exist:** an empty list, never an error and never another business's rows. Tasks 1, 2.
4. **Filters with paging:** the second page, asked for with the cursor, keeps the filter; a cursor of a row the filter would hide is still a valid position. Task 1.
5. **A booking without a payment row** (the request flow) is found by "none" and by no other payment state; one whose payment expired is found by none of the five. Task 1.
6. **Choosing a filter must not throw away the others** or the open booking in the address (`booking=`), and "Clear filters" must. Task 3.

---

### Task 1: Bookings list: date range, tour, payment state

**Files:**
- Modify: `packages/shared/src/bookings.ts` (the schema; `packages/shared/src/bookings.test.ts`)
- Modify: `apps/api/src/modules/slots/zone.ts` (`apps/api/test/zone.test.ts`)
- Modify: `apps/api/src/modules/bookings/repository.ts`, `apps/api/src/modules/bookings/service.ts`
- Test: `apps/api/test/booking-filters.test.ts` (new)

**Interfaces:**
- Produces, in `@booking/shared`: `bookingPaymentFilterSchema = z.enum(['OPEN', 'PAID', 'REFUNDED', 'REFUND_FAILED', 'NONE'])` and `type BookingPaymentFilter`; `dayParamSchema` (`z.iso.date()`), and `listBookingsQuerySchema` gains `from?: string`, `to?: string` (both days, `from <= to` or refused), `packageId?: string` (uuid), `payment?: BookingPaymentFilter`.
- Produces, in `zone.ts`: `dayRange(range: { from?: string; to?: string }, zone: string): { gte?: Date; lt?: Date }`. `gte` is the start of `from`'s day, `lt` the start of the day after `to`; an absent end is absent. Task 2 uses it.
- Produces, in `BookingRepository.list`: new optional arguments `departing?: { gte?: Date; lt?: Date }`, `packageId?: string`, `payment?: BookingPaymentFilter`.

- [ ] **Step 1: Write the failing tests**
  - `bookings.test.ts`: `listBookingsQuerySchema` accepts `{ from: '2030-01-02', to: '2030-01-02', packageId: <uuid>, payment: 'NONE' }`; refuses `from` after `to`, `from: '2030-02-30'`, `payment: 'EXPIRED'`, an unknown key.
  - `zone.test.ts`: `dayRange({ from: '2030-01-02', to: '2030-01-02' }, 'Asia/Dubai')` is `[2030-01-01T20:00Z, 2030-01-02T20:00Z)`; `dayRange({}, zone)` is `{}`; a zone that skips midnight (use one the file already tests) starts the day at its first moment.
  - `booking-filters.test.ts` (style of `booking-search.test.ts`, GET `/api/tenant/bookings`): a business in `Asia/Dubai` with two tours; assert, by reference, each of Review Focus 1, 3, 4 and 5: the day edges above; a foreign `packageId` and a random uuid give `[]`; `limit=2` over five matching rows pages through exactly the matching five with the filter on the second page; payment `NONE` returns the booking without a payment row only, `PAID` the paid one, `OPEN`/`REFUNDED`/`REFUND_FAILED` their own, and an `EXPIRED` payment's booking appears under none of them; filters combine with `status` and `started=true` (all must hold); another business's identical filter shows none of this business's rows.
- [ ] **Step 2: Run them to see them fail**
  Run: `pnpm --filter @booking/shared test && pnpm --filter api test -- zone booking-filters`
  Expected: FAIL (schema refuses the new keys, `dayRange` is not a function, the list ignores the filters).
- [ ] **Step 3: Implement** the schema fields (`from`/`to` refine with a message `The first day is after the last`), `dayRange` in `zone.ts` using `dayStart` and `addDays`, the repository conditions, and the service call that reads the business's `timezone` (`new StaffRepository(prisma, context).findTenant()` as `slots/departures.ts` does) and passes `departing: dayRange(...)`.
  The repository must build all slot conditions into one `AND` list (`startedBy`, `departing` and `packageId` all constrain `slot`; spreading them into one object would overwrite `startsAt`). Payment `NONE` is `payment: null`; the other four are `payment: { status }`.
- [ ] **Step 4: Run them to see them pass, then the whole suite**
  Run: `pnpm --filter @booking/shared test && pnpm --filter api test`
  Expected: PASS, no skipped tenant-isolation test.
- [ ] **Step 5: Commit**
  ```bash
  git add packages/shared/src/bookings.ts packages/shared/src/bookings.test.ts apps/api/src/modules/slots/zone.ts apps/api/test/zone.test.ts apps/api/src/modules/bookings apps/api/test/booking-filters.test.ts
  git commit -m "feat(api): narrow bookings by departure day, tour and payment"
  ```

### Task 2: Questions list: tour and date asked

**Files:**
- Modify: `packages/shared/src/bookings.ts` (`listInquiriesQuerySchema`; its test)
- Modify: `apps/api/src/modules/inquiries/repository.ts`, `apps/api/src/modules/inquiries/service.ts`
- Test: `apps/api/test/inquiry-filters.test.ts` (new)

**Interfaces:**
- Consumes: `dayParamSchema`, `dayRange` (Task 1).
- Produces: `listInquiriesQuerySchema` gains `from?`, `to?` (days asked, `from <= to`) and `packageId?`; `InquiryRepository.list` gains `asked?: { gte?: Date; lt?: Date }` and `packageId?: string`. A question of no tour ("General question") is found only when no tour is filtered.

- [ ] **Step 1: Write the failing tests** — schema cases as in Task 1; `inquiry-filters.test.ts` (style of `inquiries.test.ts`): by tour; by day asked in `Asia/Dubai` with the same edge rows as Review Focus 1 (set `createdAt`); a general question absent under any tour filter; foreign and random tour ids give `[]`; combined with `status`; paged with a filter; another business sees none of it.
- [ ] **Step 2: Run** `pnpm --filter @booking/shared test && pnpm --filter api test -- inquiry-filters` — Expected: FAIL.
- [ ] **Step 3: Implement** schema fields, repository conditions, service call with the business's time zone.
- [ ] **Step 4: Run** `pnpm --filter @booking/shared test && pnpm --filter api test` — Expected: PASS.
- [ ] **Step 5: Commit**
  ```bash
  git add packages/shared/src/bookings.ts packages/shared/src/bookings.test.ts apps/api/src/modules/inquiries apps/api/test/inquiry-filters.test.ts
  git commit -m "feat(api): narrow questions by tour and the day they were asked"
  ```

### Task 3: The address, and the filter bar

**Files:**
- Modify: `apps/web/lib/filters.ts` (`apps/web/lib/filters.test.ts`)
- Create: `apps/web/components/dashboard/filter-bar.tsx`
- Modify: `apps/web/components/dashboard/filters.tsx`, `booking-list.tsx`, `inquiry-list.tsx`

**Interfaces:**
- Produces, in `lib/filters.ts`: `type Refinements = Partial<Record<'tour' | 'payment' | 'from' | 'to', string>>`; `refinementsOf(params: Pick<URLSearchParams, 'get'>, names: readonly (keyof Refinements)[]): Refinements` returns only the named, valid values (`tour` a uuid, `payment` one of the five, `from`/`to` real days; when `from` is after `to` both are dropped); `toQuery(refinements: Refinements): Record<string, string>` maps `tour` to `packageId`, the rest as they are.
- `Filters` (the status chips) gains `keep?: Record<string, string>`, put under each chip's address, so choosing a chip keeps the refinements.
- `FilterBar({ path, names, tours }: { path: string; names: readonly (keyof Refinements)[]; tours: { id: string; title: string }[] })`: a `<form>`-less set of labelled controls (a tour select, a payment select, two date inputs) that write to the address with `router.replace(withQuery(path, { ...current, [name]: value }), { scroll: false })` and keep every other parameter, `booking=` included; "Clear filters" appears when any refinement is set and removes only the refinements.

- [ ] **Step 1: Write the failing tests** in `filters.test.ts` for `refinementsOf` and `toQuery`: valid values kept; `payment=nonsense`, `tour=not-a-uuid`, `from=garbage`, `to=2030-02-30` dropped; `from` after `to` dropped both; names not asked for ignored; `toQuery({ tour, payment: 'NONE', from, to })` is `{ packageId, payment: 'NONE', from, to }`. Add a case for `chosenFilter` that an address with refinements still names its status chip (`status=CANCELLED&tour=…` is "Cancelled").
- [ ] **Step 2: Run** `pnpm --filter web test -- filters` — Expected: FAIL (`refinementsOf` is not exported).
- [ ] **Step 3: Implement** the two functions; `FilterBar` (labels "Tour", "Payment", "Departing from", "Departing to" on bookings; "Tour", "Asked from", "Asked to" on questions; payment options "Any", "Paid", "Awaiting payment", "Refunded", "Refund failed", "No payment"); `Filters` takes `keep`; the two lists read `refinementsOf`, send `{ ...filter.query, ...toQuery(refinements), cursor }`, keep refinements in each row's link, show `FilterBar` only while no text search is shown (a search ignores filters), and say "No bookings match these filters." or "No questions match these filters." with a "Clear filters" button when a refinement is set and the page is empty. The tours for the select come from the existing `GET /api/tenant/packages` (`{ packages }`), read once.
- [ ] **Step 4: Run** `pnpm --filter web test && pnpm typecheck && pnpm lint` — Expected: PASS, no warnings.
- [ ] **Step 5: Commit**
  ```bash
  git add apps/web/lib/filters.ts apps/web/lib/filters.test.ts apps/web/components/dashboard
  git commit -m "feat(web): filter bookings and questions from the page address"
  ```

### Task 4: Journeys, query plans, and the record

**Files:**
- Modify: `apps/web/e2e/dashboard.spec.ts` (helpers from `apps/web/e2e/setup.ts`)
- Modify: `docs/TESTING.md`, `.claude/memory/decisions.md`
- Create (only if Step 3 needs it): a migration adding an index

- [ ] **Step 1: Write the journeys** in `dashboard.spec.ts`: (a) an owner with two tours and bookings (one `paidBooking`, one request-flow booking, one on the other tour) filters the bookings by tour, then by payment, then by a departure day, sees exactly the expected references each time, reloads the page and still sees the same filtered list, opens a booking and keeps the filters in the address, and clears them; (b) the owner filters questions by tour and by day asked; (c) an address with junk (`?payment=nonsense&from=x`) shows the full list without an error. Walk them against a running stack the way the payment journeys are run.
- [ ] **Step 2: Run** `pnpm --filter web e2e -- dashboard` against the stack — Expected: PASS.
- [ ] **Step 3: Check the query plans** (the spec asks for it). In a throwaway database load about 50,000 bookings (with slots and payments) for one business and a few hundred for others using `generate_series`, run `EXPLAIN (ANALYZE, BUFFERS)` on the Prisma-generated queries of the booking list with each filter alone and all together, and of the question list with each filter. If a query reads far more rows than it returns or sorts them (not an index scan on `(tenantId, status, createdAt)`, `(tenantId, createdAt)`, `(tenantId, startsAt)` or `(tenantId, slotId)`), add the smallest index that fixes it in a migration with the code that needs it, and re-measure; otherwise add none. Record what was measured (rows, timings, the plan's shape, the computer) in `docs/TESTING.md` under "Filters", and the choice in `decisions.md`.
- [ ] **Step 4: Run** the whole suite (`pnpm test`, `pnpm typecheck`, `pnpm lint`) and `node --test ops/sim/ ops/stripe-standin/` — Expected: PASS.
- [ ] **Step 5: Commit** (two commits if an index was added: the migration with its measurement first)
  ```bash
  git add apps/web/e2e/dashboard.spec.ts
  git commit -m "test(web): walk the filter journeys"
  git add docs/TESTING.md .claude/memory/decisions.md
  git commit -m "docs(repo): record the filters' query plans"
  ```

## Self-review

- Spec coverage: bookings (date range, tour, payment state) Task 1; questions (tour, date asked) Task 2; in the address and validated by the shared schemas Tasks 1–3; scoped to the business Tasks 1, 2 (isolation tests); query plans Task 4; browser journey for filtering Task 4; "filters never cross businesses" Tasks 1, 2.
- Type consistency: `dayRange` and `dayParamSchema` (Task 1) are what Task 2 consumes; `Refinements` keys (`tour`, `payment`, `from`, `to`) map to the API's `packageId`, `payment`, `from`, `to` through `toQuery`.
- The spec's "search by name" stays as it is (a POST, exclusive of the filters), by the first constraint.
