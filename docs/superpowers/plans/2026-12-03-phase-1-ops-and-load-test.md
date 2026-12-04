# Phase 1 Operations and Load Test (Plan 5) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The platform can be put on one server, backed up and restored, and shown under 1,000 virtual users to meet the brief's targets; Phase 1 is then merged and tagged.

**Architecture:** GitHub builds the images for a release tag and the server only pulls them. A small tools container dumps Postgres, encrypts the dump for a key the server does not hold, and uploads it. One k6 script makes its own businesses and drives visitors, owners and a rush on one nearly full date. Part A is built and rehearsed on the author's computer; Part B needs a rented server.

**Tech Stack:** Plan 4b stack. New tools, none of them app dependencies: `age` and `rclone` (in the backup image), k6 (load test only), GitHub Container Registry.

**Spec:** `docs/BRIEF.md` (Phase 1 item 6, load-test targets, risks). Also read `CLAUDE.md`, `.claude/agents/{devops,qa-testing,security-gate}.md`, `.claude/memory/{decisions,mistakes}.md`. Builds on plan 4b.

## Choices for you to check

Each is my recommendation; say if you want otherwise before building.

| Choice | Recommended | Instead |
|---|---|---|
| Where images are built | GitHub builds them when you push a `release-N` tag and publishes them to GitHub's registry; make the packages public, as the code already is and the images hold no secret | Build on your computer for the server's processor (slow, under emulation) and copy them over |
| Backups | Encrypted with a public key; the private key stays with you and never goes to the server. **Lose that key and the backups are useless** | Unencrypted dumps: simpler, but a leaked storage key hands over every customer |
| IPv6 | No `AAAA` DNS record at first (see Task 7) | Turn on IPv6 in Docker and check what address the API sees |
| Load generator (decide in Part B) | A second small server in the same region, deleted afterwards | Your computer: free, but its distance to the server is added to every measured time |

## Global Constraints

- TypeScript strict; no `any`, no `@ts-ignore`. No new app dependencies. No runtime raw SQL.
- Targets, from the brief: 1,000 virtual users with think time, about 100–300 requests a second, mostly cached public reads; p95 < 300 ms for reads, p95 < 600 ms for booking writes, errors < 0.1%.
- Nothing is built on the server. Migrations are an explicit step, never run on container start.
- Secrets come from environment variables only. No server address, domain, bucket name, key or real e-mail address in any commit or doc: use `example.com` and `<owner>`.
- Email stays off (`RESEND_API_KEY`, `EMAIL_FROM` unset) on any stack under load. Tests never call Resend.
- A measured figure is written down only with the machine it was measured on. The README gets figures from the real server only.
- Ask before downloading anything (k6, `age`, images), naming it, its source and size.
- On the server, anything that deletes data is confirmed with the user at that moment.
- Branch `phase-1-mvp`, already pushed: add commits, never rewrite pushed ones. Commit only after the user approves this plan's commit list. The user runs `git push`, pushes tags, opens and merges the pull request.

## Review Focus

1. A backup that fails part way (unreachable storage, bad recipient key, full disk): the run exits non-zero, says why without a secret, and deletes no older backup (Task 3).
2. A restore with the wrong key or a cut-off file: it fails clearly and the live database is untouched (Task 3).
3. A load test whose requests are refused (limits not raised) or whose rush oversells: the run fails, not passes with fast refusals (Task 4).
4. Resend answering "too many requests" for hours: bookings carry on, no mail is given up for that reason before 48 hours, and Resend is not asked again early (Task 1).
5. A release that fails its health check on the server: the guide's rollback brings the previous one back, with the database as it was (Tasks 2, 6, 7).

## File Structure

```
apps/api/src/modules/email/{sender,worker}.ts   pacing
docker-compose.yml  .env.example                 image names, HTTP/3, stop time, backup service
.github/workflows/{release.yml (new),ci.yml}     release images; backup check and load smoke
ops/backup.Dockerfile  ops/backup-pg.sh  ops/restore-check.sh  ops/test-backup.sh   (new)
ops/k6/booking-1000.js  ops/k6/limits.env  ops/k6/rehearsal.yml                     (new)
docs/DEPLOY.md (new)  .claude/skills/deploy/SKILL.md  .claude/agents/{backend-api,frontend,security-gate,devops}.md
```

---

## Part A: build and rehearse (no server)

### Task 1: Send mail no faster than Resend takes it

**Files:** Modify `apps/api/src/modules/email/{sender,worker}.ts`, `apps/api/test/email-worker.test.ts`.

