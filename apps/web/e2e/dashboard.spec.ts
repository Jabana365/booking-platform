import {
  addPhoto,
  book,
  client,
  connectStripe,
  expect,
  expectNoSidewaysScroll,
  newBusiness,
  paidBooking,
  photosShown,
  png,
  signIn,
  standin,
  test,
  unique,
  type Business,
} from './setup';

test('the owner confirms a booking from its day, and finds it by name', async ({ page }) => {
  const business = await newBusiness();
  await book(business, 'Dana Departing');
  await signIn(page, business.owner);

  const heading = page.getByRole('heading', { name: /^Tomorrow ·/ });
  const tomorrow = page.locator('section', { has: heading });
  await expect(tomorrow.getByText('2 people on 2 departures')).toBeVisible();
  const waiting = page.getByRole('link', { name: '1 booking to confirm' });
  await expect(waiting).toBeVisible();
  await tomorrow.getByRole('link', { name: /Dana Departing/ }).click();

  const details = page.getByRole('complementary', { name: 'Booking details' });
  await details.getByRole('button', { name: 'Confirm booking' }).click();
  await expect(details.getByText('Confirmed', { exact: true })).toBeVisible();
  await expect(details.getByRole('button', { name: 'Mark completed' })).toBeDisabled();
  await expect(waiting).toHaveCount(0);
  await expectNoSidewaysScroll(page);

  await page.getByRole('link', { name: 'Bookings', exact: true }).click();
  await page.getByLabel('Search by reference, name or email').fill('departing');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Results for “departing”' })).toBeVisible();
  await expect(page.getByRole('link', { name: /Dana Departing/ })).toBeVisible();
  expect(page.url()).not.toContain('departing');
  await expectNoSidewaysScroll(page);
});

test('the owner of another business sees none of it', async ({ page, expectedRefusals }) => {
  expectedRefusals.push(/^404 \/api\/tenant\/bookings\/[0-9a-f-]{36}$/);
  const theirs = await newBusiness();
  await book(theirs, 'Private Person');
  const { bookings } = await theirs.api<{ bookings: { id: string }[] }>(
    'GET',
    '/api/tenant/bookings',
  );
  const mine = await newBusiness();
  await signIn(page, mine.owner);

  await expect(page.getByText('No bookings yet.')).toHaveCount(2);
  await expect(page.getByText('Private Person')).toHaveCount(0);
  await page.goto(`/dashboard?booking=${bookings[0]?.id}`);
  await expect(page.getByText('Booking not found')).toBeVisible();

  await page.goto('/dashboard/bookings');
  await expect(page.getByText('No bookings yet.')).toBeVisible();
  await page.getByLabel('Search by reference, name or email').fill('Private');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByText('No bookings match.')).toBeVisible();
});

test('the owner adds three photos, describes and reorders them, and removes one', async ({
  page,
}) => {
  const business = await newBusiness();
  await signIn(page, business.owner);
  await page.goto(`/dashboard/tours?tour=${business.tourId}`);
  const photos = page.getByRole('region', { name: 'Photos' });

  for (const description of ['Harbour at dawn', 'Boats', 'Lighthouse']) {
    await photos
      .getByLabel('Photo', { exact: true })
      .setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: png });
    await photos.getByRole('textbox', { name: 'Description' }).last().fill(description);
    await photos.getByRole('button', { name: 'Add photo' }).click();
    await expect(photos.getByRole('img', { name: description })).toBeVisible();
  }
  await expect(photos.getByText('3 of 8')).toBeVisible();

  await photos.getByRole('button', { name: 'Move up: Lighthouse' }).click();
  await expect(photos.getByRole('button', { name: 'Move down: Lighthouse' })).toBeEnabled();
  const boats = photos.getByRole('listitem').filter({ has: page.getByRole('img', { name: 'Boats' }) });
  await boats.getByRole('textbox', { name: 'Description' }).fill('Fishing boats');
  await boats.getByRole('button', { name: 'Save description: Boats' }).click();
  await photos.getByRole('button', { name: 'Remove: Harbour at dawn' }).click();

  await expect(photos.getByText('2 of 8')).toBeVisible();
  expect(await photosShown(photos)).toEqual([
    { alt: 'Lighthouse', loaded: true },
    { alt: 'Fishing boats', loaded: true },
  ]);
  await expect(photos.getByText('Cover photo')).toBeVisible();
  await expectNoSidewaysScroll(page);

  await page.goto(`/t/${business.slug}`);
  expect(await photosShown(page.getByRole('listitem').first())).toEqual([
    { alt: 'Lighthouse', loaded: true },
  ]);
});

