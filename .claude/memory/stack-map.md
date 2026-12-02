# Stack Map — Where Things Live

**Status:** planned — update as the code is built.

| Concern | Location |
|---|---|
| Env validation (Zod, fail-fast) | `apps/api/src/config/env.ts` |
| Fastify app bootstrap, graceful shutdown | `apps/api/src/app.ts`, `apps/api/src/server.ts` |
| Tenant context resolution | `apps/api/src/plugins/tenant-context.ts` |
| Rate limiting (per IP, per tenant, sliding window) | `apps/api/src/plugins/rate-limit.ts` |
| CSRF / Helmet / CORS | `apps/api/src/plugins/security.ts` |
| Redis client, cache helpers, idempotency | `apps/api/src/plugins/redis.ts` |
| Auth (login, refresh rotation, logout) | `apps/api/src/modules/auth/` |
| Tenants, SUPER_ADMIN provisioning | `apps/api/src/modules/tenants/` |
| Packages and slots | `apps/api/src/modules/packages/`, `apps/api/src/modules/slots/` |
| Booking lifecycle (transactional) | `apps/api/src/modules/bookings/` |
| Inquiries | `apps/api/src/modules/inquiries/` |
| Audit log | `apps/api/src/modules/audit/` |
| Email outbox + worker | `apps/api/src/modules/notifications/` |
| Uploads (Phase 2) | `apps/api/src/modules/uploads/` |
| Payments / Stripe webhooks (Phase 2) | `apps/api/src/modules/payments/` |
| Prisma schema and migrations | `apps/api/prisma/` |
| Shared Zod schemas and types | `packages/shared/src/` |
| Public storefront | `apps/web/app/t/[tenantSlug]/` |
| Tenant dashboard | `apps/web/app/(dashboard)/` |
| Super-admin screens | `apps/web/app/(admin)/` |
| Revalidation route (api → web) | `apps/web/app/api/revalidate/route.ts` |
| Docker / reverse proxy | `docker-compose.yml`, `Caddyfile`, `apps/*/Dockerfile` |
| Backup and load-test scripts | `ops/backup-pg.sh`, `ops/k6/booking-1000.js` |
| Approved brief | `docs/BRIEF.md` |
