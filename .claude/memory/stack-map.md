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
| ✓ Rate limiting (sliding window on Redis; what is counted) | `apps/api/src/plugins/limiter.ts`, `limits.ts` |
| ✓ CSRF, Origin check, Helmet, CORS, cookie names (`cookieName`) | `apps/api/src/plugins/security.ts` |
| ✓ Zod route validation | `apps/api/src/plugins/validation.ts` |
| ✓ Redis client | `apps/api/src/plugins/redis.ts` |
| ✓ Public catalog cache (groups and generations) | `apps/api/src/plugins/cache.ts`, used by `modules/storefront/` |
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
| ✓ Email: wording, outbox, Resend sender, worker (`startEmail` in `server.ts`) | `apps/api/src/modules/email/` |
| Uploads (Phase 2) | `apps/api/src/modules/uploads/` |
| Payments / Stripe webhooks (Phase 2) | `apps/api/src/modules/payments/` |
| ✓ Prisma schema and migrations | `apps/api/prisma/` |
| ✓ Shared Zod schemas and types (enums, auth, tenants and staff, catalog, bookings and inquiries) | `packages/shared/src/` |
| ✓ Public storefront (tours, dates, booking, question) | `apps/web/app/t/[tenantSlug]/`, `apps/web/components/storefront/` |
| ✓ Sign in, dashboard (departures, bookings, inquiries, tours and dates, settings, account) | `apps/web/app/login/`, `apps/web/app/dashboard/`, `apps/web/components/dashboard/` |
| ✓ Platform admin (businesses) | `apps/web/app/admin/`, `apps/web/components/admin/` |
| ✓ Browser calls to the API (CSRF, one session refresh across tabs) | `apps/web/lib/api/browser.ts`, `session.ts`; hooks `lib/use-request.ts`, `lib/use-pages.ts` |
| ✓ Server reads for public pages, in the visitor's name | `apps/web/lib/api/server.ts`, `lib/storefront.ts`, `lib/visitor.ts` |
| ✓ Formatting (money, times in a business's zone), form bodies from shared schemas | `apps/web/lib/format.ts`, `form.ts`, `tour.ts`, `business.ts` |
| ✓ Page content policy and brand colour | `apps/web/proxy.ts`, `lib/csp.ts`, `lib/brand.ts` |
| ✓ UI pieces | `apps/web/components/ui/`, `components/field.tsx`, `problem.tsx`, `loading.tsx` |
| ✓ End-to-end journeys (fixtures in `setup.ts`) | `apps/web/e2e/`, `apps/web/playwright.config.ts` |
| ✓ Docker / reverse proxy | `docker-compose.yml`, `docker-compose.dev.yml`, `Caddyfile`, `apps/*/Dockerfile` |
| ✓ Backups: the image, one backup, proof that it restores, and the check of both | `ops/backup.Dockerfile`, `ops/backup-pg.sh`, `ops/restore-check.sh`, `ops/test-backup.sh`; Compose service `backup` |
| ✓ Load test, its raised limits and the two-core rehearsal | `ops/k6/` |
| ✓ Release images (on a `release-*` tag) | `.github/workflows/release.yml` |
| ✓ Deploy guide | `docs/DEPLOY.md` |
| ✓ Simulated server: steps and checks (`run.mjs`), blocks taken from the guide (`guide.mjs`) | `ops/sim/`, described in `docs/TESTING.md` |
| Approved brief | `docs/BRIEF.md` |
