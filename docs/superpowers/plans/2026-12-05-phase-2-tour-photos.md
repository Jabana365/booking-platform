# Phase 2 Tour Photos (Plan 2a) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An owner adds up to 8 described photos to a tour, uploaded by the browser straight to storage; visitors see the cover on the tour list and a swipeable gallery on the tour page.

**Architecture:** The API signs short-lived upload links for keys it chooses under the business's folder, then checks the stored object before a photo counts. Photos are public objects read straight from a public base address; the web server neither processes nor stores them. In every environment here, rclone's S3 server stands in for Spaces, with a second rclone server giving the public read.

**Tech Stack:** Phase 1 stack, plus `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner` 3.1185.0 in the API. One migration.

**Spec:** `docs/superpowers/specs/2026-12-05-phase-2-design.md` (Tour photos). Also `CLAUDE.md`, `docs/BRIEF.md`, `.claude/memory/{decisions,mistakes,patterns}.md`, `docs/DEPLOY.md`, `docs/TESTING.md`.

## Choices for you to check

| Choice | Recommended | Instead |
|---|---|---|
| S3 client | AWS's own SDK: two packages, about 3.4 MB unpacked plus their dependencies, downloaded from npm. Signing requests by hand is security code best not written again | Sign with `node:crypto` (about 80 lines to get exactly right, no download) |
| The stand-in's image | Built from `ops/backup.Dockerfile`, which already has rclone: nothing new downloaded | The official `rclone/rclone` image (about 30 MB) |
| Who manages photos | Owners only, like the rest of a tour | Staff too |
| On the simulated server | The stand-in also answers over `https` with a certificate made by the runner, so the browser journeys can upload from an `https` page | Check photos there from the runner only, not in the browser |

## Global Constraints

