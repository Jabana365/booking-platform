# Protection, caching and email design (Phase 1)

**Date:** 2026-12-03. `docs/BRIEF.md` stays the authority on scope and security. This file says what plans 4a and 4b add and why.

## Why

The branch works but is not safe to expose: nothing limits guessing a password or filling every date, a resent booking counts twice, every storefront view reads the database, and nobody is told by email that a booking arrived.

## Goals

- Plan 4a, safe to expose: request limits, resending without double bookings, the recorded auth and input defects, and two gaps in the web app.
- Plan 4b, ready for load and use: a cache for the public catalog and email notifications.

Emails on confirm and cancel were listed for Phase 2 in the brief and were pulled into plan 4b on 2026-12-03: without them a customer never hears the outcome.

**Not here:** payments, photos, password reset, erasing a customer (Phase 3), expiry of pending bookings.

## Approaches

| Question | Chosen | Instead of | Why, and what it costs |
|---|---|---|---|
| Counting requests | One small sliding-window limiter on Redis | `@fastify/rate-limit` (its README offers no sliding window), alone or beside our own | One mechanism with exact windows. About fifty lines of ours to keep. |
| Counting a resent booking once | A request key stored on the booking itself, unique per business | A key in Redis, as `docs/BRIEF.md` lists | Written in the same transaction as the booking, and survives a Redis restart. Needs a migration. |
| Redis unreachable | Sign-in and password change are refused; everything else carries on unlimited | Refusing everything, or limiting in the process | Guessing passwords is the worst thing to leave open. Public forms are unlimited for the length of the outage. |
| Cached catalog | The API caches public reads in Redis | The web server caching pages | The web server stays free of caches (see `decisions.md`). Writes always read the database. |
| Sending email | An outbox row in the booking's transaction, sent by a worker in the API | Sending during the request | A mail failure never loses or delays a booking. Rows hold customer data until cleaned up. |

## Protection

**Limits per minute**, each a sliding window, answered with 429 and `Retry-After`:

| Counted by | Requests | Default | If Redis is unreachable |
|---|---|---|---|
| Visitor address | every `/api` request except health and ready | 300 | allowed |
| Address, per route | sign-in, password change | 10 | refused with 503 |
| Account | password change | 10 | refused with 503 |
| Address, per route | session refresh, adding staff | 10 | allowed |
| Address | public booking and question together | 10 | allowed |
| Business, public side | everything under `/api/t/<slug>` | 600 | allowed |
| Business, members | its signed-in requests | 600 | allowed |

The address limit is 300 rather than the 120 first written in `.env.example`: one look at a tour page is already three reads. The two business counters are separate, so a flood on a storefront never locks its owner out of the dashboard. All limits come from the environment.

**The visitor's address.** Public pages are read by the web server, so it passes the address Caddy saw on to the API, which trusts that header from Caddy and the web server only.

**Resending.** Public booking and question accept an `Idempotency-Key` header (a UUID). The same key with the same details answers as the first time and changes nothing. The same key with other details is refused (422). The web app sends one with every request and keeps it until the request succeeds, so after "we could not tell whether it arrived" the visitor may simply send again. This replaces the earlier rule of offering no second send.

**Recorded defects closed:** unknown query parameters and bodies are refused on every route; an anonymous request is answered 401 before its body is judged; errors raised before routing have the API's shape and headers; a password change cannot outlive a logout of the same session; logout ends the session even without the refresh cookie.

**Web gaps:** the platform admin gets a screen to change their password, and the date picker says why the party size dropped.

## Catalog cache

Cached: the business behind a slug, its published tour list and each published tour, for 300 seconds. Never cached: places left, dates, anything signed in. Every change to a tour or a business removes what it touched. Only reading pages use the cache: a booking or question always looks the business up in the database, so a suspended business takes none even if a page is briefly stale. Without Redis everything is read from the database.

## Email

| Event | To | Reply goes to | Contains |
|---|---|---|---|
| Booking requested | the customer | the business | tour, date and time in the business's zone, party size, total, reference, that the business will confirm |
| Booking requested | the business | the customer | the same, the customer's details and notes, a link to the booking |
| Booking confirmed | the customer | the business | tour, date and time, party size, total, reference |
| Booking cancelled | the customer | the business | the same, and that the places are no longer held |
| Question sent | the business | the asker | the asker's details, tour and message |

Mail to a customer carries nothing the customer typed: anybody can type any address into the form. Questions are not acknowledged by email for the same reason.

Rows are written with the booking or question and sent through Resend by a worker. A failure is retried after 1 minute, 5 minutes, 30 minutes, 2 hours and 12 hours, then given up. Nothing older than 48 hours is sent. Sent and failed rows are deleted after 30 days. Without `RESEND_API_KEY` and `EMAIL_FROM` everything works and rows wait.