**Interfaces (Produces):**
- A failed `SendResult` may carry `busyForMs?: number`. Set on every 429: from `Retry-After` when it is a whole number of seconds; else 1 hour for `daily_quota_exceeded` and `monthly_quota_exceeded`, 1 minute otherwise. Held between 1 second and 1 hour.
- The worker, on `busyForMs`: the mail goes back to `PENDING` with `attempts` unchanged and `nextAttemptAt = now + busyForMs`; no other mail is sent until then (tidying goes on). The 48-hour expiry still ends it.
- Sends within a run are 500 ms apart: `createEmailWorker({ …, pause?: (ms: number) => Promise<void> })`. `stop()` does not wait out a pause.

- [ ] **Step 1:** Failing tests; take 429 out of the table of failures that count a try:

```ts
// 429 with retry-after: 7 and three due mails -> one request; that row PENDING, attempts 0, due in 7 s
// 6.999 s later nothing is asked; at 7 s sending goes on
// daily_quota_exceeded without the header -> 1 hour; rate_limit_exceeded without it -> 1 minute
// retry-after of 999999, 0, or a date -> held within 1 s and 1 h, or the default
// three due mails -> pauses of 500 between them, none before the first or after the last
// stop() during a pause resolves without another send
// a mail refused with 429 for 49 hours ends FAILED 'expired'
```

- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Suite, typecheck, lint → pass.
- [ ] **Step 5:** Commit `fix(api): send mail no faster than Resend takes it`.

### Task 2: Images a server can pull

**Files:** Modify `docker-compose.yml`, `.env.example`; create `.github/workflows/release.yml`.

**Interfaces (Produces):**
- `web`, `api`, `migrate` and `seed` are named `${IMAGE_PREFIX:-}booking-<web|api|migrate>:${IMAGE_TAG:-latest}`; with neither set, local builds behave as now. Task 3's `booking-backup` follows the same pattern.
- Caddy also publishes `443:443/udp` (it already offers HTTP/3). `api` gets `stop_grace_period: 15s`, longer than the 10 s shutdown deadline.
- `release.yml`: on a pushed tag `release-*`; `permissions: contents: read, packages: write`; logs in to `ghcr.io` with `GITHUB_TOKEN`; builds with `IMAGE_PREFIX=ghcr.io/<owner in lower case>/` and `IMAGE_TAG=<tag>`; pushes every `booking-*` image. linux/amd64.

- [ ] **Step 1:** Make the changes.
- [ ] **Step 2:** `docker compose config --images` with nothing set → the local names; with `IMAGE_PREFIX=ghcr.io/example/ IMAGE_TAG=release-0` → all prefixed and tagged.
- [ ] **Step 3:** `pnpm test` (the Compose settings test) and a local `docker compose up -d --wait` → healthy. The workflow itself first runs in Task 7; say so in the commit body.
- [ ] **Step 4:** Commit `feat(infra): publish images for a release tag`.

### Task 3: Backups, and proof that one restores

**Files:** Create `ops/backup.Dockerfile`, `ops/backup-pg.sh`, `ops/restore-check.sh`, `ops/test-backup.sh`; modify `docker-compose.yml`, `.env.example`, `.github/workflows/{ci,release}.yml`.

**Interfaces (Produces):**
- Image `booking-backup`: `postgres:16-alpine` plus `age` and `rclone`, holding both scripts. Service `backup` (profile `tools`, memory 256m) on `data` and on a new network `out` that reaches the internet.
- Settings: `BACKUP_REMOTE` (an rclone path; default `spaces:<BACKUP_SPACES_BUCKET>/pg`), `BACKUP_AGE_RECIPIENT`, `BACKUP_RETENTION_DAYS` (default 14, at least 1), and the `spaces` remote made from `SPACES_KEY`, `SPACES_SECRET`, `SPACES_ENDPOINT` with provider `DigitalOcean`.
- `backup-pg.sh`: `pg_dump -Fc` → `pg_restore --list` on it → `age -r` → upload as `booking-<UTC yyyymmddThhmmssZ>.dump.age` → compare the stored size → only then delete backups older than the retention → print `backup ok <name> <bytes>`. Any failure: non-zero, nothing deleted. A missing setting is named, never printed.
- `restore-check.sh <name|latest>`, private key mounted at `/key`: downloads, decrypts, restores into a database named `restore_check` (dropped and made anew; it refuses if `PGDATABASE` is that name), prints rows per table, non-zero on any failure.
- `ops/test-backup.sh`, against a running local stack: makes a throwaway key pair, uses a directory as the remote.

- [ ] **Step 1:** `test-backup.sh` first:

