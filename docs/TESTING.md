# Testing against a simulated server

This project is a showcase and is not deployed. In place of a rented server, one command builds a
server in Docker, deploys the last commit to it by [`DEPLOY.md`](DEPLOY.md), tests it from outside
over `https`, and removes it again. The design is in
[`superpowers/specs/2026-12-04-simulated-server-design.md`](superpowers/specs/2026-12-04-simulated-server-design.md).

Unit and integration tests (`pnpm test`) and the checks CI runs are described in the
[README](../README.md). They need none of this.

## Run it

```bash
pnpm install
pnpm --filter web exec playwright install chromium   # once
node ops/sim/run.mjs all                             # 15 to 20 minutes
```

The steps `up`, `setup`, `load`, `journeys`, `backups`, `releases`, `drills` and `down` can be named
one at a time; each builds on the ones before. A run stops at the first step with a failed check and
leaves the server standing to be looked at; `node ops/sim/run.mjs down` removes it. `VUS`, `RAMP` and
`HOLD` change the load test (1000, 2m and 5m). Measured figures are written to
`ops/sim/.state/results.json`.

## What it needs

- Docker Desktop. The restore check reaches the stand-in bucket through `host.docker.internal`; plain
  Docker on Linux has not been tried. It was run with 10 processors and 8 GB given to Docker.
- Node and pnpm as the repository names them, `git`, `ssh` and [k6](https://k6.io/) (run with 2.4.0).
- Ports 80, 443 (TCP and UDP), 2222, 5001 and 9900 free. They are opened to this computer only.
- On a laptop, the lid left open. The load step keeps a Mac from idle sleep and fails if the computer
  slept anyway.
- Trust in one privileged container: the server needs it to run `systemd` and a Docker of its own. It
  reaches into Docker's virtual machine, and exists only while the simulation runs.

Downloaded on the way: the `ubuntu:24.04` and `registry:2` images and the Ubuntu packages of the
server image; inside each new server, Docker from `download.docker.com` and the Caddy, Postgres and
Redis images; and, unless cached, the base images and npm packages a release is built from. Nothing
else leaves the computer, and email stays off.

## How it works

| Container | Stands for |
|---|---|
| server: Ubuntu 24.04 with `systemd`, SSH, cron and its own Docker, held to 2 processors and 4 GB | the rented server |
| registry | GitHub's image registry |
| store: the S3 server that comes with rclone | the backup and photos buckets |
| stripe: the stand-in in `ops/stripe-standin` | Stripe: its API, checkout and onboarding pages, and its events |

The computer plays the person deploying: it reaches the server by SSH and over `https`, holds the
private backup key and generates the load. The commands run on the server are the code blocks of
`DEPLOY.md`. What has to differ is a written list of replacements, printed at the start of the setup
step; a block or a replacement that matches nothing fails the run, so the guide and the simulation
cannot drift apart unnoticed.

## What it checks

85 checks in all.

| Step | Checks | What they cover |
|---|---|---|
| up | 5 | The server boots with 2 processors and 4 GB |
| setup | 23 | Server setup, firewall, key-only SSH, first release, first sign-in, `https` with HSTS, `Secure` `HttpOnly` `SameSite=Strict` cookies |
| load | 13 | The load test's targets, no container restarted or killed for memory, usual limits back, test data wiped |
| journeys | 4 | The browser journeys over `https` |
| backups | 13 | One encrypted backup, restore check on the computer, a backup made by cron, a real restore with the same row counts |
| releases | 11 | A release that never answers is given up and rolled back; a good one is deployed; no row lost |
| drills | 14 | Server restart, killed API process, Redis stopped, Postgres restarted |
| down | 2 | Nothing of the simulation is left, and every other Docker volume is still there |

## Results

One run of all steps from nothing on 2026-12-08, deploying commit `d83358b` (Phase 2, as merged), with
the simulation as committed there: **85 checks, 0 failed**, in 16 minutes. The run of 2026-12-04, on the
Phase 1 commit `3e95332`, had 82 checks and no failure.

Machine: Apple M5 (10 cores, 16 GB), macOS, Docker 29.10.1, on battery. The server was a container
held to 2 of those processors and 4 GB; k6 ran on the same computer, outside them.

### Load

`ops/k6/booking-1000.js`: 1,000 virtual users with think time, 2 minutes up and 5 held, over `https`.
74,989 requests in 446 s (168 a second, the ramp included).

| | p95 | p99 | target (p95) |
|---|---|---|---|
| reads (pages and catalog) | 113 ms | 192 ms | under 300 ms |
| writes (bookings and questions) | 19 ms | 129 ms | under 600 ms |
| dashboard | 50 ms | 86 ms | |

No request failed. Of 50 visitors rushing the last 20 places of one date, 20 booked and none gave up
on a busy date. The server used 128% of its 200% of processor in the median sample and 160% at most,
and 1,140 MiB of memory at most (90 samples, so short peaks may be higher).

### Journeys, backups, releases and failures

| What | Result |
|---|---|
| Browser journeys over `https`, phone and desktop | 48 of 48 passed |
| Encrypted backup of the test data | 104,742 bytes; restored with the same row counts |
| A release whose API never answers | given up after 65 s; going back took 27 s; no row changed |
| Server container restarted | site ready again after 3 s, the restart included, with no command run on it |

### The target that was first missed

The first full runs missed the read target: p95 546 ms, and 2,829 ms in a second one. Caddy had
128 MB and takes Go's memory target from that limit when it starts, while the `https` connections of
1,000 visitors need about 180 to 210 MB. In repeat runs it took 73 to 81% of one processor. Raising the limit of the
running container changed nothing, because the target is read at the start. With 256 MB from the
start, the same load over `https` gave a read p95 of 59 ms with Caddy at 6% of a processor, peaking
at 208 MB. The earlier rehearsal had not shown this: it ran over plain `http`.

## Stripe test mode, by hand

The simulation's Stripe is a stand-in. On 2026-12-06 the payments were also tried once against
Stripe's own test mode, by hand, with the full stack on this computer (default Compose project,
real test keys in `.env`, `stripe listen --forward-connect-to` carrying Stripe's events to the
webhook). The business connected a Standard account and finished Stripe's onboarding with Stripe's
test data, and the card was Stripe's test card `4242 4242 4242 4242`. Times are UTC, read from the
database: each payment's state from its `Payment` and `Booking` rows, each change from its audit
entries.

