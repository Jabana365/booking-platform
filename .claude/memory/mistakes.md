# Mistakes — Root Cause Log

**Read before solving any bug. Append after any non-trivial fix.**

```
## [YYYY-MM-DD] Short title
**Symptom:** what looked wrong
**Root cause:** the actual reason (not the surface)
**Fix:** what worked (file:line)
**Prevention:** rule to follow going forward
```

---

## Seeded — known pitfalls of this stack (treat as already learned)

## [Seeded] Installing `prisma@latest` pulls the 8.0 release candidate
**Symptom:** `pnpm add prisma` installs `8.0.0-rc.*`; client and CLI versions disagree or APIs differ from this project's code.
**Root cause:** On 2026-12-02 the npm `latest` dist-tag for `prisma` is an RC; stable is the 7.x line.
**Fix:** Pin `prisma` and `@prisma/client` to the same exact 7.x version (7.10.1 at bootstrap) plus `@prisma/adapter-pg`.
**Prevention:** Exact versions for Prisma packages, upgraded together, never via a bare `@latest`.

## [Seeded] Rate limits behave as one global bucket (or are bypassable) behind Caddy
**Symptom:** Every client shares one limit, or `X-Forwarded-For` spoofing evades limits.
**Root cause:** Fastify sees the proxy IP unless `trustProxy` is set; `trustProxy: true` trusts any client-supplied header.
**Fix:** Set `trustProxy` to the Caddy Docker network CIDR only (`TRUST_PROXY` env); test with a spoofed header.
**Prevention:** Rate-limit tests must send through the same proxy setting used in production.

## [Seeded] SameSite=Strict cookies make cross-site entry look logged out
**Symptom:** Clicking a dashboard link in an email or after a Stripe redirect shows the login page even though the session is valid.
**Root cause:** Strict cookies are not sent on cross-site top-level navigations.
**Fix:** On first load, client-side session check that calls `/api/auth/refresh` (same-site request) before redirecting to login.
**Prevention:** Don't loosen to Lax to "fix" this; record any change in `decisions.md`.

## [Seeded] Two tabs refreshing at once log the user out
**Symptom:** Random logouts when two tabs or two parallel requests refresh the same token.
**Root cause:** Rotation invalidates the old refresh token; the second request presents it and trips reuse detection, revoking the family.
**Fix:** Short grace window (`REFRESH_REUSE_GRACE_SECONDS`) where a just-rotated token is tolerated, and a single in-flight refresh on the client.
**Prevention:** Keep a test for concurrent refresh alongside the reuse-detection test.

## [Seeded] Redis eviction silently removes rate-limit or idempotency keys
**Symptom:** Limits stop applying or duplicate bookings appear under memory pressure.
**Root cause:** `allkeys-lru` evicts any key, including counters that protect the system.
**Fix:** `maxmemory-policy volatile-lru`, and every key written with a TTL.
**Prevention:** A helper or lint rule that refuses `SET` without `EX`.

## [Seeded] Next.js caches authenticated data or serves a stale storefront
**Symptom:** One user sees another's data, or an owner's change doesn't show on `/t/<slug>`.
**Root cause:** The web server keeps a response it should not, or a change to the catalog misses `cache.forget` in the API.
**Fix:** Server reads send `cache: 'no-store'` and the web server caches nothing; the only cache is the API's (`plugins/cache.ts`).
**Prevention:** Every change to the public catalog calls `cache.forget`, covered by a test.

## [Seeded] Prisma `update` vs `updateMany` in optimistic locking
**Symptom:** Overselling under concurrency, or an unhandled exception on a lost race.
**Root cause:** `update` with a non-unique where throws or ignores the version; the lost-race signal is `updateMany`'s `count`, which must be checked.
**Fix:** Use `updateMany({ where: { id, tenantId, version } })` and retry when `count !== 1`.
**Prevention:** The double-booking concurrency test must run in CI and may not be skipped.

## [Seeded] `argon2` fails to install or run in the Docker image
**Symptom:** `Cannot find module` / native binding errors at container start.
**Root cause:** Native module built or installed for a different libc/architecture than the runtime image (Alpine/musl vs glibc, or builder vs runtime stage).
**Fix:** Use the same Debian-slim base in builder and runtime; install production deps in the final image; don't copy `node_modules` across different architectures.
**Prevention:** CI builds the production image and runs a hash/verify smoke test.

## [2026-12-02] Graceful shutdown took 70 s with one request in flight
**Symptom:** `app.close()` did not resolve for the 72 s keep-alive timeout; Docker would have killed the process first.
**Root cause:** Node's `server.close()` only drops connections that are idle when it is called. A request finishing afterwards leaves an idle keep-alive connection open.
**Fix:** Sweep `server.closeIdleConnections()` while closing (`apps/api/src/shutdown.ts`).
**Prevention:** Keep the in-flight shutdown test; test shutdown with a real socket, not `inject()`.

