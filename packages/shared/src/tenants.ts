/// <reference lib="esnext.temporal" />
import { z } from 'zod';
import { emailSchema, nameSchema, passwordSchema } from './auth.js';
import { tenantStatusSchema, type Role, type TenantStatus } from './enums.js';

// Same pattern as the Tenant_slug_format CHECK in the migrations; change both together.
export const slugSchema = z
  .string()
  .min(3)
  .max(48)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'must be lowercase letters, digits and single inner hyphens');

// UTC or Area/Location only. PostgreSQL reads an offset such as '+04:00' with the opposite sign to
// JavaScript, and abbreviations are ambiguous.
const timeZoneShape = /^(utc|[a-z]+(\/[a-z0-9_+-]+)+)$/i;

function toTimeZone(value: string): string | undefined {
  if (!timeZoneShape.test(value)) return undefined;
  try {
    // Some browsers lack Temporal. They only check the name, and the API capitalises it.
    if (typeof Temporal === 'undefined') {
      new Intl.DateTimeFormat('en-US', { timeZone: value });
      return value;
    }
    // Not Intl's resolvedOptions(): it renames current zones to old aliases (Asia/Calcutta).
    return Temporal.Instant.fromEpochMilliseconds(0).toZonedDateTimeISO(value).timeZoneId;
  } catch {
    return undefined;
  }
}

const currencies = new Set(Intl.supportedValuesOf('currency'));

const timezoneSchema = z.string().transform((value, context) => {
  const timeZone = toTimeZone(value);
  if (timeZone !== undefined) return timeZone;
  context.addIssue({ code: 'custom', message: 'must be a time zone such as Asia/Dubai' });
  return z.NEVER;
});
const currencySchema = z
  .string()
  .refine((value) => currencies.has(value), 'must be an ISO 4217 currency code such as USD');

export const createStaffSchema = z.strictObject({
  email: emailSchema,
  name: nameSchema,
  password: passwordSchema,
});

export const updateStaffSchema = z.strictObject({ disabled: z.boolean() });

export const createTenantSchema = z.strictObject({
  slug: slugSchema,
  name: nameSchema,
  contactEmail: emailSchema,
  timezone: timezoneSchema.default('UTC'),
  currency: currencySchema.default('USD'),
  owner: createStaffSchema,
});

export const updateTenantStatusSchema = z.strictObject({ status: tenantStatusSchema });

export const idParamsSchema = z.strictObject({ id: z.uuid() });

export interface TenantDto {
  id: string;
  slug: string;
  name: string;
  status: TenantStatus;
  contactEmail: string;
  timezone: string;
  currency: string;
  brandColor: string | null;
  createdAt: string;
}

export interface StaffDto {
  id: string;
  email: string;
  name: string;
  role: Role;
  disabled: boolean;
  createdAt: string;
}
