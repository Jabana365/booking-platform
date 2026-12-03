import { describe, expect, it } from 'vitest';
import {
  bookingCancelled,
  bookingConfirmed,
  bookingForBusiness,
  bookingReceived,
  inquiryForBusiness,
  type Mail,
} from '../src/modules/email/templates.js';

const business = { name: 'Dune Tours', contactEmail: 'desk@dunes.example', timezone: 'Asia/Dubai' };
const booking = {
  reference: 'BK-7Q2M9X',
  packageTitle: 'Desert safari',
  startsAt: new Date('2030-03-01T13:30:00Z'),
  partySize: 3,
  totalCents: 45050,
  currency: 'USD',
};
const customer = {
  name: 'Amal Traveller',
  email: 'amal@example.com',
  phone: '+971 50 123 4567',
  notes: 'No shellfish',
};
const question = {
  name: 'Omar Asker',
  email: 'omar@example.com',
  phone: '+971 50 765 4321',
  message: 'Is there water?',
  packageTitle: 'Desert safari',
};
const link = 'https://book.example.com/dashboard/bookings?booking=0192';

const holds = (mail: Mail, ...parts: string[]) => {
  for (const part of parts) {
    expect(mail.text, part).toContain(part);
    expect(mail.html, part).toContain(part);
  }
};
const lacks = (mail: Mail, ...parts: string[]) => {
  const whole = `${mail.subject}\n${mail.text}\n${mail.html}`;
  for (const part of parts) expect(whole, part).not.toContain(part);
};

describe('mail to a customer', () => {
  const mails = [
    ['received', bookingReceived, 'We received your booking request BK-7Q2M9X', 'will confirm'],
    ['confirmed', bookingConfirmed, 'Your booking is confirmed BK-7Q2M9X', 'is confirmed'],
    ['cancelled', bookingCancelled, 'Your booking was cancelled BK-7Q2M9X', 'no longer held'],
  ] as const;

  it.each(mails)('%s: tells them the booking and answers to the business', (_n, write, subject, says) => {
    const mail = write(business, booking, customer.email);

    expect(mail).toMatchObject({
      toEmail: 'amal@example.com',
      replyTo: 'desk@dunes.example',
      subject,
    });
    holds(mail, 'Dune Tours', 'BK-7Q2M9X', 'Desert safari', '3', '$450.50', says);
    holds(mail, 'Friday, 1 March 2030', '17:30', 'Gulf Standard Time');
  });

  // Anybody can type any address into the form, so nothing they type may travel to it.
  it.each(mails)('%s: carries nothing the customer typed', (_n, write) => {
    lacks(write(business, booking, customer.email), customer.name, customer.phone, customer.notes);
  });
});

describe('mail to the business', () => {
  it('tells it who asked for what, and answers to them', () => {
    const mail = bookingForBusiness(business, booking, customer, link);

    expect(mail).toMatchObject({
      toEmail: 'desk@dunes.example',
      replyTo: 'amal@example.com',
      subject: 'New booking request BK-7Q2M9X',
    });
    holds(mail, 'BK-7Q2M9X', 'Desert safari', '17:30', '$450.50', link);
    holds(mail, 'Amal Traveller', 'amal@example.com', '+971 50 123 4567', 'No shellfish');
  });

  it('passes on a question with its tour', () => {
    const mail = inquiryForBusiness(business, question);

    expect(mail).toMatchObject({
      toEmail: 'desk@dunes.example',
      replyTo: 'omar@example.com',
      subject: 'New question from your page',
    });
    holds(mail, 'Omar Asker', 'omar@example.com', '+971 50 765 4321', 'Is there water?');
    holds(mail, 'Desert safari');
  });

  it('leaves out what was not given', () => {
    const bare = { ...customer, phone: null, notes: null };

    const mails = [
      bookingForBusiness(business, booking, bare, link),
      inquiryForBusiness(business, { ...question, phone: null, packageTitle: null }),
    ];

    for (const mail of mails) lacks(mail, 'Phone', 'Notes', 'null', 'undefined');
    lacks(mails[1] as Mail, 'Tour');
  });
});

describe('what people typed', () => {
  const hostile = '<script>alert("x")</script> & more';
  const escaped = '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; more';

  it.each([
    ['a name', () => bookingForBusiness(business, booking, { ...customer, name: hostile }, link)],
    ['notes', () => bookingForBusiness(business, booking, { ...customer, notes: hostile }, link)],
    ['a message', () => inquiryForBusiness(business, { ...question, message: hostile })],
    ['a tour title', () => bookingReceived(business, { ...booking, packageTitle: hostile }, 'a@b.c')],
    ['a business name', () => bookingReceived({ ...business, name: hostile }, booking, 'a@b.c')],
  ])('is only text in the mail: %s', (_n, write) => {
    const mail = write();

    expect(mail.html).toContain(escaped);
    expect(mail.html).not.toContain('<script');
    expect(mail.text).toContain(hostile);
  });

  it('keeps its line breaks, and gains no markup from them', () => {
    const mail = inquiryForBusiness(business, { ...question, message: 'One\nTwo\r\n<b>Three</b>' });

    expect(mail.html).toContain('One<br>Two<br>&lt;b&gt;Three&lt;/b&gt;');
    expect(mail.text).toContain('One\nTwo');
  });

  it('never reaches a subject', () => {
    const loud = { ...customer, name: 'A\r\nBcc: x@example.com', notes: 'B\nC' };
    const mails = [
      bookingReceived({ ...business, name: 'X\nY' }, { ...booking, packageTitle: 'P\nQ' }, 'a@b.c'),
      bookingForBusiness(business, booking, loud, link),
      inquiryForBusiness(business, { ...question, name: 'A\nB', message: 'C\nD' }),
    ];

    expect(mails.map((mail) => mail.subject)).toEqual([
      'We received your booking request BK-7Q2M9X',
      'New booking request BK-7Q2M9X',
      'New question from your page',
    ]);
  });
});

describe('times and money', () => {
  it("shows the date in the business's own zone", () => {
    const late = { ...booking, startsAt: new Date('2030-03-01T23:30:00Z') };

    const mail = bookingConfirmed({ ...business, timezone: 'Pacific/Auckland' }, late, 'a@b.c');

    holds(mail, 'Saturday, 2 March 2030', '12:30', 'New Zealand Daylight Time');
  });

  it('counts money in the units its currency has', () => {
    const yen = bookingConfirmed(business, { ...booking, totalCents: 5000, currency: 'JPY' }, 'a@b.c');

    holds(yen, '¥5,000');
  });
});
