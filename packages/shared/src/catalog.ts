import { z } from 'zod';
import { emailSchema, nameSchema } from './auth.js';
import { slugSchema } from './tenants.js';

// Like nameSchema, but free text keeps its tabs and line breaks.
export function textSchema(max: number) {
  return z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^(?:[^\p{Cc}\p{Cs}]|[\t\n\r])*$/u, 'must not contain control characters');
}

export const phoneSchema = z
  .string()
  .trim()
  .regex(/^\+?[0-9 ().-]{5,31}$/, 'must be a phone number');

// An offset is required: a bare local time would mean something different on every machine.
export const instantSchema = z.iso.datetime({ offset: true }).transform((value) => new Date(value));

export const noQuerySchema = z.strictObject({});

// Whole numbers of the currency's minor unit. The ceiling keeps a full party within a 32-bit total.
export const priceCentsSchema = z.int().min(0).max(10_000_000);

const durationSchema = z.int().min(1).max(43_200).nullable();
const descriptionSchema = textSchema(5000);

// A tour with one of these would be hidden behind the storefront's own pages of that name.
const takenByPages = ['ask', 'booked'];
const packageSlugSchema = slugSchema.refine(
  (slug) => !takenByPages.includes(slug),
  'is used by the booking pages, choose another',
);

export const createPackageSchema = z.strictObject({
  slug: packageSlugSchema,
  title: nameSchema,
  description: descriptionSchema,
  priceCents: priceCentsSchema,
  durationMinutes: durationSchema.default(null),
  isPublished: z.boolean().default(false),
});

const changesSomething = (changes: object) => Object.keys(changes).length > 0;
const nothingToChange = { message: 'must change at least one field' };

// Not createPackageSchema.partial(): that keeps the defaults, which would unpublish on every edit.
export const updatePackageSchema = z
  .strictObject({
    title: nameSchema.optional(),
    description: descriptionSchema.optional(),
    priceCents: priceCentsSchema.optional(),
    durationMinutes: durationSchema.optional(),
    isPublished: z.boolean().optional(),
  })
  .refine(changesSomething, nothingToChange);

const capacitySchema = z.int().max(10_000);

export const createSlotSchema = z.strictObject({
  startsAt: instantSchema,
  capacity: capacitySchema.min(1),
});

// Zero closes a slot that nobody has booked.
export const updateSlotSchema = z.strictObject({ capacity: capacitySchema.min(0) });

export const listSlotsQuerySchema = z.strictObject({
  from: instantSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

export const updateProfileSchema = z
  .strictObject({
    name: nameSchema.optional(),
    contactEmail: emailSchema.optional(),
    // Ends up in a style sheet, so nothing but a plain colour.
    brandColor: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/, 'must be a colour such as #1a2b3c')
      .transform((colour) => colour.toLowerCase())
      .nullable()
      .optional(),
  })
  .refine(changesSomething, nothingToChange);

export const tenantSlugParamsSchema = z.strictObject({ tenantSlug: slugSchema });
export const publicPackageParamsSchema = z.strictObject({
  tenantSlug: slugSchema,
  packageSlug: slugSchema,
});

// Same list as the TourPhoto_content_type check in the database; change both together.
export const PHOTO_CONTENT_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const photoContentTypeSchema = z.enum(PHOTO_CONTENT_TYPES);
export const MAX_PHOTOS_PER_TOUR = 8;

const photoDescriptionSchema = textSchema(200);

// The API applies its own, possibly lower, size limit.
export const addPhotoSchema = z.strictObject({
  contentType: photoContentTypeSchema,
  bytes: z.int().min(1).max(20_971_520),
  description: photoDescriptionSchema,
});

export const describePhotoSchema = z.strictObject({ description: photoDescriptionSchema });

export const orderPhotosSchema = z.strictObject({
  ids: z
    .array(z.uuid())
    .min(1)
    .max(MAX_PHOTOS_PER_TOUR)
    .refine((ids) => new Set(ids).size === ids.length, 'must not repeat a photo'),
});

export const photoParamsSchema = z.strictObject({ id: z.uuid(), photoId: z.uuid() });

export interface PhotoDto {
  id: string;
  url: string;
  description: string;
  contentType: string;
  bytes: number;
}

export interface PublicPhotoDto {
  url: string;
  description: string;
}

export interface PhotoUploadDto {
  photo: { id: string };
  upload: { url: string; headers: Record<string, string> };
}

export interface PackageDto {
  id: string;
  slug: string;
  title: string;
  description: string;
  priceCents: number;
  durationMinutes: number | null;
  isPublished: boolean;
  createdAt: string;
  // Shown on the storefront, in order; the first is the cover.
  photos: PhotoDto[];
}

export interface SlotDto {
  id: string;
  packageId: string;
  startsAt: string;
  capacity: number;
  booked: number;
}

export interface StorefrontDto {
  slug: string;
  name: string;
  timezone: string;
  currency: string;
  brandColor: string | null;
  logoUrl: string | null;
  // The business has connected Stripe and can take charges: visitors pay to book.
  paysOnline: boolean;
}

export type PublicPackageDto = Pick<
  PackageDto,
  'slug' | 'title' | 'description' | 'priceCents' | 'durationMinutes'
> & { photos: PublicPhotoDto[] };

export interface PublicSlotDto {
  id: string;
  startsAt: string;
  remaining: number;
}
