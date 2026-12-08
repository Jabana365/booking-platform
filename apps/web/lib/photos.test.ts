import { describe, expect, it } from 'vitest';
import { checkPhotoFile, moved, photoLabel } from './photos';

describe('checkPhotoFile', () => {
  it('accepts a JPEG, PNG or WebP of up to 5 MB', () => {
    for (const type of ['image/jpeg', 'image/png', 'image/webp']) {
      expect(checkPhotoFile({ type, size: 5 * 1024 * 1024 })).toBeNull();
    }
  });

  it('refuses another type before anything is uploaded', () => {
    expect(checkPhotoFile({ type: 'image/gif', size: 10 })).toBe(
      'Choose a JPEG, PNG or WebP photo.',
    );
    expect(checkPhotoFile({ type: '', size: 10 })).toBe('Choose a JPEG, PNG or WebP photo.');
  });

  it('refuses a photo over 5 MB or an empty file', () => {
    expect(checkPhotoFile({ type: 'image/jpeg', size: 5 * 1024 * 1024 + 1 })).toBe(
      'Choose a photo of at most 5 MB.',
    );
    expect(checkPhotoFile({ type: 'image/jpeg', size: 0 })).toBe('This file is empty.');
  });
});

describe('moved', () => {
  const ids = ['a', 'b', 'c'];

  it('moves a photo up or down by one', () => {
    expect(moved(ids, 1, -1)).toEqual(['b', 'a', 'c']);
    expect(moved(ids, 1, 1)).toEqual(['a', 'c', 'b']);
  });

  it('leaves the order alone past either end', () => {
    expect(moved(ids, 0, -1)).toBe(ids);
    expect(moved(ids, 2, 1)).toBe(ids);
  });
});

describe('photoLabel', () => {
  it('names the photo a button acts on, for screen readers', () => {
    expect(photoLabel('Move up', 'Dunes at sunset')).toBe('Move up: Dunes at sunset');
  });
});