```
a backup appears, encrypted (no "PGDMP" at its start)
restore-check latest -> row counts of Tenant, Booking, Inquiry, AuditLog equal the live ones
a file dated 15 days ago is gone after a good run; one dated 13 days ago stays
unreachable remote -> non-zero, the old files all still there
no BACKUP_AGE_RECIPIENT -> non-zero, the name in the output
wrong private key, and a cut-off file -> restore-check non-zero, live counts unchanged
no output holds the database password or a key
```

- [ ] **Step 2:** Run → FAIL (no image).
- [ ] **Step 3:** Image, scripts, service; release workflow pushes it.
- [ ] **Step 4:** `ops/test-backup.sh` → passes; add it to CI's `stack` job after the journeys; `pnpm test` → pass.
- [ ] **Step 5:** Commit `feat(ops): back up the database and check that it restores`.

### Task 4: The load test

**Files:** Create `ops/k6/{booking-1000.js,limits.env,rehearsal.yml}`; modify `.github/workflows/ci.yml`.

**Interfaces (Produces):**
- Settings: `BASE_URL` (required, no default), `SUPERADMIN_EMAIL`, `SUPERADMIN_BOOTSTRAP_PASSWORD`; `VUS` 1000, `RAMP` 2m, `HOLD` 5m.
- `setup()`: signs in as the platform admin; makes 5 businesses `load-<run>-<n>`, each with an owner and 4 published tours with a date every day for 60 days (capacity 500), and one extra date of capacity 20. Fails the run at once on any refusal.
- Scenario `visitors` (ramping to `VUS`, think 3–9 s): storefront page, tour page, tour page for one date; half also read `/api/t/<slug>/packages`; 5% take a booking (CSRF token, `Idempotency-Key`), 2% ask a question. Reads tagged `kind:read`, writes `kind:write`.
- Scenario `owners` (5 users, every 30 s): read the bookings list and counts, confirm one waiting booking. Tagged `kind:dashboard`.
- Scenario `rush` (50 users, once each, halfway through `HOLD`): all book the date of 20. 409 is expected there. Counters `rush_booked` (201) and `rush_gave_up` (409 "This slot is busy").
- Thresholds: `http_req_duration{kind:read}` p(95)<300; `{kind:write}` p(95)<600; `http_req_failed` rate<0.001; `rush_booked` count>0 and count<=20; `checks` rate>0.999. `teardown()` reads the date of 20 as its owner and fails if more than 20 places are taken.
- `handleSummary` writes JSON under `ops/k6/results/` (ignored by git).
- Cookies are carried by hand: they are marked Secure, and a rehearsal runs over plain http.
- `limits.env` raises the four `RATE_LIMIT_*` to 1000000; used as `docker compose --env-file .env --env-file ops/k6/limits.env up -d api`, undone by a plain `up -d api`. `rehearsal.yml` pins every service to `cpuset: "0,1"`.
- CI `stack` job: a smoke run (`VUS=2 RAMP=5s HOLD=20s`) with the `grafana/k6` image pinned to a version, p95 thresholds reported but not enforced there.

- [ ] **Step 1:** Ask to download k6; write the script.
- [ ] **Step 2:** Smoke run against the local stack **without** raised limits and a lower `RATE_LIMIT_IP_PER_MIN` → the run FAILS (Review Focus 3).
- [ ] **Step 3:** Smoke run with `limits.env` → passes, `rush_booked` 20, nothing oversold.
- [ ] **Step 4:** Commit `test(ops): add the 1,000-user load test`.

### Task 5: Rehearsal on this computer

**Files:** Modify `.claude/memory/decisions.md` (and `mistakes.md` if something broke).

- [ ] **Step 1:** Fresh throwaway stack with `rehearsal.yml` and `limits.env`, email unset; full run (`VUS=1000`). Sample `docker stats` every 5 s into a file, and note the highest Postgres connection count and Redis memory.
- [ ] **Step 2:** Record: requests a second, p95 and p99 per kind, error rate, `rush_booked`, `rush_gave_up`, peak memory and CPU per container, container restarts. Label it a rehearsal on Apple Silicon with two cores, not the server.
- [ ] **Step 3:** **If a target is missed or a container is restarted, stop.** Find the cause, report it with options and their cost. Any fix is a separate commit the user approves; do not tune quietly.
- [ ] **Step 4:** Commit `docs(ops): record the load-test rehearsal`.

### Task 6: The deploy guide and the notes

**Files:** Create `docs/DEPLOY.md`; modify `.claude/skills/deploy/SKILL.md`, `.claude/agents/{backend-api,frontend,security-gate,devops}.md`, `CLAUDE.md`, `.claude/memory/{decisions,stack-map}.md`.

