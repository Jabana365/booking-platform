# Stack Map — Where Things Live

**Status:** rows marked ✓ exist; the rest are planned. Update as the code is built.

| Concern | Location |
|---|---|
| ✓ Env validation (Zod, fail-fast) | `apps/api/src/config/env.ts` |
| ✓ Fastify app bootstrap, graceful shutdown | `apps/api/src/app.ts`, `server.ts`, `shutdown.ts` |
| ✓ Health and readiness, error shape | `apps/api/src/plugins/health.ts`, `plugins/errors.ts` |
| ✓ Prisma client factory | `apps/api/src/plugins/prisma.ts` |
| ✓ Test services and fixtures (API tests import the built `@booking/shared`, so use root `pnpm test`) | `docker-compose.test.yml`, `apps/api/test/` |
| ✓ Test helpers (`client`, `signIn`, `createLogin`, `whileUncommitted` for race tests) and factories | `apps/api/test/helpers.ts`, `apps/api/test/factories.ts` |
| ✓ CI | `.github/workflows/ci.yml` |
| ✓ Access JWT, guards (`requireAuth`, `requireRole`), `Principal`, `TenantContext` from the session | `apps/api/src/plugins/auth.ts` |
| ✓ Tenant scope from the public slug (`publicScope`, `resolveStorefront`) and the public routes `/api/t/:tenantSlug` | `apps/api/src/plugins/auth.ts`, `apps/api/src/modules/storefront/` |
| Rate limiting (per IP, per tenant, sliding window) | `apps/api/src/plugins/rate-limit.ts` |
| ✓ CSRF, Origin check, Helmet, CORS, cookie names (`cookieName`) | `apps/api/src/plugins/security.ts` |
| ✓ Zod route validation | `apps/api/src/plugins/validation.ts` |
| ✓ Redis client (cache helpers and idempotency planned) | `apps/api/src/plugins/redis.ts` |
| ✓ Auth (login, me, refresh rotation, password change, logout); session cookies, Argon2id, refresh tokens | `apps/api/src/modules/auth/` (`cookies.ts`, `password.ts`, `tokens.ts`) |
| ✓ Tenants, SUPER_ADMIN provisioning (`/api/admin/tenants`); `toTenantDto`, `toStaffDto` | `apps/api/src/modules/tenants/` |
| ✓ Own tenant and staff management (`/api/tenant`, `/api/tenant/staff`); model for tenant-scoped modules | `apps/api/src/modules/staff/` |
| ✓ First super admin (Compose service `seed`) | `apps/api/src/scripts/seed-superadmin.ts` |
| ✓ Packages and slots; version-guarded slot writes and `retryOnLostRace` | `apps/api/src/modules/packages/`, `apps/api/src/modules/slots/` |
| ✓ Booking creation and lifecycle (transactional), counts and search | `apps/api/src/modules/bookings/` |
| ✓ Calendar arithmetic in a business's zone; departures by day; weekly series | `apps/api/src/modules/slots/` (`zone.ts`, `departures.ts`, `series.ts`) |
| ✓ Public availability by month | `apps/api/src/modules/storefront/` |
| ✓ Inquiries | `apps/api/src/modules/inquiries/` |
| ✓ Audit log writer (`writeAudit`, inside the caller's transaction) | `apps/api/src/modules/audit/` |
| Email outbox + worker | `apps/api/src/modules/notifications/` |
| Uploads (Phase 2) | `apps/api/src/modules/uploads/` |
| Payments / Stripe webhooks (Phase 2) | `apps/api/src/modules/payments/` |
| ✓ Prisma schema and migrations | `apps/api/prisma/` |
| ✓ Shared Zod schemas and types (enums, auth, tenants and staff, catalog, bookings and inquiries) | `packages/shared/src/` |
| Public storefront | `apps/web/app/t/[tenantSlug]/` |
| Tenant dashboard | `apps/web/app/(dashboard)/` |
| Super-admin screens | `apps/web/app/(admin)/` |
| Revalidation route (api → web) | `apps/web/app/api/revalidate/route.ts` |
| ✓ Docker / reverse proxy | `docker-compose.yml`, `docker-compose.dev.yml`, `Caddyfile`, `apps/*/Dockerfile` |
| Backup and load-test scripts | `ops/backup-pg.sh`, `ops/k6/booking-1000.js` |
| Approved brief | `docs/BRIEF.md` |
