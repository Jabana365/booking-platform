# Patterns — Established Conventions

**Check before building something new. Add a pattern once it has been used three times.**

```
## Pattern name
**Use when:** ...
**Example:** path/to/file.ext:line
**Don't:** the tempting alternative and why it's wrong here
```

---

## Tenant-scoped module
**Use when:** adding an API module over tenant-owned data.
**Example:** `apps/api/src/modules/packages/` (repository takes a `TenantScope`, picks fields one by one and returns nothing for another tenant's id; service checks roles and writes the audit row in the same transaction; controller declares params, body and query schemas and uses `memberOnly` or `ownerOnly`).
**Don't:** accept a tenant id as an argument, spread request input into `data`, or answer 403 for another tenant's row.

## Isolation and race tests
**Use when:** a route touches tenant data, or two requests can change the same row.
**Example:** `apps/api/test/slots.test.ts` (another business gets 404 and nothing changes; `whileUncommitted` holds a competing transaction open).
**Don't:** rely on `Promise.all` alone to prove an ordering.

## Signed-in screen
**Use when:** a dashboard or admin screen reads or changes data.
**Example:** `apps/web/components/dashboard/inquiry-list.tsx` (`useLoad` or `usePages` to read, `useRequest` to write, `LoadFailure` and `Loading` while there is nothing to show, then read again after every change, refused ones included).
**Don't:** fetch in a server component, keep a changed copy of a row in state, or offer a move the API will refuse.

## Form
**Use when:** something typed goes to the API.
**Example:** `apps/web/components/dashboard/staff-list.tsx` (`formBody` with the shared schema, or a tested body function in `lib/` where text has to be converted; `Field` with the error beside it; `useFocusOnError`; a refusal in `Problem`).
**Don't:** repeat a rule the shared schema already holds, or send an optional field empty.

## Confirm before what cannot be undone
**Use when:** cancelling, deleting or suspending.
**Example:** `apps/web/components/dashboard/booking-detail.tsx` (the question replaces or follows the button, names the effect, and offers the way back).
**Don't:** use `window.confirm`.

## Storefront link
**Use when:** linking from a page under `/t/<slug>`.
**Example:** `apps/web/components/storefront/calendar.tsx` imports `Link` from `components/storefront/link`.
**Don't:** import `next/link` there: it reads every link in view ahead, and each read costs the API two requests of the visitor's allowance.

## Limiting a route
**Use when:** a new route checks a password or lets the public write.
**Example:** `apps/api/src/modules/storefront/controller.ts` (`config: { limit: 'public-write' }`; every route is already counted by address, and member routes by business).
**Don't:** count in the handler: a refused or invalid request would then be free.

## Changing something a visitor can see
**Use when:** a service changes a business or its tours.
**Example:** `apps/api/src/modules/packages/service.ts` (after the transaction, `cache.forget` for the group the change touched).
**Don't:** forget inside the transaction (a read could put the old value back), or cache anything counted or signed in. A test that changes the database behind the app has to start it with `CATALOG_CACHE_TTL_SECONDS: '0'`.