- TypeScript strict; no `any`, no `@ts-ignore`. No runtime raw SQL. New dependencies: only the two above, pinned exactly, with a `decisions.md` entry.
- A business is known only from the session (dashboard) or the resolved slug (storefront). An object key is always `tenants/<tenantId>/tours/<packageId>/<uuid>.<jpg|png|webp>`, made by the API; no key, URL or tenant id is ever taken from a request.
- Up to 8 photos per tour, counting uploads not yet confirmed and not yet expired. JPEG, PNG or WebP. At most `UPLOAD_MAX_BYTES` (default 5,242,880). Description 1 to 200 characters, `textSchema` rules, required.
- A photo counts only after the API has read the stored object's type and size and found them equal to what it signed. Anything else is deleted, with its row.
- Writers of one tour's photos take turns: each such transaction first touches the tour's row (`updateMany` on `Package` with its tenant and id), so the 8-photo limit and the order cannot be broken by two requests at once.
- Every change writes an `AuditLog` row in its transaction (`photo.added`, `photo.described`, `photo.reordered`, `photo.removed`, `photo.expired`) and calls `cache.forget` for the business's catalog after it commits.
- Storage env, all or none: `SPACES_ENDPOINT`, `SPACES_REGION`, `SPACES_BUCKET`, `SPACES_KEY`, `SPACES_SECRET`, `MEDIA_BASE_URL`; optional `SPACES_UPLOAD_ENDPOINT` (the address the browser uploads to, when it differs from the API's, as with a stand-in inside Docker). Without them the photo routes answer 503 "Photos are not set up" and everything else works.
- The upload link expires after 10 minutes and signs `content-type`, `content-length` and `x-amz-acl: public-read`. An upload not confirmed within 1 hour is removed by a sweep in the API, every 10 minutes, as the email worker runs.
- The web server never fetches, resizes or caches an image (`unoptimized`). The page's content policy allows `MEDIA_BASE_URL`'s origin in `img-src` and the upload origin in `connect-src`, and nothing else new.
- Storage failures: a failed HEAD or DELETE answers 503 and changes nothing in the database.
- Branch `phase-2-payments`. Commit only after the user approves this plan's commit list; the user pushes. Every commit builds and passes the checks that exist at that point.

## Review Focus

1. Another business's tour or photo id in the path: 404, and nothing signed, read or deleted under another business's folder (Task 3).
2. The browser uploads something other than it declared (larger, another type, nothing at all): the photo never counts and the object is gone (Task 3).
3. Two uploads at once when 7 photos exist; a reorder racing a removal: never 9 photos, never a gap or duplicate in the order (Task 3).
4. Storage unreachable or slow: the dashboard says so, the storefront still shows tours with the photos it knows of, no request hangs (Tasks 1, 3, 4).
5. A description with markup or a very long word: shown as text, never breaks the gallery (Tasks 4, 5).

## File Structure

```
apps/api/src/plugins/storage.ts                   S3 client: sign, look, remove (new)
apps/api/src/modules/photos/                      controller, service, repository, sweep (new)
apps/api/prisma/                                  migration: TourPhoto
packages/shared/src/catalog.ts                    photo schemas and DTOs
apps/api/src/modules/{packages,storefront}/       photos in tour DTOs
apps/web/components/dashboard/tour-photos.tsx     manager on the tour form (new)
apps/web/components/storefront/gallery.tsx        cover and gallery (new)
apps/web/lib/csp.ts  apps/web/proxy.ts
docker-compose.test.yml  ops/storage-standin.yml  docker-compose.yml  .env.example  .github/workflows/ci.yml
docs/DEPLOY.md  ops/sim/  ops/k6/booking-1000.js
```

---

### Task 1: Storage and its stand-in

**Files:** Create `apps/api/src/plugins/storage.ts`, `apps/api/test/storage.test.ts`, `ops/storage-standin.yml`; modify `apps/api/src/config/env.ts`, `apps/api/test/env.test.ts`, `docker-compose.test.yml`, `apps/api/package.json`, `pnpm-lock.yaml`, `.env.example`, `.claude/memory/decisions.md`.

**Interfaces (Produces):**
- Env: the storage variables above, parsed as a group into `env.storage: StorageEnv | null`; `UPLOAD_MAX_BYTES` int 1..20,971,520, default 5,242,880. URLs are `http(s)://` with no path except `MEDIA_BASE_URL`, which may have one.
- `createStorage(env: StorageEnv): Storage` where `Storage` is:
  - `signUpload(key: string, contentType: string, bytes: number): Promise<{ url: string; headers: Record<string, string> }>`: a PUT link to the upload endpoint, 10 minutes, the three signed headers returned for the browser to send.
  - `look(key: string): Promise<{ contentType: string; bytes: number } | null>`: HEAD; `null` when absent; throws `StorageUnavailable` on anything else, within 5 s.
  - `remove(key: string): Promise<void>`: DELETE, absent is fine; throws `StorageUnavailable` likewise.
  - `publicUrl(key: string): string`: `MEDIA_BASE_URL` + `/` + key.
- `docker-compose.test.yml` service `storage`: built from `ops/backup.Dockerfile`, runs `rclone serve s3` on 9000 (published `127.0.0.1:59000`, `--auth-key`, `--allow-origin http://localhost:3000`) and `rclone serve http` read-only on 9001 (`127.0.0.1:59001`) over the same folder, bucket `booking-photos` made at start, data in `tmpfs`, healthcheck. `ops/storage-standin.yml`: the same service, as an override for `docker-compose.yml` on the `data` network, for CI's stack and local stack checks.

- [ ] **Step 1:** Install the two packages (with the user's permission, given by approving this plan); add the `decisions.md` entry (why the SDK, why a stand-in, why public objects).
- [ ] **Step 2:** Failing tests in `storage.test.ts`, against the stand-in:
  - `a signed link uploads the declared file, and look reports its type and size`
  - `a link signed for one size refuses a larger body` (expect the PUT to fail; if the stand-in accepts it, the test asserts instead that `look` reports the true size, and the ledger records that the confirm step is the only guard there)
  - `a link signed for one type refuses another`
  - `the uploaded file is readable without keys at its public address`
  - `remove deletes it, and removing again is fine`
  - `a browser at the site's origin may upload: the preflight is answered` (OPTIONS with `Origin: http://localhost:3000`)
  - `an unreachable store throws StorageUnavailable within 5 s`
  - And in `env.test.ts`: `storage settings are all or none`; `UPLOAD_MAX_BYTES has its bounds`.
- [ ] **Step 3:** Run → FAIL (no module).
- [ ] **Step 4:** Implement. Path-style addressing (`forcePathStyle`); the API's client uses `SPACES_ENDPOINT`, the signer `SPACES_UPLOAD_ENDPOINT ?? SPACES_ENDPOINT`; requests time out after 5 s.
- [ ] **Step 5:** Run → PASS; `pnpm test`, `pnpm typecheck`, `pnpm lint`.
- [ ] **Step 6:** If the stand-in cannot verify a presigned PUT at all, stop and report: the stand-in choice is wrong.
- [ ] **Step 7:** Commit `feat(api): sign uploads to storage, with a local stand-in`.

### Task 2: The photo table and its schemas

**Files:** Modify `apps/api/prisma/schema.prisma`, new migration, `apps/api/test/schema.test.ts`, `packages/shared/src/catalog.ts`, `packages/shared/src/catalog.test.ts`.

**Interfaces (Produces):**
- `TourPhoto`: `id` uuid7, `tenantId`, `packageId` (composite FK to `Package(tenantId, id)`, Restrict), `key` unique, `contentType`, `bytes`, `description`, `position` int, `confirmedAt` nullable, `createdAt`. Index `(tenantId, packageId, position)`. CHECKs: `bytes > 0`, `position >= 0`, `contentType IN ('image/jpeg','image/png','image/webp')`, `key LIKE 'tenants/' || "tenantId" || '/tours/' || "packageId" || '/%'`.
- Shared: `photoContentTypeSchema`; `addPhotoSchema = strictObject({ contentType, bytes: int 1..20,971,520, description: textSchema(200) })` (the API applies `UPLOAD_MAX_BYTES`); `describePhotoSchema = strictObject({ description })`; `orderPhotosSchema = strictObject({ ids: array of uuid, 1..8, unique })`; `PhotoDto { id, url, description, contentType, bytes }`; `PackageDto` gains `photos: PhotoDto[]` (confirmed, in order); `PublicPhotoDto { url, description }`; `PublicPackageDto` gains `photos: PublicPhotoDto[]`.

- [ ] **Step 1:** Failing tests: `schema.test.ts` — `a photo's key must sit under its own business and tour`, `a photo of another type is refused`; `catalog.test.ts` — the three schemas accept good input and refuse unknown keys, control characters, a ninth id, duplicates.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Migration and schemas. **Step 4:** Run → PASS; whole suite.
- [ ] **Step 5:** Commit `feat(db): add tour photos` and `feat(shared): describe tour photos` (two commits: schema first).

### Task 3: The photos API

**Files:** Create `apps/api/src/modules/photos/{controller,service,repository,sweep}.ts`, `apps/api/test/photos.test.ts`; modify `apps/api/src/app.ts`, `apps/api/src/server.ts`, `apps/api/src/modules/packages/service.ts`, `apps/api/test/helpers.ts` (a helper that uploads a file through a signed link).

**Interfaces:**
- Consumes: `Storage` (Task 1), `TourPhoto` and shared schemas (Task 2).
- Produces, all `ownerOnly`, all 503 when storage is not set up:
  - `POST /api/tenant/packages/:id/photos` body `addPhotoSchema` → 201 `{ photo: { id }, upload: { url, headers } }`; 413 over `UPLOAD_MAX_BYTES`; 409 "A tour has at most 8 photos".
  - `POST /api/tenant/packages/:id/photos/:photoId/confirm` → 200 `{ photo: PhotoDto }` at the end of the order; 422 "The upload did not arrive as declared" (object removed, row removed); 404 if already expired.
  - `PATCH /api/tenant/packages/:id/photos/:photoId` body `describePhotoSchema` → 200 `{ photo }`.
  - `PUT /api/tenant/packages/:id/photos/order` body `orderPhotosSchema` → 200 `{ photos }`; 409 unless the ids are exactly the tour's confirmed photos.
  - `DELETE /api/tenant/packages/:id/photos/:photoId` → 204; the object first, then the row; positions closed up.
  - `GET /api/tenant/packages[/:id]` include `photos`.
  - `startPhotoSweep({ app, prisma, storage })` in `server.ts`, removing unconfirmed photos older than 1 hour, one audit row each.

- [ ] **Step 1:** Failing tests in `photos.test.ts`:
  - `an owner adds a photo: signs, uploads, confirms, and the tour lists it`
  - `staff cannot add, reorder, describe or remove photos`
  - `another business's tour or photo answers 404 and signs nothing` (and no object appears under either folder)
  - `the key is chosen by the API, under the business and tour`
  - `a ninth photo is refused, counting uploads not yet confirmed`
  - `two uploads at once with seven photos: one succeeds, one is refused` (use `whileUncommitted`)
  - `an upload larger or of another type than declared is refused at confirm and removed`
  - `confirming before anything was uploaded is refused and removed`
  - `reorder needs exactly the tour's photos; the first is the cover`
  - `removing a photo deletes its file and closes up the order`
  - `with storage unreachable, confirm and remove answer 503 and change nothing`
  - `without storage settings every photo route answers 503 and tours still work`
  - `every change writes its audit row and clears the catalog`
  - `the sweep removes an unconfirmed upload after an hour, and its file`
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement (repositories built with `TenantContext`; the turn-taking touch first in every write). **Step 4:** Run → PASS; whole suite.
- [ ] **Step 5:** Commit `feat(api): manage tour photos`.

### Task 4: Photos in the public catalog

**Files:** Modify `apps/api/src/modules/storefront/{repository,service}.ts`, `apps/api/test/storefront.test.ts`, `apps/api/test/catalog-cache.test.ts`.

- [ ] **Step 1:** Failing tests: `a published tour lists its confirmed photos in order, with public addresses`; `unconfirmed photos are never shown`; `adding, reordering, describing or removing a photo is seen at once` (cache cleared); `another business's photos never appear`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Include photos in the cached tour list and detail (photos are public). **Step 4:** Run → PASS; whole suite.
- [ ] **Step 5:** Commit `feat(api): show tour photos on the storefront`.

### Task 5: The web pages

**Files:** Create `apps/web/components/dashboard/tour-photos.tsx`, `apps/web/components/storefront/gallery.tsx` and their tests; modify `apps/web/components/dashboard/tour-form.tsx`, the storefront list and tour page components, `apps/web/lib/csp.ts`, `apps/web/lib/csp.test.ts`, `apps/web/proxy.ts`, `docker-compose.yml` (web gets `MEDIA_BASE_URL` and `SPACES_UPLOAD_ENDPOINT`; api the storage variables), `.env.example`.

- Dashboard (on an existing tour only): the photos in order, each with its description (editable), "Move up", "Move down", "Remove"; "Add photo" with a file picker and a description field, refused in the browser before upload when the type or size is wrong, with the server's answer shown otherwise; a count "3 of 8". Buttons have names a screen reader reads with the photo's description.
- Storefront: the cover (first photo) on each tour card, keeping its aspect ratio; on the tour page a horizontal scroll-snap gallery (no script library), each image with its description as `alt`, all but the first `loading="lazy"`, `next/image` with `unoptimized`.
- Content policy: `img-src` adds `MEDIA_BASE_URL`'s origin; `connect-src` adds the upload origin; both only when set.

- [ ] **Step 1:** Failing tests: `csp.test.ts` — `the media and upload origins are allowed, and nothing else new`; component tests — `the manager refuses a wrong type or size before uploading`, `move buttons reorder and are named by the photo`, `the gallery shows each description as alt text`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS; `pnpm test`, `pnpm typecheck`, `pnpm lint`, `pnpm build`.
- [ ] **Step 5:** Commit `feat(web): manage and show tour photos`.

### Task 6: Journeys, CI and the deploy guide

**Files:** Modify `apps/web/e2e/{setup,dashboard,visitor}.spec.ts` (fixture image files under `apps/web/e2e/fixtures/`, made by the test, not downloaded), `.github/workflows/ci.yml`, `docs/DEPLOY.md`, `ops/test-backup.sh` if it reads the compose files.

- Journeys: `the owner adds three photos, describes and reorders them, and removes one`; `a visitor sees the cover on the list and the gallery on the tour page`; `a photo of the wrong type is refused with a message`. Phone and desktop, as the others.
- CI stack job: start with `-f docker-compose.yml -f ops/storage-standin.yml`, storage settings in the throwaway `.env`.
- Deploy guide: a Spaces bucket for photos (separate from backups), its CORS rule for the site's origin with PUT, a CDN or the bucket's public address as `MEDIA_BASE_URL`, a key limited to that bucket, the settings lines. Its blocks keep working with `ops/sim/guide.mjs` (Task 7).

- [ ] **Step 1:** Journeys first; run against a local stack with the override → FAIL before Task 5's pages are wired, PASS after.
- [ ] **Step 2:** CI file; the guide.
- [ ] **Step 3:** Commit `test(web): walk the photo journeys` and `docs(repo): set up photo storage in the deploy guide`.

### Task 7: The simulated server and the load test

**Files:** Modify `ops/sim/{compose.yml,run.mjs,guide.mjs,guide.test.mjs}`, `ops/k6/booking-1000.js`, `docs/TESTING.md`.

- The store stands in for the photos bucket too: `--allow-origin https://localhost`, a public read server, both also over `https` with a certificate the runner makes and the browser is told to accept; the guide's new blocks with listed replacements.
- k6 setup adds 3 photos to each tour through the API and a signed upload; the visitors do not fetch images (they never reach the server).
- [ ] **Step 1:** `node --test ops/sim/` with tests for the new blocks first (RED → GREEN).
- [ ] **Step 2:** `node ops/sim/run.mjs all` from nothing, lid open → all `ok:`, load targets met. A missed target stops here.
- [ ] **Step 3:** Commit `test(ops): put tour photos on the simulated server`.

## Commit list

Approving this plan covers, in order:

1. `feat(api): sign uploads to storage, with a local stand-in`
2. `feat(db): add tour photos`
3. `feat(shared): describe tour photos`
4. `feat(api): manage tour photos`
5. `feat(api): show tour photos on the storefront`
6. `feat(web): manage and show tour photos`
7. `test(web): walk the photo journeys`
8. `docs(repo): set up photo storage in the deploy guide`
9. `test(ops): put tour photos on the simulated server`

Fixes found on the way are proposed one by one. The README is updated at the end of Phase 2, after the filters plan.

## Not in this plan

Payments (plan 2b), filters (plan 2c), resizing, photos anywhere but tours, a real bucket.
