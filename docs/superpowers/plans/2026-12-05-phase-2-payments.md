# Payments Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A business connects its own Stripe account; at a connected business a visitor pays at Stripe Checkout to book, a signed webhook confirms the booking, unpaid holds are released, late payments and cancellations are refunded, and a refund that fails later can be retried.

**Architecture:** A narrow `Payments` interface over the Stripe SDK (`apps/api/src/plugins/stripe.ts`) is the only code that talks to Stripe; services take it as a dependency, and API tests pass an in-process fake. One public webhook route verifies Stripe's signature over the raw body, records each event id once, finds the business from the event's connected account, and hands the event to the payments module. Booking writes keep the Phase 1 rules: slot writers queue with `inTurn`, status moves are guarded `updateMany`, audit row and mail in the same transaction. Locally, in CI and on the simulated server a small stand-in (`ops/stripe-standin/`) answers the few Stripe calls made, shows a hosted "checkout" and "onboarding" page, and sends webhooks signed the way Stripe signs them.

**Tech Stack:** Fastify 5, Prisma 7, Zod 4, `stripe` 23.2.0 (Node SDK, its pinned API version), Next.js 16, Playwright, Node 26 `node:http` for the stand-in.

**Spec:** `docs/superpowers/specs/2026-12-05-phase-2-design.md` (section "Payments", Anti-goals, Constraints, Verification)

## Global Constraints

- Everything runs in Stripe's test mode: the API refuses to start with a key starting `sk_live_` or `rk_live_`.
- Stripe keys and the webhook secret come only from validated env, are never read, printed or committed by the builder; the user puts their test keys in their local `.env`. CI never holds Stripe keys: it uses the stand-in and a secret made up for the test.
- Installing the `stripe` npm package (23.2.0, from the npm registry) and the Stripe CLI needs the user's permission first; the CLI only for the last task.
- Accounts: v1 Accounts API with controller properties (`controller.stripe_dashboard.type: 'full'`, `controller.fees.payer: 'account'`, `controller.losses.payments: 'stripe'`, `controller.requirement_collection: 'stripe'`): what a "Standard" account was. Why not v2: Stripe's docs say charges_enabled cannot be read through Accounts v2 (v1 is still needed), and v2 account events are thin events that need a second event destination with a different verification method. v1 with controller properties is the fallback the spec allows.
- Direct charges: every Checkout Session, PaymentIntent and Refund is created with `stripeAccount: <connected account id>`.
- Hold: the Checkout Session's `expires_at` is 30 minutes after it is made (Stripe's shortest). `payment_method_types: ['card']`, so a payment is paid or not when the session completes (no delayed methods).
- `PLATFORM_FEE_BPS` (integer 0 to 10000, default 0): `application_fee_amount = floor(totalCents * bps / 10000)`, left out when 0.
- Tenant isolation: the business behind an event is found from `event.account` only; a payment is found by its Stripe ids and that business's `tenantId`; the booking id in metadata is checked against the payment's, never trusted alone.
- Every state change writes an `AuditLog` row in the same transaction; slot writes keep the version guard and `CHECK (booked <= capacity)`.
- The webhook route is exempt from CSRF (`config: { csrf: false }`) and from every rate limit.
- A business without Stripe keeps the request flow of Phase 1 unchanged.

## Review Focus

1. The same Stripe event delivered twice, or two different events for one payment at once (completed and expired): the booking changes once, places are never released twice or oversold (Task 5).
2. An event signed correctly but naming another business's session or booking in its metadata: nothing changes for either business, answered 200 (Task 5).
3. Stripe unreachable while starting checkout or refunding: the visitor or owner is told, places stay as they were, the same request sent again succeeds without a second session or refund (Tasks 5, 6).
4. A visitor who backs out of Checkout and clicks pay again, or reloads the waiting page after the hold ran out: same session while open, a clear "not paid" after (Tasks 5, 7).
5. The owner cancels a booking at the moment its payment arrives: either it is cancelled and refunded, or confirmed and then cancelled and refunded; never cancelled with the money kept (Task 6).

Each has a test in its task, named below.

## Decisions taken in this plan (the spec leaves them to the builder)

