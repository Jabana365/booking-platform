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
**Replaced 2026-12-03:** by "Requests are limited by a sliding window of our own, on Redis". The plugin is not used.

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
**Since 2026-12-03:** request keys live in Postgres, so a Redis restart now only resets counters.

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

## [2026-12-02] Every authenticated request is checked against the database
**Context:** A 15 minute access token would otherwise outlive a logout, a disabled account, a suspended business or a role change.
**Choice:** The access JWT (HS256, cookie only, `sub` and `sid` and `exp` required) only names a user and a session. Each request reads the account: the session must still be live, the user not disabled and the tenant active. Role and `tenantId` come from that read, never from the token.
**Alternatives considered:** Trusting claims until expiry (revocation up to 15 minutes late); caching sessions in Redis (nothing authenticated is cached).
**Trade-offs accepted:** At least one query per authenticated request.
**Revisit when:** the load test shows this query is a bottleneck.

## [2026-12-02] A refresh-token family is dead once any of its rows is revoked
**Context:** A rotation running at the same moment as a revocation can leave its new row unrevoked, because the revoking statement does not see it.
**Choice:** A session is live only while its family has rows and none is revoked. Disabling a user relies on this against a refresh in flight, since refresh takes no user row. A refresh refused for a disabled user, a suspended tenant or a half-revoked family revokes the family and writes `auth.refresh_refused` if anything was still unrevoked. A token replayed after the grace window revokes it as reuse (`auth.refresh_reuse`).
**Alternatives considered:** Judging each token row on its own (the successor of a revoked session would keep working).
**Trade-offs accepted:** Revoked rows must not be deleted while a sibling row is unrevoked and unexpired; cleanup waits until a row has been expired for a full refresh lifetime.
**Revisit when:** sessions move out of this table.

## [2026-12-02] A replay inside the grace window gets an access cookie only
**Context:** Two tabs refreshing at once must not log the user out.
**Choice:** Within `REFRESH_REUSE_GRACE_SECONDS` (default 10; 0 means none) a just-rotated token gets a new access cookie and no refresh cookie. Whoever rotated it holds the successor.
**Alternatives considered:** Issuing a second successor (two live refresh tokens in one family, and reuse becomes harder to detect).
**Trade-offs accepted:** Anyone replaying a just-rotated token in that window gets an access token that works for up to 15 minutes while the family stays live.
**Revisit when:** the web client serializes refreshes and the window can shrink.

## [2026-12-02] Whatever revokes all sessions writes the user row first
**Context:** A login that had already verified an active account could commit a new session just after a suspension, a disable or a password change had revoked the others.
**Choice:** Login and password change start their transaction with an `updateMany` on the user row, conditional on the verified password hash and `disabledAt: null`, then re-read the tenant status. Password change, staff disable and tenant suspension write the user row (suspension: every user row of the tenant, by touching `updatedAt`) before revoking tokens, so each side waits for the other. Tests hold a transaction open to prove it.
**Alternatives considered:** `SELECT ... FOR UPDATE` (raw SQL); Serializable isolation with retries.
**Trade-offs accepted:** One extra write per login; logins of one account queue on its row; `User.updatedAt` no longer means the profile changed.
**Revisit when:** a new way to create or revoke sessions is added: it has to follow the same order.

## [2026-12-02] Password change keeps the caller signed in and clears nothing on refusal
**Context:** Changing a password must end other sessions without logging out the person doing it.
**Choice:** Success revokes every family of the user and starts a new one for the caller. A wrong current password is 400. A 401 from this route leaves the cookies alone, unlike a refused refresh: with a double submit, the losing request could wipe the cookies the winning one had just set.
**Alternatives considered:** Clearing cookies on every 401.
**Trade-offs accepted:** A client can keep dead cookies until its next refresh is refused.
**Revisit when:** the web client handles the session state itself.

## [2026-12-02] CSRF token and Origin check on every unsafe request
**Context:** Cookie authentication; `SameSite=Strict` alone does not cover a hostile page on the same site.
**Choice:** Every method other than GET, HEAD and OPTIONS needs an allowed `Origin` and a valid `x-csrf-token` header (signed double submit; a body field is not accepted), login included. A route can opt out only with `config: { csrf: false }`; none does. Cookies are HttpOnly, Secure, SameSite=Strict, with `__Host-` / `__Secure-` name prefixes when `APP_ORIGIN` is https. A bearer header is not accepted.
**Alternatives considered:** Relying on SameSite; the Origin check alone.
**Trade-offs accepted:** Clients fetch `/api/auth/csrf` before writing. The token is not bound to a session.
**Revisit when:** a caller cannot hold a token, such as a Stripe webhook (opt that route out and verify its signature).

## [2026-12-02] Two places query tenant-owned tables without a TenantContext (see the public slug lookup below)
**Context:** Login runs before a tenant is known, and provisioning acts on any tenant.
**Choice:** Only `modules/auth/repository.ts` (login and session lookup) and `modules/tenants/repository.ts` (SUPER_ADMIN provisioning, also used by the seed script to create the super admin, who has no tenant). `modules/tenants` checks the role in the service as well as in the route guard. The audit writer (`modules/audit`) takes no context either: it only inserts, with the `tenantId` the calling service gives it. That comes from the context, from a record the service read or created, or is `null` for the seed; the one value that starts as client input is the path id of a SUPER_ADMIN status change, used only after that tenant has been found. Everything else follows `modules/staff`: the controller calls `tenantContext(request)`, the repository takes the context at construction, no method accepts a tenant, and a miss is 404. A `TenantContext` must never lack a `tenantId`, because Prisma drops an undefined filter. The session-based one refuses only `null` and relies on the type of the database read to rule out `undefined`; the one built from the public slug (plan 3) must reject any missing `tenantId` at runtime.
**Alternatives considered:** A shared unscoped repository (nothing would limit who uses it).
**Trade-offs accepted:** The rule is held by review and tests, not by the type system.
**Revisit when:** Row-Level Security arrives (Phase 3).

