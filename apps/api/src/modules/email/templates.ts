// What each mail says. Anybody can type any address into a public form, so mail to a customer
// carries nothing the customer typed; whatever anybody typed is only ever text in the HTML.

export interface Mail {
  toEmail: string;
  replyTo: string | null;
  subject: string;
  html: string;
  text: string;
}

interface Business {
  name: string;
  contactEmail: string;
  timezone: string;
}

export interface Booked {
  reference: string;
  packageTitle: string;
  startsAt: Date;
  partySize: number;
  totalCents: number;
  currency: string;
}

interface Customer {
  name: string;
  email: string;
  phone: string | null;
  notes: string | null;
}

interface Question {
  name: string;
  email: string;
  phone: string | null;
  message: string;
  packageTitle: string | null;
}

// A label with its value; one without a value is left out.
type Row = [string, string | null];

function when(startsAt: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZoneName: 'long',
  }).format(startsAt);
}

// Amounts are stored in the currency's smallest unit, which is not always a hundredth.
function money(minor: number, currency: string): string {
  const format = new Intl.NumberFormat('en', { style: 'currency', currency });
  return format.format(minor / 10 ** (format.resolvedOptions().maximumFractionDigits ?? 2));
}

const ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

const inHtml = (value: string) =>
  value.replace(/[&<>"']/g, (character) => ENTITIES[character] ?? character).replace(/\r?\n/g, '<br>');

// One list of paragraphs and rows makes both bodies, so that they cannot drift apart.
function bodies(blocks: (string | Row[])[]): { html: string; text: string } {
  const given = (rows: Row[]) => rows.filter((row): row is [string, string] => row[1] !== null);
  return {
    text: blocks
      .map((block) =>
        typeof block === 'string'
          ? block
          : given(block)
              .map(([label, value]) => `${label}: ${value}`)
              .join('\n'),
      )
      .join('\n\n'),
    html: blocks
      .map((block) =>
        typeof block === 'string'
          ? `<p>${inHtml(block)}</p>`
          : `<p>${given(block)
              .map(([label, value]) => `<strong>${label}:</strong> ${inHtml(value)}`)
              .join('<br>')}</p>`,
      )
      .join('\n'),
  };
}

const tourRows = (business: Business, booking: Booked): Row[] => [
  ['Reference', booking.reference],
  ['Tour', booking.packageTitle],
  ['When', when(booking.startsAt, business.timezone)],
  ['Party size', String(booking.partySize)],
  ['Total', money(booking.totalCents, booking.currency)],
];

function toCustomer(subject: string, says: (business: string) => string) {
  return (business: Business, booking: Booked, customerEmail: string): Mail => ({
    toEmail: customerEmail,
    replyTo: business.contactEmail,
    subject: `${subject} ${booking.reference}`,
    ...bodies([says(business.name), tourRows(business, booking), `Reply to reach ${business.name}.`]),
  });
}

export const bookingReceived = toCustomer(
  'We received your booking request',
  (name) => `${name} has received your booking request and will confirm it.`,
);

export const bookingConfirmed = toCustomer(
  'Your booking is confirmed',
  (name) => `Your booking with ${name} is confirmed.`,
);

export const bookingRefunded = toCustomer(
  'Your booking was cancelled',
  (name) =>
    `Your booking with ${name} was cancelled. Your payment has been refunded in full; it may take a few days to reach your account.`,
);

export const bookingCancelled = toCustomer(
  'Your booking was cancelled',
  (name) => `Your booking with ${name} was cancelled. The places are no longer held for you.`,
);

// What a mail says about a booking.
export function bookedOf(
  booking: Pick<Booked, 'reference' | 'partySize' | 'totalCents' | 'currency'>,
  slot: { startsAt: Date; package: { title: string } },
): Booked {
  const { reference, partySize, totalCents, currency } = booking;
  const { startsAt, package: tour } = slot;
  return { reference, packageTitle: tour.title, startsAt, partySize, totalCents, currency };
}

// A paid booking is confirmed already; a request waits for the business to answer.
export function bookingForBusiness(
  business: Business,
  booking: Booked,
  customer: Customer,
  link: string,
  paid = false,
): Mail {
  return {
    toEmail: business.contactEmail,
    replyTo: customer.email,
    subject: `${paid ? 'New paid booking' : 'New booking request'} ${booking.reference}`,
    // The link comes before what the visitor wrote, which may pretend to be anything.
    ...bodies([
      paid
        ? 'A new booking has been paid and is confirmed.'
        : 'A new booking request is waiting for your answer.',
      tourRows(business, booking),
      `Open it: ${link}`,
      [
        ['Name', customer.name],
        ['Email', customer.email],
        ['Phone', customer.phone],
        ['Notes', customer.notes],
      ],
    ]),
  };
}

export function paymentTooLate(business: Business, booking: Booked, customerEmail: string): Mail {
  const date = when(booking.startsAt, business.timezone);
  return {
    toEmail: customerEmail,
    replyTo: business.contactEmail,
    subject: `Your payment was refunded ${booking.reference}`,
    ...bodies([
      `Your payment for ${booking.packageTitle} on ${date} arrived after your hold ran out. It has been refunded in full; the date was not booked.`,
      `Reply to reach ${business.name}.`,
    ]),
  };
}

// The reason is Stripe's.
export function refundFailed(
  business: Business,
  booking: Booked,
  reason: string,
  link: string,
): Mail {
  const amount = money(booking.totalCents, booking.currency);
  return {
    toEmail: business.contactEmail,
    replyTo: null,
    subject: `A refund failed for booking ${booking.reference}`,
    ...bodies([
      `A refund of ${amount} for booking ${booking.reference} failed: ${reason}. Open the booking to try again.`,
      `Open it: ${link}`,
    ]),
  };
}

export function inquiryForBusiness(business: Business, question: Question): Mail {
  return {
    toEmail: business.contactEmail,
    replyTo: question.email,
    subject: 'New question from your page',
    ...bodies([
      'Somebody asked a question on your page. Reply to answer them.',
      [
        ['Name', question.name],
        ['Email', question.email],
        ['Phone', question.phone],
        ['Tour', question.packageTitle],
        ['Message', question.message],
      ],
    ]),
  };
}

export function questionsWaiting(business: Business, link: string): Mail {
  return {
    toEmail: business.contactEmail,
    replyTo: null,
    subject: 'More questions are waiting on your dashboard',
    ...bodies([
      'Your page has been asked many questions in the past hour. All of them are kept, but they are no longer mailed one by one.',
      `Read them: ${link}`,
      'While this goes on, you are told at most once an hour.',
    ]),
  };
}
