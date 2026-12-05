import type { PublicPhotoDto } from '@booking/shared';
import Image from 'next/image';

// A row of photos that scrolls sideways and snaps, so a phone swipes through it without a script.
// The web server never touches the files: browsers load them from storage.
export function Gallery({ photos, title }: { photos: PublicPhotoDto[]; title: string }) {
  if (photos.length === 0) return null;
  return (
    // A region that scrolls needs focus, so that a keyboard can scroll it too.
    <ul
      tabIndex={0}
      aria-label={`Photos of ${title}`}
      className="flex w-full snap-x snap-mandatory gap-2 overflow-x-auto rounded-control focus-visible:outline-2"
    >
      {photos.map((photo, index) => (
        <li
          key={photo.url}
          className="relative aspect-[4/3] w-[85%] shrink-0 snap-start overflow-hidden rounded-control bg-off sm:w-[60%]"
        >
          <Image
            src={photo.url}
            alt={photo.description}
            fill
            unoptimized
            sizes="(min-width: 640px) 60vw, 85vw"
            loading={index === 0 ? 'eager' : 'lazy'}
            className="object-cover"
          />
        </li>
      ))}
    </ul>
  );
}