## [2026-12-02] Argon2id at 19 MiB
**Context:** The library default of 64 MiB a hash does not fit a 320 MiB API container under parallel logins.
**Choice:** `memoryCost: 19456`, `timeCost: 2`, `parallelism: 1`; passwords 12 to 128 characters. Unknown emails are verified against a decoy hash so response time does not reveal which addresses exist.
**Alternatives considered:** Library defaults.
**Trade-offs accepted:** Less memory-hard than the default.
**Revisit when:** the API gets more memory, or the load test shows hashing needs retuning.

## [2026-12-02] Login stays unthrottled until plan 4
**Context:** Rate limiting is its own plan.
**Choice:** No limit yet on login, refresh, password change, staff creation, `/api/auth/csrf` or refused CSRF and Origin checks (a CSRF token failure logs a warning; an Origin refusal does not). Phase 1 is not merged or deployed before plan 4. Plan 4 must cover `/api/auth/password` as well as login: with a stolen access cookie it allows guessing the current password.
**Alternatives considered:** A stopgap limiter now (replaced a few plans later).
**Trade-offs accepted:** The branch is not safe to expose as it is.
**Revisit when:** plan 4.
**Closed 2026-12-03:** plan 4a limits all of these.

## [2026-12-02] A change to the current state writes nothing
**Context:** Repeated or concurrent PATCH requests for a tenant status or a staff account.
**Choice:** Return 200 with the record, revoke nothing and write no audit row. The update is conditional on the state it changes from, so two identical requests record one change.
**Alternatives considered:** Auditing every request (records changes that did not happen).
**Trade-offs accepted:** Repeated requests leave no audit trace.
**Revisit when:** attempts, not only changes, have to be audited.

## [2026-12-02] The first super admin comes from an explicit seed step
**Context:** No route can create the first account.
**Choice:** `docker compose run --rm seed`, after `migrate`. Only that service receives `SUPERADMIN_EMAIL` and `SUPERADMIN_BOOTSTRAP_PASSWORD`; the api container never does, and both can be removed from the server env after first login. Running it again prints `exists` and never changes a password.
**Alternatives considered:** Seeding at API start (the bootstrap password would live in the API process).
**Trade-offs accepted:** One more manual step on a new server.
**Revisit when:** more than one operator account is needed.

## [2026-12-02] Stack checks that create accounts use a separate Compose project
**Context:** Seeding the default project would leave accounts with unknown passwords in the local database.
**Choice:** Run them as `COMPOSE_PROJECT_NAME=booking-verify` with throwaway values, then `down -v` for that project only. Image tags are shared between projects, so such a run also replaces the local `booking-*` images.
**Alternatives considered:** Using the default project (pollutes `booking_pgdata`).
**Trade-offs accepted:** Ports 80 and 443 and the fixed edge subnet allow one running stack at a time.
**Revisit when:** a staging environment exists.

## [2026-12-02] Names may not contain control characters
**Context:** PostgreSQL refuses U+0000, which turned bad input into a 500, and silently replaces lone surrogates.
**Choice:** `nameSchema` trims, allows 1 to 100 characters and rejects control characters and lone surrogates.
**Alternatives considered:** Stripping them silently.
**Trade-offs accepted:** Such names are refused.
**Revisit when:** a real name is refused.

## [2026-12-02] Open items after the auth plan
Known limitations that are accepted for now. "By reading" means found in review and not reproduced.

- Closed by plan 4a (2026-12-03): rate limiting; a password change outliving a logout or reuse detection; logout without a refresh cookie; errors raised before routing; unvalidated query strings and bodies; 400 before 401.
- Two revocations touching the same token rows at once (suspend or disable against logout or reuse detection) could deadlock: one request gets 500, is rolled back, and succeeds on retry. By reading.
- `passwordSchema` accepts lone surrogates, which hash alike: another lone surrogate in the same place also verifies.
- Rotated refresh-token rows are cleaned up only at login, so a session kept alive by refreshing grows by one row per rotation.
- Two seed runs at the same moment: one fails on the unique email; running it again prints `exists`. By reading.
- The tenant and staff lists are not paginated.
- Creating staff with an address already in use returns 409, which tells an owner that the address has an account somewhere. It follows from globally unique emails.
- The CSRF secret is not rotated at login or logout.
- Request logs carry no user or tenant id.
- Names made only of invisible characters pass.
- CI first ran on this work on 2026-12-02 and passed both jobs, so Argon2 in the runtime image has now been exercised on linux/amd64 as well as arm64.

## [2026-12-02] Requirements for the web plan
**Context:** Behaviour of the auth API that its browser client has to allow for.
**Choice:**
- A refused refresh clears both cookies, including ones another tab has just set. The client must refresh from one tab at a time, and must not treat one refused refresh as proof that another tab is signed out.
- Two tabs loading for the first time can each receive a CSRF token while only one secret cookie survives. On a CSRF 403 (code `FORBIDDEN`, message `Invalid csrf token`) the client fetches the token again and retries once.
**Alternatives considered:** Keeping the cookies on a refused refresh (the auth plan requires clearing them on every 401 from that route).
**Trade-offs accepted:** A rare spurious sign-out until the client follows these rules.
**Revisit when:** the web client is built.

