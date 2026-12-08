import { randomUUID } from 'node:crypto';
import { createServer, type Socket } from 'node:net';
import { describe, expect, it, onTestFinished } from 'vitest';
import { loadEnv, type StorageEnv } from '../src/config/env.js';
import { createStorage, StorageUnavailable } from '../src/plugins/storage.js';
import { testDatabaseUrl, testRedisUrl, testStorage } from './test-env.js';

function storageEnv(overrides: Record<string, string> = {}): StorageEnv {
  const env = loadEnv({
    NODE_ENV: 'test',
    DATABASE_URL: testDatabaseUrl,
    REDIS_URL: testRedisUrl,
    APP_ORIGIN: 'http://localhost',
    JWT_ACCESS_SECRET: 'j'.repeat(32),
    COOKIE_SECRET: 'c'.repeat(32),
    ...testStorage,
    ...overrides,
  });
  if (!env.storage) throw new Error('storage settings missing');
  return env.storage;
}

const storage = createStorage(storageEnv());
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...Array.from({ length: 60 }, (_, i) => i)]);
const newKey = () => `tenants/${randomUUID()}/tours/${randomUUID()}/${randomUUID()}.jpg`;

async function put(url: string, headers: Record<string, string>, body: Buffer) {
  return fetch(url, { method: 'PUT', headers, body: Uint8Array.from(body) });
}

describe('storage', () => {
  it('a signed link uploads the declared file, and look reports its type and size', async () => {
    const key = newKey();
    const link = await storage.signUpload(key, 'image/jpeg', jpeg.length);

    expect(link.headers).toEqual({ 'content-type': 'image/jpeg' });
    expect((await put(link.url, link.headers, jpeg)).ok).toBe(true);
    expect(await storage.look(key)).toEqual({ contentType: 'image/jpeg', bytes: jpeg.length });
  });

  it('a link signed for one size does not store a larger body as declared', async () => {
    const key = newKey();
    const link = await storage.signUpload(key, 'image/jpeg', jpeg.length);
    const bigger = Buffer.concat([jpeg, jpeg]);

    const response = await put(link.url, link.headers, bigger);
    // Spaces refuses the request; where a store accepts it, look reports the true size, and that is
    // what the photo's confirmation compares.
    if (response.ok) expect((await storage.look(key))?.bytes).toBe(bigger.length);
    else expect(await storage.look(key)).toBeNull();
  });

  it('a link signed for one type refuses another', async () => {
    const key = newKey();
    const link = await storage.signUpload(key, 'image/jpeg', jpeg.length);

    const response = await put(link.url, { 'content-type': 'image/png' }, jpeg);
    expect(response.ok).toBe(false);
    expect(await storage.look(key)).toBeNull();
  });

  it('the uploaded file is readable without keys at its public address', async () => {
    const key = newKey();
    const link = await storage.signUpload(key, 'image/jpeg', jpeg.length);
    await put(link.url, link.headers, jpeg);

    expect(storage.publicUrl(key)).toBe(`${testStorage.MEDIA_BASE_URL}/${key}`);
    const response = await fetch(storage.publicUrl(key));
    expect(response.ok).toBe(true);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(jpeg);
  });

  it('remove deletes it, and removing again is fine', async () => {
    const key = newKey();
    const link = await storage.signUpload(key, 'image/jpeg', jpeg.length);
    await put(link.url, link.headers, jpeg);

    await storage.remove(key);
    expect(await storage.look(key)).toBeNull();
    await expect(storage.remove(key)).resolves.toBeUndefined();
  });

  it('a browser at the site origin may upload: the preflight is answered', async () => {
    const key = newKey();
    const link = await storage.signUpload(key, 'image/jpeg', jpeg.length);
    const response = await fetch(link.url, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://localhost:3000',
        'Access-Control-Request-Method': 'PUT',
        'Access-Control-Request-Headers': 'content-type',
      },
    });

    expect(response.headers.get('access-control-allow-origin')).toBe('http://localhost:3000');
    expect(response.headers.get('access-control-allow-methods')).toMatch(/PUT/);
    expect(response.headers.get('access-control-allow-headers')?.toLowerCase()).toMatch(
      /content-type/,
    );
  });

  it('a store that never answers throws StorageUnavailable within 5 s', async () => {
    const sockets = new Set<Socket>();
    const silent = createServer((socket) => void sockets.add(socket));
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    onTestFinished(() => {
      for (const socket of sockets) socket.destroy();
      return new Promise<void>((resolve) => silent.close(() => resolve()));
    });
    const address = silent.address();
    if (address === null || typeof address === 'string') throw new Error('no port');
    const stuck = createStorage(
      storageEnv({ PHOTOS_ENDPOINT: `http://127.0.0.1:${address.port}` }),
    );

    const started = Date.now();
    await expect(stuck.look(newKey())).rejects.toBeInstanceOf(StorageUnavailable);
    await expect(stuck.remove(newKey())).rejects.toBeInstanceOf(StorageUnavailable);
    expect(Date.now() - started).toBeLessThan(11_000);
  }, 15_000);
});
