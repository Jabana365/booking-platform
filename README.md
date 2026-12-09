# booking-platform

A multi-tenant booking and inquiry platform for travel and service businesses. Each business
(tenant) gets a public storefront at `/t/<slug>` and a protected dashboard for packages,
availability, bookings and inquiries. It is designed to serve about 1,000 active users from a
single 2 vCPU / 4 GB DigitalOcean VPS.

> **Status:** Phase 2 (payments, tour photos, dashboard filters) complete, on top of Phase 1 (MVP). It is a showcase and is **not deployed**: it is deployed to,
> broken and load-tested on a [server simulated with Docker](docs/TESTING.md).
> This repository is built in public, one phase at a time. Each phase is a reviewable group of
> commits, tagged and written up in the [Build log](#build-log) below.

## Screenshots

Taken on 2026-12-09 from a throwaway local stack with a made-up business, Saffron Dunes Desert Tours:
sample customers, a stand-in for Stripe, and tour pictures drawn for the purpose. Nothing here is real
data.

**The storefront** a business's customers see at `/t/<slug>`, with each tour's cover photo.

![The storefront: three tours with cover photos, prices and a button to see dates](docs/screenshots/storefront.png)

**A tour page**: the gallery, a calendar of dates, the times with places left, and the total.

![A tour page with a gallery, a calendar, a chosen time and the total price](docs/screenshots/tour-booking.png)

**The bookings list** in the business's dashboard, narrowed to paid bookings, with one booking open
and its payment shown.

![The dashboard's bookings list filtered to paid bookings, with one booking open](docs/screenshots/dashboard-bookings.png)

**Tour photos** are added, described, reordered and removed from the dashboard.

![The dashboard's tour page with its photos, their descriptions and buttons to move or remove them](docs/screenshots/dashboard-tour-photos.png)

**On a phone**, the same tour page:

<img src="docs/screenshots/storefront-phone.png" alt="The tour page on a phone: gallery, price and description" width="260">

## What it demonstrates

- **Multi-tenant isolation:** `tenant_id` is enforced in the query layer and never trusted from client input.
- **Concurrency-safe bookings:** capacity-per-slot with an optimistic version check inside a transaction, backed by a database `CHECK` constraint.
- **Auth done carefully:** short-lived access JWT in an HttpOnly cookie, rotating hashed refresh tokens with reuse detection, Argon2id, role-based access.
- **Security hardening:** Zod validation on every route, Redis rate limiting, Helmet, CSRF protection, locked-down CORS, validated environment, no string-built SQL.
- **Money handled carefully:** each business is paid into its own Stripe account; a booking holds its places for 30 minutes, a sweep releases the holds that ran out, a payment that arrives too late is refunded, and Stripe's events are verified and acted on once.
- **Uploads that never pass through the server:** tour photos go from the browser straight to S3-compatible storage on a signed link, and count only once the stored file is checked.
- **Performance on a small box:** Redis-cached public catalog with explicit invalidation, composite indexes, memory-limited containers.
- **Operations:** Docker Compose behind Caddy (automatic HTTPS), `/health` and `/ready`, structured JSON logs, graceful shutdown, nightly encrypted backups to S3-compatible storage, rollback by release tag, k6 load test.

## Tech stack

| Layer | Choice |
|---|---|
| Frontend | Next.js 16 (App Router), React 19, TypeScript, Tailwind 4 |
| Backend | Fastify 5, modular monolith (controller → service → repository) |
| Validation | Zod 4, shared between web and API |
| Data | PostgreSQL 16 with Prisma 7, Redis 7 |
| Payments | Stripe Connect (each business's own account), Checkout Sessions, signed webhooks |
| Photos | S3-compatible storage (DigitalOcean Spaces in the guide), signed uploads |
| Infra | Docker Compose, Caddy; the deploy guide targets a DigitalOcean droplet (Ubuntu 24.04) |
| Testing | Vitest, Playwright, k6 |

The reasoning behind each choice, including rejected alternatives, is in
[`docs/BRIEF.md`](docs/BRIEF.md).

## Build log

Phase 0 is committed directly to `main` as the root of the history. From Phase 1 on, each phase
is developed on a branch, merged into `main` through a pull request as one merge commit and tagged `phase-N`.
The commits inside a phase are small and ordered so the history reads as a walkthrough.

| Phase | Scope | Status | Tag |
|---|---|---|---|
| 0 | Project brief, decisions, tooling, env template | Complete | `phase-0` |
| 1 | MVP: monorepo, schema, auth and RBAC, tenant provisioning, storefront, transactional bookings and inquiries, cache, rate limiting, email outbox with booking status mails, backups, load test, simulated server | Complete | `phase-1` |
| 2 | Tour photos, Stripe payments with refunds, dashboard filters by day, tour and payment | Complete | `phase-2` |
| 3 | Postgres RLS backstop, custom domains, CSV export, GDPR deletion tooling, staging | Not started | |

### Phase 0: Project brief and tooling
Defined requirements, stack and phased plan in [`docs/BRIEF.md`](docs/BRIEF.md), recorded the
architectural decisions with their trade-offs, and set up the repository conventions and
environment template. No application code yet.

### Phase 1: MVP

**What was built**

- A pnpm monorepo: Next.js web app, Fastify API (controller → service → repository) and shared Zod
  schemas, on PostgreSQL 16 and Redis 7.
- Accounts: sign-in with rotating refresh tokens and reuse detection, three roles, a platform admin
  who opens and suspends businesses, staff management, and an audit row in the same transaction as
  each change.
- Tours and dates, including weekly series reckoned in each business's own time zone.
- A public storefront at `/t/<slug>` with booking and question forms, and a dashboard with
  departures, bookings, search, questions and settings.
- Bookings that cannot oversell: version-guarded writes inside a transaction, and a database
  `CHECK (booked <= capacity)`.
- Protections: sliding-window request limits on Redis, safe resending of a booking or question, CSRF
  token and `Origin` check, and a content policy built per page with a nonce.
- A public catalog cache, and email through a Postgres outbox: booking received, confirmed and
  cancelled to the customer, new bookings and questions to the business.
- Operations: memory-limited Compose stack behind Caddy, release images built on a `release-*` tag,
  encrypted backups with a restore check, a [deploy guide](docs/DEPLOY.md), and a
  [simulated server](docs/TESTING.md) that follows it.

Each part has its plan in [`docs/superpowers/plans/`](docs/superpowers/plans/).

**How it was verified** (2026-12-04, Apple M5, Docker Desktop)

| Command | Result |
|---|---|
| `pnpm test` | 1,040 tests passed: 178 shared, 218 web, 644 API (against real Postgres and Redis) |
| `pnpm typecheck`, `pnpm lint`, `pnpm build` | passed |
| `pnpm audit --prod --audit-level=high` | no known vulnerabilities |
| `node --test ops/sim/` | 12 passed |
| `node ops/sim/run.mjs all` | 82 checks, 0 failed: deploy by the guide, 22 browser journeys over `https`, load test, backup and real restore, rollback, restarts |

CI runs the type check, lint, tests, build and audit, then builds the images, walks the journeys
against the running stack, backs it up and restores the copy, and smoke-runs the load test.

**Key decisions** (reasons and trade-offs in [`.claude/memory/decisions.md`](.claude/memory/decisions.md))

- Fastify is the only API. The web server renders and calls it, and caches nothing.
- A business is known only from the session or the public `/t/<slug>`, never from what a request
  sends; repositories cannot be built without it.
- Everyone who writes a date's places takes turns and then passes a version guard; the database
  constraint is the last word.
- The public catalog is cached in the API, and every change through the app clears it.
- Mail is a row written with the change it reports, sent by a worker inside the API.
- A server never builds: it pulls images a release tag built, and backups are encrypted before they
  leave it.
- No server is rented. One is [simulated](docs/TESTING.md), so a reader can rerun every claim.

**Known limitations**

- Never deployed: no real server, domain, public certificate or bucket. Every figure here is from the
  simulation.
- No email has ever been sent through Resend; the sender is tested against a stand-in.
- No privacy policy page, retention rule or way to erase a customer's data. All three are needed
  before real customers.
- No password reset, no alerting and no error tracking.
- The API, the backup and the restore check use the Postgres superuser.
- A backup carries no proof of who made it, and the server's storage key can replace or delete every
  backup.
- One server: a single point of failure. IPv6 is not supported.
- At 1,000 users Caddy peaked at 208 MB of its 256 MB (an earlier run of the same load); many more
  visitors need a higher limit.
- The release workflow on GitHub first ran on 2026-12-04, for the tag `release-1`. The upload to the
  registry failed once with `unknown blob` and passed on an unchanged rerun. No server has run those
  images.

### Phase 2: Photos, payments and filters

**What was built**

- **Tour photos.** An owner adds up to 8 photos to a tour (5 MB each, JPEG, PNG or WebP), describes
  them, puts them in order and removes them. The browser sends each file straight to storage on a
  link the API signs; the API checks the stored file before the photo counts. The storefront shows
  a cover on the list and a gallery on the tour page.
- **Payments.** A business connects its own Stripe account from Settings. A tour then takes payment
  when booked: the booking holds its places for 30 minutes while the visitor pays on Stripe's page,
  and is confirmed when Stripe says it was paid. A hold that runs out is released, by Stripe's
  event or by a sweep that reads Stripe first. Cancelling a paid booking refunds it, a refund that
  fails can be tried again, and a payment that arrives after its places were released is refunded.
  Without a connected account, a booking is a request as before.
- **Filters.** The bookings list narrows by departure day, tour and payment state, and the
  questions list by tour and the day asked. The choice lives in the page's address, so it can be
  bookmarked, and a day is that day in the business's own time zone.

Each part has its plan in [`docs/superpowers/plans/`](docs/superpowers/plans/) and the design they
argue from in [`docs/superpowers/specs/2026-12-05-phase-2-design.md`](docs/superpowers/specs/2026-12-05-phase-2-design.md).

**How it was verified** (2026-12-08, Apple M5, Docker Desktop)

| Command | Result |
|---|---|
| `pnpm test` | 1,236 tests passed: 217 shared, 256 web, 763 API (against real Postgres and Redis, a stand-in for storage and one for Stripe) |
| `pnpm typecheck`, `pnpm lint`, `pnpm build` | passed |
| `pnpm audit --prod --audit-level=high` | no known vulnerabilities |
| `node --test ops/sim/ ops/stripe-standin/` | 21 passed |
| `pnpm --filter web e2e`, on a throwaway stack with the stand-ins | 48 journeys passed (24 on a phone and 24 on a desktop browser), the filter journeys included |
| `EXPLAIN (ANALYZE)` of the filtered lists on 60,000 bookings and 20,000 questions | slowest filtered query under 1 ms; no index added ([the table](docs/TESTING.md#filters)) |

The simulated server ran in full on 2026-12-08, on the merged Phase 2 commit `d83358b`:
`node ops/sim/run.mjs all` passed 85 checks with 0 failed and 0 steps not run, including 48 browser
journeys over `https`, the load test of the [section below](#load-test-results) (read p95 113 ms
against a target of 300 ms, write p95 19 ms against 600 ms, no failed request), an encrypted backup
and a real restore, a rollback of a release that never answers, and four failure drills. The read
p95 was 60 ms in the Phase 1 run; the load test now also gives every tour photos, but the rise was
not investigated.

Payments were also tried once by hand against Stripe's own test mode on 2026-12-06 ([what was done
and what it showed](docs/TESTING.md#stripe-test-mode-by-hand)). It found three things the stand-in
could not: a Stripe account answers the API's account call only after a setting of the account is
switched on, the app's key, the CLI and the webhook secret must all belong to the same sandbox, and
Stripe's minimum charge depends on the business's country, so a total above the API's 50 cents
floor was refused and the visitor was shown the wrong message. The message was corrected. The sweep
that releases a hold on time was not seen working by hand, because the computer slept through it;
it is covered by a test against the stand-in.

**Key decisions** (reasons and trade-offs in [`.claude/memory/decisions.md`](.claude/memory/decisions.md))

- Each business is paid into its own Stripe account (direct charges); the platform takes a fee only
  when one is configured, and never holds the money.
- Stripe is reached through one small interface, so the stand-in the tests use is checked against
  the same calls the SDK makes.
- A booking waiting for payment holds its places like any booking, so the same version guard and
  database constraint stop overselling while it waits.
- Photos are public objects that browsers read straight from storage; the web server neither
  resizes nor stores them.
- The filters live in the address, text search stays separate, and days are the business's own.

**Known limitations**

- Never deployed, and no real Stripe account, bucket or email service has been used live. Stripe was
  tried only in its test mode, once, by hand; the rest of the payment tests run against a stand-in
  that is checked against the SDK's requests, not against Stripe.
- The API creates Stripe accounts with the v1 call, which Stripe may retire; the move to v2 is not
  made.
- Stripe's minimum charge depends on the business's country. A business whose minimum is above 50
  cents learns of it from refused checkouts, not when it connects.
- Photos are served at full size (5 MB at most), with no resizing.
- A questions list narrowed to a tour that has no questions reads every question on the platform
  (0.9 ms at 20,000). The index that would fix it is named in `decisions.md`.
- The sweep that releases an unpaid hold, a payment arriving after its hold was released, and a
  refund that Stripe fails were never run against Stripe, only against the stand-in.

## Load-test results

Measured on a **simulated server**, not a rented one: a Docker container held to 2 processors and
4 GB on an Apple M5 (10 cores, 16 GB, on battery), with k6 on the same computer outside those two.
`ops/k6/booking-1000.js`, 1,000 virtual users with think time, 2 minutes up and 5 held, over `https`,
on 2026-12-08, on the Phase 2 commit. 74,989 requests in 446 s (168 a second, the ramp included).

| | p95 | p99 | target (p95) |
|---|---|---|---|
| reads (pages and catalog) | 113 ms | 192 ms | under 300 ms |
| writes (bookings and questions) | 19 ms | 129 ms | under 600 ms |
| dashboard | 50 ms | 86 ms | |

No request failed (target: under 0.1%). Of 50 visitors rushing the last 20 places of one date,
exactly 20 booked. A rented server's processors are slower, so these figures say nothing about how
fast one would be. The first runs missed the read target; [why, and the fix](docs/TESTING.md#the-target-that-was-first-missed).

## Getting started

Needs Docker, Node (the version in `.nvmrc`) and pnpm (the version in `package.json`).

```bash
pnpm install
cp .env.example .env    # then fill in, see below
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --wait db redis
pnpm --filter api exec prisma migrate deploy
pnpm --filter @booking/shared build && pnpm --filter api seed    # the first platform admin
pnpm dev                # http://localhost:3000
```

For development, fill `.env` with `NODE_ENV=development`, `APP_ORIGIN=http://localhost:3000`,
`SITE_ADDRESS=http://localhost`, `API_INTERNAL_URL=http://localhost:4000`, a Postgres user, password
and database name with a matching `DATABASE_URL` at `localhost:5432`,
`REDIS_URL=redis://localhost:6379`, two different random secrets (`JWT_ACCESS_SECRET`,
`COOKIE_SECRET`) and the first admin's `SUPERADMIN_EMAIL` and `SUPERADMIN_BOOTSTRAP_PASSWORD`. Sign in
at `/login` as that admin to open a business.

```bash
docker compose -f docker-compose.test.yml up -d --wait    # throwaway Postgres and Redis
pnpm test
```

To run it as a server would: [`docs/TESTING.md`](docs/TESTING.md) for the simulation,
[`docs/DEPLOY.md`](docs/DEPLOY.md) for a real one.

## License

Source-available under the [PolyForm Noncommercial License 1.0.0](LICENSE). You are welcome to
read the code, learn from it and run it for noncommercial purposes. Commercial use, including
deploying it for a business or client, requires a separate agreement with the author.

## Repository conventions

- **Commits:** [Conventional Commits](https://www.conventionalcommits.org/) (`feat`, `fix`, `refactor`, `docs`, `chore`, `test`, `style`), one logical change per commit, and every commit builds and passes the checks that exist at that point.
- **Phases:** each phase is developed on a `phase-N-<name>` branch and merged into `main` through a pull request with a merge commit, then tagged `phase-N`.
- **Docs:** the README build log is updated in the last commit of each phase, `docs/BRIEF.md` holds the approved design, and `.claude/memory/decisions.md` holds the decision log.
- **Secrets:** configuration comes from environment variables only. `.env.example` lists every variable; real `.env` files are never committed.
