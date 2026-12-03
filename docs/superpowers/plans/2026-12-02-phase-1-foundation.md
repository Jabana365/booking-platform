# Phase 1 Foundation (Brief Steps 1–2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A pnpm monorepo that builds, tests and runs under Docker Compose behind Caddy, with validated env, the full Phase 1 database schema, and `/api/health` and `/api/ready`.

**Architecture:** `apps/api` (Fastify, ESM, compiled with `tsc`), `apps/web` (Next.js standalone) and `packages/shared` (Zod and enums, compiled to `dist`). Caddy serves one origin and forwards `/api/*` to the API **without stripping the prefix**. Postgres enforces tenant-consistent references with composite foreign keys.

**Tech Stack:** Node 26.14.0, pnpm 12.25.1, TypeScript 6.0.3, Fastify 5.12.8, Prisma 7.10.1, PostgreSQL 16, Redis 7, Next.js 16.4.6, React 19.3.1, Zod 4.6.7, Vitest 5.1.2, ESLint 10.

**Spec:** `docs/BRIEF.md` (also read `CLAUDE.md` and `.claude/memory/decisions.md`)

## Phase 1 roadmap

Each plan is written when the previous one is done, and each ends in working, tested software.

| Plan | Brief steps | Content |
|---|---|---|
| **1 (this one)** | 1–2 | Monorepo, env, schema, health, Docker, Caddy, CI |
| 2 | 3 | Auth, refresh rotation, RBAC, CORS/Helmet/CSRF, tenant context, SUPER_ADMIN provisioning |
| 3a | 4 | API: packages, slots, public lookup by slug, transactional bookings and inquiries, audit |
| 3b | 4 | API for the web: departures by day, waiting counts, booking search, weekly series, availability by month |
| 3c | 4 | Web: storefront, booking and inquiry forms, login, dashboard and super-admin screens |
| 4 | 5 | Catalog cache, rate limiting (verify the plugin's algorithm), idempotency, email outbox |
| 5 | 6 | Backups, k6, deployment guide, README build log, merge and tag `phase-1` |

## Global Constraints

- Node `26.14.0` (Active LTS) in `.nvmrc` and Docker (`node:26.14.0-trixie-slim`); `packageManager: pnpm@12.25.1`.
- TypeScript pinned to `6.0.3`: `typescript-eslint` does not support 7.x. TypeScript strict; no `any`, no `@ts-ignore`.
- `prisma`, `@prisma/client`, `@prisma/adapter-pg` pinned to exactly `7.10.1`. Never `prisma@latest` (it is an 8.0 RC).
- Pool: `DB_POOL_MAX` default 15; Postgres `max_connections=50`.
- No runtime raw SQL. DDL Prisma cannot express goes in migration files only.
- Secrets from env only; env is read only through `apps/api/src/config/env.ts`.
- Every Redis key written has a TTL; Redis runs `maxmemory 256mb`, `volatile-lru`.
- API error shape: `{ "error": { "code": string, "message": string } }`; no stack traces.
- Branch `phase-1-mvp` off `main`. Conventional Commits, scopes `api web shared db infra ops docs repo`. **Propose each commit and wait for the user's approval. Never push.**
- Every commit builds and passes the checks that exist at that point.

## Review Focus

1. Postgres or Redis down or unreachable: `/api/ready` answers 503 within 3 s, `/api/health` stays 200, the process does not crash (Task 4).
2. `TRUST_PROXY` set to `true`, `*` or `0.0.0.0/0`: startup fails. A forged `X-Forwarded-For` from an untrusted peer is ignored (Tasks 2, 4).
3. A slot or booking referencing another tenant's row: the database rejects it, even if a repository has a bug (Task 3).
4. Env copied from `.env.example` with empty values: empty counts as unset, all bad variables are reported by name at once, and no value is printed (Task 2).
5. SIGTERM during an in-flight request, or sent twice: the request completes, resources close once, exit code 0 (Task 4).

## Prerequisites (user's machine, as checked 2026-12-02)

- Node is 22.23.4: install 26.14.0.
- pnpm is not installed: `npm install -g pnpm@12.25.1` (Node 26 no longer ships Corepack).
- Docker Desktop is installed but the daemon is not running: start it.

## File Structure

```
package.json  pnpm-workspace.yaml  tsconfig.base.json  eslint.config.mjs  .nvmrc  .dockerignore
packages/shared/   package.json, tsconfig*.json, src/{index,enums}.ts, src/enums.test.ts
apps/api/          package.json, tsconfig*.json, vitest.config.ts, prisma.config.ts, Dockerfile
  prisma/          schema.prisma, migrations/
  src/             config/env.ts, plugins/{prisma,redis,health,errors}.ts, app.ts, shutdown.ts, server.ts
  test/            test-env.ts, global-setup.ts, factories.ts, *.test.ts
apps/web/          package.json, tsconfig.json, next.config.ts, app/{layout,page}.tsx, Dockerfile
docker-compose.yml  docker-compose.dev.yml  docker-compose.test.yml  Caddyfile
.github/workflows/ci.yml
```

---

### Task 1: Workspace and shared package

**Files:**
- Create: root `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `eslint.config.mjs`, `.nvmrc`
- Create: `packages/shared/{package.json,tsconfig.json,tsconfig.build.json}`, `packages/shared/src/{index.ts,enums.ts,enums.test.ts}`

**Interfaces:**
- Produces: package `@booking/shared` (ESM, `exports` → `dist`), exporting `ROLES`, `BOOKING_STATUSES`, `INQUIRY_STATUSES`, `TENANT_STATUSES` (readonly tuples), types `Role`, `BookingStatus`, `InquiryStatus`, `TenantStatus`, and schemas `roleSchema`, `bookingStatusSchema`, `inquiryStatusSchema`, `tenantStatusSchema`.
- Produces: root scripts `dev`, `build`, `test`, `typecheck`, `lint`. `dev`, `test` and `typecheck` build `@booking/shared` first. App package names are `api` and `web`, so `pnpm --filter api …` works.

- [ ] **Step 1:** Create branch: `git switch -c phase-1-mvp`. Propose commit `docs(repo): add phase 1 foundation plan` for this file.
- [ ] **Step 2:** Create the root and shared config files. `tsconfig.base.json`: `strict`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, `module`/`moduleResolution` `nodenext`, `target` `es2024`, `types: ["node"]` (TS 6 no longer includes types automatically). ESLint flat config: `@eslint/js` + `typescript-eslint` strict; ignore `dist`, `.next`, `src/generated`. `engines.node: ">=26"`.
- [ ] **Step 3:** Write the failing test `packages/shared/src/enums.test.ts`:

```ts
expect(ROLES).toEqual(['SUPER_ADMIN', 'TENANT_OWNER', 'TENANT_STAFF']);
expect(BOOKING_STATUSES).toEqual(['PENDING', 'CONFIRMED', 'CANCELLED', 'COMPLETED']);
expect(INQUIRY_STATUSES).toEqual(['NEW', 'IN_PROGRESS', 'CLOSED']);
expect(TENANT_STATUSES).toEqual(['ACTIVE', 'SUSPENDED']);
expect(roleSchema.safeParse('ADMIN').success).toBe(false);
```

- [ ] **Step 4:** `pnpm install && pnpm --filter @booking/shared test` → FAIL (exports missing). If pnpm reports blocked dependency build scripts, allow only the named packages under `allowBuilds` in `pnpm-workspace.yaml`.
- [ ] **Step 5:** Implement `enums.ts` and `index.ts`.
- [ ] **Step 6:** `pnpm typecheck && pnpm test && pnpm lint && pnpm build` → all exit 0.
- [ ] **Step 7:** Propose commits `chore(repo): bootstrap pnpm workspace`, `feat(shared): add role and status enums`.

---

### Task 2: API env validation

**Files:**
- Create: `apps/api/{package.json,tsconfig.json,tsconfig.build.json,vitest.config.ts}`, `apps/api/src/config/env.ts`, `apps/api/test/env.test.ts`

**Interfaces:**
- Produces:

```ts
export interface Env {
  NODE_ENV: 'development' | 'test' | 'production';
  LOG_LEVEL: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent'; // default 'info'
  API_PORT: number;      // default 4000
  TRUST_PROXY: string[]; // IPs or CIDRs; [] outside production when unset
  DATABASE_URL: string;  // postgres:// or postgresql://
  DB_POOL_MAX: number;   // integer 1..40, default 15
  REDIS_URL: string;     // redis:// or rediss://
}
export function loadEnv(source: Record<string, string | undefined>): Env; // throws EnvError
export class EnvError extends Error {} // message lists variable names and reasons, never values
```

Only variables used so far are validated; later plans extend this schema as they start using more.

- [ ] **Step 1:** Write failing tests in `env.test.ts`, with `base = { NODE_ENV: 'test', DATABASE_URL: 'postgresql://u@localhost:5432/x', REDIS_URL: 'redis://localhost:6379' }`:

```ts
it('applies defaults', () => {
  expect(loadEnv(base)).toMatchObject({ API_PORT: 4000, DB_POOL_MAX: 15, LOG_LEVEL: 'info', TRUST_PROXY: [] });
});
it('treats empty strings as unset', () => {
  expect(loadEnv({ ...base, API_PORT: '', TRUST_PROXY: '' }).API_PORT).toBe(4000);
});
it('reports every bad variable without printing values', () => {
  const run = () => loadEnv({ NODE_ENV: 'test', DATABASE_URL: 'mysql://s3cretvalue@h/x', REDIS_URL: '' });
  expect(run).toThrow(/DATABASE_URL[\s\S]*REDIS_URL|REDIS_URL[\s\S]*DATABASE_URL/);
  expect(run).not.toThrow(/s3cretvalue/);
});
it.each(['true', '*', '0.0.0.0/0', '::/0', 'caddy', '10.0.0.0/99'])('rejects TRUST_PROXY=%s', (v) => {
  expect(() => loadEnv({ ...base, TRUST_PROXY: v })).toThrow(/TRUST_PROXY/);
});
it('accepts a list of IPs and CIDRs', () => {
  expect(loadEnv({ ...base, TRUST_PROXY: '172.28.0.10/32, ::1' }).TRUST_PROXY).toEqual(['172.28.0.10/32', '::1']);
});
it('requires TRUST_PROXY in production', () => {
  expect(() => loadEnv({ ...base, NODE_ENV: 'production' })).toThrow(/TRUST_PROXY/);
});
it.each(['0', '41', 'abc'])('rejects DB_POOL_MAX=%s', (v) => {
  expect(() => loadEnv({ ...base, DB_POOL_MAX: v })).toThrow(/DB_POOL_MAX/);
});
```

- [ ] **Step 2:** `pnpm --filter api test` → FAIL (module not found).
- [ ] **Step 3:** Implement `loadEnv` with Zod 4; validate IP/CIDR parts with `node:net` `isIP`, prefix 1–32 (v4) or 1–128 (v6).
- [ ] **Step 4:** `pnpm typecheck && pnpm test && pnpm lint` → pass.
- [ ] **Step 5:** Propose commit `feat(api): validate environment at startup`.

---

### Task 3: Prisma schema, migration and database guarantees

**Files:**
- Create: `apps/api/prisma.config.ts`, `apps/api/prisma/schema.prisma`, `apps/api/prisma/migrations/*_init/migration.sql`, `apps/api/src/plugins/prisma.ts`
- Create: `apps/api/test/{test-env.ts,global-setup.ts,factories.ts,schema.test.ts}`, `docker-compose.test.yml`
- Modify: `apps/api/package.json`, `apps/api/vitest.config.ts`, `.gitignore` (add `apps/api/src/generated/`)

**Interfaces:**
- Consumes: enum tuples from `@booking/shared`.
- Produces: `createPrisma(databaseUrl: string, poolMax: number): PrismaClient` (adapter `PrismaPg`, `connectionTimeoutMillis: 2000`); client generated to `src/generated/prisma`.
- Produces: `testDatabaseUrl`, `testRedisUrl` in `test-env.ts` (defaults `postgresql://postgres@127.0.0.1:55432/booking_test`, `redis://127.0.0.1:56379`; override with `TEST_DATABASE_URL`, `TEST_REDIS_URL`).
- Produces: `createTenant(prisma)`, `createPackage(prisma, tenantId)`, `createSlot(prisma, tenantId, packageId, capacity?)` with random unique slugs, so suites need no truncation.

**Schema** (ids are `String @id @default(uuid(7)) @db.Uuid`; foreign key columns are `@db.Uuid`; every model has `createdAt`, mutable ones `updatedAt`):

| Model | Fields | Constraints and indexes |
|---|---|---|
| Tenant | `slug`, `name`, `status TenantStatus @default(ACTIVE)`, `contactEmail`, `timezone @default("UTC")`, `currency @default("USD")`, `brandColor?`, `logoUrl?` | unique `slug` |
| User | `tenantId?`, `email`, `passwordHash`, `name`, `role Role`, `disabledAt?` | unique `email`; index `tenantId`; CHECK `User_role_matches_tenant`: `("role" = 'SUPER_ADMIN') = ("tenantId" IS NULL)` |
| RefreshToken | `userId` (cascade), `familyId`, `tokenHash`, `expiresAt`, `rotatedAt?`, `revokedAt?` | unique `tokenHash`; index `familyId`; index `userId` |
| Package | `tenantId`, `slug`, `title`, `description`, `priceCents Int`, `durationMinutes Int?`, `isPublished @default(false)` | unique `(tenantId, slug)`; unique `(tenantId, id)`; CHECK `priceCents >= 0` |
| Slot | `tenantId`, `packageId`, `startsAt`, `capacity Int`, `booked Int @default(0)`, `version Int @default(0)` | FK `(tenantId, packageId)` → Package `(tenantId, id)`; unique `(tenantId, id)`; unique `(tenantId, packageId, startsAt)`; index `(tenantId, startsAt)`; CHECK `Slot_booked_within_capacity`: `"booked" >= 0 AND "booked" <= "capacity"` |
| Booking | `tenantId`, `slotId`, `reference`, `status BookingStatus @default(PENDING)`, `partySize Int`, `totalCents Int`, `currency`, `customerName?`, `customerEmail?`, `customerPhone?`, `notes?`, `anonymizedAt?` | FK `(tenantId, slotId)` → Slot `(tenantId, id)`; unique `(tenantId, reference)`; index `(tenantId, status, createdAt)`; index `(tenantId, slotId)`; CHECK `partySize > 0`; CHECK `Booking_pii_present_unless_anonymized`: `"anonymizedAt" IS NOT NULL OR ("customerName" IS NOT NULL AND "customerEmail" IS NOT NULL)` |
| Inquiry | `tenantId`, `packageId?`, `status InquiryStatus @default(NEW)`, `name?`, `email?`, `phone?`, `message?`, `anonymizedAt?` | FK `(tenantId, packageId)` → Package; index `(tenantId, status, createdAt)`; CHECK: anonymized, or `name`, `email`, `message` all present |
| AuditLog | `tenantId?`, `actorUserId?` (no FK, so users stay deletable), `action`, `entityType`, `entityId`, `metadata Json?` | index `(tenantId, createdAt)`; index `(tenantId, entityType, entityId)`. Metadata never holds customer PII |
| EmailOutbox | `tenantId?`, `toEmail`, `subject`, `html`, `text`, `status OutboxStatus @default(PENDING)` (`PENDING SENDING SENT FAILED`), `attempts @default(0)`, `nextAttemptAt @default(now())`, `lastError?`, `sentAt?` | index `(status, nextAttemptAt)` |

Every `tenantId` has an FK to Tenant. All relations are `onDelete: Restrict` except `RefreshToken.userId`. Nullable PII columns exist so a customer can be erased while booking totals survive.

- [ ] **Step 1:** Create `docker-compose.test.yml`: top-level `name: booking-test`; `postgres:16-alpine` on `127.0.0.1:55432` (`POSTGRES_HOST_AUTH_METHOD: trust`, db `booking_test`, tmpfs data), `redis:7-alpine` on `127.0.0.1:56379`; both with healthchecks. Run `docker compose -f docker-compose.test.yml up -d --wait` → both healthy.
- [ ] **Step 2:** `global-setup.ts` runs `prisma migrate deploy` against `testDatabaseUrl` and refuses any database whose name does not end in `_test`. Write failing tests in `schema.test.ts`:

```ts
it('matches the shared enums', () => {
  expect(Object.values($Enums.Role)).toEqual([...ROLES]);
  expect(Object.values($Enums.BookingStatus)).toEqual([...BOOKING_STATUSES]);
  expect(Object.values($Enums.InquiryStatus)).toEqual([...INQUIRY_STATUSES]);
  expect(Object.values($Enums.TenantStatus)).toEqual([...TENANT_STATUSES]);
});
it('rejects booked above capacity', async () => {
  // slot with capacity 2
  await expect(prisma.slot.update({ where: { id: slot.id }, data: { booked: 3 } }))
    .rejects.toThrow(/Slot_booked_within_capacity/);
});
it('rejects a slot that points at another tenant\'s package', async () => {
  await expect(createSlot(prisma, tenantA.id, packageOfB.id)).rejects.toThrow();
});
// same shape: 'rejects a booking on another tenant's slot', 'rejects an inquiry on another tenant's package'
it('rejects a staff user without a tenant and a super admin with one', async () => { /* both .rejects.toThrow(/User_role_matches_tenant/) */ });
it('rejects a booking without customer details unless anonymized', async () => { /* null name rejects; with anonymizedAt set resolves */ });
it('allows the same package slug in two tenants but not twice in one', async () => { /* resolves, then rejects */ });
```

- [ ] **Step 3:** `pnpm test` → FAIL (no schema/client).
- [ ] **Step 4:** Write the schema and `prisma.config.ts` (load the root `.env` if present; read `process.env.DATABASE_URL ?? ''` so `generate` works without a database). Generator `prisma-client`, output `../src/generated/prisma`. Create the migration with `prisma migrate dev --name init --create-only` against the test database, append the CHECK constraints to `migration.sql`, then implement `createPrisma` and the factories. `api` scripts `build`, `typecheck`, `test` run `prisma generate` first.
- [ ] **Step 5:** `pnpm test` → PASS. `pnpm typecheck && pnpm lint` → pass.
- [ ] **Step 6:** Prove a clean apply: `docker compose -f docker-compose.test.yml down && docker compose -f docker-compose.test.yml up -d --wait && pnpm test` → PASS. Run `prisma migrate diff` between migrations and schema → no difference.
- [ ] **Step 7:** Propose commit `feat(db): add tenant-scoped schema with integrity constraints`.

---

### Task 4: Fastify app, health, readiness and shutdown

**Files:**
- Create: `apps/api/src/plugins/{redis,health,errors}.ts`, `apps/api/src/{app,shutdown,server}.ts`
- Test: `apps/api/test/{app.test.ts,shutdown.test.ts}`

**Interfaces:**
- Consumes: `loadEnv`, `Env`, `createPrisma`, `testDatabaseUrl`, `testRedisUrl`.
- Produces: `createRedis(url: string): Redis` (`maxRetriesPerRequest: 1`, `connectTimeout: 2000`, `commandTimeout: 1000`; attaches an `error` listener).
- Produces: `buildApp(deps: { env: Env; prisma: PrismaClient; redis: Redis }): Promise<FastifyInstance>`, with all routes under `/api`, Pino logging at `env.LOG_LEVEL`, `trustProxy: env.TRUST_PROXY` (false when empty).
- Produces: `createShutdown(opts: { app: FastifyInstance; closers: Array<() => Promise<unknown>>; exit: (code: number) => void; timeoutMs?: number }): () => Promise<void>` (default timeout 10 000 ms, then `exit(1)`).
- Responses: `GET /api/health` → 200 `{status:'ok'}`; `GET /api/ready` → 200 `{status:'ready',checks:{database:'up',redis:'up'}}` or 503 `{status:'not_ready',checks:{…'down'}}`. Each check has a 2 s ceiling. The database check is `prisma.tenant.findFirst({ select: { id: true } })`, which also proves migrations ran and needs no raw SQL.

- [ ] **Step 1:** Write failing tests in `app.test.ts` (real services; "down" means a URL on closed port `127.0.0.1:1`):

```ts
it('reports healthy', …)            // 200, { status: 'ok' }
it('reports ready', …)              // 200, both 'up'
it.each(['database', 'redis'])('answers 503 quickly when %s is down', …)
  // statusCode 503, checks[name] === 'down', elapsed < 3000 ms, then /api/health still 200
