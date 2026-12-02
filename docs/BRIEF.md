# booking-platform — Project Brief

**Approved:** 2026-12-02

## Goal
A multi-tenant SaaS where travel and service businesses run a public booking storefront at `/t/<slug>` and manage inquiries, bookings and availability from a protected dashboard. Target: about 1,000 active users on a single 2 vCPU / 4 GB DigitalOcean VPS without degradation or security flaws.

## Requirements
**Must have at launch (Phase 1):**
- Strict tenant isolation: `tenant_id` enforced in the query layer, never trusted from client input
- Per-tenant public slug, branding metadata, service/tour packages, capacity-per-slot availability, booking and inquiry forms
- Auth: short-lived JWT access cookie + rotating hashed refresh tokens; roles `SUPER_ADMIN`, `TENANT_OWNER`, `TENANT_STAFF`; SUPER_ADMIN creates tenants
- Booking lifecycle `PENDING → CONFIRMED | CANCELLED → COMPLETED` with transactional double-booking prevention and audit logs
- Redis: rate limiting (per IP and per tenant), public catalog cache with explicit invalidation, idempotency keys
- Email notifications (Resend, outbox pattern)
- Security: Argon2id, Zod on every route, CORS allow-list, Helmet, CSRF protection, parameterized queries only, validated env
- Ops: `/health`, `/ready`, Pino JSON logs, graceful shutdown, daily `pg_dump` backup offsite, k6 1,000-user load test

**Later:**
- Phase 2: Stripe payments, package image uploads (Spaces), booking status emails, dashboard filtering
- Phase 3: Postgres RLS backstop, custom tenant domains, CSV export, GDPR deletion tooling, staging environment

**Constraints:** One VPS, about $35–40/month, one developer, path-based tenancy on a single domain. Customer PII (name, email, phone) requires a privacy policy, retention rule and deletion path.

## Stack
| Layer | Choice | Why |
|---|---|---|
| Frontend | Next.js 16 (App Router), React 19, TypeScript strict | SSR/ISR storefront for SEO; client dashboard behind auth |
| Styling / UI | Tailwind 4 + shadcn/ui | Fast dashboard build; tenant branding via CSS variables |
| Backend | Fastify 5, modular monolith | Controller → service → repository; one process, no microservices |
| Validation | Zod 4 in `packages/shared` | Same schema on client and API |
| Database | PostgreSQL 16 + Prisma 7 (`@prisma/adapter-pg`, pool ≤ 15) | Pool and `max_connections` ≈ 50 sized for the VPS; no PgBouncer |
| Cache / limits | Redis 7 via ioredis, 256 MB, `volatile-lru` | Rate limits, catalog cache, idempotency keys |
| Auth | `@fastify/jwt`, rotating hashed refresh tokens with reuse detection, Argon2id | Spec; cookie path-scoped refresh |
| Tenant isolation | `TenantContext`-scoped repositories; `tenant_id` FKs and composite indexes | Cannot be bypassed from a client payload |
| Double-booking guard | Capacity counter with `version` optimistic check + DB `CHECK (booked <= capacity)` | No raw SQL; DB is the final backstop |
| Email | Resend + Postgres outbox + in-process worker | No queue service; retries survive restarts |
| Payments (Phase 2) | Stripe Checkout, signed webhooks, idempotency; Connect Standard for tenant payouts (pending confirmation) | Hosted checkout keeps card data off our servers |
| Uploads (Phase 2) | DO Spaces, presigned PUT, jpeg/png/webp only, size-capped | VPS does not proxy bytes |
| Hosting / deploy | One DO droplet, Docker Compose: Caddy, web, api, Postgres, Redis | Spec; Caddy auto-HTTPS and compression |
| Observability | Pino, `/health`, `/ready`, Sentry free tier | Spec |
| Testing | Vitest, Playwright, k6 from a separate machine | k6 on the droplet would measure itself |

