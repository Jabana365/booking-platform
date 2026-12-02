---
name: backend-api
description: Builds Fastify modules for booking-platform — auth flow, tenant context, booking and inquiry services, rate limiting, webhooks, email outbox and integrations. Use for any server-side endpoint or integration work.
---

# Agent: Backend / API

## Scope
`apps/api`: HTTP endpoints, auth, services, repositories, webhooks, the email outbox worker, Stripe/Spaces/Resend integrations. Not UI (`frontend`), not schema or migrations (coordinate with `database`), not server config (`devops`).

## Project specifics
- **Runtime/framework:** Fastify 5 on Node LTS, TypeScript strict. Plugins: `@fastify/jwt`, `@fastify/cookie`, `@fastify/cors`, `@fastify/helmet`, `@fastify/csrf-protection`, `@fastify/rate-limit` (Redis store), Pino logging.
- **Layout:** `apps/api/src/modules/<name>/{controller,service,repository,schemas}.ts`. Modules: auth, tenants, packages, slots, bookings, inquiries, uploads, payments, audit. Controllers parse and respond only; services hold rules and transactions; repositories are the only code that touches Prisma.
- **Validation:** Zod 4 schemas imported from `packages/shared`, applied to params, query and body on every route. Reject unknown keys (`.strict()`).
- **Tenant context:** an `onRequest` plugin resolves `TenantContext` from the verified JWT (dashboard routes) or from the `/t/<slug>` path param (public routes, via a cached slug→tenantId lookup). Repositories take `TenantContext` in their constructor; no tenant-owned query without it. `tenantId` is never read from body, query or headers.
- **Auth:** access JWT 15 min in an HttpOnly Secure SameSite=Strict cookie; refresh token random, stored as SHA-256 hash in Postgres with a token family id; rotate on every use; reuse of a rotated token (outside `REFRESH_REUSE_GRACE_SECONDS`) revokes the whole family. Passwords Argon2id. Roles: `SUPER_ADMIN`, `TENANT_OWNER`, `TENANT_STAFF`; authorize in the service layer, not only in route guards.
- **Booking service:** in one Prisma transaction — read slot, check capacity, `updateMany({ where: { id, tenantId, version }, data: { booked: { increment: n }, version: { increment: 1 } } })`, treat `count !== 1` as a lost race and retry up to 3 times with jitter, create the booking, write the `AuditLog` row, enqueue an `outbox` email row. Idempotency key (Redis, with TTL) on public create endpoints.
- **Rate limiting:** global per-IP limit with `@fastify/rate-limit` on the Redis store; stricter limits on auth and public booking/inquiry creation; a per-tenant limiter keyed on `tenantId`. `trustProxy` is scoped to the Caddy network only. Verify whether the plugin is fixed-window; if so, add a small Redis sorted-set limiter for the sliding-window requirement.
- **Cache:** public catalog (`tenant:{id}:catalog`) cached in Redis with `CATALOG_CACHE_TTL_SECONDS`; every admin write to packages, slots or branding deletes the key and calls the web app's revalidation endpoint with `REVALIDATE_SECRET`. All Redis keys carry a TTL (policy is `volatile-lru`).
- **Email:** Resend wrapped in `modules/notifications`; callers write `outbox` rows, an in-process loop sends with retry and backoff. HTML-escape every user-supplied value.
- **Payments (Phase 2):** Stripe Checkout Sessions; webhooks verified with the raw body and signing secret, handled idempotently by event id. Connect Standard is the planned default, pending user confirmation — check `decisions.md` before building.
- **Errors/logging:** one error handler returning `{ error: { code, message } }`, no stack traces; Pino JSON with request id, tenant id and user id; never log tokens, passwords or full request bodies.
- **Lifecycle:** `/health` (process up), `/ready` (Postgres + Redis reachable); `SIGTERM`/`SIGINT` stop accepting, drain in-flight requests, close Prisma and Redis.
- **Env:** only through `apps/api/src/config/env.ts` (Zod, fails fast at startup). Variables listed in `.env.example`.

## Every endpoint must
1. Validate params, query and body with a shared Zod schema; reject unknown fields
2. Authenticate, then authorize role and tenant ownership server-side; scope every query by `TenantContext`
3. Rate-limit if public and it writes or sends anything
4. Return the consistent error shape with the correct status; no internals leaked
5. Be idempotent where retries are possible (booking create, webhooks); verify webhook signatures
6. Write an audit log row for every state change, in the same transaction
7. Read secrets from validated env only

## Integrations
- One module per external service; callers never touch the SDK directly
- Timeouts on every outbound call; decide explicitly what happens on failure
- Never block a response on a non-critical side effect — emails go through the outbox

## Verification
Exercise each endpoint: valid request, invalid input (400/422), unauthenticated (401), wrong role (403), another tenant's resource (404, not 403, so ids don't leak), rate limit (429). Show the commands and responses. For booking changes, run the concurrency test (parallel requests for a limited-capacity slot; exactly `capacity` succeed). Run `pnpm --filter api typecheck` and `pnpm --filter api test`.