test('a photo of the wrong type is refused with a message', async ({ page }) => {
  const business = await newBusiness();
  await signIn(page, business.owner);
  await page.goto(`/dashboard/tours?tour=${business.tourId}`);
  const photos = page.getByRole('region', { name: 'Photos' });

  await photos
    .getByLabel('Photo', { exact: true })
    .setInputFiles({ name: 'moving.gif', mimeType: 'image/gif', buffer: Buffer.from('GIF89a') });
  await photos.getByRole('textbox', { name: 'Description' }).last().fill('A moving picture');
  await photos.getByRole('button', { name: 'Add photo' }).click();

  await expect(photos.getByRole('alert')).toHaveText('Choose a JPEG, PNG or WebP photo.');
  await expect(photos.getByText('0 of 8')).toBeVisible();
});

test('an upload that fails gives its place back, so the eighth photo can still be added', async ({ page }) => {
  const business = await newBusiness();
  for (let n = 1; n <= 7; n += 1) await addPhoto(business, `Photo ${n}`);
  await signIn(page, business.owner);
  await page.goto(`/dashboard/tours?tour=${business.tourId}`);
  const photos = page.getByRole('region', { name: 'Photos' });
  const addOne = async (description: string) => {
    await photos
      .getByLabel('Photo', { exact: true })
      .setInputFiles({ name: 'eighth.png', mimeType: 'image/png', buffer: png });
    await photos.getByRole('textbox', { name: 'Description' }).last().fill(description);
    await photos.getByRole('button', { name: 'Add photo' }).click();
  };
  // Only the upload to storage fails, once, as when the connection drops.
  let dropped = false;
  await page.route(
    (url) => !url.pathname.startsWith('/api/'),
    (route) => {
      if (dropped || route.request().method() !== 'PUT') return route.fallback();
      dropped = true;
      return route.abort();
    },
  );

  await addOne('Lost on the way');
  await expect(photos.getByRole('alert')).toBeVisible();
  await expect(photos.getByText('7 of 8', { exact: true })).toBeVisible();

  await addOne('The eighth');
  await expect(photos.getByText('8 of 8', { exact: true })).toBeVisible();
  await expect(photos.getByRole('alert')).toHaveCount(0);
});

test('the owner connects Stripe from settings', async ({ page }) => {
  const business = await newBusiness();
  await signIn(page, business.owner);
  await page.goto('/dashboard/settings');
  const payments = page.getByRole('region', { name: 'Payments' });
  await expect(payments.getByText('Not connected')).toBeVisible();

  await payments.getByRole('button', { name: 'Connect Stripe' }).click();
  await page.getByRole('button', { name: 'Finish onboarding' }).click();

  await expect(page).toHaveURL(/\/dashboard\/settings$/);
  await expect(payments.getByText('Taking payments')).toBeVisible();
  const { storefront } = await business.api<{ storefront: { paysOnline: boolean } }>(
    'GET',
    `/api/t/${business.slug}`,
  );
  expect(storefront.paysOnline).toBe(true);
});

