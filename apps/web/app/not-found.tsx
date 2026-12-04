import { Message } from '@/components/message';

export default function NotFound() {
  return (
    <main className="px-3 py-10">
      <Message title="There is nothing at this address">
        <p className="text-ink-muted">Check the address, or ask the business for its link.</p>
      </Message>
    </main>
  );
}
