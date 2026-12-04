import { Message } from '@/components/message';

export default function NotFound() {
  return (
    <Message title="That page is not here">
      <p className="text-ink-muted">
        The tour may have been removed. Choose the business name above to see every tour.
      </p>
    </Message>
  );
}
