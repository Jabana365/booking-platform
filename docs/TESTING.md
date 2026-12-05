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

82 checks in all.

| Step | Checks | What they cover |
|---|---|---|
| up | 5 | The server boots with 2 processors and 4 GB |
| setup | 21 | Server setup, firewall, key-only SSH, first release, first sign-in, `https` with HSTS, `Secure` `HttpOnly` `SameSite=Strict` cookies |
| load | 12 | The load test's targets, no container restarted or killed for memory, usual limits back, test data wiped |
| journeys | 4 | The browser journeys over `https` |
| backups | 13 | One encrypted backup, restore check on the computer, a backup made by cron, a real restore with the same row counts |
| releases | 11 | A release that never answers is given up and rolled back; a good one is deployed; no row lost |
| drills | 14 | Server restart, killed API process, Redis stopped, Postgres restarted |
| down | 2 | Nothing of the simulation is left, and every other Docker volume is still there |

## Results

One run of all steps from nothing on 2026-12-04, deploying commit `3e95332` with the simulation as it
is committed after it: **82 checks, 0 failed**, in 15 minutes.

Machine: Apple M5 (10 cores, 16 GB), macOS, Docker 29.10.1, on battery. The server was a container
held to 2 of those processors and 4 GB; k6 ran on the same computer, outside them.

### Load

`ops/k6/booking-1000.js`: 1,000 virtual users with think time, 2 minutes up and 5 held, over `https`.
74,916 requests in 445 s (168 a second, the ramp included).

| | p95 | p99 | target (p95) |
|---|---|---|---|
| reads (pages and catalog) | 60 ms | 107 ms | under 300 ms |
| writes (bookings and questions) | 17 ms | 153 ms | under 600 ms |
| dashboard | 36 ms | 68 ms | |

No request failed. Of 50 visitors rushing the last 20 places of one date, 20 booked and none gave up
on a busy date. The server used 119% of its 200% of processor in the median sample and 150% at most,
and 1,239 MiB of memory at most (90 samples, so short peaks may be higher).

### Journeys, backups, releases and failures

| What | Result |
|---|---|
| Browser journeys over `https`, phone and desktop | 22 of 22 passed |
| Encrypted backup of the test data | 56,546 bytes; restored with the same row counts |
| A release whose API never answers | given up after 64 s; going back took 27 s; no row changed |
| Server container restarted | site ready again after 3 s, the restart included, with no command run on it |

### The target that was first missed

The first full runs missed the read target: p95 546 ms, and 2,829 ms in a second one. Caddy had
128 MB and takes Go's memory target from that limit when it starts, while the `https` connections of
1,000 visitors need about 180 to 210 MB. In repeat runs it took 73 to 81% of one processor. Raising the limit of the
running container changed nothing, because the target is read at the start. With 256 MB from the
start, the same load over `https` gave a read p95 of 59 ms with Caddy at 6% of a processor, peaking
at 208 MB. The earlier rehearsal had not shown this: it ran over plain `http`.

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
bucket, real email, real Stripe, GitHub's release workflow and IPv6. The simulation does not run in CI.