test('cancelling a paid booking refunds it', async ({ page }) => {
  const business = await newBusiness();
  await connectStripe(business);
  const id = await paidBooking(business);
  await signIn(page, business.owner);
  await page.goto(`/dashboard/bookings?booking=${id}`);
  await expect(page.getByText('Payment: Paid')).toBeVisible();

  await page.getByRole('button', { name: 'Cancel booking' }).click();
  await expect(page.getByText('The payment is refunded in full')).toBeVisible();
  await page.getByRole('button', { name: 'Yes, cancel it' }).click();

  await expect(page.getByText('Payment: Refunded')).toBeVisible();
  await page.goto(business.tourPath);
  await expect(page.getByRole('link', { name: /10:00/ })).toContainText('10 places left');
});

test('a failed refund can be tried again', async ({ page }) => {
  const business = await newBusiness();
  const account = await connectStripe(business);
  const id = await paidBooking(business);
  await business.api('PATCH', `/api/tenant/bookings/${id}`, { status: 'CANCELLED' });
  const { refunds } = await standin<{ refunds: { id: string }[] }>(
    `/_test/refunds?account=${account}`,
    'GET',
  );
  await standin(`/_test/fail-refund/${refunds.at(-1)?.id ?? ''}`);
  await signIn(page, business.owner);
  await page.goto(`/dashboard/bookings?booking=${id}`);
  await expect(page.getByText('Payment: Refund failed')).toBeVisible();
  await expect(page.getByText('expired_or_canceled_card')).toBeVisible();

  await page.getByRole('button', { name: 'Try refund again' }).click();

  await expect(page.getByText('Payment: Refunded')).toBeVisible();
});

const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

// Three bookings, one of each kind of payment: Rita asked on a request-flow tour with no payment,
// Paula paid, and Sam started a payment for a second tour three days on and has not finished it.
async function filterDesk() {
  const business = await newBusiness();
  await book(business, 'Rita Request');
  await connectStripe(business);
  await paidBooking(business);
  const { package: sail } = await business.api<{ package: { id: string } }>(
    'POST',
    '/api/tenant/packages',
    {
      slug: 'sunset-sail',
      title: 'Sunset sail',
      description: 'Three hours at sea.',
      priceCents: 4000,
      isPublished: true,
    },
  );
  const date = inDays(3);
  await business.api('POST', `/api/tenant/packages/${sail.id}/slots/repeat`, {
    weekdays: [new Date(`${date}T12:00:00Z`).getUTCDay() || 7],
    time: '18:00',
    from: date,
    until: date,
    capacity: 10,
  });
  const { slots } = await business.api<{ slots: { id: string }[] }>(
    'GET',
    `/api/tenant/packages/${sail.id}/slots`,
  );
  await client()('POST', `/api/t/${business.slug}/bookings`, {
    slotId: slots[0]?.id,
    partySize: 1,
    customerName: 'Sam Sailor',
    customerEmail: `sam-${unique()}@example.com`,
  });
  return business;
}

