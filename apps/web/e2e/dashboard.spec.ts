import { book, expect, expectNoSidewaysScroll, newBusiness, signIn, test } from './setup';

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
