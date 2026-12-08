'use client';

import {
  MAX_PHOTOS_PER_TOUR,
  type PackageDto,
  type PhotoDto,
  type PhotoUploadDto,
} from '@booking/shared';
import Image from 'next/image';
import { useRef, useState, type SubmitEvent } from 'react';
import { Field } from '@/components/field';
import { words } from '@/components/load-failure';
import { Problem } from '@/components/problem';
import { Button } from '@/components/ui/button';
import { card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { checkPhotoFile, moved, photoLabel } from '@/lib/photos';
import { useRequest } from '@/lib/use-request';
import { cn } from '@/lib/utils';

type Act = (run: () => Promise<unknown>) => Promise<void>;

function Photo({
  photo,
  index,
  count,
  base,
  busy,
  act,
  onMove,
}: {
  photo: PhotoDto;
  index: number;
  count: number;
  base: string;
  busy: boolean;
  act: Act;
  onMove: (by: -1 | 1) => void;
}) {
  const request = useRequest();
  const [description, setDescription] = useState(photo.description);
  const changed = description.trim() !== photo.description;

  function save(event: SubmitEvent) {
    event.preventDefault();
    void act(() => request('PATCH', `${base}/${photo.id}`, { description }));
  }

  return (
    <li className="flex flex-col gap-3 border-t border-line-soft py-4 first:border-t-0 sm:flex-row">
      <Image
        src={photo.url}
        alt={photo.description}
        width={128}
        height={96}
        unoptimized
        className="h-24 w-32 shrink-0 rounded-control object-cover"
      />
      <form noValidate onSubmit={save} className="flex min-w-0 grow flex-col gap-2">
        <p className="text-sm text-ink-muted">
          {index === 0 ? 'Cover photo' : `Photo ${index + 1} of ${count}`}
        </p>
        <Field label="Description">
          {(control) => (
            <Input
              {...control}
              required
              maxLength={200}
              value={description}
              onChange={({ target }) => setDescription(target.value)}
            />
          )}
        </Field>
        <div className="flex flex-wrap gap-2">
          {changed && (
            <Button
              type="submit"
              disabled={busy || description.trim() === ''}
              aria-label={photoLabel('Save description', photo.description)}
            >
              Save description
            </Button>
          )}
          <Button
            variant="outline"
            disabled={busy || index === 0}
            aria-label={photoLabel('Move up', photo.description)}
            onClick={() => onMove(-1)}
          >
            Move up
          </Button>
          <Button
            variant="outline"
            disabled={busy || index === count - 1}
            aria-label={photoLabel('Move down', photo.description)}
            onClick={() => onMove(1)}
          >
            Move down
          </Button>
          <Button
            variant="outline"
            disabled={busy}
            aria-label={photoLabel('Remove', photo.description)}
            onClick={() => void act(() => request('DELETE', `${base}/${photo.id}`))}
          >
            Remove
          </Button>
        </div>
      </form>
    </li>
  );
}

// Photos save on their own, apart from the tour's other details. The first one is the cover.
export function TourPhotos({ tour, onChanged }: { tour: PackageDto; onChanged: () => void }) {
  const request = useRequest();
  const base = `/api/tenant/packages/${tour.id}/photos`;
  const picker = useRef<HTMLInputElement>(null);
  const [description, setDescription] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const full = tour.photos.length >= MAX_PHOTOS_PER_TOUR;

  const act: Act = async (run) => {
    setBusy(true);
    setProblem('');
    try {
      await run();
    } catch (error) {
      setProblem(words(error));
    }
    onChanged();
    setBusy(false);
  };

  function move(index: number, by: -1 | 1) {
    const ids = moved(
      tour.photos.map((photo) => photo.id),
      index,
      by,
    );
    void act(() => request('PUT', `${base}/order`, { ids }));
  }

  async function upload(file: File) {
    const { photo, upload: link } = await request<PhotoUploadDto>('POST', base, {
      contentType: file.type,
      bytes: file.size,
      description,
    });
    try {
      let sent: Response;
      try {
        sent = await fetch(link.url, { method: 'PUT', headers: link.headers, body: file });
      } catch {
        throw new Error('The photo could not be sent. Check your connection and try again.');
      }
      if (!sent.ok) throw new Error('The photo could not be stored. Please try again.');
      await request('POST', `${base}/${photo.id}/confirm`);
    } catch (error) {
      // Gives the photo's place back now, rather than after the hour an unconfirmed upload holds it.
      await request('DELETE', `${base}/${photo.id}`).catch(() => undefined);
      throw error;
    }
    setDescription('');
    if (picker.current) picker.current.value = '';
  }

  function add(event: SubmitEvent) {
    event.preventDefault();
    const file = picker.current?.files?.[0];
    const wrong = file ? checkPhotoFile(file) : 'Choose a photo first.';
    if (wrong !== null) return setProblem(wrong);
    if (description.trim() === '') return setProblem('Describe the photo for people who cannot see it.');
    if (file) void act(() => upload(file));
  }

  return (
    <section aria-labelledby={`photos-${tour.id}`} className={cn(card, 'flex flex-col gap-3 p-4')}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id={`photos-${tour.id}`} className="text-lg font-bold">
          Photos
        </h3>
        <span className="text-ink-muted">
          {tour.photos.length} of {MAX_PHOTOS_PER_TOUR}
        </span>
      </div>
      {tour.photos.length > 0 && (
        <ul>
          {tour.photos.map((photo, index) => (
            <Photo
              key={`${photo.id}:${photo.description}`}
              photo={photo}
              index={index}
              count={tour.photos.length}
              base={base}
              busy={busy}
              act={act}
              onMove={(by) => move(index, by)}
            />
          ))}
        </ul>
      )}
      {problem && <Problem>{problem}</Problem>}
      {full ? (
        <p className="text-ink-muted">This tour has the most photos it can have. Remove one to add another.</p>
      ) : (
        <form noValidate onSubmit={add} className="flex flex-col gap-3 border-t border-line-soft pt-3">
          <Field label="Photo" hint="JPEG, PNG or WebP, up to 5 MB">
            {(control) => (
              <Input
                {...control}
                ref={picker}
                type="file"
                accept="image/jpeg,image/png,image/webp"
              />
            )}
          </Field>
          <Field label="Description" hint="What the photo shows, read aloud to people who cannot see it">
            {(control) => (
              <Input
                {...control}
                maxLength={200}
                value={description}
                onChange={({ target }) => setDescription(target.value)}
              />
            )}
          </Field>
          <div>
            <Button type="submit" disabled={busy}>
              {busy ? 'Working…' : 'Add photo'}
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
