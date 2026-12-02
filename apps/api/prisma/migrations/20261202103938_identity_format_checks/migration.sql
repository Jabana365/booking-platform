-- Constraints Prisma cannot express. The unique index on email is case-sensitive, so only lowercase
-- storage keeps one account per address. Slugs become path segments of public storefront URLs.
ALTER TABLE "User" ADD CONSTRAINT "User_email_lowercase"
  CHECK ("email" = lower("email"));

ALTER TABLE "Tenant" ADD CONSTRAINT "Tenant_slug_format"
  CHECK ("slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$');
