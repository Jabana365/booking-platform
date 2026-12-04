# Phase 1 Web App (Plan 3c, Brief Step 4, web) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A visitor books or asks through `/t/<slug>`, a business runs its day from `/dashboard`, and the platform operator manages businesses from `/admin`.

**Architecture:** `apps/web` renders UI and calls the Fastify API, nothing else. Public pages are Server Components that fetch the public API on each request; their calendar state lives in the address. Dashboard and admin pages are client components that call the same-origin `/api` from the browser, so no private data passes through the web server.

**Tech Stack:** Next.js 16.4.6 (App Router), React 19.3.1, TypeScript strict. New: Tailwind 4.3.5 with `@tailwindcss/postcss` 4.3.5, shadcn/ui components copied into the app (CLI `shadcn@4.23.1`, with `class-variance-authority` 0.7.1, `clsx` 2.1.1, `tailwind-merge` 3.7.3, `radix-ui` 1.8.1), Vitest 5.1.2, `@playwright/test` 1.65.2. All pinned exactly.

**Spec:** `docs/superpowers/specs/2026-12-03-web-app-design.md` (also read `CLAUDE.md`, `.claude/agents/{frontend,security-gate,devops}.md`, `.claude/memory/{decisions,mistakes,patterns}.md`). Needs plan 3b (`2026-12-03-phase-1-booking-views.md`) built. Before writing Next code, read the matching guide in `node_modules/next/dist/docs/` (proxy, content security policy, environment variables, testing).

## Global Constraints

- TypeScript strict; no `any`, no `@ts-ignore`. No dependency beyond those listed.
- No business logic in Next route handlers or server actions; this plan adds neither.
- Zod schemas and types come from `@booking/shared`. Forms validate with the schema the API uses. Empty optional fields are left out of the body, not sent as `''`.
- Server fetches reach only public API routes, send no cookies and use `cache: 'no-store'` (caching arrives in plan 4).
- Cookies stay HttpOnly and SameSite=Strict; the browser reads no token. Every write sends `x-csrf-token`.
- Tenant and customer text is rendered as text: no `dangerouslySetInnerHTML`. A brand colour reaches CSS only after matching `^#[0-9a-f]{6}$`.
- Policy: scripts and styles by nonce; no `unsafe-inline` for scripts; `unsafe-eval` only in development.
- No personal data in addresses or in browser storage; a half-filled form lives only in memory. The booking confirmation (no customer data) may sit in `sessionStorage`.
- Controls at least 44 px, visible focus, labelled inputs, errors at the field; usable at 375, 768 and 1280 px with no sideways scroll.
- Dates read `Saturday 5 December, 15:00` in the business's time zone; money comes from minor units and the currency.
- Rate limiting, idempotency keys, caching and email are plan 4. Phase 1 is not merged or deployed before then.
- Branch `phase-1-mvp`: add commits, never rewrite pushed ones. Commit only after the user approves this plan's commit list. Never push. Every commit builds and passes the checks.

## Review Focus

1. The connection drops after "Request booking": the visitor is told the outcome is unknown and is not offered a one-press second try (Task 5).
2. The last places go while the form is being filled: a clear message, a way back to current times, and the typed details kept (Task 5).
3. Two tabs of the dashboard wake with an expired session: one refresh at a time, and neither tab is signed out wrongly (Task 3).
4. A business name, tour text or customer note containing markup or a very long unbroken word: shown as text, no sideways scroll (Tasks 4, 12).
5. A visitor in another time zone than the business sees the business's day and time everywhere, including around midnight (Tasks 2, 4).

## File Structure

```
apps/web/
  proxy.ts                         nonce and content security policy
  app/globals.css  app/layout.tsx  tokens, fonts
  app/t/[tenantSlug]/…             page, [packageSlug]/page, [packageSlug]/book, booked, ask
  app/login  app/dashboard/…       today, bookings, inquiries, tours, settings, account
  app/admin
  components/ui/                   shadcn: button, input, label, textarea
  components/{storefront,dashboard}/
  lib/                             env, csp, format, calendar, brand, api/{server,browser,session}  (+ tests)
  e2e/                             Playwright against the Compose stack
```

