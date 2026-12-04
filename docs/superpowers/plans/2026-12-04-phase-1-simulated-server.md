# Simulated Server Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One command builds a server in Docker, deploys the project to it by the deploy guide, tests it from outside over `https`, and finishes Phase 1 with the results in the README.

**Architecture:** A Compose project `booking-sim` runs a privileged Ubuntu container with systemd and its own Docker (the server), a local registry and an S3 stand-in. A Node script plays the user: it takes the server's commands from the code blocks of `docs/DEPLOY.md`, runs them over SSH, and checks the result from outside.

**Tech Stack:** Phase 1 stack. Node's own `node:test` and `child_process`; Docker; k6; Playwright. No new app dependencies.

**Spec:** `docs/superpowers/specs/2026-12-04-simulated-server-design.md`. Also `docs/DEPLOY.md`, `docs/BRIEF.md` (load targets), `CLAUDE.md`, `.claude/memory/{decisions,mistakes}.md`. Replaces Part B of the plan of 2026-12-03.

## Choices for you to check

Each is my recommendation; say if you want otherwise before building.

| Choice | Recommended | Instead |
|---|---|---|
| The server container | Privileged, only while the simulation runs. It can reach into Docker Desktop's own virtual machine, not your Mac's files | A virtual machine (option B, not picked) |
| Releases | Built from the checked-out commit and served by a local registry | Pull the images GitHub builds: they are for Intel, and would run slowly under emulation here |
| GitHub's release workflow | After this plan you may push a `release-1` tag, once, to see it work. It is the one thing the simulation cannot cover | Leave it never run, and say so in the README |
| In CI | Not run: it needs a privileged container and about 25 minutes | Add a job later |

## Global Constraints

- Targets, from the brief: 1,000 virtual users with think time, about 100–300 requests a second; p95 < 300 ms for reads, p95 < 600 ms for booking writes, errors < 0.1%; no date oversold.
- Containers, volumes and networks made or removed by the simulation are named `booking-sim*`, and the images it pushes are `localhost:5001/booking-*`. The computer's `booking_*` volumes and other projects are never touched.
- **Nothing in the simulation runs `swapon`, mounts a device or loads a module:** the server shares the kernel of Docker Desktop's virtual machine.
- A command that deletes data runs only over SSH, after the other end has answered that its host name is `booking-sim`, or on the computer against a Compose project named `booking-sim*`.
- Keys, passwords and the private backup key live under `ops/sim/.state/` (ignored by git, mode 600) and are never printed. The user's own `~/.ssh`, `.env`, `.env.restore` and `~/booking-backup.key` are not read or written: the guide's blocks for the computer run in a copy of the repository under `.state/`.
- Email stays off. Nothing is sent outside the computer except the downloads below.
- Host ports 80, 443 (TCP and UDP), 2222, 5001 and 9900 must be free.
- Ask before downloading, naming source and size: `ubuntu:24.04` (about 30 MB) and `registry:2` (about 10 MB) from Docker Hub; Ubuntu packages for the server image (about 100 MB); and on each fresh setup, inside the server, Docker from `download.docker.com` (about 150 MB) and the Caddy, Postgres and Redis images (about 150 MB). Building the release may also fetch npm and Alpine packages that are not cached.
- A measured figure is written down with the machine it was measured on, and called a simulated server.
- A failure of the product, or a missed target, stops the work: find the cause and report it with options. Each fix, and each correction to the guide, is a commit of its own that the user approves.
- No `any`, no `@ts-ignore`, no new app dependencies. Branch `phase-1-mvp`, already pushed: add commits, never rewrite. Commit only after the user approves this plan's commit list. The user runs `git push`, merges and tags.

## Review Focus

1. A step that passes only because the simulation quietly differs from a server: every difference is a listed replacement, and a replacement or block that matches nothing fails the run (Task 2).
2. The server restarts: the application comes back by itself, with its data (Task 4).
3. Behaviour that exists only over `https`: cookie names and flags, the redirect, the Origin check — the journeys run over `https`, and a cookie that is not `Secure` fails the run (Tasks 2, 3).
4. A run that reports success having skipped something: the summary counts checks, and a step that did not run fails the run (Task 1).
5. Cleanup that removes too much, or leaves the server behind: after `down`, no `booking-sim` resource remains and every other volume is still there (Task 1).

## File Structure

```
ops/sim/server.Dockerfile  ops/sim/compose.yml   the three containers          (new)
ops/sim/run.mjs                                  the steps and their checks    (new)
ops/sim/guide.mjs  ops/sim/guide.test.mjs        blocks of the guide           (new)
ops/sim/.state/                                  keys and results, ignored
apps/web/playwright.config.ts                    accept a private certificate
docs/TESTING.md (new)  README.md  CLAUDE.md  .claude/memory/{decisions,stack-map}.md
```

---

### Task 1: Start and remove a simulated server

