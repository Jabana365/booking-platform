---
name: deploy
description: Deploy booking-platform to the DigitalOcean droplet (Docker Compose behind Caddy) and verify it is healthy. Use when asked to deploy, release, restart production, or check production health.
---

# Deploy

> Not deployable yet: no application code or Dockerfiles exist until Phase 1 step 1. Update the
> commands below as `docker-compose.yml` and the registry choice are finalized.

## 1 — Preconditions
- `pre-push-audit` passed
- The user explicitly asked to deploy to production in this conversation
- Images were built in CI or locally, never on the droplet

## 2 — Deploy
```bash
# on the droplet, as the deploy user, in /opt/booking-platform
docker compose pull
docker compose run --rm api pnpm --filter api prisma migrate deploy   # only if the release contains a migration; state it first
docker compose up -d api web          # restart only what changed
docker compose ps
```
Data migrations and one-off scripts do NOT run as part of a code deploy — run them
explicitly after, and verify with before/after counts. Take a `pg_dump` before any
migration that drops or rewrites data.

## 3 — Health check
```bash
curl -fsS -o /dev/null -w '%{http_code} %{time_total}s\n' https://$APP_DOMAIN/api/health
curl -fsS -o /dev/null -w '%{http_code} %{time_total}s\n' https://$APP_DOMAIN/api/ready
curl -fsS -o /dev/null -w '%{http_code} %{time_total}s\n' https://$APP_DOMAIN/t/<a-known-tenant-slug>
docker stats --no-stream
```
Also load one storefront page and confirm a recent admin edit is visible (cache invalidation works).

## 4 — Rollback
```bash
# redeploy the previous image tag
IMAGE_TAG=<previous-tag> docker compose up -d api web
# schema: migrations are forward-safe; restore from the pre-deploy pg_dump only if data was damaged
```

## Report
Commit/image tag deployed, migration run (y/n), health check output, container memory, anything left for the user.
