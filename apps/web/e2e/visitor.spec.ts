import type { Page } from '@playwright/test';
import {
  addPhoto,
  book,
  connectStripe,
  expect,
  expectNoSidewaysScroll,
  newBusiness,
  photosShown,
  signIn,
  standin,
  test,
  unique,
  type Business,
} from './setup';

test('a visitor books two places, and two fewer are left', async ({ page }) => {
  const business = await newBusiness();
  await page.goto(`/t/${business.slug}`);
  await page.getByRole('link', { name: /Harbour walk/ }).click();

  const morning = page.getByRole('link', { name: /10:00/ });
  await expect(morning).toContainText('10 places left');
  await morning.click();
  await expect(page.getByText('2 people ·')).toBeVisible();
  await page.getByRole('link', { name: 'Continue' }).click();
  await page.getByLabel('Name (required)').fill('Vera Visitor');
  await page.getByLabel('Email (required)').fill(`vera-${unique()}@example.com`);
  await page.getByRole('button', { name: 'Request booking' }).click();

  await expect(page.getByRole('heading', { name: 'Booking request received' })).toBeVisible();
  await expect(page.getByText(/^[0-9A-Z]{8}$/)).toBeVisible();
  await expectNoSidewaysScroll(page);
  await page.goto(business.tourPath);
  await expect(page.getByRole('link', { name: /10:00/ })).toContainText('8 places left');
  await expect(page.getByRole('link', { name: /14:00/ })).toContainText('10 places left');
});

// Reading ahead costs the API two requests a link, and a month of days is thirty links: enough to
// spend a visitor's whole allowance on a few looks.
test('looking at a business reads no other page ahead', async ({ page }) => {
  const business = await newBusiness();
  const ahead: string[] = [];
  page.on('request', (request) => {
    if (request.headers()['next-router-prefetch']) ahead.push(new URL(request.url()).pathname);
  });
  for (const path of [`/t/${business.slug}`, business.tourPath]) {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
  }
  expect(ahead).toEqual([]);
});

test('a time that fills while the form is open leads back, with the details kept', async ({
  page,
  expectedRefusals,
}) => {
  expectedRefusals.push(/^409 \/api\/t\/[^/]+\/bookings$/);
  const business = await newBusiness();
  await page.goto(business.tourPath);
  await page.getByRole('link', { name: /10:00/ }).click();
  await page.getByRole('link', { name: 'Continue' }).click();
  await page.getByLabel('Name (required)').fill('Vera Visitor');
  await page.getByLabel('Email (required)').fill(`vera-${unique()}@example.com`);

  await book(business, 'Quick Party', 10);
  await page.getByRole('button', { name: 'Request booking' }).click();

  await expect(page.getByText('Those places have just been taken.')).toBeVisible();
  await page.getByRole('link', { name: 'Choose another time' }).click();
  await page.getByRole('link', { name: /14:00/ }).click();
  await page.getByRole('link', { name: 'Continue' }).click();
  await expect(page.getByLabel('Name (required)')).toHaveValue('Vera Visitor');
});

test('a visitor whose answer was lost sends again, and books once', async ({ page }) => {
  const business = await newBusiness();
  await page.goto(business.tourPath);
  await page.getByRole('link', { name: /10:00/ }).click();
  await page.getByRole('link', { name: 'Continue' }).click();
  await page.getByLabel('Name (required)').fill('Vera Visitor');
  await page.getByLabel('Email (required)').fill(`vera-${unique()}@example.com`);
  // The API takes the first request and answers it; the answer never reaches the page.
  let lost = false;
  await page.route(`**/api/t/${business.slug}/bookings`, async (route) => {
    if (lost) return route.continue();
    lost = true;
    await route.fetch();
    await route.abort('connectionreset');
  });

  await page.getByRole('button', { name: 'Request booking' }).click();
  await expect(page.getByText('You can send it again: it will not book twice.')).toBeVisible();
  await page.getByRole('button', { name: 'Request booking' }).click();

  await expect(page.getByRole('heading', { name: 'Booking request received' })).toBeVisible();
  const { bookings } = await business.api<{ bookings: unknown[] }>('GET', '/api/tenant/bookings');
  expect(bookings).toHaveLength(1);
});