**Files:** Create `ops/sim/{server.Dockerfile,compose.yml,run.mjs}`; modify `.gitignore`.

**Interfaces (Produces):**
- Compose project `booking-sim`, network `10.89.0.0/24`: `server` at `.2` (privileged, `cpuset: "0,1"`, `mem_limit: 4g`, `memswap_limit: 6g`, host name `booking-sim`, its Docker data on a volume; ports 80, 443, 443/udp, 2222→22), `store` at `.3` (the `booking-backup` image running `rclone serve s3`, bucket `booking-backups`, port 9900→9000), `registry` at `.4` (`registry:2`, port 5001→5000).
- `server.Dockerfile`: `ubuntu:24.04` plus what a rented Ubuntu already has: systemd, openssh-server, ufw, cron, sudo, curl, ca-certificates, git, nano, openssl.
- `node ops/sim/run.mjs <step>` with steps `up`, `down`, `all`; later tasks add their own. `ssh(user: 'root' | 'deploy', script: string) => { code: number, out: string }`; `check(ok: boolean, what: string)` prints `ok:` or `FAIL:`; `destroy(script)` is `ssh` after asserting the host name. The run ends with `<n> checks, <n> failed, <n> steps not run` and exits non-zero unless the last two are 0.

- [ ] **Step 1:** Write the `up` checks first: systemd reports `running`; `/sys/fs/cgroup/memory.max` is `4294967296` and `nproc` is 2; root signs in with the generated key. And the `down` check: no container, volume or network named `booking-sim*` remains, and the list of other volumes is unchanged.
- [ ] **Step 2:** Run → FAIL (no server).
- [ ] **Step 3:** Ask for the downloads; write the image and the Compose file.
- [ ] **Step 4:** `up`, then `down` → all `ok:`. A failed or skipped step makes the exit code non-zero (try it once with a step forced to fail).
- [ ] **Step 5:** Commit `test(ops): start a simulated server`.

### Task 2: Set the server up by the deploy guide

**Files:** Create `ops/sim/{guide.mjs,guide.test.mjs}`; modify `ops/sim/run.mjs`.

**Interfaces:**
- Consumes: `ssh`, `check` from Task 1.
- Produces: `block(markdown: string, section: string, containing: string): string` (throws unless exactly one fenced block of that `##` section, tagged `bash` or untagged as the cron line is, holds the text); `computer(script) => { code: number, out: string }`, run in the copy under `.state/`, which refuses a `down -v` of a project not named `booking-sim*`; `replace(script: string, rules: [string, string][]): string` (throws naming a rule that matched nothing). Step `setup`. State left for later tasks: the running release `release-1`, `.state/root.crt` (Caddy's authority), `.state/admin` (platform admin's address and changed password), `.state/booking-backup.key`.

- [ ] **Step 1:** `guide.test.mjs` first: the right block of the right section; an error for none and for two; `replace` changes every match and throws for a rule that matched nothing; and every block `setup` asks for exists in the real guide.
- [ ] **Step 2:** `node --test ops/sim/` → FAIL.
- [ ] **Step 3:** `guide.mjs`.
- [ ] **Step 4:** Step `setup`: build the images of the checked-out commit and push them to the registry as `release-1`; make a copy of the repository with that tag for the server to clone; run guide sections 1, 3 and 4. Replacements are listed in one place and printed: the swap lines (removed), `example.com`→`localhost`, the registry and clone addresses, the store as the bucket, `nano` and the account page (done through the API), `curl` on the server accepting the private certificate (`-k`), the restore project `booking-restore`→`booking-sim-restore`, and the computer's `~/booking-backup.key` and `~/restore.dump`→files under `.state/`. One extra step, printed as such: the server's Docker trusts the local registry.
- [ ] **Step 5:** Checks from outside: password sign-in over SSH refused; `ufw status` lists exactly 22/tcp, 80/tcp, 443/tcp, 443/udp; `http://localhost` redirects to `https`; `https://localhost/api/ready` is 200 with the authority trusted; sign-in sets `__Host-access`, `__Host-csrf` and `__Secure-refresh`, each `Secure`, `HttpOnly`, `SameSite=Strict`; HSTS and `alt-svc: h3` are sent; the API container holds no bootstrap password.
- [ ] **Step 6:** `node --test ops/sim/` and `up setup` from nothing → all `ok:`. Correct the guide where it proves wrong (own commit, approved).
- [ ] **Step 7:** Commit `test(ops): set the simulated server up by the deploy guide`.

### Task 3: Walk the journeys over https

**Files:** Modify `apps/web/playwright.config.ts`, `ops/sim/run.mjs`.

**Interfaces:**
- Consumes: Task 2's state.
- Produces: `E2E_IGNORE_HTTPS_ERRORS=true` sets Playwright's `ignoreHTTPSErrors`; unset, nothing changes. Step `journeys`.