## [2026-12-02] A tenant's time zone is an IANA name
**Context:** JavaScript and PostgreSQL both read the stored value. `Intl` accepts offsets, and PostgreSQL's `AT TIME ZONE` reads `+04:00` with the opposite sign: 12:00Z becomes 08:00, not 16:00.
**Choice:** `createTenantSchema` accepts `UTC` (the default) or an IANA `Area/Location` name, refuses offsets and bare abbreviations, and stores the capitalisation `Temporal` gives, without swapping a current name for an old alias. In a browser without `Temporal` the schema only checks the name; the API parses it again.
**Alternatives considered:** `Intl.DateTimeFormat().resolvedOptions()` (Node 26.14.0 turns `Asia/Kolkata` into `Asia/Calcutta` and `Europe/Kyiv` into `Europe/Kiev`); storing the value as sent.
**Trade-offs accepted:** `Etc/GMT+4` passes as an IANA name; both sides read it as UTC-4. Node and PostgreSQL ship their own time zone data: all 554 names from the test database that the schema accepts were compared at four instants in 2026 and 2027, and one differed once (`America/Havana` in January 2027; tzdata 2026e in Node, 2026f in that PostgreSQL).
**Revisit when:** times are computed in both places, or the time zone data of either is upgraded.

## [2026-12-02] The public slug is the third query made without a scope
**Context:** A visitor's tenant is known only once the slug in `/api/t/:tenantSlug` has been looked up.
**Choice:** `modules/storefront/repository.ts` finds an `ACTIVE` tenant by slug; an unknown and a suspended business get the same 404. `publicScope` turns the id into a `TenantScope` and throws on a missing value. Public routes then use the same tenant repositories as the dashboard. Cookies play no part in them; the CSRF and Origin checks do.
**Alternatives considered:** Separate public repositories (two places to get isolation right).
**Trade-offs accepted:** A query per public request until the plan 4 cache.
**Revisit when:** plan 4 caches the catalog, or custom domains arrive.