**Rejected alternative:** Next.js route handlers as the only backend (no Fastify). Fewer moving parts and a good default, but the spec requires Fastify with a Controllers → Services → Repositories split, and a separate API process isolates the rate limiter, cache and booking transaction from Next's rendering load. It would win if a single deployable ever matters more than that boundary.

**Frontend alternative considered (2026-12-02):** Astro for the storefront with a React SPA dashboard. Lighter on RAM/CPU but two frontends. Kept Next.js; revisit only if the load test shows Next CPU is the bottleneck.

## Structure
```
booking-platform/
  CLAUDE.md  .env.example  docker-compose.yml  Caddyfile  README.md
  apps/
    api/            Fastify (src/modules, src/plugins, src/config, prisma/, Dockerfile)
    web/            Next.js (app/t/[tenantSlug], app/(dashboard), app/(admin), Dockerfile)
  packages/shared/  Zod schemas, DTO types, role enums
  ops/              backup-pg.sh, k6/booking-1000.js
  docs/BRIEF.md
  .claude/          agents, skills, hooks, memory
```

## Phased plan
**Phase 1 (MVP)** — done when `pnpm typecheck && pnpm test` pass, the k6 1,000-VU run meets the targets below, and a cross-tenant access test suite passes:
1. Monorepo bootstrap, env validation, Docker/Caddy, `/health` and `/ready`
2. Prisma schema + migrations (indexes on `(tenant_id, status, created_at)` and `(tenant_id, slug)`, `CHECK (booked <= capacity)`)
3. Auth with rotating refresh tokens, RBAC, SUPER_ADMIN tenant provisioning
4. Packages, slots, public storefront, transactional booking and inquiry flow with audit logs
5. Redis cache + invalidation, rate limiting, email outbox
6. Backup script, k6 script, README with DigitalOcean deployment steps

**Phase 2** — Stripe payments, image uploads, booking status emails, dashboard filters.
**Phase 3** — Postgres RLS backstop, custom domains, CSV export, GDPR deletion tooling, staging.

**Load-test targets (assumed):** 1,000 VUs with realistic think time (about 100–300 req/s, mostly cached public reads); p95 < 300 ms cached reads, p95 < 600 ms booking writes, errors < 0.1%.

## Risks & open questions
- **Stripe payouts — pending user confirmation:** Connect Standard (tenants connect their own Stripe accounts) is the recommended default; alternative is a single platform account, which makes the platform responsible for payouts, refunds and disputes.
- 4 GB RAM is tight: Postgres about 1 GB, Redis 256 MB, Next about 512 MB, Fastify about 300 MB. Compose memory limits and swap required.
- Next.js is the CPU bottleneck, not the API. Use ISR with on-demand revalidation plus Redis-cached API data.
- Strict nonce-based CSP forces dynamic rendering in Next, which fights caching. Decide at build time between dynamic + Redis or a hash/`'unsafe-inline'` compromise for scripts.
- `@fastify/rate-limit` is believed to be fixed-window, not sliding. Verify in Phase 1; if so, add a small Redis sorted-set limiter for per-tenant and auth limits.
- Single VPS = single point of failure and no staging. Daily offsite backup to Spaces plus droplet backups; restore must be tested.
- Customer PII: privacy policy, retention and deletion path needed (schema must allow deletion from day one).
- Raw SQL: planned zero. Fallback if optimistic retries are too slow on a hot slot is one parameterized tagged-template `SELECT … FOR UPDATE`, to be logged in `decisions.md` first.
- Node version: pin the current Active LTS in `.nvmrc` and Docker images; confirm tag at bootstrap. `argon2` is native, so use a glibc (Debian-slim) base.

## Running cost estimate
| Item | Cost |
|---|---|
| DO droplet, 4 GB / 2 vCPU | about $24 |
| Droplet backups | about $5 |
| Spaces (images + offsite dumps) | $5 |
| Domain | about $1–2 |
| Resend, Sentry | $0 on free tiers (Resend: 3,000 emails/month) |
| **Total** | **about $35–40/month** (Stripe fees per transaction only) |