- [ ] **Step 1:** Step `journeys`: raised limits on the server as in guide section 7, `pnpm --filter web e2e` with `E2E_BASE_URL=https://localhost`, `NODE_EXTRA_CA_CERTS`, `E2E_IGNORE_HTTPS_ERRORS`, the admin of `.state/admin`; limits back. Check: every journey passed, none skipped, and the usual limits are back.
- [ ] **Step 2:** Run → FAIL (the browser refuses the certificate).
- [ ] **Step 3:** The config setting.
- [ ] **Step 4:** Run → all pass; `pnpm lint`, `pnpm typecheck`, `pnpm test` pass.
- [ ] **Step 5:** Commit `test(ops): walk the journeys over https`.

### Task 4: Back up, release, restore and recover

**Files:** Modify `ops/sim/run.mjs`, `ops/sim/guide.test.mjs`.

**Interfaces:**
- Consumes: Task 2's `block`, `replace` and state.
- Produces: steps `backups`, `releases`, `drills`.

- [ ] **Step 1:** `backups`: guide section 5 — one backup; the restore check on the computer with the private key; the cron line, with its time replaced by every minute, until `/home/deploy/backup.log` shows a second `backup ok`; then the line as written. Then "Restoring for real": make bookings after a backup and restore it by the guide, then drop `before_restore`. Checks: the stored files start `age-encryption.org`; the restore check prints the live row counts; after the real restore the counts equal the backup's and the site is ready.
- [ ] **Step 2:** `releases`: section 6 with a `release-2` whose API never answers → `up` fails; the guide's rollback → `release-1` healthy, row counts unchanged. Then section 6 with a good `release-3` → healthy.
- [ ] **Step 3:** `drills`, each ending ready with unchanged counts: the server container restarted, with no command run on it (ready within 3 minutes); the API process killed (restarted by itself); Redis stopped (a storefront page still 200) and started; Postgres restarted.
- [ ] **Step 4:** `up setup backups releases drills` from nothing → all `ok:`.
- [ ] **Step 5:** Commit `test(ops): back up, release and recover on the simulated server`.

### Task 5: Load the simulated server

**Files:** Modify `ops/sim/run.mjs`.

**Interfaces:**
- Consumes: Task 2's state. Produces: step `load` (`VUS`, `RAMP`, `HOLD` passed through, defaults 1000, 2m, 5m), and `.state/results.json` holding every figure Task 6 writes down.

- [ ] **Step 1:** Guide section 7 as written: raised limits, `k6` from the computer against `https://localhost` with `--insecure-skip-tls-verify`, limits back, then the wipe, through `destroy`. Sample the server container's CPU and memory every 5 s.
- [ ] **Step 2:** Run → the thresholds of `ops/k6/booking-1000.js` pass, no container inside restarted or was killed for memory, the usual limits are back, and after the wipe one user and no business remain. **A missed target stops here.**
- [ ] **Step 3:** Commit `test(ops): load the simulated server`.

### Task 6: One run from nothing, and the end of Phase 1

**Files:** Create `docs/TESTING.md`; modify `README.md`, `CLAUDE.md`, `.claude/memory/{decisions,stack-map}.md`, the plan of 2026-12-03 (a line at Part B: replaced by this plan).

- [ ] **Step 1:** `node ops/sim/run.mjs all` from nothing, once, on the final code → all `ok:`. Every figure written below comes from this run or from a command run again now.
- [ ] **Step 2:** `docs/TESTING.md`: what the simulation does, the one command, what it needs and downloads, what differs from a real server, and the results.
- [ ] **Step 3:** README: status; Phase 1 build-log section (built, how verified with commands and measured results, key decisions, known limitations: never live, no real email, no privacy policy or erasure screen, no alerting or password reset, the release workflow if still never run); load-test results labelled as a simulated server; getting started; the phase's table row. `CLAUDE.md`: "Live at: not deployed (showcase; tested against a simulated server)" and the command.
- [ ] **Step 4:** `pre-push-audit`.
- [ ] **Step 5:** Commit `docs(readme): record phase 1`.
- [ ] **Step 6 (yours):** push; optionally push the `release-1` tag; mark pull request #1 ready; merge with "Create a merge commit", titled `feat: phase 1 — MVP`; tag `phase-1` and push the tag.

## Commit list

Approving this plan covers:

0. `docs(repo): plan the simulated server` (this file and the design)
1. `test(ops): start a simulated server`
2. `test(ops): set the simulated server up by the deploy guide`
3. `test(ops): walk the journeys over https`
4. `test(ops): back up, release and recover on the simulated server`
5. `test(ops): load the simulated server`
6. `docs(readme): record phase 1`

Fixes to the product or the guide found on the way are proposed one by one.

## Not in this plan

A public deployment, real email through Resend, a privacy policy page and an erasure screen, alerting, password reset, IPv6, and the deferred minor findings of earlier reviews.
