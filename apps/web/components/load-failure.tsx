import { Loading } from '@/components/loading';
import { Problem } from '@/components/problem';
import { Button } from '@/components/ui/button';
import { SignedOut } from '@/lib/api/session';

export const words = (error: unknown) =>
  error instanceof Error ? error.message : 'Something went wrong. Please try again.';

// Stands where something should have appeared and did not.
export function LoadFailure({ error, retry }: { error: unknown; retry: () => void }) {
  // The sign-in page is already on its way.
  if (error instanceof SignedOut) return <Loading />;
  return (
    <div className="flex flex-col items-start gap-3">
      <Problem>{words(error)}</Problem>
      <Button variant="outline" onClick={retry}>
        Try again
      </Button>
    </div>
  );
}
