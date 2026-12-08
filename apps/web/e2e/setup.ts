// Every journey makes the business it needs through the API, so that none depends on what an
// earlier run left behind. No credential is written down: the platform's own comes from the
// environment, and the rest are made up on the spot.
import { randomBytes } from 'node:crypto';
import { expect, test as base, type Locator, type Page } from '@playwright/test';

const origin = process.env.E2E_BASE_URL ?? 'http://localhost';

export interface Account {
  email: string;
  password: string;
}

function fromEnvironment(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name} to run the end-to-end specs`);
  return value;
}

export const platform = (): Account => ({
  email: fromEnvironment('SUPERADMIN_EMAIL'),
  password: fromEnvironment('SUPERADMIN_BOOTSTRAP_PASSWORD'),
});

export const unique = () => randomBytes(5).toString('hex');
export const newPassword = () => randomBytes(18).toString('base64url');

// One caller of the API with its own cookies.
export function client() {
  const jar = new Map<string, string>();
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { origin };
    if (method !== 'GET') {
      const { csrfToken } = await call<{ csrfToken: string }>('GET', '/api/auth/csrf');
      headers['x-csrf-token'] = csrfToken;
    }
    headers.cookie = [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
    if (body !== undefined) headers['content-type'] = 'application/json';
    const sent = body === undefined ? null : JSON.stringify(body);
    const response = await fetch(new URL(path, origin), { method, headers, body: sent });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair = ''] = cookie.split(';');
      const at = pair.indexOf('=');
      jar.set(pair.slice(0, at), pair.slice(at + 1));
    }
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${path} answered ${response.status}: ${text}`);
    return (text ? JSON.parse(text) : undefined) as T;
  }
  return call;
}

export async function signedIn(account: Account) {
  const call = client();
  await call('POST', '/api/auth/login', account);
  return call;
}

// A business with one published tour that runs twice tomorrow, with ten places each time.
export async function newBusiness(wanted: { name?: string; description?: string } = {}) {
  const id = unique();
  const slug = `e2e-${id}`;
  const owner: Account = { email: `owner-${id}@example.com`, password: newPassword() };
  const name = wanted.name ?? `Harbour Trips ${id}`;
  const admin = await signedIn(platform());
  await admin('POST', '/api/admin/tenants', {
    slug,
    name,
    contactEmail: `hello-${id}@example.com`,
    timezone: 'UTC',
    currency: 'EUR',
    owner: { name: 'Olive Owner', ...owner },
  });
  const api = await signedIn(owner);
  const { package: tour } = await api<{ package: { id: string } }>('POST', '/api/tenant/packages', {
    slug: 'harbour-walk',
    title: 'Harbour walk',
    description: wanted.description ?? 'An hour along the water.',
    priceCents: 2500,
    isPublished: true,
  });
  const date = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay() || 7;
  for (const time of ['10:00', '14:00']) {
    await api('POST', `/api/tenant/packages/${tour.id}/slots/repeat`, {
      weekdays: [weekday],
      time,
      from: date,
      until: date,
      capacity: 10,
    });
  }
  const { slots } = await api<{ slots: { id: string }[] }>(
    'GET',
    `/api/tenant/packages/${tour.id}/slots`,
  );
  const [morning, afternoon] = slots;
  if (!morning || !afternoon) throw new Error('The dates were not created');
  const tourPath = `/t/${slug}/harbour-walk`;
  return { name, slug, owner, api, morning, afternoon, tourId: tour.id, tourPath };
}

export type Business = Awaited<ReturnType<typeof newBusiness>>;

// A one-pixel PNG, made here rather than downloaded.
export const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==',
  'base64',
);

// As the dashboard does it: a signed upload straight to storage, then the API checks it.
export async function addPhoto(business: Business, description: string) {
  const base = `/api/tenant/packages/${business.tourId}/photos`;
  const { photo, upload } = await business.api<{
    photo: { id: string };
    upload: { url: string; headers: Record<string, string> };
  }>('POST', base, { contentType: 'image/png', bytes: png.length, description });
  const sent = await fetch(upload.url, {
    method: 'PUT',
    headers: upload.headers,
    body: Uint8Array.from(png),
  });
  if (!sent.ok) throw new Error(`The upload answered ${sent.status}`);
  await business.api('POST', `${base}/${photo.id}/confirm`);
}