| Question | Decision |
|---|---|
| Payment states | `OPEN`, `PAID`, `EXPIRED`, `REFUNDED`, `REFUND_FAILED`. `REFUNDED` is set when Stripe accepts the refund; a later `refund.failed`/`refund.updated` with status `failed` moves it to `REFUND_FAILED`. |
| Booking state while paying | New `BookingStatus` `AWAITING_PAYMENT`. Moves: to `CONFIRMED` only by the payment, to `CANCELLED` by staff, expiry or the sweep. |
| Mail when a hold runs out | None: the visitor never had a booking. |
| Mail when staff cancel a paid booking | `bookingCancelled` gains a line saying the payment is refunded in full. |
| Webhook secrets | One: the endpoint listens to connected accounts' events; the platform needs none of its own (Checkout, refunds and account updates all happen on connected accounts). Named `STRIPE_WEBHOOK_SECRET`. |
| Events handled | `account.updated`, `checkout.session.completed`, `checkout.session.expired`, `refund.updated`, `refund.failed`. Anything else: recorded, 200. |
| Hold sweep | Every minute, in the API like the photo sweep: payments `OPEN` whose `expiresAt` is over 2 minutes past. It reads the session from Stripe: complete and paid → handled as the completed event; open → expired at Stripe, then released; expired → released. |
| Stripe down when starting checkout | The booking keeps its places; the visitor gets 503 "Payment could not be started, please try again"; the same request (same `idempotency-key`) retries, and Stripe's own idempotency key `checkout-<paymentId>` gives back the same session. A hold with no session is released by the sweep at its `expiresAt`. |
| Return page | The browser keeps `sessionId`, `payUrl` and `expiresAt` with the confirmation in `sessionStorage`; the page polls a public status endpoint keyed by the Checkout Session id (unguessable) every 2 s for up to 60 s. |

---

## File Structure

```
apps/api/src/plugins/stripe.ts             Payments interface over the SDK; verifyEvent; PaymentsUnavailable (new)
apps/api/src/config/env.ts                 STRIPE_* settings, PLATFORM_FEE_BPS
apps/api/prisma/schema.prisma + migration  Tenant.stripeAccountId/chargesEnabled, AWAITING_PAYMENT, Payment, StripeEvent
packages/shared/src/payments.ts            DTOs and schemas for payments (new)
apps/api/src/modules/payments/             connect (owner), checkout (visitor), events (webhook), sweep, refunds (new)
apps/api/src/modules/bookings/             createBooking at a connected business; cancelling paid/awaiting bookings
apps/api/src/modules/email/templates.ts    paymentTooLate, refundFailed; bookingCancelled refunded line
apps/web/components/dashboard/payments-card.tsx, booking-detail.tsx, status-badge.tsx
apps/web/components/storefront/booking-form.tsx, confirmation.tsx
ops/stripe-standin/                        server.mjs, server.test.mjs, Dockerfile (new); compose overrides
docs/DEPLOY.md section 10, ops/sim/, .github/workflows/ci.yml, docs/TESTING.md
```

---

### Task 1: The Stripe stand-in

**Files:**
- Create: `ops/stripe-standin/server.mjs`, `ops/stripe-standin/server.test.mjs`, `ops/stripe-standin/Dockerfile`
- Modify: `docker-compose.test.yml` (service `stripe`)

**Interfaces:**
- Produces: an HTTP server on `PORT` (default 12111) that answers, with form-encoded bodies as Stripe's SDK sends them and JSON shaped like Stripe's:
  - `POST /v1/accounts` → `{ id: 'acct_…', charges_enabled: false, details_submitted: false }`
  - `GET /v1/accounts/:id`
  - `POST /v1/account_links` → `{ url: '<PUBLIC_URL>/onboarding/<account>?return=<return_url>' }`
  - `POST /v1/checkout/sessions` (header `Stripe-Account`) → `{ id: 'cs_test_…', url: '<PUBLIC_URL>/checkout/<id>', status: 'open', payment_status: 'unpaid', payment_intent: null, expires_at, metadata, amount_total, currency }`
  - `GET /v1/checkout/sessions/:id`, `POST /v1/checkout/sessions/:id/expire`
  - `POST /v1/refunds` (`payment_intent`) → `{ id: 're_…', status: 'succeeded' }`
  - `Idempotency-Key` honoured: the same key gives the same object back.
  - Pages: `GET /onboarding/:account` with button "Finish onboarding" (sets `charges_enabled: true`, sends `account.updated`, redirects to `return`); `GET /checkout/:id` with buttons "Pay" (completes, `payment_status: 'paid'`, sets `payment_intent: 'pi_…'`, sends `checkout.session.completed`, redirects to `success_url` with `{CHECKOUT_SESSION_ID}` filled in) and "Back" (redirects to `cancel_url`).
  - Test hooks, only on this stand-in: `POST /_test/expire/:id` (sends `checkout.session.expired`), `POST /_test/pay/:id` (as the Pay button, without redirect), `POST /_test/fail-refund/:id` (sends `refund.failed` with `failure_reason: 'expired_or_canceled_card'`), `POST /_test/down` / `/_test/up` (answers 503 to every `/v1` call while down).
  - Webhooks are POSTed to `WEBHOOK_URL` with header `Stripe-Signature: t=<unix>,v1=<hex HMAC-SHA256 of "<t>.<body>" with WEBHOOK_SECRET>`, body `{ id: 'evt_…', type, account, data: { object } }`.