## [2026-12-02] Caddy's zstd never applied to pages
**Symptom:** Responses through Caddy were gzip although the client offered zstd.
**Root cause:** The Next standalone server compresses by default, and Caddy passes encoded responses through.
**Fix:** `compress: false` in `apps/web/next.config.ts`.
**Prevention:** Check `content-encoding` through the proxy, not just that a response is compressed.

## [2026-12-02] pnpm refuses new dependencies with build scripts
**Symptom:** `ERR_PNPM_IGNORED_BUILDS` when adding a package.
**Root cause:** pnpm blocks install scripts unless the package is listed.
**Fix:** Add it to `allowBuilds` in `pnpm-workspace.yaml` after checking what the script does.
**Prevention:** Review each new entry in code review.

## [2026-12-02] Bash guard hook blocks commands that only mention blocked commands
**Symptom:** Writing a Dockerfile or docs through a shell heredoc is blocked.
**Root cause:** The hook matches text anywhere in the command, including file content.
**Fix:** Write such files with the file editing tools.
**Prevention:** Do not weaken the hook for this.

## [2026-12-02] Composite tenant keys still let an UPDATE move rows across tenants
**Symptom:** Changing a package's `tenantId` succeeded and carried its slots and bookings, with customer data, to the other tenant.
**Root cause:** Prisma defaults relations to `onUpdate: Cascade`.
**Fix:** `onUpdate: Restrict` on every relation (migration `restrict_key_updates`).
**Prevention:** Set `onUpdate` explicitly on new relations; test updates across tenants, not only inserts.

## [2026-12-02] Docker Compose reads a trailing comment as the value of an empty variable
**Symptom:** An unfilled copy of `.env.example` passed Compose's required checks, with the comment text as the database password.
**Root cause:** For `NAME=      # text`, Compose keeps `# text` as the value; Node's `loadEnvFile` reads it as empty.
**Fix:** Comments for empty variables sit on their own line; `env.test.ts` enforces it.
**Prevention:** Test env templates with the tool that consumes them.

## [2026-12-02] A login in flight survived the revocation of all sessions
**Symptom:** A login answered 200 while a password change, disable or suspension was committing, and its session would work again on reactivation or outlive the old password.
**Root cause:** The account was verified outside the transaction, and revoking only sees token rows already committed. Nothing made either side wait for the other.
**Fix:** `holdAccount` writes the user row conditionally first (`apps/api/src/modules/auth/service.ts`); every revoke-all writes the user row before the tokens.
**Prevention:** Keep that order for any new way to create or revoke sessions, and prove it with a held-transaction test (`whileUncommitted` in `apps/api/test/helpers.ts`).

## [2026-12-02] Prisma drops a filter whose value is undefined
**Symptom:** A signed access token without a session id matched any live session of the user.
**Root cause:** `where: { familyId: undefined }` means no condition at all, not "no match".
**Fix:** The JWT verifier requires `sub`, `sid` and `exp` (`apps/api/src/plugins/auth.ts`).
**Prevention:** Never build a filter, and above all a `TenantContext`, from a value that can be undefined.

## [2026-12-02] A stored offset meant opposite things to JavaScript and PostgreSQL
**Symptom:** With time zone `+04:00`, 12:00Z was 16:00 in JavaScript and 08:00 from `AT TIME ZONE`.
**Root cause:** The schema accepted whatever `Intl.DateTimeFormat` accepts and stored it as typed. PostgreSQL reads an offset string with the POSIX sign.
**Fix:** Only `UTC` or `Area/Location` names, capitalised by `Temporal` (`packages/shared/src/tenants.ts`).
**Prevention:** Check a value that two systems interpret against both of them.

## [2026-12-02] Tests that passed before the code existed
**Symptom:** New tests were green on a missing function or route.
**Root cause:** `toThrow()` accepts the "is not a function" error, and a missing route answers 404 like a missing record.
**Fix:** Assert the message the code under test gives.
**Prevention:** Watch each new test fail, and for the expected reason.

## [2026-12-02] Piping a check hid its failure
**Symptom:** A commit was made although three tests failed.
**Root cause:** `check | tail && git commit` takes the exit status of `tail`.
**Fix:** The unpushed commit was corrected and amended.
**Prevention:** Chain a commit to the check itself, or set `pipefail`.