## [2026-12-02] Who may do what with the catalog and bookings
**Context:** Roles are owner and staff.
**Choice:** Both read everything in their tenant and manage slots, bookings and inquiries. Only owners create and edit packages and the business profile (name, contact email, brand colour). Slug, status, time zone and currency cannot be edited by the business.
**Alternatives considered:** Staff editing packages (prices and publishing are the owner's).
**Trade-offs accepted:** Changing a time zone or currency needs a database change for now.
**Revisit when:** a business asks.

## [2026-12-02] The writers of a slot take turns, then pass a version guard
**Context:** With only the version guard and eight attempts, a rush on one slot was refused as "busy" with places unsold (22 of 60 places in the review that found it).
**Choice:** `inTurn` (`modules/slots/race.ts`) lines up booking, cancelling, resizing and deleting per slot inside the API process, so they no longer race each other. Each still writes through the version guard with `retryOnLostRace` (8 attempts, then 409 "This slot is busy, please try again"), which covers writers outside the queue. Tests send up to 90 requests for 60 places.
**Alternatives considered:** Guarding the increment on `booked <= capacity - party` instead of the version (departs from the project's booking-write rule); more attempts (only moves the limit); `SELECT ... FOR UPDATE` (raw SQL).
**Trade-offs accepted:** The queue lives in one process and has no length limit; a long rush waits instead of being refused.
**Revisit when:** a second API instance runs (the instances race each other again), or the k6 run in plan 5 shows long waits.

## [2026-12-02] A database with no free connection answers 503
**Context:** A starved pool or an overrunning transaction surfaced as 500.
**Choice:** `plugins/errors.ts` answers 503 "The service is busy, please try again" for Prisma `P2028` and for the pool's connect timeout, and logs the error. Nothing was committed in either case.
**Alternatives considered:** Longer Prisma transaction limits (hides the pressure).
**Trade-offs accepted:** A `P2028` caused by a coding mistake also reads as busy; the log still shows it. The pool error is recognised by its message.
**Revisit when:** the adapter or Prisma version changes (the overload test fails if the shapes do).

## [2026-12-02] Booking lifecycle
**Context:** Places are taken when a visitor books.
**Choice:** A booking starts `PENDING` and holds its places. `PENDING` to `CONFIRMED` or `CANCELLED`; `CONFIRMED` to `CANCELLED` or `COMPLETED`, the latter only once the slot has started. `CANCELLED` and `COMPLETED` are final. Cancelling returns the places in the same transaction. Inquiries move freely; of two changes at once the second gets 409.
**Alternatives considered:** Expiring pending bookings (needs a worker; reconsider with plan 4).
**Trade-offs accepted:** A pending booking holds places until somebody cancels it.
**Revisit when:** payments arrive (Phase 2), or businesses report abandoned bookings.

## [2026-12-02] Dashboard lists page by cursor
**Context:** Bookings and inquiries grow without limit.
**Choice:** Newest first by `(createdAt, id)`; the cursor is the last id of a page and is looked up within the tenant, so an unknown or foreign id is 400. Checked with `EXPLAIN` on 160,000 bookings: the unfiltered list uses `(tenantId, createdAt)`, the status filter `(tenantId, status, createdAt)`, the public slot list the `(tenantId, packageId, startsAt)` index.
**Alternatives considered:** Offset paging (slower with depth, repeats rows as new ones arrive).
**Trade-offs accepted:** The cursor condition is applied as a filter, so a deep page reads every newer row of the tenant (about 2,000 rows, 0.4 ms, in that check).
**Revisit when:** a tenant has far more rows: add `createdAt <= cursor` as its own condition.

## [2026-12-02] Open items after the booking engine
Known limitations that are accepted for now.

- Closed by plan 4a (2026-12-03): public booking and inquiry are limited by address, and a resent request counts once.
- A booking or inquiry already in flight can commit just as its business is suspended or its package unpublished.
- Packages cannot be deleted, only unpublished; a slot with any booking cannot be deleted.
- The package list is capped at 100 on the storefront and not paged in the dashboard. The public calendar reads availability by month (at most 1000 dates a month); the public package route and the dashboard slot list are still capped at 200.
- Closed by plan 4b (2026-12-03): confirmation email. No read API for the audit log, no way yet to erase a customer (the schema allows it).
- Closed by plan 4b (2026-12-03): the public catalog is cached.

## [2026-12-03] A business's calendar is reckoned in the API
**Context:** Departures by day, weekly series and monthly availability all turn local dates into instants, and the web app must show the same days.
**Choice:** All of it is in `apps/api/src/modules/slots/zone.ts`, on `Temporal`. A local time the clocks skip moves forward by the length of the gap; of one that happens twice, the first is meant. A weekly series keeps its local time across a clock change, and writes one audit row (`slot.series_created`), not one per date. Availability gives instants only, so the browser works out which of the business's days each falls on; it never turns a local time into an instant, and a single date is added as a series of one day.
**Alternatives considered:** Converting in the browser (two places to get right, and older browsers lack `Temporal`); `AT TIME ZONE` in SQL (raw queries, and another copy of the time zone data).
**Trade-offs accepted:** A series sent again after the business's zone changes would add dates at the new instants.
**Revisit when:** businesses can change their zone, or dates recur other than weekly.

## [2026-12-03] Booking search is a POST that scans the business's bookings
**Context:** A business looks a customer up by reference, name or email.
**Choice:** `POST /api/tenant/bookings/search`, so that names and emails never reach a logged address. Reference by prefix, name and email by substring, with `\`, `%` and `_` escaped. Measured on one business with 160,000 bookings (test database, median of 7, rolled back afterwards): a search with many matches 2 ms and with none 25 ms (parallel scan); a week's departures 2 ms plus 13 ms for the parties of 50 of them (`(tenantId, startsAt)`, `(tenantId, slotId)`); pending count 3 ms (`(tenantId, status, createdAt)`); count of bookings to complete 16 ms (sequential scan and join).
**Alternatives considered:** A trigram index (an extension and a migration for 25 ms).
**Trade-offs accepted:** Search and the to-complete count grow with the business's history.
**Revisit when:** a business has several times that many bookings, or either shows in the k6 run: `pg_trgm` for search, and a partial index for the count.

## [2026-12-03] Public pages are rendered on request, and nothing is cached on the web server
**Context:** A storefront has to be indexable and show places left as they are; the dashboard must never be shared between people.
**Choice:** Public pages under `/t/<slug>` are rendered per request and read the public API with `cache: 'no-store'` (`apps/web/lib/api/server.ts`). Every signed-in screen (dashboard, platform admin, login) reads the API from the browser; the server renders only an empty frame. Nothing is decided on the server from cookies: a visit that starts on another site sends no Strict cookies with the page.
**Alternatives considered:** Incremental regeneration with revalidation tags (stale places left, and an invalidation path before there is any load figure); reading the session in server components (needs the cookie on cross-site navigations).
**Trade-offs accepted:** Every storefront view costs an API round trip until plan 4's catalog cache. An unknown tour answers 200 with `noindex`, because the page is streamed behind a loading screen; an unknown business answers 404.
**Revisit when:** the k6 run shows web or API time on storefront reads.

## [2026-12-03] The pages' content policy is built per request with a nonce
**Context:** Next puts inline scripts on its pages, and a business's brand colour has to reach the style sheet.
**Choice:** `apps/web/proxy.ts` makes a nonce for each page request and `lib/csp.ts` allows scripts and style elements by it only. Style attributes are allowed (`style-src-attr 'unsafe-inline'`): Next and React set some, and they cannot run script. The brand colour is written only after it matches `#` and six hex digits.
**Alternatives considered:** A fixed policy with hashes (Next's inline scripts change per page); `'unsafe-inline'` for scripts.
**Trade-offs accepted:** No page can be prerendered or cached with its headers.
**Revisit when:** public pages are to be cached.

## [2026-12-03] The browser never turns a local time into an instant
**Context:** A business's dates are reckoned in the API (see "A business's calendar is reckoned in the API").
**Choice:** The web app formats instants into the business's zone with `Intl` and groups them by the date that gives. What a person types as a date and time goes to the API as typed: one date is a series from that day to that day.
**Alternatives considered:** `POST …/slots` with an instant (the browser would have to resolve the business's zone, clock changes included).
**Trade-offs accepted:** A refused single date can only be reported as already there or passed.
**Revisit when:** dates get anything a series cannot express.

## [2026-12-03] What plan 4 and the deploy must allow for
**Context:** Facts about the web app that rate limiting, caching and sizing depend on.
**Choice:**
- Public pages are read by the web container, so the API sees one address for all of them. Per-IP limits on public reads must allow for that, or the visitor's address must be passed on and trusted only from that container.
- Once booking takes an idempotency key, the booking form must send one. Today, after a request whose outcome is unknown, it offers no second send for that time and asks the visitor to contact the business. It remembers this for one time, and only while the visitor stays on that tour: leaving or reloading clears it, along with the typed details.
- The end-to-end specs create several businesses and sign in many times from one address; limits must leave the CI stack job able to run them.
- After 14 end-to-end journeys on the local stack (2026-12-03), memory was: web 94 of 512 MiB, API 278 of 320 MiB (almost all anonymous memory, no restart or OOM kill), Caddy 115 of 128 MiB. Measure the API and Caddy under the k6 run before deploying.
**Alternatives considered:** none yet.
**Trade-offs accepted:** none yet.
**Revisit when:** plan 4 and the load test are done.
**Since plan 4a (2026-12-03):** the first three points are met (see the entries below); the memory figures still need the load test.

## [2026-12-03] Open items after the web app
Known limitations that are accepted for now.

- Closed by plan 4a (2026-12-03): the super admin changes their password at `/admin/account`.
- The dashboard shows and edits only the next 200 dates of a tour, and says so.
- There is no way in the web app to erase a customer, change a business's time zone or currency, or reset a forgotten password.
- Photos stay in Phase 2.

## [2026-12-03] Requests are limited by a sliding window of our own, on Redis
**Context:** The brief names `@fastify/rate-limit`; its README offers no sliding window.
**Choice:** `plugins/limiter.ts` keeps one sorted set per key, counted by one script on Redis's clock, and every key expires with its window. `plugins/limits.ts` applies it per minute; a refusal is 429 `RATE_LIMITED` with `Retry-After`. `/api/health` and `/api/ready` are never counted.

| Counted by | Requests | Default | Without Redis |
|---|---|---|---|
| Address | every `/api` request | 300 | allowed |
| Address, per route | sign-in, password change | 10 | refused, 503 |
| Account | password change | 10 | refused, 503 |
| Address, per route | session refresh, adding staff | 10 | allowed |
| Address | public booking and question together | 10 | allowed |
| Business, public forms | its public booking and question, from every address | 600 | allowed |
| Business, members | its signed-in tenant routes | 600 | allowed |

"Address" means an IPv4 address, or the 64-bit network of an IPv6 one. A new route is counted by address without doing anything; a route that checks a password or writes for the public says so with `config: { limit }`. The API waits up to 2 s for Redis before it listens, so that the first requests are counted.
**Alternatives considered:** The plugin, alone or beside our own; limiting in the process; refusing everything without Redis.
**Trade-offs accepted:** About a hundred lines of ours. A refused try is not counted, so a caller who keeps trying gets one through whenever one leaves the window. While Redis is away the public forms are unlimited.
**Revisit when:** the k6 run (its one address needs raised limits), or a business reaches its public limit with real visitors.

## [2026-12-03] The key of a resent request is stored on the row it made
**Context:** After an answer that never arrived, a visitor has to be able to send again without booking twice. The brief lists idempotency keys under Redis.
**Choice:** An optional `Idempotency-Key` (a UUID) on public booking and inquiry, kept in `Booking.idempotencyKey` and `Inquiry.idempotencyKey`, unique per business, written in the same transaction. The same details are answered as before and write nothing, even once the date is full or passed; other details are 422. The web app keeps one key for a tour's booking form until it hears success, whatever time is chosen meanwhile, so after a lost answer another time is refused rather than booked as well.
**Alternatives considered:** Redis (lost on a restart, and written apart from the booking).
**Trade-offs accepted:** One column and one index on each table. The web app keeps its key in memory only: after a reload the same details are a new request.
**Revisit when:** payments need keys of their own (Phase 2).

## [2026-12-03] The web server names the visitor, and the storefront reads nothing ahead
**Context:** Public pages are read by the web server. Next also read every link in view ahead: measured on the local stack at the default limits, one booking cost the API 96 requests and the visitor was refused 63 times during a booking and a few calendar clicks.
**Choice:** Caddy and the web container have fixed addresses, the only ones in `TRUST_PROXY`; the web server passes on the last entry of `X-Forwarded-For` (`lib/visitor.ts`). Storefront links use `components/storefront/link.tsx`, which turns prefetching off. Measured after: 14 requests for a booking, 30 for ten calendar clicks, no refusal.
**Alternatives considered:** Higher limits (the cost stays); prefetching on hover (more code for a pointer-only gain).
**Trade-offs accepted:** A click waits for the server behind the loading screen.
**Revisit when:** public pages can be cached.

## [2026-12-03] Open items after the protections
Known limitations that are accepted for now.

- Closed on 2026-12-03: what a business's public limit counts (see below).
- Sign-in is counted by address, not by account: a count per email would let anyone lock an owner out. Kept on 2026-12-03.
- Must be checked before deploying: whether IPv6 visitors reach Caddy under their own address, or all as Docker's. If as Docker's, they share one allowance, and one of them can use up everybody's sign-ins and bookings. Docker Desktop shows every visitor under its own gateway, so nothing local settles it.
- Sign-in and session refresh allow 10 a minute to everyone behind one address, such as a whole office.
- On the question form, a changed resend is answered in words meant for a booking. Renaming a tour's address between a question and its resend makes the resend count as changed.
- A Redis that is connected but not answering costs a request up to a second for each count. By reading.
- Journeys against a local stack need the raised limits that CI writes.
- No API test sends a forwarded address from a trusted proxy; the Compose setting that names the proxies is tested, and forging was tried on the local stack.

## [2026-12-03] The public catalog is cached in the API, by group and generation
**Context:** Every storefront view read the business and its tours from the database.
**Choice:** `plugins/cache.ts` keeps JSON in one Redis hash for each generation of a group. Groups: `business:<slug>` and `catalog:<tenantId>` (the tour list and each published tour). A service that changes one calls `cache.forget` after its commit, which starts a new generation, so a value read before the change cannot be served after it. Dates, places left and anything signed in are never cached. Taking a booking or question looks the business up in the database. A value stays `CATALOG_CACHE_TTL_SECONDS` (300; 0 turns it off). A generation made by reading lives no longer than that, because anybody can name a business that does not exist; one made by forgetting lives 7 days. The web server still caches nothing.
**Alternatives considered:** Next caching pages (a second place to clear); deleting keys on change (a read in flight would put the old value back); no cache until the load test.
**Trade-offs accepted:** A change made outside the app, or one whose `forget` failed because Redis did, shows up to the TTL late on pages. Redis is asked two or three things before a cached page is served.
**Revisit when:** anything else public is cached, a second API instance runs (it shares the cache as it is), or the k6 run shows misses piling up.

## [2026-12-03] Mail is a row in the outbox, sent by a worker in the API
**Context:** Nobody was told of a booking or a question. A mail service that is down must not lose or delay either.
**Choice:** The transaction that creates a booking or question, or confirms or cancels a booking, writes the `EmailOutbox` rows. `modules/email/worker.ts` claims one at a time by a conditional update, sends through Resend with `fetch` under the key `outbox/<row id>`, retries after 1 min, 5 min, 30 min, 2 h and 12 h, releases a row left claimed for 5 minutes, gives up after 48 hours and deletes settled rows after 30 days. `email.sent` and `email.failed` are audited; claims and retries are not. `RESEND_API_KEY` and `EMAIL_FROM` turn sending on together. Mail to a customer carries nothing they typed.
**Alternatives considered:** Sending during the request; a queue in Redis (lost on restart, and written apart from the booking); Resend's SDK (a dependency for one request).
**Trade-offs accepted:** Rows hold names, addresses and messages until they are deleted, and **while sending is off nothing is deleted**: they stay until it is turned on. Mail older than 48 hours is then dropped. A retried "received" mail can arrive after "confirmed". Resend remembers a key for 24 hours, so a row released and sent again after that could arrive twice.
**Revisit when:** a second API instance runs (the claim already allows it), delivery reports are wanted (Resend webhooks), or a customer asks to be erased: their outbox rows have to go too.

## [2026-12-03] The mail worker reads tenant-owned rows without a scope
**Context:** One worker serves every business.
**Choice:** Besides the places already listed, the queries at the foot of `modules/email/repository.ts` act on all outbox rows. Only `worker.ts` uses them. Everything that serves a request writes mail through `OutboxRepository`, which takes a `TenantScope`. The worker's tests keep their own database, `booking_worker_test`.
**Alternatives considered:** A worker for each business.
**Trade-offs accepted:** Held by review and tests, like the other unscoped queries.
**Revisit when:** Row-Level Security arrives (Phase 3).

## [2026-12-03] Open items after cache and email
Known limitations that are accepted for now.

- Nothing has ever been sent through the real Resend: no check calls it. Send one booking through it, from a verified domain, before relying on mail.
- Anybody can have one "we received your booking request" mail sent to an address of their choosing for each booking they make, within the booking limit. It carries nothing they typed, but it takes places and counts against the sending quota.
- A failed mail is only in the log, the row and the audit trail; no screen shows it.
- The booking transaction now also reads the business and writes two rows while it holds the slot. Measure under the k6 run.

## [2026-12-03] A Redis that goes silent is dropped, and a business is mailed 20 questions an hour
**Context:** Found by the review of cache and email. A frozen Redis keeps its connections, so every storefront request waited out each command: 4 s a request and 7 s a page, measured. And every question queued a mail, so one address could queue 14,400 a day through the one Resend account all businesses share.
**Choice:** `plugins/redis.ts` sets `socketTimeout` 800 ms, under the 1 s `commandTimeout`, so the connection is dropped before the first waiting command gives up, and the cache and the limiter see it as not ready until Redis answers again. Measured with Redis frozen: the first request 1.1 s, the next ones about 10 ms. `modules/inquiries/service.ts` mails no question once a business has been asked more than 20 in the past hour; the question is kept and shown on the dashboard, and the business is sent a notice that some are waiting, at most once an hour (`Tenant.questionNoticeAt`, taken by a conditional update so that questions arriving together send one).
**Alternatives considered:** A pause after a failed command in the cache alone (the limiter would still wait); booking mail ahead of question mail (the quota would still go); a worker that takes businesses in turn.
**Trade-offs accepted:** One reply slower than 800 ms from a healthy Redis drops the connection for a moment: requests then go uncounted, and sign-in is refused until it is back. During a flood a real question is not mailed either: the notice sends the owner to the dashboard to find it. One address can still bring a business to its limit in two minutes. Many businesses flooded at once can still fill the quota, and so can booking requests while places last.
**Revisit when:** the k6 run shows Redis replies near 800 ms, an owner asks why a question was not mailed, or businesses sign themselves up.

## [2026-12-03] A business's public limit counts bookings and questions only
**Context:** Everything under `/api/t/<slug>` shared one count of 600 a minute: about 200 page views for all of a business's visitors, and two addresses at their full rate could hold its storefront at 429.
**Choice:** The user's: only `public-write` routes count against the business, still `RATE_LIMIT_TENANT_PER_MIN` (600). Pages are counted by address (300 a minute) and mostly answered from the cache. The address is counted first, so a refused sender uses up nothing of the business's.
**Alternatives considered:** A higher number for everything (the same two limits, only later); a second setting for reads.
**Trade-offs accepted:** Reads spread over many addresses have no cap for each business, and dates and places left are read from the database every time. Sixty addresses at their full rate can still hold one business's forms at 429.
**Revisit when:** the k6 run shows what reads cost, or one business's traffic slows the others.

## [2026-12-04] Load-test rehearsal on a development computer (not the server)
**Context:** The brief's targets, tried before a server is rented: 1,000 virtual users with think time, p95 under 300 ms for reads and 600 ms for booking writes, errors under 0.1%.
**Measured:** `ops/k6/booking-1000.js`, `VUS=1000 RAMP=2m HOLD=5m`, k6 2.4.0, on a fresh stack with `ops/k6/rehearsal.yml` (all five services share two cores, the memory limits of `docker-compose.yml`) and `limits.env`, email off. A rehearsal on an Apple M5 under Docker Desktop, with k6 on the same computer outside those two cores.

| | p95 | p99 | slowest |
|---|---|---|---|
| reads (pages and catalog) | 76 ms | 177 ms | 1.1 s |
| writes (bookings and questions) | 16 ms | 148 ms | 161 ms |
| dashboard | 23 ms | 50 ms | 63 ms |

74,806 requests in 446 s (168 a second over the whole run, ramp included), none failed; 1,020 visitor bookings and 408 questions taken; of 50 after the last 20 places, 20 booked and none gave up on a busy date; no date oversold; no container restarted.

| container | peak CPU (100% = one core) | peak memory / limit |
|---|---|---|
| web | 114% (87% or more in a quarter of samples) | 227 / 512 MiB |
| api | 112% (at the start, signing in) | 224 / 320 MiB |
| db | 13% | 90 / 1024 MiB |
| caddy | 8% | 85 / 128 MiB |
| redis | 3% | 16 / 384 MiB |

All five together peaked at 166% of the 200% there were. Postgres held at most 15 client connections, the pool's maximum; Redis used at most 4.7 MiB. Sampled every few seconds, so short peaks may be higher.
**What it does not show:** the server. Its two shared virtual cores are slower than these, and rendering pages already took most of the CPU used here, so the same load may well saturate it. Only the run against the real server counts.
**Revisit when:** that run is made. If the web server's CPU is what gives, the entry about Next.js says what was planned: move the storefront only.

## [2026-12-04] The server pulls releases; backups are encrypted before they leave it
**Context:** A 4 GB server should not build, and a backup holds every customer's data.
**Choice:** The user's, by approving plan 5: a pushed `release-N` tag makes GitHub build the images into its registry, and Compose pulls them by `IMAGE_PREFIX` and `IMAGE_TAG`; going back is the previous tag. A backup is a `pg_dump` encrypted with age for a public key, so the server cannot read what it stored; the private key stays on the user's computer, where the monthly restore check runs. Backups older than 14 days are deleted, and only after a new one is stored. A real restore goes into a new database that is then swapped in by name. No `AAAA` record until a visitor over IPv6 is shown to be counted as themselves.
**Alternatives considered:** Building on the server (memory); copying images over SSH (no record of what runs); unencrypted backups or server-side encryption (the storage keys would be enough to read them); restoring over the live database (nothing left if it fails half way).
**Trade-offs accepted:** A lost private key loses every backup. Nothing alerts anyone when a backup fails. An erased customer stays in backups for up to 14 days.
**Revisit when:** a second server, or a recovery point shorter than a day, is wanted.

## [2026-12-04] Open items after operations
Known limitations that are accepted for now.

- The API, the backup and the restore check all use the Postgres superuser. Give the application and the backup roles of their own (`pg_read_all_data` for the backup) before real customers.
- A backup carries no proof of who made it, and the server's storage key can replace or delete every backup. After a break-in, restore only a backup that can be vouched for; the provider's server backups are the other copy. Versioning on the bucket would keep replaced ones.
- A rollback is safe only after migrations that add tables, nullable or defaulted columns, or indexes. A restore loses every booking made after its backup.
- A real restore that fails leaves the site stopped and a `restored` database behind; the guide does not say how to clear it.
- After an API restart one mail may be sent before Resend's last "busy" answer has run out.
- Nothing alerts anyone when a backup or the site fails.

## [2026-12-04] A simulated server instead of a rented one
**Context:** The project is a public showcase and will not go live. Its claims should be ones a reader can rerun.
**Choice:** `ops/sim/` builds a privileged Ubuntu 24.04 container with `systemd` and its own Docker, held to 2 processors and 4 GB, deploys to it by the blocks of `docs/DEPLOY.md` over SSH, and tests it from outside over `https`. A registry and an S3 server stand in for GitHub's and the bucket. Replaces Part B of the plan of 2026-12-03.
**Alternatives considered:** A virtual machine (closer to a server, but a new tool); only the application's containers with limits (leaves the guide's server setup untested).
**Trade-offs accepted:** A privileged container while it runs; no swap file, provider firewall, DNS or public certificate; nothing learned about a rented server's speed; not run in CI.
**Measured (Apple M5, 2 of its cores and 4 GB for the server, k6 on the same computer, 1,000 users, https):** reads p95 60 ms, writes p95 17 ms, 74,916 requests, none failed, 20 of the last 20 places booked; all 82 checks passed. Replaces the plain-http rehearsal above as the figure to quote.
**Revisit when:** a real server is rented.


## [2026-12-05] Photos: signed uploads with AWS's S3 client, public objects, a key of their own
**Context:** Phase 2 tour photos (plan 2a); no real bucket is ever used.
**Choice:** The API signs a PUT link (10 minutes, type and size signed, public-read in the signed query) for a key it chooses, and checks the stored object before a photo counts. Photos are public and browsers read them straight from `MEDIA_BASE_URL`; the web server neither resizes nor stores them. Requests go through `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner`, pinned at 3.1180.0: the newest release was younger than pnpm's minimum release age, and installing it made pnpm write an exclusion list that would weaken that guard. Photos have their own `PHOTOS_*` key, never the backup key, because the API faces the internet. rclone's S3 server stands in for Spaces in tests, CI and the simulation, with a second rclone server reading the same folder without keys.
**Alternatives considered:** Signing requests with `node:crypto` (security code to get exactly right); proxying uploads through the API (memory and bandwidth on a 4 GB server); resizing through Next (CPU on the web server under load); one key for photos and backups.
**Trade-offs accepted:** About 3.4 MB of SDK. Phones get the full-size file (5 MB cap). The stand-in is checked to refuse a body larger, or of another type, than signed; Spaces itself is not tested.
**Revisit when:** images need resizing, or the SDK has an advisory.


## [2026-12-05] Payments: Stripe Connect with v1 accounts, direct charges, one small interface
**Context:** Phase 2 payments (plan 2b); everything in Stripe's test mode, the project never goes live.
**Choice:** Each business connects its own Stripe account, created through the v1 Accounts API with controller properties (full Stripe dashboard, the business pays Stripe's fees, Stripe carries losses and collects requirements: what a "Standard" account was). Checkout Sessions, payments and refunds are made on that account (direct charges); the platform adds an application fee only when `PLATFORM_FEE_BPS` is above 0. All Stripe calls go through `apps/api/src/plugins/stripe.ts` (`stripe` 23.2.0, API version 2026-11-18.endive); live keys are refused at startup. A stand-in (`ops/stripe-standin/`) answers those calls and signs webhooks for tests, CI and the simulation.
**Alternatives considered:** Accounts v2 (Stripe's docs: charges_enabled still needs v1, and v2 account events are thin events needing a second destination and another verification); one platform account taking every payment (rejected in the design); stripe-mock (no Checkout page, no webhooks, no state).
**Trade-offs accepted:** v1 accounts may need moving to v2 one day. The stand-in is checked against the SDK's requests, not against Stripe itself; the run against Stripe's test mode is done by hand, once.
**Revisit when:** Stripe retires v1 accounts for Connect, or the project goes live.


## [2026-12-06] Payments: what the run against Stripe's test mode settled
**Context:** The by-hand run of Phase 2 payments (`docs/TESTING.md`, "Stripe test mode, by hand") and the whole-branch review.
**Choice:** (1) The API's floor for asking for payment stays at 50 cents (`MIN_CHARGE_CENTS`); totals under it are requested as before, without payment. Stripe's own minimum depends on the connected account's country (AED 2.00 for the United Arab Emirates), so a total above 50 cents can still be refused: the visitor is told "This business cannot take payment right now" and Stripe's words are only logged. (2) Accounts are still created with v1; the dashboard setting "Accounts v1 support" has to be on, and the deploy guide says so. (3) The webhook is not exempt from request limits: it has its own bucket (`stripe:<ip>`, 300 a minute) and a 256 KiB body limit, because unlimited unauthenticated calls each hashing a large body could tie up a 2-core server; a refused event is sent again by Stripe. This departs from the design, which left the webhook out of limits. (4) A hold whose session Stripe will not read is released by the sweep once past its time, so places never wait for ever and one such row cannot stop the sweep's round for every business.
**Alternatives considered:** A per-country minimum table in the API (Stripe changes minimums and the table would go stale); a higher global floor (blocks cheap tours where Stripe accepts them); exempting the webhook from limits (rejected, as above).
**Trade-offs accepted:** A business in a country with a higher minimum learns of it from refused bookings, not from a check when it connects. The sweep's release of an unreadable session means a payment that still turns up goes through the late-refund path.
**Revisit when:** Stripe retires v1 accounts for Connect, or a business reports refused checkouts above 50 cents (then read the minimum from the account and refuse the price when a tour is saved).


## [2026-12-08] Dashboard filters: in the address, days in the business's zone, no new index
**Context:** Phase 2 filters (plan 2c): bookings by departure day, tour and payment state; questions by tour and day asked.
**Choice:** The choice lives in the page's address (bookmarkable, sendable to staff) and is validated by the shared schemas; what the address names that is invalid is dropped by the page, never shown as an error, and refused with 400 by the API. A day means that day in the business's own time zone (`dayRange` in `slots/zone.ts`, both ends included). "No payment" is a booking with no payment row; an expired payment's booking is found by its cancelled status. The text search stays a separate POST and is not combined with the filters, because a name or an email does not belong in an address. No index was added: read with `EXPLAIN` on 60,000 bookings and 20,000 questions, the slowest filtered query took under 1 ms (see `docs/TESTING.md`, "Filters").
**Alternatives considered:** Filters in component state (cannot be bookmarked); days as UTC dates (a departure at 01:00 on the 2nd in Dubai would be listed on the 1st); a combined search and filter (puts customers' names into addresses, logs and history); an index on questions by tour now (a write cost for a case that takes 0.9 ms).
**Trade-offs accepted:** A questions list narrowed to a tour with no questions reads every question of every business (a sequential scan), which grows with the platform. A choice made twice within one rendering is lost, because each change builds on the address as last drawn; no person is quick enough to see it.
**Revisit when:** the questions of all businesses reach hundreds of thousands (add `(tenantId, packageId, createdAt)` on questions), or the bookings list is read with a cold cache under load.