test('the owner narrows the bookings by tour, payment and day, and the address keeps it', async ({
  page,
}) => {
  const business = await filterDesk();
  await signIn(page, business.owner);
  await page.goto('/dashboard/bookings');
  const rows = (name: string) => page.getByRole('link', { name: new RegExp(name) });
  for (const name of ['Rita Request', 'Paula Payer', 'Sam Sailor']) {
    await expect(rows(name)).toBeVisible();
  }

  await page.getByLabel('Tour', { exact: true }).selectOption({ label: 'Sunset sail' });
  await expect(rows('Sam Sailor')).toBeVisible();
  await expect(rows('Rita Request')).toHaveCount(0);
  await expect(rows('Paula Payer')).toHaveCount(0);
  expect(page.url()).toContain('tour=');

  // Each change builds on the address as it was last drawn, so each is waited for.
  await page.getByLabel('Tour', { exact: true }).selectOption({ label: 'All tours' });
  await expect(rows('Rita Request')).toBeVisible();
  await page.getByLabel('Payment').selectOption({ label: 'Paid' });
  await expect(rows('Paula Payer')).toBeVisible();
  await expect(rows('Rita Request')).toHaveCount(0);
  await expect(rows('Sam Sailor')).toHaveCount(0);

  await page.getByLabel('Payment').selectOption({ label: 'No payment' });
  await expect(rows('Rita Request')).toBeVisible();
  await expect(rows('Paula Payer')).toHaveCount(0);
  await page.getByLabel('Payment').selectOption({ label: 'Awaiting payment' });
  await expect(rows('Sam Sailor')).toBeVisible();
  await page.getByLabel('Payment').selectOption({ label: 'Refunded' });
  await expect(page.getByText('No bookings match these filters.')).toBeVisible();

  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(page.getByRole('button', { name: 'Clear filters' })).toHaveCount(0);
  await page.getByLabel('Departing from').fill(inDays(2));
  await expect(rows('Sam Sailor')).toBeVisible();
  await expect(rows('Rita Request')).toHaveCount(0);
  await page.getByLabel('Departing to').fill(inDays(2));
  await expect(page.getByText('No bookings match these filters.')).toBeVisible();
  await page.getByLabel('Departing to').fill(inDays(4));
  await expect(rows('Sam Sailor')).toBeVisible();

  // The same view after a reload, and still when a booking is opened.
  await page.reload();
  await expect(page.getByLabel('Departing from')).toHaveValue(inDays(2));
  await expect(rows('Sam Sailor')).toBeVisible();
  await expect(rows('Rita Request')).toHaveCount(0);
  await rows('Sam Sailor').click();
  await expect(page).toHaveURL(/booking=/);
  expect(page.url()).toContain(`from=${inDays(2)}`);
  await expect(rows('Rita Request')).toHaveCount(0);
  await expectNoSidewaysScroll(page);

  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(rows('Rita Request')).toBeVisible();
  expect(page.url()).not.toContain('from=');
});

test('the owner narrows the questions by tour and by the day they were asked', async ({ page }) => {
  const business = await newBusiness();
  const ask = (message: string, packageSlug?: string) =>
    client()('POST', `/api/t/${business.slug}/inquiries`, {
      name: 'Amal Asker',
      email: `amal-${unique()}@example.com`,
      message,
      ...(packageSlug && { packageSlug }),
    });
  await ask('Is it buggy friendly?', 'harbour-walk');
  await ask('Do you take cards?');
  await signIn(page, business.owner);
  await page.goto('/dashboard/inquiries');
  await expect(page.getByText('Is it buggy friendly?')).toBeVisible();
  await expect(page.getByText('Do you take cards?')).toBeVisible();

  await page.getByLabel('Tour', { exact: true }).selectOption({ label: 'Harbour walk' });
  await expect(page.getByText('Is it buggy friendly?')).toBeVisible();
  await expect(page.getByText('Do you take cards?')).toHaveCount(0);

  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(page.getByText('Do you take cards?')).toBeVisible();
  await page.getByLabel('Asked from').fill(inDays(1));
  await expect(page.getByText('No inquiries match these filters.')).toBeVisible();
  await page.getByLabel('Asked from').fill(inDays(-1));
  await expect(page.getByText('Do you take cards?')).toBeVisible();
  await expectNoSidewaysScroll(page);
});

test('an address with nonsense in it shows the list, not an error', async ({ page }) => {
  const business: Business = await newBusiness();
  await book(business, 'Rita Request');
  await signIn(page, business.owner);

  await page.goto('/dashboard/bookings?payment=nonsense&from=x&to=2030-02-30&tour=nope');

  await expect(page.getByRole('link', { name: /Rita Request/ })).toBeVisible();
  await expect(page.getByLabel('Payment')).toHaveValue('');
  await expect(page.getByLabel('Departing from')).toHaveValue('');
});