- Settings: `PORT`, `PUBLIC_URL` (where browsers reach it), `WEBHOOK_URL`, `WEBHOOK_SECRET`. No dependencies beyond Node.

- [ ] **Step 1: Write `server.test.mjs` (node --test), starting the server on a free port with a webhook receiver**

Tests: `'creates an account, and finishing onboarding enables charges and sends account.updated'`; `'a checkout paid sends checkout.session.completed signed with the secret'` (verify the HMAC in the test); `'the same idempotency key gives the same session'`; `'expiring an open session sends checkout.session.expired and makes it expired'`; `'while down every /v1 call answers 503'`; `'refunds a paid session and can report the refund failed'`.

- [ ] **Step 2: Run `node --test ops/stripe-standin/`.** Expected: FAIL (no server).
- [ ] **Step 3: Implement `server.mjs`** (state in memory; ids `acct_`/`cs_test_`/`pi_`/`re_`/`evt_` + random hex). Pages are plain HTML with forms, no script.
- [ ] **Step 4: Run it.** Expected: PASS.
- [ ] **Step 5: Add `Dockerfile` (FROM the Node base image the API's Dockerfile uses, copy `server.mjs`, run as `node`) and service `stripe` in `docker-compose.test.yml`** on `127.0.0.1:12111`, `WEBHOOK_SECRET=whsec_test_standin`, `WEBHOOK_URL` unset in tests (tests read events through the API under test, Task 4). `docker compose -f docker-compose.test.yml up -d --wait` → healthy.
- [ ] **Step 6: Commit** `test(ops): stand in for Stripe` (files above).

### Task 2: Settings and the Payments interface

**Files:**
- Modify: `apps/api/package.json` (`stripe` 23.2.0, exact), `apps/api/src/config/env.ts`, `.env.example`, `docker-compose.yml` (api env), `apps/api/src/plugins/errors.ts`
- Create: `apps/api/src/plugins/stripe.ts`, `apps/api/test/stripe.test.ts`, `apps/api/test/fake-payments.ts`
- Test: `apps/api/test/env.test.ts`

**Interfaces:**
- Produces in `env.ts`: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` (both or neither), `STRIPE_API_URL` (optional, an http(s) origin, only for the stand-in), `PLATFORM_FEE_BPS` (int 0..10000, default 0) → `env.stripe: { secretKey: string; webhookSecret: string; apiUrl?: string; feeBps: number } | null`.
- Produces in `plugins/stripe.ts`:
  ```ts
  export interface CheckoutStart { accountId: string; idempotencyKey: string; amountCents: number; currency: string;
    feeCents: number; title: string; bookingId: string; reference: string; expiresAt: Date;
    successUrl: string; cancelUrl: string; customerEmail: string }
  export interface CheckoutState { id: string; url: string | null; status: 'open' | 'complete' | 'expired';
    paid: boolean; paymentIntentId: string | null; bookingId: string | null }
  export interface Payments {
    createAccount(idempotencyKey: string, email: string): Promise<{ id: string }>;
    onboardingLink(accountId: string, returnUrl: string, refreshUrl: string): Promise<string>;
    canCharge(accountId: string): Promise<boolean>;
    startCheckout(start: CheckoutStart): Promise<CheckoutState>;
    readCheckout(accountId: string, sessionId: string): Promise<CheckoutState>;
    expireCheckout(accountId: string, sessionId: string): Promise<CheckoutState>;
    refund(accountId: string, paymentIntentId: string, idempotencyKey: string): Promise<{ id: string }>;
    verifyEvent(rawBody: Buffer, signature: string | undefined): StripeEventInput; // throws BadSignature
  }
  export interface StripeEventInput { id: string; type: string; account: string | null; object: Record<string, unknown> }
  export class BadSignature extends Error {}
  export class PaymentsUnavailable extends Error {}      // Stripe could not be reached or answered 5xx/429
  export class PaymentRefused extends Error {}           // Stripe answered 4xx: message is Stripe's
  export function createPayments(settings: NonNullable<Env['stripe']>): Payments;
  ```
- `errors.ts`: `PaymentsUnavailable` → 503 "Stripe did not answer, please try again"; `PaymentRefused` → 409 with its message.
- `test/fake-payments.ts`: `fakePayments(): Payments & { sessions: Map<…>; down: boolean; refuseRefund?: string; calls: string[] }`, in memory, used by every API test after this task; `verifyEvent` uses the real SDK's `webhooks.constructEvent` with secret `whsec_test_fake`, and `signedEvent(event): { body: string; signature: string }` (SDK's `generateTestHeaderString`) signs events for tests.

- [ ] **Step 1: Env tests** in `env.test.ts`: `'Stripe settings come together or not at all'`, `'a live key is refused'` (`sk_live_x` and `rk_live_x` → startup error naming `STRIPE_SECRET_KEY`), `'PLATFORM_FEE_BPS defaults to 0 and stays within 0 and 10000'`. Run → FAIL.
- [ ] **Step 2: Implement the env settings.** Run → PASS. `test/compose-env.test.ts` then requires the api's compose env to pass the new variables: add them to `docker-compose.yml`.
- [ ] **Step 3: Ask the user before installing `stripe@23.2.0` (from npm, a few MB).** Then `pnpm --filter api add stripe@23.2.0 --save-exact`; check `pnpm-workspace.yaml` is unchanged.
- [ ] **Step 4: `stripe.test.ts` against the stand-in (Task 1)**: `'creates an account with the controller properties of a Standard account'` (stand-in records the body: `controller[stripe_dashboard][type]=full`, `controller[fees][payer]=account`, `controller[losses][payments]=stripe`, `controller[requirement_collection]=stripe`); `'starts checkout on the connected account with a 30-minute expiry, card only, and the fee'` (header `Stripe-Account`, `expires_at`, `payment_method_types[0]=card`, `payment_intent_data[application_fee_amount]` present only when fee > 0, `metadata[bookingId]`); `'the same idempotency key starts one session'`; `'Stripe down: PaymentsUnavailable within 10 seconds'` (SDK `maxNetworkRetries: 1`, `timeout: 8000`); `'a bad signature is refused, a good one gives the event'`. Run → FAIL.
- [ ] **Step 5: Implement `createPayments`** (SDK `host`/`port`/`protocol` from `apiUrl` when set). Run → PASS. Write `fake-payments.ts`.
- [ ] **Step 6: Commit** `feat(api): talk to Stripe through one small interface` (+ `.env.example` "Payments (Stripe, test mode only)" section, `decisions.md` entry: v1 accounts with controller properties, and why).

### Task 3: Tables and shared schemas

**Files:**
- Modify: `apps/api/prisma/schema.prisma`, `packages/shared/src/enums.ts`, `packages/shared/src/bookings.ts`, `packages/shared/src/index.ts`, `packages/shared/src/tenants.ts` (StorefrontDto)
- Create: migration `<ts>_payments`, `packages/shared/src/payments.ts`, `packages/shared/src/payments.test.ts`

**Interfaces:**
- Prisma:
  - `Tenant`: `stripeAccountId String? @unique`, `chargesEnabled Boolean @default(false)`.
  - `enum BookingStatus` gains `AWAITING_PAYMENT` (after `PENDING`).
  - `enum PaymentStatus { OPEN PAID EXPIRED REFUNDED REFUND_FAILED }`.
  - `model Payment { id uuid7; tenantId; bookingId @unique (composite FK to Booking(tenantId,id)); stripeAccountId; checkoutSessionId String? @unique; checkoutUrl String?; paymentIntentId String? @unique; refundId String? @unique; amountCents Int; currency String; feeCents Int; status PaymentStatus @default(OPEN); refundFailure String?; expiresAt Timestamptz; createdAt; updatedAt; @@index([status, expiresAt]) }`.
  - `model StripeEvent { id String @id; type String; account String?; receivedAt @default(now()) }`.
  - Migration CHECKs: `Payment_amount_positive (amountCents > 0)`, `Payment_fee_within (feeCents >= 0 AND feeCents <= amountCents)`, `Payment_refund_failure_when_failed ((status = 'REFUND_FAILED') = (refundFailure IS NOT NULL))`.
- Shared:
  - `BOOKING_STATUSES` = `['PENDING','AWAITING_PAYMENT','CONFIRMED','CANCELLED','COMPLETED']`; `updateBookingStatusSchema` still excludes `PENDING` and also `AWAITING_PAYMENT`.
  - `PAYMENT_STATUSES`, `PaymentStatus`.
  - `PaymentDto { status: PaymentStatus; amountCents: number; currency: string; refundFailure: string | null }`; `BookingDto.payment: PaymentDto | null`.
  - `BookingConfirmationDto.payment: { sessionId: string; url: string; expiresAt: string } | null`.
  - `PaymentStateDto { status: BookingStatus; reference: string }` (public status by session id).
  - `checkoutParamsSchema { tenantSlug, sessionId: z.string().regex(/^cs_(test|live)_[A-Za-z0-9]{10,200}$/) }`.
  - `StripeConnectionDto { connected: boolean; chargesEnabled: boolean }`.
  - `StorefrontDto.paysOnline: boolean`.

- [ ] **Step 1: Shared tests** (`payments.test.ts`, `enums.test.ts`): statuses lists exactly as above; `updateBookingStatusSchema` refuses `AWAITING_PAYMENT`; `checkoutParamsSchema` refuses `cs_x`, `../x` and an unknown key. Run → FAIL. Implement → PASS.
- [ ] **Step 2: Schema and migration**, drafted on a throwaway database (`booking_migrate_draft`, dropped after); `prisma migrate diff` from the migrated test database to the schema is empty.
- [ ] **Step 3: Fix what the new fields break, no behaviour yet:** `toBookingDto` gives `payment: null`, confirmations `payment: null`, storefront `paysOnline: false`; `MOVES` gets `AWAITING_PAYMENT: ['CANCELLED']`; the storefront's business is mapped field by field so `stripeAccountId` never reaches a DTO. `pnpm typecheck && pnpm test` → PASS.
- [ ] **Step 4: Commit** `feat(db): add payments` (schema, migration, shared, the no-behaviour fixes).

### Task 4: Connecting Stripe, and the webhook route

**Files:**
- Create: `apps/api/src/modules/payments/{controller,connect,events,repository}.ts`, `apps/api/test/payments-connect.test.ts`, `apps/api/test/webhook.test.ts`
- Modify: `apps/api/src/app.ts`, `apps/api/src/plugins/limits.ts` (exempt the webhook), `apps/api/test/helpers.ts` (`startApp` takes `payments?: Payments`)

**Interfaces:**
- Routes (owner only, 503 `NotSetUp` "Payments are not set up" when `env.stripe` is null):
  - `GET /api/tenant/stripe` → `{ stripe: StripeConnectionDto }`
  - `POST /api/tenant/stripe/connect` → `{ url }`: creates the account once (idempotency key `account-<tenantId>`, audit `stripe.connected`), stores `stripeAccountId`, returns an onboarding link with `return_url` and `refresh_url` `${APP_ORIGIN}/dashboard/settings?stripe=return`.
  - `POST /api/tenant/stripe/refresh` → `{ stripe }`: reads `canCharge` fresh and stores it (audit `stripe.charges_changed` only when it changed; `cache.forget('business:<slug>')`).
- `POST /api/stripe/webhook` (public, `csrf: false`, no rate limit, raw body via a buffer parser in its own encapsulated plugin, `bodyLimit` 512 KiB): `payments.verifyEvent` → 400 "Bad signature" on failure, before anything is read; insert `StripeEvent` first in the same transaction as the event's effect — a duplicate id answers 200 and changes nothing; an unknown account or object → logged, recorded, 200.
- `events.ts`: `handleEvent(deps, event: StripeEventInput): Promise<void>` with a `switch` on type; this task handles `account.updated` (set `chargesEnabled` from `object.charges_enabled` for the tenant whose `stripeAccountId = event.account`; forget the business cache). Later tasks add cases.
- Storefront: `paysOnline = env.stripe !== null && tenant.chargesEnabled`.

- [ ] **Step 1: Tests**, `payments-connect.test.ts`: `'an owner connects: one account, an onboarding link, audited'`; `'connecting twice reuses the account'`; `'staff cannot connect or read the connection'`; `'refresh reads Stripe and the storefront then pays online'`; `'without Stripe settings the routes answer 503 and the storefront does not pay online'`. `webhook.test.ts`: `'a bad or missing signature is refused before anything changes'`; `'account.updated enables charges for that business only'` (two businesses); `'the same event twice changes nothing the second time'`; `'an event for an unknown account is answered 200 and changes nothing'`; `'Stripe is never rate-limited'` (limits lowered to 1/min, 5 webhooks → all 200); `'the webhook needs no CSRF token or origin'`. Run → FAIL.
- [ ] **Step 2: Implement.** Run → PASS. Whole `pnpm test` → PASS.
- [ ] **Step 3: Commit** `feat(api): connect a business's Stripe account`.

### Task 5: Paying to book

**Files:**
- Create: `apps/api/src/modules/payments/{checkout,sweep}.ts`, `apps/api/test/pay-to-book.test.ts`
- Modify: `apps/api/src/modules/bookings/service.ts` (`createBooking`), `apps/api/src/modules/storefront/controller.ts`, `apps/api/src/modules/payments/events.ts`, `apps/api/src/modules/email/templates.ts`, `apps/api/src/server.ts` (start the sweep)

**Interfaces:**
- `createBooking` at a business with `paysOnline`: same transaction as today, but the booking starts `AWAITING_PAYMENT`, a `Payment` row is written (`OPEN`, `expiresAt = now + 30 min`, `feeCents` from `feeBps`) and no mail is written. Then, outside the transaction, `startCheckout` with idempotency key `checkout-<paymentId>`, `successUrl ${origin}/t/<slug>/booked?paid={CHECKOUT_SESSION_ID}`, `cancelUrl ${origin}/t/<slug>/booked`; the session id and url are stored on the payment. The response's `payment` is filled. The same request again (same key) finds the booking: open payment with a session → same `payment`; without one yet → starts it again (same Stripe key, same session).
- `GET /api/t/:tenantSlug/checkout/:sessionId` (public, `checkoutParamsSchema`) → `{ payment: PaymentStateDto }`, the payment looked up by session id and the business's tenantId; another business's session → 404.
- `events.ts` gains:
  - `checkout.session.completed` with `payment_status: 'paid'` → `paid(deps, tenant, session)`: in `inTurn(slotId)`, payment `OPEN|EXPIRED` → `PAID` with `paymentIntentId`; booking `AWAITING_PAYMENT` → `CONFIRMED`, audit `payment.paid` and `booking.status_changed` (actor null), mails `bookingConfirmed` to the customer and `bookingForBusiness` to the business. If the booking is already `CANCELLED` (released): refund at once (`refund-<paymentId>`), payment `REFUNDED`, audit `payment.late_refunded`, mail `paymentTooLate` to the customer; if Stripe refuses, payment `REFUND_FAILED` with Stripe's message, audit `payment.refund_failed`, mail `refundFailed` to the business; if Stripe is unreachable the handler throws, the event is not recorded and the route answers 500 so Stripe sends it again.
  - `checkout.session.expired` → `released(deps, tenant, session)`: payment `OPEN` → `EXPIRED`, booking `AWAITING_PAYMENT` → `CANCELLED`, places released, audit `payment.expired`. No mail.
  - Both check `session.metadata.bookingId === payment.bookingId`; otherwise logged and nothing changes.
- `sweep.ts`: `sweepHolds({ prisma, payments, now }): Promise<number>`, every 60 s: payments `OPEN` with `expiresAt < now - 2 min`; no session → released; else `readCheckout`: complete and paid → `paid`; open → `expireCheckout` then `released`; expired → `released`. One failing payment does not stop the round.
- Templates: `paymentTooLate(business, booked, email)` ("Your payment for <tour> on <date> arrived after your hold ran out. It has been refunded in full; the date was not booked."), `refundFailed(business, booked, reason, link)` (to the business: "A refund of <amount> for booking <reference> failed: <reason>. Open the booking to try again.").

- [ ] **Step 1: Tests** (`pay-to-book.test.ts`, with `fakePayments` and signed events):
  - `'at a business that takes payment, booking holds the places and starts one checkout'` (status `AWAITING_PAYMENT`, `booked` raised, one session, 30-minute expiry, no mail yet)
  - `'the same request sent again gets the same session'`
  - `'Stripe down: 503, places held, the same request again starts the session'` (Review Focus 3)
  - `'a paid session confirms the booking, mails both, once even if sent twice'` (Review Focus 1)
  - `'completed and expired arriving together: confirmed once, places released never'` (send both concurrently; Review Focus 1)
  - `'an expired session releases the places and mails nobody'`
  - `'a payment after the release is refunded, the date not oversold, the customer told'`
  - `'a late payment Stripe refuses to refund is marked failed and the business told'`
  - `'an event whose metadata names another business's booking changes nothing'` (Review Focus 2)
  - `'the sweep expires an open session past its hold, and confirms one that was paid'`
  - `'the status by session id: this business only, and it follows the booking'` (Review Focus 4)
  - `'a business without Stripe still takes requests as before'`
  Run → FAIL.
- [ ] **Step 2: Implement.** Run → PASS; `pnpm test` → PASS (booking concurrency and tenant isolation suites included).
- [ ] **Step 3: Commit** `feat(api): take payment to book`.

### Task 6: Cancelling, refunds and trying again

**Files:**
- Create: `apps/api/src/modules/payments/refunds.ts`, `apps/api/test/refunds.test.ts`
- Modify: `apps/api/src/modules/bookings/{service,controller,repository}.ts`, `apps/api/src/modules/payments/events.ts`, `apps/api/src/modules/email/templates.ts`

**Interfaces:**
- `setStatus(id, 'CANCELLED')` when the booking has a payment:
  - `AWAITING_PAYMENT`: `expireCheckout` first (Stripe down → 503, nothing changes); if Stripe says it completed meanwhile, handle it as paid (`paid` of Task 5), then go on as for `CONFIRMED`. Else booking `CANCELLED`, payment `EXPIRED`, places released, audit as today.
  - `CONFIRMED` with payment `PAID`: `refund` with key `refund-<paymentId>` first; refused → 409 with Stripe's message, booking unchanged; down → 503, unchanged. Accepted → in one transaction booking `CANCELLED`, places released, payment `REFUNDED` with `refundId`, audit `booking.status_changed` and `payment.refunded`, `bookingCancelled` mail with the refund line.
- `toBookingDto` fills `payment` (repository `include` adds the payment's `status, amountCents, currency, refundFailure`).
- `POST /api/tenant/bookings/:id/refund` (members) → `{ booking }`: only for payment `REFUND_FAILED`; refunds again with key `refund-<paymentId>-<n>` where n counts `payment.refund_retried` audit rows + 1; accepted → `REFUNDED`, `refundFailure` null, audit `payment.refund_retried`; refused → stays failed with the new reason, 409.
- `events.ts`: `refund.updated` / `refund.failed` with `status: 'failed'` → payment found by `refundId` and tenant, `REFUNDED` → `REFUND_FAILED` with `failure_reason`, audit `payment.refund_failed`, mail `refundFailed` to the business; `status: 'succeeded'` → nothing to change.
- `counts()` and the dashboard lists are unchanged; `AWAITING_PAYMENT` is a status filter like the others.

- [ ] **Step 1: Tests** (`refunds.test.ts`):
  - `'cancelling a paid booking refunds it and then cancels it, mailing the customer'`
  - `'a refund Stripe refuses at once leaves the booking as it was and says why'`
  - `'Stripe down while cancelling a paid booking: 503 and nothing changed'` (Review Focus 3)
  - `'cancelling a booking awaiting payment expires its session and releases its places'`
  - `'cancelled at the moment it is paid: confirmed, then refunded and cancelled'` (the fake completes the session on `expireCheckout`; Review Focus 5)
  - `'a booking awaiting payment cannot be confirmed by hand'` (409)
  - `'a refund failing later shows on the booking and the business is mailed'`
  - `'trying the refund again succeeds once, with a new idempotency key'`
  - `'another business's booking cannot be refunded'` (404)
  Run → FAIL.
- [ ] **Step 2: Implement.** Run → PASS; `pnpm test` → PASS.
- [ ] **Step 3: Commit** `feat(api): refund cancelled bookings, and try failed refunds again`.

### Task 7: Web pages

**Files:**
- Create: `apps/web/components/dashboard/payments-card.tsx`, `apps/web/lib/payments.ts`, `apps/web/lib/payments.test.ts`
- Modify: `components/dashboard/settings.tsx`, `booking-detail.tsx`, `status-badge.tsx`, `filters.tsx`, `components/storefront/booking-form.tsx`, `confirmation.tsx`, `app/t/[tenantSlug]/booked/page.tsx`

**Interfaces:**
- `lib/payments.ts`: `paymentLabel(status: PaymentStatus): string` (`OPEN` "Awaiting payment", `PAID` "Paid", `EXPIRED` "Not paid", `REFUNDED` "Refunded", `REFUND_FAILED` "Refund failed"); `waitingFor(payment: { expiresAt: string }, now: Date): 'open' | 'over'`; `connectionLabel(c: StripeConnectionDto): string` ("Not connected", "Onboarding not finished", "Taking payments").
- Settings (owner): a "Payments" card: the label; button "Connect Stripe" (not connected) or "Continue onboarding" (connected, not charging), both going to the returned url; back at `?stripe=return` it calls refresh once and shows the new state. Without Stripe settings (503) it says "Payments are not set up on this site."
- Booking form: when `paysOnline`, the button reads "Continue to payment"; after the answer it stores the confirmation and goes to `payment.url` with `window.location.assign`.
- Booked page: with a `payment`, title "Waiting for your payment" and polls `/api/t/<slug>/checkout/<sessionId>` every 2 s up to 60 s: `CONFIRMED` → "Booking confirmed" with the reference; `CANCELLED` → "Not paid: the places were released"; still `AWAITING_PAYMENT` after 60 s or arriving back without `?paid=` → "Your payment has not arrived yet" with a "Pay now" link to `payment.url` while `waitingFor` is `open`. Without a payment, as today.
- Dashboard: status badge and filter know `AWAITING_PAYMENT` ("Awaiting payment"); no "Confirm" button for it; booking detail shows the payment label and amount, Stripe's reason when failed, and "Try refund again" (calls the refund route) when `REFUND_FAILED`.

- [ ] **Step 1: `lib/payments.test.ts`** for the three functions. Run → FAIL. Implement → PASS.
- [ ] **Step 2: Build the pages.** `pnpm --filter web typecheck`, `pnpm lint`, `pnpm build` → PASS.
- [ ] **Step 3: Commit** `feat(web): pay to book, and show payments to the business`.

### Task 8: Journeys, CI, deploy guide and simulated server

**Files:**
- Create: `ops/stripe-standin.yml` (compose override: service `stripe` on the `edge` network, `127.0.0.1:12112:12111`, `PUBLIC_URL=http://127.0.0.1:12112`, `WEBHOOK_URL=http://api:4000/api/stripe/webhook`, `WEBHOOK_SECRET=${STRIPE_WEBHOOK_SECRET}`; api gets `STRIPE_API_URL=http://stripe:12111`)
- Modify: `apps/web/e2e/{setup,visitor,dashboard}.spec.ts`, `.github/workflows/ci.yml` (`COMPOSE_FILE` adds the override; throwaway `STRIPE_SECRET_KEY=sk_test_ci_standin`, `STRIPE_WEBHOOK_SECRET=whsec_ci_standin`), `docs/DEPLOY.md` (section `## 10. Turning payments on`), `ops/sim/{guide.mjs,guide.test.mjs,run.mjs,compose.yml}`, `docs/TESTING.md`

**Interfaces:**
- `e2e/setup.ts`: `connectStripe(business)` (owner connects through the API, then finishes onboarding on the stand-in with `POST /_test/...` or by its page), `standin(path)` for the test hooks.
- Journeys: `'a visitor pays and the booking is confirmed'` (book → stand-in checkout → Pay → waiting page → "Booking confirmed"); `'a visitor who backs out can pay the same checkout again'` (Back → "Your payment has not arrived yet" → Pay now → confirmed); `'a hold that runs out releases the places'` (`/_test/expire`, the date shows the places again, the page says not paid); `'the owner connects Stripe from settings'`; `'cancelling a paid booking refunds it'` (dashboard shows "Refunded"); `'a failed refund can be tried again'` (`/_test/fail-refund`, "Refund failed", Try refund again → "Refunded").
- Guide section 10: create the Stripe test keys, enable Connect, add the webhook endpoint `https://<site>/api/stripe/webhook` listening to connected accounts' events (`account.updated`, `checkout.session.completed`, `checkout.session.expired`, `refund.updated`, `refund.failed`), then a runnable block setting `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `PLATFORM_FEE_BPS` with `nano .env`, `docker compose up -d --wait --no-build api web` and the ready check.
- Simulation: the stand-in runs on the sim network; section 10 is run with the editor replaced, as section 9 is; journeys over https include the paying ones.

- [ ] **Step 1: Write the journeys.** Run them against a throwaway `booking-verify` stack with both overrides → watch them fail where the page is missing, then pass (Task 7's pages exist, so most pass at once; break one thing on purpose — the stand-in's webhook secret — and see the paying journey fail, then restore).
- [ ] **Step 2: CI and the guide**; `node --test ops/sim/` with a new test that section 10 turns into a script without `nano` → FAIL, then PASS.
- [ ] **Step 3: `node ops/sim/run.mjs all`** (after committing: it builds from HEAD) → every check passes, the load test still within targets.
- [ ] **Step 4: Commits** `test(web): walk the payment journeys` (journeys, override, CI) and `docs(repo): turn payments on in the deploy guide` (guide, sim, TESTING.md).

### Task 9: Once, against Stripe's test mode (with the user)

Not automated; it needs the user's Stripe test account.

- [ ] **Step 1: The user** enables Connect in their test account, puts `STRIPE_SECRET_KEY` (`sk_test_…`) in the local `.env`, and, with permission given, installs the Stripe CLI and runs `stripe listen --forward-connect-to localhost/api/stripe/webhook`, putting the `whsec_…` it prints into `.env` as `STRIPE_WEBHOOK_SECRET`. The builder never reads `.env` or prints these.
- [ ] **Step 2:** Start the stack with the user's `.env` (no stand-in), sign in as a test business's owner, Connect Stripe; the user completes Stripe's test onboarding; refresh shows "Taking payments".
- [ ] **Step 3:** The user books and pays with Stripe's test card `4242 4242 4242 4242`; the booking shows "Booking confirmed" only after the webhook; the owner cancels it; Stripe shows the refund.
- [ ] **Step 4:** Write what was seen (times, states, nothing secret) into `docs/TESTING.md` under "Stripe test mode, by hand"; commit `docs(repo): record the run against Stripe's test mode`. The README is updated at the end of Phase 2.
