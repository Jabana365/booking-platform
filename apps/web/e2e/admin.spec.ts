import {
  expect,
  expectNoSidewaysScroll,
  newPassword,
  platform,
  signIn,
  test,
  unique,
} from './setup';

test('the platform opens a business and suspends it', async ({ page, expectedRefusals }) => {
  const id = unique();
  const slug = `e2e-admin-${id}`;
  const name = `Dune Rides ${id}`;
  expectedRefusals.push(new RegExp(`^404 /t/${slug}$`));
  await signIn(page, platform());

  await page.getByLabel('Business name').fill(name);
  await page.getByLabel('Page address').fill(slug);
  await page.getByLabel('Contact email').fill(`hello-${id}@example.com`);
  await page.getByLabel("Owner's name").fill('Dina Owner');
  await page.getByLabel("Owner's email").fill(`dina-${id}@example.com`);
  await page.getByLabel("Owner's first password").fill(newPassword());
  await page.getByRole('button', { name: 'Create business' }).click();
  await expect(page.getByText(`${name} created.`)).toBeVisible();
  await expectNoSidewaysScroll(page);

  await page.goto(`/t/${slug}`);
  await expect(page.getByRole('banner').getByText(name)).toBeVisible();

  await page.goto('/admin');
  await page.getByRole('button', { name: `Suspend ${name}` }).click();
  await page.getByRole('button', { name: 'Yes, suspend it' }).click();
  await expect(page.getByRole('button', { name: `Reactivate ${name}` })).toBeVisible();

  await page.goto(`/t/${slug}`);
  const nothing = page.getByRole('heading', { name: 'There is nothing at this address' });
  await expect(nothing).toBeVisible();
});
