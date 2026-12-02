# Decisions — Architectural Choices

**Record the WHY, so future sessions don't undo decisions without reason.**

```
## [YYYY-MM-DD] Decision title
**Context:** what prompted it
**Choice:** what was picked
**Alternatives considered:** what was rejected and why
**Trade-offs accepted:** known downsides
**Revisit when:** condition that would invalidate this
```

---

## [2026-12-02] Next.js 16 for the frontend
**Context:** Public storefronts need SEO and runtime-created tenant pages; the dashboard needs a rich authenticated UI.
**Choice:** Next.js 16 App Router, used narrowly: renders UI and calls the Fastify API only.
**Alternatives considered:** Astro storefront + Vite SPA dashboard (lighter, but two frontends); Remix/React Router 7 (smaller ecosystem, ISR is DIY); plain SPA (poor SEO).
**Trade-offs accepted:** Next is the heaviest process (about 512 MB) and the CPU bottleneck on 2 vCPU.
**Revisit when:** the k6 run shows Next CPU is the bottleneck → move only the storefront to Astro; API and shared package are unchanged.

## [2026-12-02] Fastify API separate from Next.js
**Context:** Spec requires Fastify with Controllers → Services → Repositories.
**Choice:** Fastify 5 modular monolith as the only API; no business logic in Next route handlers or server actions.
**Alternatives considered:** Next.js route handlers only (fewer moving parts).
**Trade-offs accepted:** Two processes to deploy and keep in memory.
**Revisit when:** a single deployable matters more than isolating rate limiting, cache and the booking transaction from rendering load.

## [2026-12-02] Prisma 7.x, not the 8.0 release candidate
**Context:** On 2026-12-02 the npm `latest` tag for `prisma` is an 8.0 RC; stable is 7.10.1.
**Choice:** Pin Prisma 7.x with `@prisma/adapter-pg`; pool max 15.
**Alternatives considered:** Prisma 8 RC (not stable); Drizzle (spec says Prisma).
**Trade-offs accepted:** Will need a later major upgrade.
**Revisit when:** Prisma 8 is tagged stable.

## [2026-12-02] pnpm workspaces monorepo with packages/shared
**Context:** The spec wants Zod validation on both client and server.
**Choice:** `apps/api`, `apps/web`, `packages/shared`; no Turborepo.
**Alternatives considered:** Separate repos (schemas drift); Turborepo (extra tooling, not needed for three packages).
**Trade-offs accepted:** Workspace-aware Dockerfiles are more involved.
**Revisit when:** build times become painful.

## [2026-12-02] Tenant isolation in the query layer, RLS deferred
**Context:** Spec requires `tenant_id` enforced at the query layer, never from client payloads.
**Choice:** Repositories are constructed with a `TenantContext` from the verified JWT or resolved slug; no unscoped queries for tenant tables; cross-tenant test suite is mandatory.
**Alternatives considered:** Postgres Row-Level Security now (needs `set_config` per transaction through Prisma, extra complexity and latency).
**Trade-offs accepted:** A bug in a repository can leak data; mitigated by tests and security-gate review.
**Revisit when:** Phase 3, as a defense-in-depth backstop.

## [2026-12-02] Double-booking: optimistic version check + DB CHECK constraint
**Context:** Prevent overselling slot capacity without raw SQL.
**Choice:** Capacity-per-slot counter updated with `updateMany` where `version` matches (count !== 1 means lost race, bounded retry), inside a transaction, plus `CHECK (booked <= capacity)`.
**Alternatives considered:** `SELECT … FOR UPDATE` via a tagged-template query (better under heavy contention but raw SQL); Serializable isolation with retries (more aborted transactions).
**Trade-offs accepted:** Retries under contention on one very hot slot.
**Revisit when:** the concurrency test or k6 shows too many lost races; then one parameterized `FOR UPDATE` query, logged here first.

## [2026-12-02] Cookie auth: 15 min access JWT + rotating hashed refresh tokens
**Context:** Spec: HttpOnly Secure SameSite=Strict cookies, rotating refresh tokens stored hashed.
**Choice:** `@fastify/jwt`; refresh token random, SHA-256 hashed in Postgres with a family id; rotation with reuse detection and a short grace window for concurrent tabs; Argon2id passwords. Web and API share one origin through Caddy.
**Alternatives considered:** Auth.js/Better Auth (spec wants own flow with a Fastify API); localStorage tokens (XSS exposure).
**Trade-offs accepted:** SameSite=Strict means links from other sites arrive logged out until a client-side refresh.
**Revisit when:** a cross-site flow (e.g. Stripe return) needs Lax — decide explicitly.