// Loaded, not only present: a photo whose address is refused shows nothing.
export async function photosShown(scope: Locator) {
  const images = scope.getByRole('img');
  await expect(images.first()).toBeVisible();
  return images.evaluateAll((all) =>
    all.map((image) => {
      const shown = image as HTMLImageElement;
      return { alt: shown.alt, loaded: shown.complete && shown.naturalWidth > 0 };
    }),
  );
}

export async function book(business: Business, customerName: string, partySize = 2) {
  await client()('POST', `/api/t/${business.slug}/bookings`, {
    slotId: business.morning.id,
    partySize,
    customerName,
    customerEmail: `guest-${unique()}@example.com`,
  });
}

// The Stripe stand-in, as a browser on this machine reaches it.
const stripeOrigin = process.env.E2E_STRIPE_URL ?? 'http://127.0.0.1:12112';

export async function standin<T = unknown>(path: string, method = 'POST'): Promise<T> {
  const response = await fetch(new URL(path, stripeOrigin), { method, redirect: 'manual' });
  const text = await response.text();
  if (response.status >= 400) throw new Error(`${method} ${path} answered ${response.status}`);
  return (text.startsWith('{') ? JSON.parse(text) : undefined) as T;
}

// The owner connects the business's Stripe account and finishes onboarding at the stand-in.
// Answers the account's id, which the API never shows.
export async function connectStripe(business: Business): Promise<string> {
  const { url } = await business.api<{ url: string }>('POST', '/api/tenant/stripe/connect');
  const onboarding = new URL(url).pathname;
  await standin(onboarding);
  await business.api('POST', '/api/tenant/stripe/refresh');
  return onboarding.split('/').at(-1) ?? '';
}

// A visitor books two places in the morning and pays at the stand-in. Answers the booking's id
// once Stripe's word has confirmed it.
export async function paidBooking(business: Business) {
  const { booking } = await client()<{
    booking: { reference: string; payment: { sessionId: string } };
  }>('POST', `/api/t/${business.slug}/bookings`, {
    slotId: business.morning.id,
    partySize: 2,
    customerName: 'Paula Payer',
    customerEmail: `paula-${unique()}@example.com`,
  });
  await standin(`/checkout/${booking.payment.sessionId}/pay`);
  type Listed = { bookings: { id: string; reference: string; status: string }[] };
  const listed = async () =>
    (await business.api<Listed>('GET', '/api/tenant/bookings')).bookings.find(
      ({ reference }) => reference === booking.reference,
    );
  await expect.poll(async () => (await listed())?.status).toBe('CONFIRMED');
  return (await listed())?.id ?? '';
}

export async function signIn(page: Page, account: Account) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(account.email);
  await page.getByLabel('Password', { exact: true }).fill(account.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/(dashboard|admin)$/);
}

export async function expectNoSidewaysScroll(page: Page) {
  const extra = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(extra, `sideways scroll on ${page.url()}`).toBeLessThanOrEqual(0);
}

// Every journey also checks that no page complained: no script error, no breach of the content
// policy, no dialog, and no refused request other than the ones the journey expects.
export const test = base.extend<{ expectedRefusals: RegExp[] }>({
  expectedRefusals: [
    async ({ context }, use) => {
      const errors: string[] = [];
      const refused: string[] = [];
      const expected: RegExp[] = [];
      context.on('console', (message) => {
        // Refused requests are judged below, where their addresses are known.
        if (message.type() !== 'error') return;
        if (!message.text().startsWith('Failed to load resource')) errors.push(message.text());
      });
      context.on('weberror', (error) => errors.push(String(error.error())));
      context.on('dialog', (dialog) => {
        errors.push(`dialog: ${dialog.message()}`);
        void dialog.dismiss();
      });
      context.on('response', (response) => {
        if (response.status() < 400) return;
        refused.push(`${response.status()} ${new URL(response.url()).pathname}`);
      });
      await use(expected);
      expect(errors, 'errors on the pages').toEqual([]);
      const unexpected = refused.filter((line) => !expected.some((pattern) => pattern.test(line)));
      expect(unexpected, 'refused requests').toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