it('returns the error shape for unknown routes', …)
  // 404, { error: { code: 'NOT_FOUND', message: 'Route not found' } }
it('does not leak internal errors', …)
  // test route throws new Error('s3cretdetail') → 500, { error: { code: 'INTERNAL', message: 'Internal server error' } }
it('ignores X-Forwarded-For from an untrusted peer', …)
  // TRUST_PROXY ['10.0.0.1'], test route returns req.ip, inject remoteAddress '192.0.2.1' with XFF '203.0.113.9' → '192.0.2.1'
it('honours X-Forwarded-For from the trusted proxy', …)
  // remoteAddress '10.0.0.1' → '203.0.113.9'
```

and in `shutdown.test.ts`:

```ts
it('finishes the in-flight request, closes once and exits 0', …)
  // listen on port 0, slow route (200 ms), start fetch, call shutdown() twice
  // → response 200; each closer called once; exit called once with 0
it('exits 1 when closing hangs', …) // never-resolving closer, timeoutMs 50
```

- [ ] **Step 2:** `pnpm test` → FAIL.
- [ ] **Step 3:** Implement. `errors.ts` sets the error and not-found handlers (4xx keep their status with a stable code; 5xx are generic and logged). `server.ts` loads the root `.env` if present, calls `loadEnv` (print `EnvError.message`, exit 1), listens on `0.0.0.0:API_PORT`, and wires `SIGTERM`/`SIGINT` to `createShutdown` with closers for Prisma and Redis. Add `dev` (`tsx watch`) and `start` (`node dist/server.js`) scripts.
- [ ] **Step 4:** `pnpm typecheck && pnpm test && pnpm lint && pnpm build` → pass.
- [ ] **Step 5:** Run the built server against the test services; `curl` both endpoints, send `SIGTERM`, confirm exit code 0. Run it with `REDIS_URL` empty → exits 1 naming `REDIS_URL`.
- [ ] **Step 6:** Propose commit `feat(api): add health, readiness and graceful shutdown`.

---

### Task 5: Minimal web app

**Files:**
- Create: `apps/web/{package.json,tsconfig.json,next.config.ts}`, `apps/web/app/{layout.tsx,page.tsx}`
- Modify: `eslint.config.mjs`

**Interfaces:**
- Produces: package `web` with `dev`, `build`, `start`, `typecheck` scripts; standalone output at `apps/web/.next/standalone`.

Tailwind and shadcn/ui arrive with the first real UI (plan 3).

- [ ] **Step 1:** Create the app: a static placeholder page titled `booking-platform`. `next.config.ts`: `output: 'standalone'`, `outputFileTracingRoot` at the repo root, `poweredByHeader: false`. ESLint: add `@next/eslint-plugin-next` and `eslint-plugin-react-hooks` for `apps/web` (not `eslint-config-next`: its React plugin does not support ESLint 10).
- [ ] **Step 2:** `pnpm typecheck && pnpm lint && pnpm build` → pass; `pnpm --filter web start`, `curl -si localhost:3000/` → 200 containing `booking-platform`, no `x-powered-by`.
- [ ] **Step 3:** Propose commit `feat(web): add Next.js app shell`.

---

### Task 6: Docker images, Compose and Caddy

**Files:**
- Create: `apps/api/Dockerfile`, `apps/web/Dockerfile`, `.dockerignore`, `docker-compose.yml`, `docker-compose.dev.yml`, `Caddyfile`
- Modify: `.env.example`, `CLAUDE.md` (dev services command)

**Interfaces:**
- Consumes: `build`/`start` scripts, `/api/health`.
- Produces: services `caddy`, `web`, `api`, `db`, `redis`, and `migrate` (profile `tools`).

Values the files must carry:

| Service | Image / target | Memory | Notes |
|---|---|---|---|
| caddy | `caddy:2-alpine` | 128m | only service with published ports (80, 443); static IP `172.28.0.10` on `edge` (`172.28.0.0/24`) |
| web | build `apps/web` | 512m | `edge` only |
| api | build `apps/api` | 320m | `edge` + `data`; `TRUST_PROXY=172.28.0.10/32` set in Compose |
| db | `postgres:16-alpine` | 1g | `data`; `shared_buffers=512MB`, `max_connections=50`, `work_mem=4MB`; named volume |
| redis | `redis:7-alpine` | 384m | `data`; `--maxmemory 256mb --maxmemory-policy volatile-lru --save "" --appendonly no` |
| migrate | api build stage | 320m | `prisma migrate deploy`; run explicitly, never on api start |

`data` is `internal: true`. `docker-compose.dev.yml` makes it non-internal and publishes db and redis on `127.0.0.1` only. Dockerfiles are multi-stage on `node:26.14.0-trixie-slim` with the same base for build and runtime, run as non-root, and the api runtime stage holds production dependencies only (`pnpm --filter api deploy --prod`). Healthchecks use Node's `fetch`; Caddy waits for healthy `web` and `api`.

`Caddyfile`: site address `{$SITE_ADDRESS}`; `encode zstd gzip`; `/api/*` → `api:4000` (prefix kept), everything else → `web:3000`; headers `Strict-Transport-Security "max-age=31536000; includeSubDomains"`, `X-Content-Type-Options nosniff`, `X-Frame-Options DENY`, `Referrer-Policy strict-origin-when-cross-origin`, `Permissions-Policy "camera=(), microphone=(), geolocation=()"`; remove `Server`.

`.env.example`: add `SITE_ADDRESS=` (domain in production, `http://localhost` locally); note that `POSTGRES_PASSWORD` must be URL-safe (`openssl rand -hex 32`).

- [ ] **Step 1:** Write the files.
- [ ] **Step 2:** With a local, git-ignored `.env` (`SITE_ADDRESS=http://localhost`, generated hex password): `docker compose config -q`, `docker compose build`, `docker compose up -d db redis`, `docker compose run --rm migrate`, `docker compose up -d --wait` → all healthy.
- [ ] **Step 3:** Verify: `curl -si http://localhost/api/ready` → 200 both up; `curl -si http://localhost/` → 200 with the five headers; `docker compose ps` shows ports only on caddy; `docker compose exec api id -u` ≠ 0; `docker compose stop redis` → `/api/ready` 503 and api still running; `docker compose down` → api exit code 0. Record image sizes and `docker stats --no-stream`.
- [ ] **Step 4:** Propose commit `feat(infra): add Docker Compose stack behind Caddy`.

---

### Task 7: CI and project memory

**Files:**
- Create: `.github/workflows/ci.yml`
- Modify: `.claude/memory/{decisions.md,stack-map.md,mistakes.md}`, `CLAUDE.md` (status and commands)

The brief does not list CI; it is here because `mistakes.md` requires the concurrency test and the production image build to run in CI.

- [ ] **Step 1:** `ci.yml` on push and pull_request, `permissions: contents: read`, using `actions/checkout@v7`, `pnpm/action-setup@v6`, `actions/setup-node@v7` (`node-version-file: .nvmrc`): `pnpm install --frozen-lockfile`, start `docker-compose.test.yml`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build`, `pnpm audit --prod --audit-level=high`, `docker compose build` (with placeholder env values).
- [ ] **Step 2:** Add `decisions.md` entries (Node 26; TypeScript 6.0.3; `/api` prefix kept by Caddy; composite tenant foreign keys; nullable PII for erasure; Redis without persistence; ESLint without `eslint-config-next`; CI). Mark built rows in `stack-map.md`. Add real pitfalls met during Tasks 1–6 to `mistakes.md`. Update the status and command sections of `CLAUDE.md`.
- [ ] **Step 3:** Fresh run of the whole gate: `pnpm install --frozen-lockfile && pnpm typecheck && pnpm lint && pnpm test && pnpm build && pnpm audit --prod --audit-level=high && bash .claude/scripts/pre-push-scan.sh` → report each result. CI itself is only verified after the user pushes.
- [ ] **Step 4:** Propose commits `chore(repo): add CI workflow`, `docs(repo): record foundation decisions`. The README build log, merge and tag wait for the end of Phase 1 (plan 5).
