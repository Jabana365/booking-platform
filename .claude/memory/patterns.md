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