The dashboard lives under the real path segment `/dashboard`; the brief's `(dashboard)` and `(admin)` route groups are not needed.

---

### Task 1: Web foundation

**Files:** Modify `apps/web/{package.json,next.config.ts,Dockerfile,app/layout.tsx,app/page.tsx}`, `docker-compose.yml`, `.env.example`; create `apps/web/{proxy.ts,postcss.config.mjs,components.json,app/globals.css,lib/env.ts,lib/csp.ts,lib/csp.test.ts,components/ui/*}`.

**Interfaces (Produces):**
- `loadWebEnv(source): { apiUrl: string; appOrigin: string }` from `API_INTERNAL_URL` and `APP_ORIGIN`; required in production, `http://localhost:4000` and `http://localhost:3000` otherwise; an error names the variable and prints no value.
- `contentSecurityPolicy(nonce: string, dev: boolean): string`: `default-src 'self'`; `script-src 'self' 'nonce-…' 'strict-dynamic'`; `style-src 'self' 'nonce-…'`; `style-src-attr 'unsafe-inline'`; `img-src 'self' data:`; `font-src 'self'`; `connect-src 'self'`; `object-src 'none'`; `base-uri 'self'`; `form-action 'self'`; `frame-ancestors 'none'`. In development also `'unsafe-eval'`, inline styles and `ws:`.
- Design tokens in `globals.css`: `--brand`, `--on-brand`, surface, text, border and the four status colours.
- Compose `web` gets `API_INTERNAL_URL: http://api:4000` and `APP_ORIGIN`. In development `next.config.ts` rewrites `/api/:path*` to the API, so there is one origin as behind Caddy.

- [ ] **Step 1:** Failing tests: the production policy has the directives above and neither `unsafe-eval` nor `unsafe-inline` outside `style-src-attr`; two nonces give two policies; `loadWebEnv({ NODE_ENV: 'production' })` throws naming both variables.
- [ ] **Step 2:** `pnpm test` → FAIL (add `"test": "vitest run"` to the web package).
- [ ] **Step 3:** Implement. The root layout reads the nonce header, which makes every page dynamic; the web environment is read at request time, never at build time. Fonts through `next/font`. The Dockerfile also copies and builds `packages/shared`. `/` stays a static-content page that needs no API (the health check uses it).
- [ ] **Step 4:** `pnpm test && pnpm typecheck && pnpm lint && pnpm build && docker compose build web` → pass. Start the production server and `curl -sI /` → one `content-security-policy` header with a nonce.
- [ ] **Step 5:** Commit `chore(web): add styling, policy and environment`.

### Task 2: Formatting, calendar and brand colour

**Files:** Create `apps/web/lib/{format.ts,calendar.ts,brand.ts}` and their tests.