**`docs/DEPLOY.md` covers, as commands that can be pasted, marking which are done on the user's computer:**
- Server: Ubuntu 24.04, 2 vCPU / 4 GB, 2 GB swap, a deploy user, SSH keys only, automatic security updates; firewall 22, 80, 443/tcp and 443/udp (Docker's published ports pass UFW, so also the provider's firewall); the provider's server backups on.
- DNS: one `A` record. Why there is no `AAAA` record, and the check before adding one: reach the site over IPv6, then `redis-cli --scan --pattern 'limit:ip:*'` must show the visitor's own network, not `172.28.…`.
- `.env` on the server (mode 600), each secret made with `openssl`; `IMAGE_PREFIX`, `IMAGE_TAG`.
- First release: pull, migrate, seed, up, checks; remove `SUPERADMIN_BOOTSTRAP_PASSWORD` after first sign-in.
- Backups: make the key pair on your computer, set up the bucket, first run and `restore-check`, the cron line (daily 03:15), where its log is, the monthly restore check, restoring for real, and that erased customer data stays in backups until they age out (14 days).
- Later releases: backup, pull, migrate if the release has a migration, restart what changed; rollback by the previous `IMAGE_TAG`, restoring only if a migration damaged data.
- Running the load test before the first real business, and wiping its data afterwards.
- Turning email on later: verified domain, both settings, one real booking.
- Not covered yet: alerting when a backup or the site fails.

- [ ] **Step 1:** Write the guide; follow its local parts on the throwaway stack and correct what does not work. Rehearse a rollback there: two image tags, break the second so its health check fails, go back with `IMAGE_TAG`, data unchanged (Review Focus 5).
- [ ] **Step 2:** Rewrite the deploy skill to point at the guide; correct the agent notes (cache is `plugins/cache.ts`, no web revalidation, mail is `modules/email`); `CLAUDE.md` commands for backup and load test.
- [ ] **Step 3:** Run `pre-push-audit`.
- [ ] **Step 4:** Commit `docs(repo): add the deploy guide`.

---

## Part B: on the server (after you rent it)

> Replaced by [the plan of 2026-12-04](2026-12-04-phase-1-simulated-server.md): the project will not go
> live, and a server simulated with Docker stands in. Nothing below was run.

### Task 7: First release

**Yours:** rent the server and a domain, add the `A` record, make the storage bucket and its key, make the backup key pair, push the tag `release-1`, make the published packages public.
**Server commands:** you run them from the guide and paste the output, unless you give this session access then.

- [ ] **Step 1:** The release workflow publishes all images. If it fails, fix, commit with approval, push `release-2`.
- [ ] **Step 2:** Follow the guide. Checks: `/api/health` and `/api/ready` 200 over HTTPS, a storefront page, HTTP/3 offered, `docker compose ps` all healthy, memory per container.
- [ ] **Step 3:** One backup to the bucket, and `restore-check latest` from it; install the cron line and see the next night's run.
- [ ] **Step 4:** Whatever in the guide proved wrong is corrected: commit `docs(repo): correct the deploy guide`.

### Task 8: The real load test, and the end of Phase 1

- [ ] **Step 1:** Choose the load generator. Raise limits with `limits.env`; email unset.
- [ ] **Step 2:** Full run. Record the figures of Task 5 and the distance (round trip) between generator and server. A missed target stops here, as in Task 5.
- [ ] **Step 3:** Wipe the test data: with the user's go-ahead at that moment, remove the database volume, migrate and seed again. Restore the limits. Only before any real business exists.
- [ ] **Step 4:** README: the Phase 1 section (built, how verified with commands and measured results, key decisions, known limitations), load-test results with the setup, getting started, status. Run `pre-push-audit`. Commit `docs(readme): record phase 1`.
- [ ] **Step 5 (yours):** push; mark pull request #1 ready; merge with "Create a merge commit", titled `feat: phase 1 — MVP`; tag `phase-1` and push the tag.

## Commit list

Approving this plan covers this file and Part A:

0. `docs(repo): plan operations and the load test`
1. `fix(api): send mail no faster than Resend takes it`
2. `feat(infra): publish images for a release tag`
3. `feat(ops): back up the database and check that it restores`
4. `test(ops): add the 1,000-user load test`
5. `docs(ops): record the load-test rehearsal`
6. `docs(repo): add the deploy guide`

Part B's commits (guide corrections, the README) are proposed when their content exists.

## Not in this plan

- A privacy policy page and a way to erase a customer in the web app: the brief requires a policy, retention rule and deletion path, so decide on them **before real customers**.
- Sentry, alerting, password reset, IPv6, real email through Resend (waits for your account).
- A smaller migration image (about 2 GB today; it makes the first pull slow).
- Mail worker's cleanup index, a possible second send after a day-long outage, and the business read inside the booking transaction (measured in Tasks 5 and 8).