## [2026-12-02] Redis with volatile-lru, every key has a TTL
**Context:** Redis holds rate-limit counters, catalog cache and idempotency keys on a 4 GB host.
**Choice:** `maxmemory 256mb`, `maxmemory-policy volatile-lru`.
**Alternatives considered:** `allkeys-lru` (could evict rate-limit or idempotency keys under pressure, silently weakening protection); `noheviction` (writes fail when full).
**Trade-offs accepted:** Keys without TTL are never evicted, so every write must set one.
**Revisit when:** memory pressure shows up in the load test.

## [2026-12-02] Email via Postgres outbox, no queue service
**Context:** Email notifications are required; fewest moving parts on one VPS.
**Choice:** Resend + `EmailOutbox` table + in-process worker with retry/backoff.
**Alternatives considered:** BullMQ on Redis (another moving part, and Redis keys lack durability).
**Trade-offs accepted:** One worker in the API process; fine for one instance.
**Revisit when:** the API runs on more than one instance or email volume grows.

## [2026-12-02] Stripe Connect Standard for tenant payouts — PENDING USER CONFIRMATION
**Context:** Phase 2 payments in a multi-tenant SaaS; the user asked what Connect Standard is and has not yet confirmed it.
**Choice (default):** Each tenant connects their own Stripe account; Checkout Sessions on the connected account; optional platform fee via `PLATFORM_FEE_BPS`.
**Alternatives considered:** Single platform Stripe account paying tenants out manually (platform carries payouts, refunds, disputes, tax reporting, legal exposure); Connect Express/Custom (more platform responsibility).
**Trade-offs accepted:** Tenant onboarding includes a Stripe-hosted connect step.
**Revisit when:** before starting Phase 2 — get explicit confirmation first.

## [2026-12-02] Uploads via DO Spaces presigned PUT
**Context:** Package images in Phase 2 on a small VPS.
**Choice:** Presigned PUT directly to Spaces; allow jpeg/png/webp only; size cap; server-chosen tenant-prefixed keys.
**Alternatives considered:** Local disk (needs backup, uses VPS bandwidth); proxying uploads through the API.
**Trade-offs accepted:** CORS config on the bucket; no server-side image processing in MVP.
**Revisit when:** images need resizing/optimization beyond `next/image`.

## [2026-12-02] Docker Compose on one droplet; Caddy single origin
**Context:** 1,000 users on 2 vCPU / 4 GB; same-site cookies required.
**Choice:** Caddy → `/api/*` to Fastify, everything else to Next; only Caddy publishes ports; Compose memory limits; images built off-box.
**Alternatives considered:** Separate subdomains for web and api (cookie scoping and CORS complexity); Kubernetes (overkill).
**Trade-offs accepted:** Single point of failure, no staging until Phase 3; mitigated by offsite backups and rehearsed restore.
**Revisit when:** sustained load needs more than one node.

## [2026-12-02] Rate limiting: plugin for per-IP, custom sliding window if needed
**Context:** Spec asks for per-IP and per-tenant sliding-window limits via `@fastify/rate-limit`.
**Choice:** Use the plugin on the Redis store for per-IP; verify its algorithm in Phase 1 — if fixed-window, add a small Redis sorted-set sliding-window limiter for per-tenant and auth limits.
**Alternatives considered:** Accept fixed-window everywhere (burst at window edges).
**Trade-offs accepted:** About 30 lines of custom code if needed.
**Revisit when:** Phase 1 verification.

## [2026-12-02] Test and load strategy
**Context:** Spec requires proof of 1,000-user reliability.
**Choice:** Vitest + real Postgres/Redis for integration, Playwright for e2e, k6 run from a different machine; thresholds p95 < 300 ms cached reads, p95 < 600 ms booking writes, errors < 0.1% (assumed; user may tighten).
**Alternatives considered:** Running k6 on the droplet (measures itself).
**Trade-offs accepted:** Needs a second machine for the load test.
**Revisit when:** the user defines stricter targets.

## [2026-12-02] Public showcase repo: phase-based commit history documented in the README
**Context:** The repo will be public and read by employers and clients; the history is part of the deliverable. The user asked for organized commits per phase, never one big commit, with each phase documented in `README.md`.
**Choice:** One `phase-N-<name>` branch per phase, small Conventional Commits (tests with the code they cover, every commit builds), merged to `main` with `--no-ff`, tagged `phase-N`; the last commit of each phase updates the README build log with what was built, how it was verified, decisions and limitations. Default branch is `main`. Commits are made only when the user approves them.
**Alternatives considered:** Single squashed commit per phase (loses the walkthrough); trunk commits without phase branches (phase boundaries invisible in `git log`).
**Trade-offs accepted:** More commit discipline and review steps; merge commits in `main`.
**Revisit when:** The history becomes hard to read or the user prefers squash merges.