**Interfaces (Produces):**
- `money(minor, currency): string` (locale `en`, decimals dropped when zero); `minorUnits(currency): number`; `parseMoney(text, currency): number | null`
- `dayLabel(iso, zone)`, `timeLabel(iso, zone)`, `whenLabel(iso, zone)`, `durationLabel(minutes)`, `zoneLabel(zone)`, `localDate(iso, zone)` (built from `formatToParts`, locale `en-GB`)
- `monthGrid(month): { title: string; lead: number; length: number }` (weeks start Monday); `addMonths(month, n)`; `byDay(slots, zone): Map<string, PublicSlotDto[]>`
- `brandStyle(colour: string | null): string`: the `:root` rule setting `--brand` and `--on-brand` (`#101828` when the colour's luminance is above 0.18, else `#ffffff`); anything not `#rrggbb` gives the default `#0b6e75`.

- [ ] **Step 1:** Failing tests:

```ts
// money(3500,'EUR') '€35'; money(3550,'EUR') '€35.50'; money(500,'JPY') '¥500'
// parseMoney: '35' 3500, '35.5' 3550, '0' 0; '35.555', '-1', '1e3', '' null; JPY '5.5' null; KWD '1.234' 1234
// whenLabel('2026-12-05T15:00:00.000Z','Europe/Lisbon') 'Saturday 5 December, 15:00'
// the same instant in Pacific/Auckland is Sunday 6 December, 04:00
// durationLabel(150) '2 h 30 min', 120 '2 hours', 60 '1 hour', 45 '45 min'
// zoneLabel: 'Europe/Lisbon' 'Lisbon time'; 'America/Argentina/Buenos_Aires' 'Buenos Aires time'; 'UTC' 'UTC'
// monthGrid('2026-12') lead 1 length 31; monthGrid('2027-02') lead 0 length 28; addMonths('2026-12',1) '2027-01'
// brandStyle('#f2b705') uses dark text; '#0b6e75' white; 'red;}body{display:none' gives the default
```

- [ ] **Step 2:** `pnpm test` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `pnpm test && pnpm typecheck && pnpm lint` → pass.
- [ ] **Step 5:** Commit `feat(web): format times, money and brand colour`.

### Task 3: Talking to the API

**Files:** Create `apps/web/lib/api/{server.ts,browser.ts,session.ts,browser.test.ts,session.test.ts}`.

**Interfaces (Produces):**
- `publicGet<T>(path): Promise<T>` (server only): `apiUrl + path`, `cache: 'no-store'`; 404 → `notFound()`; anything else not 2xx throws.
- `class ApiError { status: number; code: string; message: string }`; `class Unreachable` (no response arrived).
- `api<T>(method, path, body?): Promise<T>` (browser): same-origin; writes fetch `/api/auth/csrf` once and keep the token; on 403 `FORBIDDEN` `'Invalid csrf token'` fetch it again and retry once.
- `signedInRequest<T>(…)`: like `api`; on 401 refresh once under `navigator.locks` (name `session`), after taking the lock try the request again before refreshing; if the refresh is refused, try the request once more, and only then throw `SignedOut`.

- [ ] **Step 1:** Failing tests with a fake `fetch` and lock:

```ts
// GET sends no CSRF header; two writes fetch the token once
// a stale-token 403 refetches and retries once; a second one is thrown; other 403s are not retried
// network failure -> Unreachable; JSON error body -> ApiError with its code and message
// 401 then ok after refresh; two parallel 401s cause one refresh
// refresh refused but the retried request succeeds (another tab refreshed) -> no SignedOut
// refresh refused and still 401 -> SignedOut
```

- [ ] **Step 2:** `pnpm test` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `pnpm test && pnpm typecheck && pnpm lint` → pass.
- [ ] **Step 5:** Commit `feat(web): call the API with CSRF and one refresh at a time`.

### Task 4: Storefront: tours, dates and times

**Files:** Create `app/t/[tenantSlug]/{layout,page,not-found,error,loading}.tsx`, `[packageSlug]/page.tsx`, `components/storefront/{calendar,times,party,summary-bar}.tsx`, `lib/picker.ts` + test.

**Interfaces:**
- Produces `choose(availability, zone, params: { date?; slot?; party? }): { date: string | null; slot: PublicSlotDto | null; party: number }`: the given date if it has dates, else the first day with places; the slot only if it is on that date and has places; party defaults to 2, clamped to `1..min(remaining ?? 100, 100)`.
- Address: `/t/<slug>/<tour>?month=&date=&slot=&party=`. Days, times, arrows, steppers and "Continue" are links (`scroll={false}` within the page), so each press reads current places and the page works before scripts load.

- [ ] **Step 1:** Failing tests for `choose`: default day skips sold-out days; a stale slot is dropped; a full slot is not chosen; party 9 with 3 left is 3; non-numeric party is 2; a slot just before local midnight counts for its local day.
- [ ] **Step 2:** `pnpm test` → FAIL.
- [ ] **Step 3:** Implement `choose` and the pages. Layout: header, `brandStyle` in a nonced `<style>`. Each page sets title, description, canonical and Open Graph from the business and tour. Tour text uses `whitespace-pre-line` and breaks long words. Empty states: no tours; no dates.
- [ ] **Step 4:** `pnpm test && pnpm typecheck && pnpm lint && pnpm build` → pass. With the dev stack and seeded data, screenshot both pages at 375 and 1280 px and compare with the spec.
- [ ] **Step 5:** Commit `feat(web): show a business's tours and dates`.

### Task 5: Storefront: booking

**Files:** Create `[packageSlug]/{layout.tsx,book/page.tsx}`, `booked/page.tsx`, `components/storefront/{booking-draft,booking-form,confirmation}.tsx`, `lib/outcome.ts` + test, `lib/form.ts` + test.

**Interfaces:**
- Produces `formBody(schema, values)`: trims, drops empty optional fields, returns `{ body }` or `{ errors: Record<field, message> }` with messages written for people.
- Produces a draft provider in `[packageSlug]/layout.tsx` that keeps the typed details in memory while the visitor moves between dates and details. The details address is `/t/<slug>/<tour>/book?month=&date=&slot=&party=`.
- Produces `requestProblem(error, kind: 'booking' | 'question'): { message: string; next: 'retry' | 'choose-again' | 'ask' }`: 409 `'Not enough places left'` and 404 `'Slot not found'` → choose-again; 409 busy, 503 and 429 → retry (429: wait a minute first); `Unreachable` and 5xx other than 503 → ask ("We could not tell whether your request arrived. Ask the business before sending it again.").

- [ ] **Step 1:** Failing tests for `formBody` (empty phone and notes absent; bad email, bad phone named at their fields; unknown fields never sent) and for each row of `requestProblem` with `'booking'`.
- [ ] **Step 2:** `pnpm test` → FAIL.
- [ ] **Step 3:** Implement. The details page re-reads availability and sends a visitor whose slot is gone or too full back to the dates with a notice. The button is disabled while sending. Success stores the confirmation in `sessionStorage` and replaces the address with `/t/<slug>/booked`; without it that page links home. Problems keep the typed values.
- [ ] **Step 4:** `pnpm test && pnpm typecheck && pnpm lint && pnpm build` → pass. In the browser: book; book a slot that another request has just filled; stop the API and submit; screenshot each.
- [ ] **Step 5:** Commit `feat(web): request a booking`.

### Task 6: Storefront: questions

**Files:** Create `app/t/[tenantSlug]/ask/page.tsx`, `components/storefront/inquiry-form.tsx`.

**Interfaces:** Consumes `formBody`, `createInquirySchema`, `requestProblem`. With `'question'`, no message speaks of a booking or of places, and an unknown outcome says to wait for a reply before sending again. `?tour=<slug>` preselects the tour; an unknown one is ignored.

- [ ] **Step 1:** Failing tests for `requestProblem` with `'question'`: for each row the message mentions neither booking nor places; `Unreachable` says to wait for a reply. `pnpm test` → FAIL.
- [ ] **Step 2:** Implement the page and its sent state.
- [ ] **Step 3:** `pnpm test && pnpm typecheck && pnpm lint && pnpm build` → pass; send one in the browser.
- [ ] **Step 4:** Commit `feat(web): ask a business a question`.

### Task 7: Sign in and the dashboard frame

**Files:** Create `app/login/page.tsx`, `app/dashboard/{layout.tsx,account/page.tsx}`, `components/dashboard/{shell,session}.tsx`, `lib/next-path.ts` + test.

**Interfaces:**
- Produces `useSession(): { user: SessionUser; tenant: TenantDto }` from a provider that loads `/api/auth/me` and `/api/tenant` through `signedInRequest`; `SignedOut` sends to `/login?next=…`.
- Produces `safeNext(value: string | null, role: Role): string`: only a path under `/dashboard` (members) or `/admin` (super admin), else that role's home.
- Account page: change password (`changePasswordSchema`); sign out in the shell.

- [ ] **Step 1:** Failing tests for `safeNext`: `//evil.example`, `https://evil.example`, `/\evil`, `/admin` for staff and `/dashboard/../login` all give the home path.
- [ ] **Step 2:** `pnpm test` → FAIL.
- [ ] **Step 3:** Implement. Arriving from another site sends no Strict cookies on the page request, so nothing is decided on the server: the shell shows a loading state until the browser has asked. A super admin is sent to `/admin`.
- [ ] **Step 4:** `pnpm test && pnpm typecheck && pnpm lint && pnpm build` → pass. In the browser: sign in, wrong password, sign out, expired access cookie, two tabs.
- [ ] **Step 5:** Commit `feat(web): sign in and frame the dashboard`.

### Task 8: Today and upcoming, and booking details

**Files:** Create `app/dashboard/page.tsx`, `components/dashboard/{departures,booking-detail,status-badge}.tsx`, `lib/days.ts` + test.

**Interfaces:**
- Consumes `DepartureListDto`, `BookingCountsDto`, `PATCH /api/tenant/bookings/:id`.
- Produces `<BookingDetail booking onChanged>`; `allowedActions(booking, now): ('confirm'|'complete'|'cancel')[]` and `completeLater: boolean`.
- Produces `groupDays(list): { date; title; people; departures }[]` ("Today · …", "Tomorrow · …"); a day that may continue on the next page carries no total.

- [ ] **Step 1:** Failing tests for `groupDays` and `allowedActions` (each status; before and after the start).
- [ ] **Step 2:** `pnpm test` → FAIL.
- [ ] **Step 3:** Implement. After a change, reload departures and counts. A 409 shows the API's message and reloads. "Mark completed" before the start is visibly disabled with its reason. The chosen booking is in the address (`?booking=<id>`). The details stay in view beside the list; on a phone, choosing a booking scrolls them into view. "Show more departures" follows `nextCursor`.
- [ ] **Step 4:** `pnpm test && pnpm typecheck && pnpm lint && pnpm build` → pass; screenshot at 375 and 1280 px.
- [ ] **Step 5:** Commit `feat(web): show who is coming and handle their bookings`.

### Task 9: Bookings and inquiries

**Files:** Create `app/dashboard/{bookings,inquiries}/page.tsx`, `components/dashboard/{booking-list,inquiry-list}.tsx`, `lib/use-pages.ts`.

**Interfaces:** Consumes the list routes, `POST /api/tenant/bookings/search`, `<BookingDetail>`. `?status=` and `?view=to-complete` (`status=CONFIRMED&started=true`) are in the address; search text is not. `usePages(load)` returns `{ rows, more, loadMore, state }` and ignores answers to a superseded query.

- [ ] **Step 1:** Implement the two pages with loading, empty and error states.
- [ ] **Step 2:** `pnpm test && pnpm typecheck && pnpm lint && pnpm build` → pass. In the browser: each filter, search by reference and by name, older pages, change an inquiry's status.
- [ ] **Step 3:** Commit `feat(web): browse bookings and inquiries`.

### Task 10: Tours and dates

**Files:** Create `app/dashboard/tours/page.tsx`, `components/dashboard/{tour-form,date-list,series-form}.tsx`, `lib/tour.ts` + test.

**Interfaces:** Consumes the package and slot routes and `…/slots/repeat`. Produces `tourBody(values, currency)` (price through `parseMoney`; slug suggested from the title) and `weekdayOfDate(date)`. A single date is a series with `from = until` and that weekday, so the browser does no time zone arithmetic; `created: 0` reads "That time already has a date, or has passed".

- [ ] **Step 1:** Failing tests: price text to minor units, bad price named; slug suggestion from `Old Town — walk!` is `old-town-walk`; `weekdayOfDate('2027-03-26')` is 5.
- [ ] **Step 2:** `pnpm test` → FAIL.
- [ ] **Step 3:** Implement. Staff see tours read-only and manage dates. Capacity has a field and a Save button. Delete asks first and shows the API's refusal for a booked date.
- [ ] **Step 4:** `pnpm test && pnpm typecheck && pnpm lint && pnpm build` → pass. In the browser as owner and as staff: create, publish, add a date and a series, resize, delete.
- [ ] **Step 5:** Commit `feat(web): manage tours and dates`.

### Task 11: Settings and platform admin

**Files:** Create `app/dashboard/settings/page.tsx`, `app/admin/{layout,page}.tsx`, `components/dashboard/{profile-form,staff-list}.tsx`, `components/admin/{tenant-list,tenant-form}.tsx`.

**Interfaces:** Consumes `PATCH /api/tenant`, the staff routes and `/api/admin/tenants`. Settings is hidden from staff and refuses them. Passwords for new accounts use `type="password"` with `autocomplete="new-password"`. Suspending asks first and says that the storefront closes and everyone is signed out.

- [ ] **Step 1:** Implement.
- [ ] **Step 2:** `pnpm test && pnpm typecheck && pnpm lint && pnpm build` → pass. In the browser: change the colour and see it on the storefront; add and disable staff; create, suspend and reactivate a business.
- [ ] **Step 3:** Commit `feat(web): manage the business and the platform`.

### Task 12: End-to-end checks, CI and project memory

**Files:** Create `apps/web/{playwright.config.ts,e2e/{setup,visitor,dashboard,admin}.spec.ts}`; modify `.github/workflows/ci.yml`, `CLAUDE.md` (status, commands), `.claude/memory/{decisions,stack-map,patterns}.md`, `mistakes.md` if something was learned.

**Interfaces:** `pnpm --filter web e2e` runs against `E2E_BASE_URL` (default `http://localhost`) and makes its own businesses through the API with the throwaway super admin from the environment; no credential is written in a file. Two projects: 375 px and 1280 px.

- [ ] **Step 1:** Write the specs:

```ts
// visitor books two places -> reference shown; the dates page then shows two fewer
// a slot filled by another request while the form is open -> "choose again", typed name still there
// visitor asks a question -> it appears in that business's inquiries only
// owner signs in -> the booking is under its day, confirms it, counts drop; search finds it
// owner of another business sees none of it
// business name '<img src=x>' and a 300-character word: shown as text, no sideways scroll
// on every page visited: no policy violation or error in the console
// super admin creates and suspends a business -> its storefront is "not found"
```

- [ ] **Step 2:** Add to the CI `stack` job: install Chromium (`playwright install --with-deps chromium`) and run the specs against the started stack.
- [ ] **Step 3:** Run them against a `booking-verify` stack locally (then `down -v` for that project only). Expected: all pass. Record `docker stats` memory of `web` after the run against its 512 MiB limit.
- [ ] **Step 4:** Record in `decisions.md`: public pages fetch uncached and dynamic; nonce policy with `style-src-attr 'unsafe-inline'`; private pages render in the browser; a single date is a one-day series; for plan 4, server-side public reads reach the API from the web container's address, so per-IP limits must allow for it, and the booking form must then send an idempotency key.
- [ ] **Step 5:** `bash .claude/scripts/pre-push-scan.sh && pnpm test && pnpm typecheck && pnpm lint && pnpm build && pnpm audit --prod --audit-level=high` → pass.
- [ ] **Step 6:** Commits `test(web): cover the journeys end to end`, `docs(repo): record the web app`.
