import { createStaffSchema, createTenantSchema, updateProfileSchema } from '@booking/shared';
import { formBody, type Errors } from './form';

type Result = { body: Record<string, unknown> } | { errors: Errors };

export interface ProfileValues {
  name: string;
  contactEmail: string;
  brandColor: string;
}

export function profileBody({ name, contactEmail, brandColor }: ProfileValues): Result {
  const checked = formBody(updateProfileSchema, {
    name,
    contactEmail,
    brandColor: brandColor.trim() || null,
  });
  const errors: Errors = 'errors' in checked ? checked.errors : {};
  // Every field of a change is optional to the API; on this form these two are not.
  if (!name.trim()) errors.name = 'This is required.';
  if (!contactEmail.trim()) errors.contactEmail = 'This is required.';
  return Object.keys(errors).length > 0 ? { errors } : checked;
}

export interface TenantValues {
  slug: string;
  name: string;
  contactEmail: string;
  timezone: string;
  currency: string;
  ownerName: string;
  ownerEmail: string;
  ownerPassword: string;
}

export function tenantBody(values: TenantValues): Result {
  const owner = formBody(createStaffSchema, {
    name: values.ownerName,
    email: values.ownerEmail,
    password: values.ownerPassword,
  });
  const checked = formBody(createTenantSchema, {
    slug: values.slug,
    name: values.name,
    contactEmail: values.contactEmail,
    timezone: values.timezone,
    currency: values.currency.trim().toUpperCase(),
    owner: 'body' in owner ? owner.body : undefined,
  });
  if ('body' in checked && 'body' in owner) return checked;
  const errors: Errors = 'errors' in checked ? { ...checked.errors } : {};
  // Named field by field below.
  delete errors.owner;
  for (const [name, message] of Object.entries('errors' in owner ? owner.errors : {})) {
    errors[`owner${name.charAt(0).toUpperCase()}${name.slice(1)}`] = message;
  }
  return { errors };
}