| Time | What was done | What the rows and Stripe showed |
|---|---|---|
| until 13:06 | Connect Stripe, onboarding | 24 `account.updated` events recorded; the settings card changed to "Taking payments" |
| 13:07:49, 13:08:35 | Two bookings at a total of $0.50 | Stripe refused the session; no session stored; both holds stayed open; the visitor was shown the wrong message (see findings) |
| 13:11:01 | A booking of $10.00 for 20 places, paid on Stripe's page | `checkout.session.completed` at 13:11:39, 38 s after the booking: payment PAID, booking CONFIRMED, fee 0 |
| 13:13:53 | A member cancelled that booking | Refund accepted: payment REFUNDED, booking CANCELLED, places back on sale, `payment.refunded` audited; `refund.updated` arrived a second later |
| 13:15:06, 13:17:20 | Two bookings of $15.00 for 30 places, left unpaid on Stripe's page; the browser's Back button and Stripe's own back link both tried | Back reached the booking form; Stripe's link reached "Your payment has not arrived yet" with "Pay now"; no second booking was made |
| 13:19:26 to 13:19:36 | A member cancelled the four open holds above | Payments EXPIRED, bookings CANCELLED, places back on sale; for the two with sessions, Stripe showed both `expired` and sent `checkout.session.expired` |
| 13:20:33 | A booking of $5.00 for 10 places, left unpaid | The hold ran to 13:50:33; see below |

The four holds open at 13:18 were not released by the sweep: a member cancelled them at 13:19, before
any of them ran out. The last hold was meant to show the sweep, and shows less than it should. The
computer's lid was closed from 13:27, with only short maintenance wake-ups, so no process ran at
13:52, when the sweep's grace of 2 minutes ended. On the first full wake (16:12:36) the sweep's first
round, at 16:13:05, released it: payment EXPIRED, booking CANCELLED, 10 places back (booked 10 to 0),
two audit entries with no member behind them, and the session `expired` at Stripe. Stripe's own end
for that session was 13:52:00, so Stripe may have closed it before the sweep read it. That the sweep
releases a hold on time, and closes an open session first, was therefore not measured by hand;
`the sweep expires an open session past its hold, and confirms one that was paid` in
`apps/api/test/pay-to-book.test.ts` covers it.

Not tried by hand: a payment arriving after its hold was released, a refund that Stripe fails after
accepting it, and two businesses at once. The first two are covered against the stand-in.

### What the run found

- **Stripe first refused to create the account.** The API creates Connect accounts with the v1
  call, and a Stripe account answers that call only after "Accounts v1 support" is switched on in
  its dashboard. The setting took minutes to apply, and tries made just after it were still refused.
  It is a setting of the Stripe account, not of this code. Accounts v2 is the later move.