test('a lost answer followed by another time does not book a second time', async ({
  page,
  expectedRefusals,
}) => {
  expectedRefusals.push(/^422 \/api\/t\/[^/]+\/bookings$/);
  const business = await newBusiness();
  await page.goto(business.tourPath);
  await page.getByRole('link', { name: /10:00/ }).click();
  await page.getByRole('link', { name: 'Continue' }).click();
  await page.getByLabel('Name (required)').fill('Vera Visitor');
  await page.getByLabel('Email (required)').fill(`vera-${unique()}@example.com`);
  let lost = false;
  await page.route(`**/api/t/${business.slug}/bookings`, async (route) => {
    if (lost) return route.continue();
    lost = true;
    await route.fetch();
    await route.abort('connectionreset');
  });
  await page.getByRole('button', { name: 'Request booking' }).click();
  await expect(page.getByText('You can send it again: it will not book twice.')).toBeVisible();

  await page.getByRole('link', { name: 'Change date or time' }).click();
  await page.getByRole('link', { name: /14:00/ }).click();
  await page.getByRole('link', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Request booking' }).click();

  await expect(page.getByText('Your earlier request arrived with other details.')).toBeVisible();
  const { bookings } = await business.api<{ bookings: unknown[] }>('GET', '/api/tenant/bookings');
  expect(bookings).toHaveLength(1);
});

test('a question reaches the business it was sent to and no other', async ({ page }) => {
  const asked = await newBusiness();
  const other = await newBusiness();
  const email = `curious-${unique()}@example.com`;
  await page.goto(asked.tourPath);
  await page.getByRole('link', { name: 'Ask about this tour' }).click();
  await expect(page.getByLabel('About (optional)')).toHaveValue('harbour-walk');
  await page.getByLabel('Name (required)').fill('Curious Person');
  await page.getByLabel('Email (required)').fill(email);
  await page.getByLabel('Message (required)').fill('Is there shade on the way?');
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect(page.getByRole('heading', { name: 'Message sent' })).toBeVisible();

  const inbox = (business: typeof asked) =>
    business.api<{ inquiries: { email: string }[] }>('GET', '/api/tenant/inquiries');
  expect((await inbox(asked)).inquiries.map((one) => one.email)).toEqual([email]);
  expect((await inbox(other)).inquiries).toEqual([]);
});

test('markup and a very long word are shown as text, without sideways scrolling', async ({
  page,
}) => {
  const name = '<img src=x onerror=alert(1)>';
  const word = 'w'.repeat(300);
  const business = await newBusiness({ name, description: `<script>alert(1)</script> ${word}` });
  await book(business, '<b>Bold Guest</b>');

  for (const path of [`/t/${business.slug}`, business.tourPath, `/t/${business.slug}/ask`]) {
    await page.goto(path);
    await expect(page.getByRole('banner').getByText(name)).toBeVisible();
    await expect(page.locator('img[src="x"]')).toHaveCount(0);
    await expectNoSidewaysScroll(page);
  }
  await page.goto(business.tourPath);
  await expect(page.getByText(word)).toBeVisible();

  await signIn(page, business.owner);
  await expect(page.getByRole('link', { name: /<b>Bold Guest<\/b>/ })).toBeVisible();
  await expectNoSidewaysScroll(page);
});

test('a visitor sees the cover on the list and the gallery on the tour page', async ({ page }) => {
  const business = await newBusiness();
  for (const description of ['Harbour at dawn', 'Boats', 'Lighthouse']) {
    await addPhoto(business, description);
  }

  await page.goto(`/t/${business.slug}`);
  expect(await photosShown(page.getByRole('listitem').first())).toEqual([
    { alt: 'Harbour at dawn', loaded: true },
  ]);

  await page.goto(business.tourPath);
  const gallery = page.getByRole('list', { name: 'Photos of Harbour walk' });
  await gallery.scrollIntoViewIfNeeded();
  for (const image of await gallery.getByRole('img').all()) await image.scrollIntoViewIfNeeded();
  expect(await photosShown(gallery)).toEqual([
    { alt: 'Harbour at dawn', loaded: true },
    { alt: 'Boats', loaded: true },
    { alt: 'Lighthouse', loaded: true },
  ]);
  await expectNoSidewaysScroll(page);
});

// From the tour page to Stripe's, at a business that takes payment.
async function goToPay(page: Page, business: Business) {
  await page.goto(business.tourPath);
  await page.getByRole('link', { name: /10:00/ }).click();
  await page.getByRole('link', { name: 'Continue' }).click();
  await page.getByLabel('Name (required)').fill('Vera Visitor');
  await page.getByLabel('Email (required)').fill(`vera-${unique()}@example.com`);
  await page.getByRole('button', { name: 'Continue to payment' }).click();
  await expect(page.getByRole('heading', { name: 'Checkout (stand-in)' })).toBeVisible();
  return page.url();
}

test('a visitor pays and the booking is confirmed', async ({ page }) => {
  const business = await newBusiness();
  await connectStripe(business);
  await goToPay(page, business);

  await page.getByRole('button', { name: 'Pay' }).click();

  await expect(page.getByRole('heading', { name: 'Booking confirmed' })).toBeVisible();
  await expect(page.getByText(/^[0-9A-Z]{8}$/)).toBeVisible();
  await page.goto(business.tourPath);
  await expect(page.getByRole('link', { name: /10:00/ })).toContainText('8 places left');
});

test('a visitor who backs out can pay the same checkout again', async ({ page }) => {
  const business = await newBusiness();
  await connectStripe(business);
  const checkout = await goToPay(page, business);

  await page.getByRole('link', { name: 'Back' }).click();
  await expect(page.getByRole('heading', { name: 'Your payment has not arrived yet' })).toBeVisible();
  await page.getByRole('link', { name: 'Pay now' }).click();

  expect(page.url()).toBe(checkout);
  await page.getByRole('button', { name: 'Pay' }).click();
  await expect(page.getByRole('heading', { name: 'Booking confirmed' })).toBeVisible();
  const { bookings } = await business.api<{ bookings: unknown[] }>('GET', '/api/tenant/bookings');
  expect(bookings).toHaveLength(1);
});

test('a hold that runs out releases the places', async ({ page }) => {
  const business = await newBusiness();
  await connectStripe(business);
  const checkout = await goToPay(page, business);
  const sessionId = new URL(checkout).pathname.split('/').at(-1) ?? '';

  await standin(`/_test/expire/${sessionId}`);

  await page.goto(`/t/${business.slug}/booked?paid=${sessionId}`);
  await expect(
    page.getByRole('heading', { name: 'Not paid: the places were released' }),
  ).toBeVisible();
  await page.goto(business.tourPath);
  await expect(page.getByRole('link', { name: /10:00/ })).toContainText('10 places left');
});

