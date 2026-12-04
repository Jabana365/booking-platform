// Defaults match docker-compose.test.yml.
export const testDatabaseUrl =
  process.env.TEST_DATABASE_URL ?? 'postgresql://postgres@127.0.0.1:55432/booking_test';
// The mail worker acts on every business's mail, so its tests keep a database to themselves.
export const workerDatabaseUrl = testDatabaseUrl.replace(/_test(?=$|\?)/, '_worker_test');
export const testRedisUrl = process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:56379';
