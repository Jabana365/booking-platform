// node --test ops/stripe-standin/
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { startStandin } from './server.mjs';

const SECRET = 'whsec_test_standin';
const events = [];
let receiver;
let standin;

before(async () => {
  receiver = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      events.push({ signature: request.headers['stripe-signature'], body });
      response.end('{}');
    });
  }).listen(0, '127.0.0.1');
  await once(receiver, 'listening');
  standin = await startStandin({
    port: 0,
    webhookUrl: `http://127.0.0.1:${receiver.address().port}/hook`,
    webhookSecret: SECRET,
  });
});
after(() => Promise.all([standin.close(), new Promise((done) => receiver.close(done))]));

const form = (fields) => new URLSearchParams(fields).toString();
async function call(method, path, fields, headers = {}) {
  const response = await fetch(`${standin.url}${path}`, {
    method,
    headers: {
      authorization: 'Bearer sk_test_standin',
      'content-type': 'application/x-www-form-urlencoded',
      ...headers,
    },
    body: fields === undefined ? undefined : form(fields),
    redirect: 'manual',
  });
  const text = await response.text();
  return { status: response.status, location: response.headers.get('location'), json: text.startsWith('{') ? JSON.parse(text) : text };
}

// The newest event of this type about this object, checked as Stripe's libraries check it.
async function event(type, id) {
  for (let tries = 0; tries < 50; tries += 1) {
    const found = events.findLast(({ body }) => {
      const parsed = JSON.parse(body);
      return parsed.type === type && parsed.data.object.id === id;
    });
    if (found) {
      const [, time, mac] = /^t=(\d+),v1=([0-9a-f]+)$/.exec(found.signature) ?? [];
      const expected = createHmac('sha256', SECRET).update(`${time}.${found.body}`).digest('hex');
      assert.equal(mac, expected, 'signed with the secret');
      return JSON.parse(found.body);
    }
    await new Promise((done) => setTimeout(done, 20));
  }
  throw new Error(`no ${type} for ${id}`);
}

async function newSession(account, key = crypto.randomUUID()) {
  return call(
    'POST',
    '/v1/checkout/sessions',
    {
      mode: 'payment',
      'line_items[0][price_data][unit_amount]': '5000',
      'line_items[0][price_data][currency]': 'eur',
      'line_items[0][quantity]': '1',
      'metadata[bookingId]': 'b-1',
      success_url: 'http://shop.test/booked?paid={CHECKOUT_SESSION_ID}',
      cancel_url: 'http://shop.test/booked',
      expires_at: String(Math.floor(Date.now() / 1000) + 1800),
    },
    { 'stripe-account': account, 'idempotency-key': key },
  );
}

test('creates an account, and finishing onboarding enables charges and sends account.updated', async () => {
  const { json: account } = await call('POST', '/v1/accounts', { 'controller[fees][payer]': 'account' });
  assert.match(account.id, /^acct_/);
  assert.equal(account.charges_enabled, false);
  const { json: link } = await call('POST', '/v1/account_links', {
    account: account.id,
    type: 'account_onboarding',
    return_url: 'http://shop.test/back',
    refresh_url: 'http://shop.test/again',
  });

  const finished = await call('POST', new URL(link.url).pathname);

  assert.equal(finished.location, 'http://shop.test/back');
  assert.equal((await call('GET', `/v1/accounts/${account.id}`)).json.charges_enabled, true);
  const sent = await event('account.updated', account.id);
  assert.equal(sent.account, account.id);
  assert.equal(sent.data.object.charges_enabled, true);
});

test('a checkout paid sends checkout.session.completed signed with the secret', async () => {
  const { json: session } = await newSession('acct_shop');
  assert.match(session.id, /^cs_test_/);
  assert.equal(session.status, 'open');

  const paid = await call('POST', `/checkout/${session.id}/pay`);

  assert.equal(paid.location, `http://shop.test/booked?paid=${session.id}`);
  const sent = await event('checkout.session.completed', session.id);
  assert.equal(sent.account, 'acct_shop');
  assert.equal(sent.data.object.payment_status, 'paid');
  assert.match(sent.data.object.payment_intent, /^pi_/);
  assert.equal(sent.data.object.metadata.bookingId, 'b-1');
  const read = await call('GET', `/v1/checkout/sessions/${session.id}`, undefined, { 'stripe-account': 'acct_shop' });
  assert.equal(read.json.status, 'complete');
});

test('the same idempotency key gives the same session', async () => {
  const first = await newSession('acct_shop', 'same-key');
  const second = await newSession('acct_shop', 'same-key');
  assert.equal(second.json.id, first.json.id);
});

test('expiring an open session sends checkout.session.expired and makes it expired', async () => {
  const { json: session } = await newSession('acct_shop');
  const { json: expired } = await call('POST', `/v1/checkout/sessions/${session.id}/expire`, {}, { 'stripe-account': 'acct_shop' });
  assert.equal(expired.status, 'expired');
  assert.equal((await event('checkout.session.expired', session.id)).data.object.status, 'expired');

  const { json: other } = await newSession('acct_shop');
  await call('POST', `/_test/expire/${other.id}`);
  assert.equal((await event('checkout.session.expired', other.id)).account, 'acct_shop');
});

test('while down every /v1 call answers 503', async () => {
  await call('POST', '/_test/down');
  try {
    assert.equal((await call('POST', '/v1/accounts', {})).status, 503);
  } finally {
    await call('POST', '/_test/up');
  }
  assert.equal((await call('POST', '/v1/accounts', {})).status, 200);
});

test('refunds a paid session and can report the refund failed', async () => {
  const { json: session } = await newSession('acct_shop');
  await call('POST', `/_test/pay/${session.id}`);
  const { json: paid } = await call('GET', `/v1/checkout/sessions/${session.id}`, undefined, { 'stripe-account': 'acct_shop' });

  const { json: refund } = await call('POST', '/v1/refunds', { payment_intent: paid.payment_intent }, { 'stripe-account': 'acct_shop' });
  assert.match(refund.id, /^re_/);
  assert.equal(refund.status, 'succeeded');

  const { json: listed } = await call('GET', '/_test/refunds?account=acct_shop');
  assert.equal(listed.refunds.at(-1).id, refund.id);
  assert.deepEqual((await call('GET', '/_test/refunds?account=acct_nobody')).json.refunds, []);

  await call('POST', `/_test/fail-refund/${refund.id}`);
  const failed = await event('refund.failed', refund.id);
  assert.equal(failed.account, 'acct_shop');
  assert.equal(failed.data.object.status, 'failed');
  assert.equal(failed.data.object.failure_reason, 'expired_or_canceled_card');
});

test('tells what it was sent, for the tests of the API', async () => {
  await newSession('acct_seen', 'seen-key');
  const { json: sent } = await call('GET', '/_test/requests');
  const last = sent.requests.findLast(({ path }) => path === '/v1/checkout/sessions');
  assert.equal(last.account, 'acct_seen');
  assert.equal(last.body['metadata[bookingId]'], 'b-1');
});
