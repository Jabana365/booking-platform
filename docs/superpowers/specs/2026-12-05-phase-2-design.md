# Phase 2: payments, tour photos and dashboard filters

**Why.** The project is a public showcase that will not go live (see `docs/TESTING.md`). Phase 2 adds
the three parts a reader would expect next from a booking platform for several businesses: taking
payment the way such a platform really would, photos on the storefront, and ways for an owner to find
things in a growing dashboard. Each claim must be one a reader can rerun locally.

**For whom.** Readers of the repository (employers, clients); in the story, the businesses and their
visitors.

## Goals

1. **Payments.** A business connects its own Stripe account. At a connected business a visitor pays at
   Stripe Checkout to book; the payment confirms the booking. A business that never connects keeps the
   request flow of Phase 1.
2. **Tour photos.** Up to 8 photos per tour, uploaded straight to storage, shown as a gallery.
3. **Dashboard filters.** More ways to narrow the bookings and questions lists.

## Non-goals

- Going live, real money, a live Stripe account. Everything runs in Stripe's test mode.
- A platform-wide Stripe account that takes every payment (option B, rejected).
- Paying after the owner confirms, deposits, partial refunds, coupons, taxes, invoices.
- Resizing or processing images on the server; videos; photos anywhere but on tours.
- Booking status emails: they were built in Phase 1 and drop out of Phase 2.

## Anti-goals (a failure even if it works)

- A date can be oversold, or a place stays held for ever by someone who never pays.
- A booking is confirmed because the visitor's browser came back from Stripe rather than because Stripe
  said, in a signed message, that the money arrived.
- A webhook sent twice changes anything twice.
- One business sees, changes or is paid for another business's bookings, payments or photos; a file
  lands outside its business's folder.
- Stripe keys, webhook secrets or a connected account's details in the repository, CI or a log.
- A photo whose description is missing, so the gallery is unreadable to a screen reader.

## Constraints

Everything in `CLAUDE.md`: tenant isolation, Zod at every boundary with unknown keys rejected, the
version guard and `CHECK (booked <= capacity)` on every slot write, an `AuditLog` row with each change,
nothing tenant-private cached, secrets only from validated env, single origin with Strict cookies,
memory limits. Commits per the repo's rules; one branch `phase-2-<name>` and pull request, merged with
the noreply author.

Stripe: the user's own Stripe account, in test mode, is the platform. Test businesses get connected
accounts created inside it during the tests. The user enables Connect there and puts the test keys
into their local `.env` themselves; they are never read, printed or committed. CI never holds Stripe
keys: it tests against webhooks signed the way Stripe signs them, with a secret made up for the test.
Installing the Stripe CLI (to forward webhooks to this computer) needs the user's permission first.

Storage: never a real bucket. Locally, in CI and on the simulated server, the S3 server from rclone
(already used by `ops/sim/`) stands in for DigitalOcean Spaces.

## Approaches considered

| Decision | Considered | Picked, and why |
|---|---|---|
| Who takes the money | Each business's own Stripe account (Connect) / one platform account | **Each business's own** (user, 2026-12-05): the right design for a platform of several businesses; refunds and disputes stay theirs |
| Paying in the flow | Pay to book / pay after the owner confirms | **Pay to book** (user): one wait instead of two, places held briefly, the common pattern for tours |
| Where a payment is made | On the business's account / on the platform, transferred | **On the business's account** (user): direct charges; the platform's fee, if any, is an application fee |
| Photos | One cover per tour / a gallery of up to 8 | **Gallery of up to 8** (user) |
| Filters | Kept in component state / in the page address | **In the page address** (my call): a filtered view can be bookmarked or sent to staff |
| A refund that fails later | Show it with a retry and an email / show it only | **Retry and email** (user): a customer's money is stuck, and an owner may not be looking |

## The design

### Payments

**Connecting.** In dashboard settings, an owner (not staff) starts "Connect Stripe". The platform
creates a connected account with Stripe's defaults (full Stripe dashboard, Stripe collects the
business's details and carries its losses: what a "Standard" account was) and sends the owner to
Stripe-hosted onboarding. The business's page charges only once Stripe reports the account can take
charges; the platform learns that from Stripe (account webhook, and a fresh read when the owner comes
back), never from the return address. Use the Accounts API version Stripe recommends (v2) where it
supports direct-charge Checkout, otherwise v1 with controller properties; the plan records which and
why, from Stripe's current docs. One business, one connected account; disconnecting is out of scope.

**Booking and paying.**
1. At a business that can take charges, the visitor chooses a date, party size and details as today.
2. The booking is created as today (same version guard, places counted in `booked`), marked as awaiting
   payment, and holds its places.
3. The platform creates one Checkout Session on the business's account for the booking's total, in the
   business's currency, with the booking's id attached, and sends the visitor there. The hold lasts as
   long as that session: 30 minutes from the session's creation, Stripe's shortest expiry (my call). A
   booking has exactly one session; a visitor who backs out and clicks pay again is sent to the same
   session while it is open, and a request sent twice never makes a second one (my call).
