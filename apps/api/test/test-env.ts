// Defaults match docker-compose.test.yml.
export const testDatabaseUrl =
  process.env.TEST_DATABASE_URL ?? 'postgresql://postgres@127.0.0.1:55432/booking_test';
// The mail worker acts on every business's mail, so its tests keep a database to themselves.
export const workerDatabaseUrl = testDatabaseUrl.replace(/_test(?=$|\?)/, '_worker_test');
export const testRedisUrl = process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:56379';

// The stand-in in docker-compose.test.yml.
export const testStorage = {
  PHOTOS_ENDPOINT: process.env.TEST_PHOTOS_ENDPOINT ?? 'http://127.0.0.1:59000',
  PHOTOS_REGION: 'us-east-1',
  PHOTOS_BUCKET: 'booking-photos',
  PHOTOS_KEY: 'test-photos-key',
  PHOTOS_SECRET: 'test-photos-secret',
  MEDIA_BASE_URL: process.env.TEST_MEDIA_BASE_URL ?? 'http://127.0.0.1:59001/booking-photos',
};

// The Stripe stand-in in docker-compose.test.yml; no Stripe account is ever used by the tests.
export const testStripe = {
  STRIPE_SECRET_KEY: 'sk_test_standin',
  STRIPE_WEBHOOK_SECRET: 'whsec_test_fake',
  STRIPE_API_URL: process.env.TEST_STRIPE_API_URL ?? 'http://127.0.0.1:12111',
};