## [2026-12-02] License: PolyForm Noncommercial 1.0.0; `.claude/` is published
**Context:** Public showcase repo that may later be sold or licensed to clients. The user chose to keep commercial rights while letting employers read everything.
**Choice:** PolyForm Noncommercial 1.0.0 (official text in `LICENSE`, fetched from the polyformproject GitHub repo). `.claude/` (agents, decision log, memory) is committed; only `.claude/settings.local.json` is ignored. Commit author email is the GitHub noreply address, set as a repo-local git config.
**Alternatives considered:** MIT/Apache-2.0 (gives the project away); no license file (all rights reserved, but less explicit about what viewers may do).
**Trade-offs accepted:** Not OSI "open source", so some contributors and companies avoid it. Copies taken under an earlier license keep that license if it is changed later.
**Revisit when:** The user decides to open-source the project or sell it under a different model.

## [2026-12-02] Each phase merges to main through a pull request
**Context:** The user asked whether a branch per phase keeps the public history from looking piled up. After a local merge, GitHub's commit list still shows every commit in one stream.
**Choice:** Keep one `phase-N-<name>` branch per phase and add one pull request per phase, merged with "Create a merge commit" and tagged `phase-N`; merged branches are kept. Replaces the local `--no-ff` merge step.
**Alternatives considered:** Local merge only (no per-phase page on GitHub); squash merge (loses the step-by-step history).
**Trade-offs accepted:** One extra step on GitHub per phase.
**Revisit when:** The repo moves off GitHub.

## [2026-12-02] Node 26 and TypeScript 6.0.3
**Context:** Bootstrap. Node 26 became Active LTS in 2026-10; TypeScript's `latest` tag is 7.x.
**Choice:** Node 26.14.0 in `.nvmrc` and images; TypeScript pinned to 6.0.3; pnpm 12.25.1.
**Alternatives considered:** Node 24 (already in maintenance); TypeScript 7 (`typescript-eslint` requires < 6.1).
**Trade-offs accepted:** A later TypeScript major upgrade.
**Revisit when:** `typescript-eslint` supports TypeScript 7.

## [2026-12-02] The /api prefix is part of the API's routes
**Context:** Caddy serves web and API on one origin.
**Choice:** Fastify declares routes under `/api` and Caddy forwards without rewriting, so public URLs, logs and cookie paths match. Health endpoints are `/api/health` and `/api/ready`.
**Alternatives considered:** Stripping the prefix in Caddy (the API would need to know its external paths for cookies).
**Trade-offs accepted:** `/api/*` never reaches Next, so the web revalidation route is reachable only inside the Docker network (intended).
**Revisit when:** the API moves to its own hostname.

## [2026-12-02] Database-level tenant and integrity guarantees
**Context:** Tenant isolation is enforced in repositories; a bug there should not be able to corrupt data.
**Choice:** Composite `(tenantId, id)` foreign keys between tenant-owned tables, with updates of referenced keys restricted; CHECK constraints for slot capacity, role/tenant pairing, positive party size, non-negative price, and customer fields being present unless anonymized. All timestamps are `timestamptz`.
**Alternatives considered:** Single-column foreign keys with application checks only.
**Trade-offs accepted:** CHECK constraints live in migration SQL, which Prisma's schema does not show. Composite foreign keys do not restrict reads; RLS is still Phase 3.
**Revisit when:** Prisma can express CHECK constraints.

## [2026-12-02] Redis without persistence
**Context:** Redis holds only cache, rate-limit counters and idempotency keys.
**Choice:** `--save "" --appendonly no`.
**Alternatives considered:** AOF (disk writes on a small box).
**Trade-offs accepted:** A Redis restart resets rate limits and forgets idempotency keys.
**Revisit when:** idempotency has to survive restarts (check in plan 4 and before payments).

## [2026-12-02] Compression in Caddy only; ESLint composed by hand; CI on GitHub Actions
**Context:** Next compresses by default, so Caddy never applied zstd. `eslint-config-next` depends on a React plugin without ESLint 10 support. The concurrency test and image build must run on every change.
**Choice:** Next `compress: false`; flat config using `@next/eslint-plugin-next` and `eslint-plugin-react-hooks`; CI runs all checks and starts the built stack.
**Alternatives considered:** ESLint 9 with `eslint-config-next`; building images in CI without starting them.
**Trade-offs accepted:** Some React lint rules are missing until `eslint-plugin-react` supports ESLint 10.
**Revisit when:** it does.

## [2026-12-02] One email address, one account, one business
**Context:** `User.email` is unique across all tenants, so one person cannot work for two businesses with the same address. The user chose to keep it before auth was planned.
**Choice:** Keep `User.email` globally unique. Login takes only email and password, and the account's own record decides the tenant.
**Alternatives considered:** Unique per tenant (login would need the business slug or a picker); a separate membership table (many businesses per account, more moving parts in the MVP).
**Trade-offs accepted:** Someone working for two businesses needs two addresses.
**Revisit when:** a real user needs one login for several businesses (needs a migration and a change to login).