4. Stripe's signed webhook that the session was paid confirms the booking, in one transaction with its
   audit row and the confirmation email to the customer, and the new-booking email to the business.
5. If the hold runs out unpaid (the session expires, or a sweep in the API finds it past due), the
   booking is cancelled and its places released, with an audit row; no email to the customer is
   needed beyond what Phase 1 sends on cancellation (decide in the plan).
6. A payment that arrives after its booking was released is refunded at once and the booking stays
   cancelled; the date is never oversold. The customer is emailed that the payment came too late and
   was refunded.

The visitor's return to the site shows a page that waits for the webhook's result rather than
assuming success.

**Webhooks.** One route for the platform's own events and for connected accounts' events, raw body,
signature checked against the secret from env before anything is read, every event recorded by its
id so a repeat is answered 200 and changes nothing, events for an unknown account or booking logged
and answered 200. The business is found from the event's connected account, never from anything the
event body names alone. Rate limits do not refuse Stripe.

**Refunds.** When an owner or staff member cancels a paid booking, the platform refunds it in full
through Stripe on the business's account; the booking is cancelled when Stripe accepts the refund, and
the refund's result arriving later by webhook is recorded. A refund Stripe refuses at once leaves the
booking as it was and says why.

**A refund that fails later** (user, 2026-12-05: option 1). When Stripe reports by webhook that a
refund failed, the booking stays cancelled, its payment shows "Refund failed" with Stripe's reason,
the business is emailed, and owner or staff can "Try refund again" from the booking. The same holds
for the automatic refund of a late payment.

**Fee.** `PLATFORM_FEE_BPS` (default 0) becomes an application fee on each payment.

**Records.** One payment record per paying booking, owned by the business, holding Stripe's ids, the
amount and its state: open, paid, expired, refunded, refund failed. The dashboard's booking detail
shows that state.

**Staff and a booking awaiting payment.** It cannot be confirmed by hand; it can be cancelled, which
also expires its Checkout session and releases its places (my call).

**Businesses without Stripe** keep today's flow: a request, confirmed or cancelled by the owner.

### Tour photos

- Up to 8 per tour; JPEG, PNG or WebP; at most `UPLOAD_MAX_BYTES` (5 MB) each; a description of 1 to
  200 characters, required.
- Upload: the dashboard asks the API for a short-lived signed link; the API chooses the key
  (`tenants/<tenantId>/tours/<tourId>/<random>.<ext>`), and signs the content type and length. The
  browser uploads straight to storage. Then it tells the API, which checks that the object exists with
  that type and size before the photo counts. Uploads that are never confirmed are removed by a sweep.
- Order: move up and move down buttons; the first is the cover. Removing a photo deletes its file.
  Deleting a tour is not possible today, so no tour cleanup is needed.
- Storefront: the cover on the tour list, the gallery on the tour page, swipeable on a phone, each
  image with its description as its alternative text.
- Serving (my call): photos are public, like the rest of the catalog. Objects are publicly readable
  and the browser loads them straight from a public base address in env (`MEDIA_BASE_URL`, a CDN in
  front of Spaces in real life), which the page's content policy allows. Next does not resize them
  (`unoptimized`), so the web server neither processes nor caches images; the 5 MB cap and lazy
  loading of all but the first photo keep pages reasonable. Trade-off: a phone gets the full-size file.
  The stand-in serves the same folder read-only and without keys at that address (a second rclone
  server), so CI and the simulation behave the same way. The load test does not fetch images: they
  never reach the server.
- The public catalog cache is cleared after every photo change, as after every catalog change.
- Storage settings from env (`SPACES_*` exist in `.env.example`); the bucket needs CORS for the site's
  origin only. The guide and the simulation gain what that needs.

### Dashboard filters

| List | Today | Added |
|---|---|---|
| Bookings | status; search by name | departure date range, tour, payment state: paid, awaiting payment, refunded, refund failed, none (no payment, the request flow). An expired payment's booking is cancelled, and found by status |
| Questions | status | tour, date asked |

Kept in the page's address, validated by the shared schemas, scoped to the signed-in business like the
lists already are, and served by the existing indexes where they reach (the plan checks the query
plans).

## Verification

- Unit and integration tests as in Phase 1, including: a webhook with a bad signature is refused; a
  repeated event changes nothing; a payment after the hold is released is refunded and the date not
  oversold; two businesses cannot see each other's payments, photos or files; an upload larger or of
  another type than signed is refused; filters never cross businesses.
- Browser journeys for paying (against a Stripe stand-in in CI), uploading and reordering photos, and
  filtering.
- On this computer, once, against the user's Stripe test account with the Stripe CLI forwarding:
  connect a test business, pay with a test card, see the booking confirmed by the webhook, cancel and
  see the refund. Written up in the README with what was actually seen.
- The simulated server: the deploy guide and `ops/sim/` cover the new settings, and `all` still passes.
- The load test still meets its targets with photos on the storefront.

## Left to the builder

File and table names, the payment record's exact columns, the stand-in for Stripe in CI and the
journeys, how the hold sweep is scheduled inside the API, the gallery's markup, and the order of
commits inside each plan. The three plans come in the order gallery, payments, filters.
