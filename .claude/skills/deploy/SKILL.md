---
name: deploy
description: Deploy booking-platform to the DigitalOcean droplet (Docker Compose behind Caddy) and verify it is healthy. Use when asked to deploy, release, restart production, or check production health.
---

# Deploy

The commands are in `docs/DEPLOY.md`; follow it, do not retype it from memory.

## Before
- `pre-push-audit` passed
- The user explicitly asked to deploy to production in this conversation
- The release tag is pushed by the user, and the "Release images" workflow passed. Nothing is built on the server
- Treat the server as read-only until the user approves the exact command

## Release (guide, sections 4 and 6)
Back up, pull, migrate only if the release has a migration (say so first), `up -d --wait --no-build`.
Data migrations and one-off scripts never run as part of a release.

## Health
```bash
curl -fsS -o /dev/null -w '%{http_code} %{time_total}s\n' https://$APP_DOMAIN/api/health
curl -fsS -o /dev/null -w '%{http_code} %{time_total}s\n' https://$APP_DOMAIN/api/ready
curl -fsS -o /dev/null -w '%{http_code} %{time_total}s\n' https://$APP_DOMAIN/t/<a-known-tenant-slug>
docker compose ps && docker stats --no-stream
```
Also load one storefront page and confirm a recent change by its owner shows.

## A failed check
Roll back (guide, section 6). Restore a backup only if data was damaged (section 5).

## Report
Release tag, migration run (y/n), health check output, container memory, anything left for the user.