## [2026-12-03] Prisma leaves LIKE wildcards in a text filter
**Symptom:** Searching for `0%` also found a name that merely contained `0`.
**Root cause:** `contains` and `startsWith` put the text into `LIKE` or `ILIKE` as it is.
**Fix:** `literally` in `apps/api/src/modules/bookings/repository.ts` escapes `\`, `%` and `_`.
**Prevention:** Escape any text a user types before a Prisma text filter, and test it against a decoy that only a wildcard would match.

## [2026-12-03] A stuck action bar hid the message about its own failure
**Symptom:** On a phone, a refused booking seemed to do nothing: the message was under the bar with the send button.
**Root cause:** The message sat in the form below a `position: sticky` bar, which covers what follows it.
**Fix:** The message moved inside the bar (`apps/web/components/storefront/booking-form.tsx`).
**Prevention:** Put what answers a button where the button is, and look at the failure on a 375 px screenshot.

## [2026-12-03] A segment's error screen does not cover its own layout
**Symptom:** With the API stopped, every storefront address showed Next's bare "This page couldn't load".
**Root cause:** `app/t/[tenantSlug]/error.tsx` covers the pages below the layout beside it, not that layout, and the layout is what reads the business.
**Fix:** `apps/web/app/t/error.tsx`, one segment higher, shows the same screen.
**Prevention:** For each request a layout makes, stop the service behind it and look at the screen on a production build. No automated test covers this: the journeys cannot stop the API.

## [2026-12-03] Prefetched links spent the visitor's allowance
**Symptom:** With the new limits, a visitor who booked and then looked through the calendar was shown an error: the API had answered 429.
**Root cause:** Next reads links in view ahead. A tour page has a link for every open day, and each read ran the layout and the page title, two API requests each: about ninety per view.
**Fix:** Storefront links turn prefetching off (`apps/web/components/storefront/link.tsx`); a journey fails if any page reads ahead.
**Prevention:** Before setting a limit, count in the API log what one real visit costs on a production build.

## [2026-12-03] A frozen Redis looked connected
**Symptom:** With Redis frozen, each storefront request took 4 s, though a stopped Redis cost nothing.
**Root cause:** The fast path asked only whether the connection was ready. A frozen process keeps it ready, so every command waited out `commandTimeout`.
**Fix:** `socketTimeout` in `apps/api/src/plugins/redis.ts`, shorter than `commandTimeout`: at the same length the command gave up first and the next one still found the connection ready.
**Prevention:** Test a dependency that is silent, not only one that is gone (`apps/api/test/redis.test.ts`; `docker compose pause`).

## [2026-12-04] rclone tried to create the bucket on every upload
**Symptom:** None locally: the backup check used a directory as the store. With a key limited to one bucket, as the deploy guide asks, every upload would have been refused.
**Root cause:** rclone's S3 backend creates the bucket before uploading unless told not to.
**Fix:** `RCLONE_CONFIG_SPACES_NO_CHECK_BUCKET` on the `backup` service.
**Prevention:** `ops/test-backup.sh` also backs up through the server's own settings to an S3 store (`rclone serve s3`) and looks at the requests sent.

## [2026-12-04] Caddy spent most of a processor reclaiming memory under load
**Symptom:** On the simulated server, 1,000 users over https missed the read target (p95 546 ms, and 2,829 ms in a second run) with both processors full. Caddy took 73 to 81% of one, against 8% in the earlier rehearsal over plain http.
**Root cause:** Caddy sets Go's memory target from its container's limit when it starts (`GOMEMLIMIT`, 90%): about 115 MB under the 128 MB limit. The https connections of 1,000 users need about 180 to 210 MB, which a Go program answers by collecting garbage almost without pause (inferred from the processor use, not profiled), and the container swapped. Raising the limit of the running container changed nothing, because the target is read at the start.
**Fix:** `mem_limit: 256m` for `caddy`. Same load over https on a new simulated server (Apple M5, 2 cores, 4 GB): reads p95 59 ms, Caddy 6% of one processor, peak 208 MB, limit never reached.
**Prevention:** Measure load over https, as the server runs. After changing a memory limit, recreate the container before measuring.

## [2026-12-04] The usual limits refused whatever came right after a raised-limit step
**Symptom:** In the simulation, the backup step stopped with `GET /api/auth/csrf answered 429` when it ran straight after the browser journeys.
**Root cause:** The sliding window lives in Redis and outlasts the API's restart: what was sent while the limits were raised stays counted for a minute, and the usual limits then count it.
**Fix:** `ops/sim/run.mjs` waits 61 s after putting the limits back.
**Prevention:** After lowering a limit, wait a window before judging a refusal. Run the steps of a script in the order `all` runs them, not only one at a time.

## [2026-12-04] The first release failed to upload with `unknown blob`
**Symptom:** The "Release images" workflow built all four images, then `docker compose --profile tools push` ended with `unknown blob` about 20 s in.
**Root cause:** Not established. The log names neither the image nor the layer; images that share base layers were being uploaded at the same time.
**Fix:** An unchanged rerun of the failed job succeeded.
**Prevention:** If it happens again, push the images one at a time in `.github/workflows/release.yml`, which also names the one that fails.
