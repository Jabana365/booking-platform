import { z } from 'zod';
import type { Role } from './enums.js';

// Argon2 work grows with input length, so login and password change cap what they will hash.
const MAX_PASSWORD_LENGTH = 128;

// Normalised before validation: the database accepts only lowercase addresses.
export const emailSchema = z.string().trim().toLowerCase().pipe(z.email().max(254));
export const passwordSchema = z.string().min(12).max(MAX_PASSWORD_LENGTH);

// PostgreSQL refuses U+0000, which would surface as a 500, and silently replaces lone surrogates.
export const nameSchema = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[^\p{Cc}\p{Cs}]*$/u, 'must not contain control characters');

// A password being checked is not held to the minimum, which may have been lower when it was set.
const suppliedPassword = z.string().min(1).max(MAX_PASSWORD_LENGTH);

// A request that carries nothing: no body at all, or an empty object.
export const noBodySchema = z.union([z.undefined(), z.null(), z.strictObject({})]);

export const loginSchema = z.strictObject({ email: emailSchema, password: suppliedPassword });

export const changePasswordSchema = z
  .strictObject({ currentPassword: suppliedPassword, newPassword: passwordSchema })
  .refine((change) => change.currentPassword !== change.newPassword, {
    path: ['newPassword'],
    message: 'must differ from the current password',
  });

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  tenant: { id: string; slug: string; name: string } | null;
}
