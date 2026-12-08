import { PHOTO_CONTENT_TYPES } from '@booking/shared';

// The API's default limit. A site set to another limit is still refused by the API before upload.
const MAX_BYTES = 5 * 1024 * 1024;

export function checkPhotoFile({ type, size }: { type: string; size: number }): string | null {
  if (!(PHOTO_CONTENT_TYPES as readonly string[]).includes(type)) {
    return 'Choose a JPEG, PNG or WebP photo.';
  }
  if (size === 0) return 'This file is empty.';
  if (size > MAX_BYTES) return 'Choose a photo of at most 5 MB.';
  return null;
}

export function moved<T>(items: readonly T[], index: number, by: -1 | 1): readonly T[] {
  const to = index + by;
  const item = items[index];
  if (item === undefined || to < 0 || to >= items.length) return items;
  const rest = items.filter((_, at) => at !== index);
  return [...rest.slice(0, to), item, ...rest.slice(to)];
}

// Several photos have the same buttons; a screen reader needs to hear which one each acts on.
export const photoLabel = (action: string, description: string) => `${action}: ${description}`;