- **The key, the CLI and the webhook secret must belong to the same sandbox.** The app's key was from
  one sandbox and the CLI was signed in to another, so events and test calls went to the wrong one
  until all three were set to the same sandbox. An event for an account the site does not know is
  only logged.
- **A total under Stripe's minimum is refused, and the minimum depends on the connected account's
  country.** The business's account was in the United Arab Emirates, where the minimum is AED 2.00
  (about $0.54), so a $0.50 total was refused although the API's own floor is 50 cents. The visitor
  was told "Others are booking this time right now. Please try again", which is wrong: trying again
  cannot help, and the held places waited for the sweep. The visitor now sees "This business cannot
  take payment right now. Please ask the business." with a link to ask. The API's floor stays at
  50 cents; a business in a country with a higher minimum has to charge more.

## Filters

The bookings and questions lists can be narrowed by day, tour and payment state (see `docs/superpowers/plans/2026-12-08-phase-2-filters.md`). They are tested in three places: the API's integration tests (`booking-filters.test.ts`, `inquiry-filters.test.ts`: the day edges in a business's own time zone, a tour that is not the business's, paging with a filter, the five payment states, and another business seeing none of it), the unit tests of what an address may say (`lib/filters.test.ts`), and three browser journeys in `apps/web/e2e/dashboard.spec.ts`. All 48 journeys passed on a throwaway stack with the stand-ins on 2026-12-08.

**Query plans.** The design asks that the filters are served by the existing indexes where they reach. They were read on 2026-12-08 in a throwaway PostgreSQL 16.16 database made for the purpose (Apple M5, the test container, then dropped): 21 businesses, 60,000 bookings (50,000 of them one business's, 36,000 with a payment), 84,000 dates and 20,000 questions, `ANALYZE` run. The queries are the ones Prisma sends for the business with 50,000 bookings, read with `EXPLAIN (ANALYZE, BUFFERS)`, one page of 26 each, warm cache:

| List and filter | Execution | How it is read |
|---|---|---|
| Bookings, nothing asked | 0.24 ms | `Booking_tenantId_createdAt_idx`, backwards |
| status | 0.12 ms | `Booking_tenantId_status_createdAt_idx`, backwards |
| payment: none | 0.10 ms | the same index, each row checked against `Payment_bookingId_key` |
| payment: paid | 0.48 ms | the same, 135 rows read for 26 |
| departing in one week | 0.94 ms | the same, 139 rows read, each checked against its date |
| one tour (100 dates, 1,200 bookings) | 0.99 ms | the tour's dates by `Slot_tenantId_packageId_startsAt_key`, their bookings by `Booking_tenantId_slotId_idx`, top 26 |
| tour, one week | 0.36 ms | as above, 24 of the 100 dates |
| tour, payment and one week | 0.54 ms | as above, then the payments |
| status, tour, payment and one week | 0.29 ms | as above |
| Questions, nothing asked | 0.05 ms | `Inquiry_tenantId_createdAt_idx`, backwards |
| asked in one month, or on one day | 0.03 ms | the same |
| tour with 500 questions | 0.09 ms | the same, until 26 match |
| tour with none | 0.90 ms | a sequential scan of all 20,000 questions |
| tour and one month, with or without status | 0.07 to 0.12 ms | the status or date index, then the tour |

No index was added: the slowest query is under 1 ms. The one the indexes do not reach is a questions list narrowed to a tour that has no questions, which reads every question of every business; at this size that is 0.9 ms, and it grows with the number of questions on the platform, not with the business's own. An index on `(tenantId, packageId, createdAt)` would fix it. Whether the page is fast with a cold cache, or while others write, was not measured.

## What differs from a real server

- No swap file: the container may use swap of Docker's virtual machine instead.
- No provider firewall, no DNS, and a certificate from Caddy's own authority for `localhost`.
- The registry and the bucket are reached over plain `http`, and the repository is cloned from a local
  copy.
- Images are built on this computer, for its processor, instead of by GitHub.
- The bucket has one key pair, so the separate read and write keys of the guide are not tried.
- Stripe is a stand-in that the API reaches by its address. It sends its events to the site's name
  over `https`, without checking Caddy's certificate, and has no webhook endpoint or Connect to set
  up.
- The first sign-in uses the API instead of the browser, and the restore settings are filled in by the
  script.
- Its processor cores are faster than a rented server's, and the load generator shares the computer.

## What it does not show

How fast a rented server would be. Real DNS and a public certificate, a provider's firewall, a real
bucket, real email, GitHub's release workflow and IPv6. The simulation does not run in CI, and its Stripe is
a stand-in: the one try against Stripe's test mode is described above.
