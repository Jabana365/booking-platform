# CLAUDE.md — booking-platform

> Project context. When this project lives inside the author's workspace, shared engineering rules
> are inherited from the parent `CLAUDE.md` (minimum code, root-cause debugging, secrets, git).
> Everything needed to work on this repo alone is restated or referenced below.
> Approved brief and decisions: `docs/BRIEF.md`.

**Goal:** Multi-tenant SaaS where travel/service businesses run a public booking storefront at `/t/<slug>` and manage inquiries, bookings and availability from a protected dashboard.
**Users:** Tenant businesses (owner/staff) and their public customers. Platform operator = `SUPER_ADMIN`.   **Status:** Phase 0 complete (tag `phase-0`). Phase 1 (MVP) complete, merged into `main` and tagged `phase-1`: foundation, auth, tenant provisioning, staff, the booking engine, dashboard views and the web app (plans 1, 2 and 3a to 3c, see `docs/superpowers/plans/`), request limits and safe resending (plan 4a), the catalog cache and email (plan 4b), release images, backups, the load test and the deploy guide (plan 5, part A), and a server simulated with Docker (plan of 2026-12-04), which replaces Part B of plan 5: the project will not go live. Phase 2 (payments, tour photos, dashboard filters; plans of 2026-12-05 and 2026-12-08) complete on branch `phase-2-payments`, to be merged and tagged `phase-2`. Phase 3 not started.
**Live at:** not deployed (showcase; tested against a simulated server)

## Stack

| Layer | Tech |
|---|---|
| Frontend | Next.js 16 (App Router), React 19, TypeScript strict, Tailwind 4, shadcn/ui |
| Backend | Fastify 5 on Node LTS — modular monolith: controller → service → repository |
| Shared | `packages/shared`: Zod 4 schemas, DTO types, role enums (used by web and api) |
| Database | PostgreSQL 16, Prisma 7.x (`@prisma/adapter-pg`; do NOT use the Prisma 8 RC) |
| Cache / limits | Redis 7 via `ioredis` — rate limits, public catalog cache; request keys live on the booking in Postgres |
| Auth | `@fastify/jwt` (15 min access) + rotating hashed refresh tokens, Argon2id, HttpOnly Secure SameSite=Strict cookies |
| Email | Resend, sent from a Postgres `outbox` table by an in-process worker |
| Payments | Stripe Connect (v1 accounts with controller properties, direct charges), Checkout Sessions, signed webhooks; tested against a stand-in and once by hand in Stripe's test mode |
| Uploads | S3-compatible storage (DigitalOcean Spaces in the guide), signed PUT links, public photos read straight from storage; a stand-in for tests |
| Infra | Docker Compose on one DO droplet (Ubuntu 24.04, 2 vCPU / 4 GB): Caddy, web, api, Postgres, Redis |
| Testing | Vitest, Playwright, k6 (run from a different machine than the droplet) |
| Package manager | pnpm workspaces (no Turborepo) |

## Project structure

```
booking-platform/
  apps/api/            Fastify: src/{modules,plugins,config}, prisma/, Dockerfile
  apps/web/            Next.js: app/{t/[tenantSlug],login,dashboard,admin}, components, lib, e2e, Dockerfile
  packages/shared/     Zod schemas + types
  ops/                 backup-pg.sh, restore-check.sh, test-backup.sh, k6/, sim/, stripe-standin/, storage-standin.yml, stripe-standin.yml
  docs/                BRIEF.md (approved recommendation), DEPLOY.md, TESTING.md
  docker-compose.yml  Caddyfile  .env.example
```
Each `apps/api/src/modules/<name>/` holds `controller`, `service`, `repository`, `schemas`.
Check `stack-map.md` and existing modules before creating new files.

## Commands

Node 26.14.0 (`.nvmrc`) and pnpm 12.25.1. Integration tests need the throwaway services.
```bash
docker compose -f docker-compose.test.yml up -d --wait   # Postgres + Redis for tests
pnpm test           # Vitest (unit + integration)
pnpm typecheck      # tsc --noEmit in every workspace
pnpm lint
pnpm build          # production build of all workspaces

docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d db redis   # dev services on localhost
pnpm dev            # web + api dev servers
pnpm --filter api prisma migrate dev                     # create/apply a migration
pnpm --filter @booking/shared build && pnpm --filter api seed   # first SUPER_ADMIN, local database

pnpm --filter web e2e                                    # journeys against a running stack

docker compose --profile tools build                     # full stack (needs .env)
docker compose run --rm migrate && docker compose up -d --wait
docker compose run --rm seed                             # first SUPER_ADMIN, after migrate; safe to repeat
docker compose run --rm backup                           # one encrypted backup (settings in .env)
ops/test-backup.sh                                       # backup and restore, against a running local stack
k6 run ops/k6/booking-1000.js                            # load test; settings in the script, steps in docs/DEPLOY.md

node ops/sim/run.mjs all                                 # a server simulated with Docker, see docs/TESTING.md
node --test ops/sim/ ops/stripe-standin/                 # the simulation's and the Stripe stand-in's own tests
```
The journeys run against `E2E_BASE_URL` (default `http://localhost`) on a throwaway stack with the raised `RATE_LIMIT_*` values that `.github/workflows/ci.yml` writes, create their own businesses, and need `SUPERADMIN_EMAIL` and `SUPERADMIN_BOOTSTRAP_PASSWORD` in the shell. Set `E2E_CHROMIUM_PATH` to use a browser already installed instead of `playwright install chromium`.
Both seed commands read `SUPERADMIN_EMAIL` and `SUPERADMIN_BOOTSTRAP_PASSWORD` (12 to 128 characters) from the shell or `.env`.

