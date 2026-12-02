# booking-platform

A multi-tenant booking and inquiry platform for travel and service businesses. Each business
(tenant) gets a public storefront at `/t/<slug>` and a protected dashboard for packages,
availability, bookings and inquiries. It is designed to serve about 1,000 active users from a
single 2 vCPU / 4 GB DigitalOcean VPS.

> **Status:** Phase 0 complete (project brief and tooling). Phase 1 not started.
> This repository is built in public, one phase at a time. Each phase is a reviewable group of
> commits, tagged and written up in the [Build log](#build-log) below.

## What it demonstrates

- **Multi-tenant isolation:** `tenant_id` is enforced in the query layer and never trusted from client input.
- **Concurrency-safe bookings:** capacity-per-slot with an optimistic version check inside a transaction, backed by a database `CHECK` constraint.
- **Auth done carefully:** short-lived access JWT in an HttpOnly cookie, rotating hashed refresh tokens with reuse detection, Argon2id, role-based access.
- **Security hardening:** Zod validation on every route, Redis rate limiting, Helmet, CSRF protection, locked-down CORS, validated environment, no string-built SQL.
- **Performance on a small box:** Redis-cached public catalog with explicit invalidation, composite indexes, ISR storefront pages, memory-limited containers.
- **Operations:** Docker Compose behind Caddy (automatic HTTPS), `/health` and `/ready`, structured JSON logs, graceful shutdown, daily offsite `pg_dump`, k6 load test.

## Tech stack

| Layer | Choice |
|---|---|
| Frontend | Next.js 16 (App Router), React 19, TypeScript, Tailwind 4 |
| Backend | Fastify 5, modular monolith (controller → service → repository) |
| Validation | Zod 4, shared between web and API |
| Data | PostgreSQL 16 with Prisma 7, Redis 7 |
| Infra | Docker Compose, Caddy, DigitalOcean (Ubuntu 24.04) |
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
| 1 | MVP: monorepo, schema, auth and RBAC, tenant provisioning, storefront, transactional bookings and inquiries, cache, rate limiting, email outbox, backups, load test | Not started | |
| 2 | Stripe payments, image uploads, booking status emails, dashboard filters | Not started | |
| 3 | Postgres RLS backstop, custom domains, CSV export, GDPR deletion tooling, staging | Not started | |

### Phase 0: Project brief and tooling
Defined requirements, stack and phased plan in [`docs/BRIEF.md`](docs/BRIEF.md), recorded the
architectural decisions with their trade-offs, and set up the repository conventions and
environment template. No application code yet.

<!-- Add one section per phase as it completes: what was built, how it was verified (commands and
results), key decisions, and known limitations. Link the tag. Do not write results that were not measured. -->

## Load-test results

Not yet measured. Targets: p95 < 300 ms for cached reads, p95 < 600 ms for booking writes,
error rate < 0.1% at 1,000 virtual users. Results and the exact test setup will be added when the
Phase 1 load test has been run.

## Getting started

Instructions are added in Phase 1 once there is something to run, including the DigitalOcean
deployment guide.

## License

Source-available under the [PolyForm Noncommercial License 1.0.0](LICENSE). You are welcome to
read the code, learn from it and run it for noncommercial purposes. Commercial use, including
deploying it for a business or client, requires a separate agreement with the author.

## Repository conventions

- **Commits:** [Conventional Commits](https://www.conventionalcommits.org/) (`feat`, `fix`, `refactor`, `docs`, `chore`, `test`, `style`), one logical change per commit, and every commit builds and passes the checks that exist at that point.
- **Phases:** each phase is developed on a `phase-N-<name>` branch and merged into `main` through a pull request with a merge commit, then tagged `phase-N`.
- **Docs:** the README build log is updated in the last commit of each phase, `docs/BRIEF.md` holds the approved design, and `.claude/memory/decisions.md` holds the decision log.
- **Secrets:** configuration comes from environment variables only. `.env.example` lists every variable; real `.env` files are never committed.