## Project rules
- **Tenant isolation is the top invariant.** `tenantId` comes only from the verified JWT or the resolved `/t/<slug>`, never from a request body, query, or param. Repositories are constructed with a `TenantContext` and must not expose an unscoped query for tenant-owned tables.
- Fastify is the only API. Next.js renders UI and calls it; no business logic in Next route handlers or server actions.
- Zod schemas live in `packages/shared` and validate params, query and body on every route; reject unknown keys.
- Zero string-built SQL. Prisma query API only. If a hot-path needs raw SQL, it is a tagged-template parameterized query, one location, logged in `decisions.md` first.
- Booking writes: optimistic `version` check via `updateMany` (treat `count !== 1` as a lost race, bounded retry), inside a transaction, plus the DB `CHECK (booked <= capacity)`. Never read-then-write without the version guard.
- Every state change writes an `AuditLog` row in the same transaction.
- Never cache anything authenticated or tenant-private in Redis or the Next fetch cache. Public catalog only, cleared by `cache.forget` after every change to it; the web server caches nothing.
- Secrets from validated env only (`apps/api/src/config/env.ts`, fails fast at startup).
- Cookies are SameSite=Strict, so web and api must stay on one origin behind Caddy (`/api/*` → api). Do not loosen to Lax without a `decisions.md` entry.
- Memory budget on the droplet is tight: respect Compose memory limits, Prisma pool max 15, Postgres `max_connections` 50.

## Git workflow — public showcase repo
This repo is public and read by employers and clients. The history is part of the deliverable.
- **Never commit everything at once.** Work is committed per phase, in small logical commits.
- **Commit only when the user asks.** Approving a plan's commit list covers those commits only; otherwise propose each commit (files + message) and wait.
- **Branches:** one `phase-N-<name>` branch per phase off `main`. Each phase reaches `main` through a pull request merged with "Create a merge commit" (title `feat: phase N — <name>`, never squash or rebase), then is tagged `phase-N`. Keep merged phase branches. The user runs `git push`, opens and merges the pull request, and pushes tags.
- **Merging:** GitHub authors a merge commit with the account's primary email unless told otherwise. Merge with `gh pr merge --merge --author-email "$(git config user.email)"` (that address being the noreply one), or keep email privacy on in the GitHub account, and check the merge commit's author before tagging.
- **Commits:** Conventional Commits, `type(scope): summary`, imperative, under about 70 chars, body explains why. One logical change per commit; every commit builds and passes the checks that exist at that point (no "WIP", no "fix typo" chains — squash those before the phase merge). Scopes: `api`, `web`, `shared`, `db`, `infra`, `ops`, `docs`, `repo`.
- **Typical commit order inside a phase:** schema/migration → shared schemas → API module (with its tests) → web pages → infra → docs. Tests ship in the same commit as the code they cover.
- **README is updated in the last commit of every phase** (`docs(readme): record phase N`): what was built, how it was verified (exact commands and measured results), key decisions, known limitations, and the phase's status row. Never write results that were not actually measured.
- **Public-repo hygiene:** no secrets, real customer data, personal emails, internal hostnames or server IPs in any commit or doc. The commit author email should be a GitHub noreply address.
- Run `pre-push-audit` before telling the user a phase is ready to push.

## Environment variables
See `.env.example`. `TRUST_PROXY` must be scoped to the Caddy container network, not `true`. `SUPERADMIN_BOOTSTRAP_PASSWORD` is read only by the seed script; remove it from the server env after first login.

## Agents

| Agent | Scope |
|---|---|
| `backend-api` | Fastify modules, auth flow, booking service, Stripe webhooks, email outbox |
| `database` | Prisma schema, indexes, CHECK constraints, migrations, N+1 review |
| `frontend` | Public storefront, booking form, dashboard, admin screens |
| `security-gate` | Tenant-isolation, cookie/CSRF/CSP, upload and webhook review; pre-push gate |
| `devops` | Dockerfiles, Compose limits, Caddy, droplet setup, backups, k6 runs |
| `qa-testing` | Concurrency and cross-tenant tests, Playwright e2e, load-test verification |

## Memory — read on demand
`.claude/memory/`:
- `mistakes.md` — before debugging, builds, deploys, migrations
- `decisions.md` — before any architecture or dependency change
- `patterns.md` — before UI work or adding a new pattern
- `stack-map.md` — when locating code

## Compact instructions
When compacting keep: the current task and its acceptance check, files changed and why,
verification commands run, and open decisions. Drop exploration output.
