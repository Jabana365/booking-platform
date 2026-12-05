// Stands in for the few parts of Stripe the platform uses, for tests, CI and the simulated server:
// connected accounts and their onboarding, Checkout Sessions on a connected account, refunds, and
// webhooks signed the way Stripe signs them. State lives in memory. Never on a server facing people.
//   PORT=12111 PUBLIC_URL=http://127.0.0.1:12112 WEBHOOK_URL=… WEBHOOK_SECRET=whsec_… node server.mjs
import { createHmac, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

const newId = (prefix) => `${prefix}_${randomBytes(12).toString('hex')}`;
const now = () => Math.floor(Date.now() / 1000);
const escape = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function page(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escape(title)}</title>
<meta name="viewport" content="width=device-width"></head>
<body style="font-family:sans-serif;max-width:32rem;margin:3rem auto"><h1>${escape(title)}</h1>${body}</body></html>`;
}

export async function startStandin({ port = 12111, publicUrl, webhookUrl, webhookSecret }) {
  const accounts = new Map();
  const sessions = new Map();
  const refunds = new Map();
  const remembered = new Map(); // idempotency key → answer
  const requests = [];
  let down = false;
  let base = publicUrl;

  async function send(type, account, object) {
    if (!webhookUrl) return;
    const body = JSON.stringify({
      id: newId('evt'),
      object: 'event',
      type,
      account,
      created: now(),
      livemode: false,
      data: { object },
    });
    const time = now();
    const mac = createHmac('sha256', webhookSecret).update(`${time}.${body}`).digest('hex');
    // Stripe sends again when the endpoint does not take it; three tries are enough here.
    for (let tries = 0; tries < 3; tries += 1) {
      try {
        const answer = await fetch(webhookUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'stripe-signature': `t=${time},v1=${mac}` },
          body,
        });
        if (answer.ok) return;
      } catch {
        // tried again below
      }
      await new Promise((done) => setTimeout(done, 500));
    }
    console.error(`webhook ${type} was not taken`);
  }

  const amountOf = (body) => {
    let total = 0;
    for (let i = 0; body[`line_items[${i}][quantity]`] !== undefined; i += 1) {
      total += Number(body[`line_items[${i}][price_data][unit_amount]`]) * Number(body[`line_items[${i}][quantity]`]);
    }
    return total;
  };
  const metadataOf = (body) =>
    Object.fromEntries(
      Object.entries(body)
        .map(([key, value]) => [/^metadata\[(.+)\]$/.exec(key)?.[1], value])
        .filter(([key]) => key !== undefined),
    );

  function pay(session) {
    session.status = 'complete';
    session.payment_status = 'paid';
    session.payment_intent = newId('pi');
    void send('checkout.session.completed', session.account, session);
  }
  function expire(session) {
    session.status = 'expired';
    void send('checkout.session.expired', session.account, session);
  }
  const owned = (id, account) => {
    const session = sessions.get(id);
    return session && session.account === account ? session : undefined;
  };

  const missing = (what) => [404, { error: { type: 'invalid_request_error', code: 'resource_missing', message: `No such ${what}` } }];
  const refused = (message, code) => [400, { error: { type: 'invalid_request_error', code, message } }];

  // The Stripe API: [status, json].
  function api(method, path, body, account) {
    let match;
    if (method === 'POST' && path === '/v1/accounts') {
      const account = { id: newId('acct'), object: 'account', charges_enabled: false, details_submitted: false };
      accounts.set(account.id, account);
      return [200, account];
    }
    if (method === 'GET' && (match = /^\/v1\/accounts\/([\w]+)$/.exec(path))) {
      const found = accounts.get(match[1]);
      return found ? [200, found] : missing('account');
    }
    if (method === 'POST' && path === '/v1/account_links') {
      const found = accounts.get(body.account);
      if (!found) return missing('account');
      found.return_url = body.return_url;
      found.refresh_url = body.refresh_url;
      const query = new URLSearchParams({ return: body.return_url ?? '' });
      return [200, { object: 'account_link', url: `${base}/onboarding/${found.id}?${query}` }];
    }
    if (method === 'POST' && path === '/v1/checkout/sessions') {
      if (!account) return refused('Checkout here is made on a connected account', 'parameter_missing');
      const id = newId('cs_test');
      const session = {
        id,
        object: 'checkout.session',
        account,
        status: 'open',
        payment_status: 'unpaid',
        payment_intent: null,
        amount_total: amountOf(body),
        currency: body['line_items[0][price_data][currency]'],
        customer_email: body.customer_email ?? null,
        expires_at: Number(body.expires_at ?? now() + 86_400),
        metadata: metadataOf(body),
        success_url: body.success_url,
        cancel_url: body.cancel_url,
        url: `${base}/checkout/${id}`,
      };
      sessions.set(id, session);
      return [200, session];
    }
    if (method === 'GET' && (match = /^\/v1\/checkout\/sessions\/([\w]+)$/.exec(path))) {
      const session = owned(match[1], account);
      return session ? [200, session] : missing('checkout.session');
    }
    if (method === 'POST' && (match = /^\/v1\/checkout\/sessions\/([\w]+)\/expire$/.exec(path))) {
      const session = owned(match[1], account);
      if (!session) return missing('checkout.session');
      if (session.status !== 'open') {
        return refused('Only Checkout Sessions with a status in ["open"] can be expired.', 'checkout_session_not_open');
      }
      expire(session);
      return [200, session];
    }
    if (method === 'POST' && path === '/v1/refunds') {
      const session = [...sessions.values()].find(
        (one) => one.payment_intent === body.payment_intent && one.account === account,
      );
      if (!session) return missing('payment_intent');
      if ([...refunds.values()].some((one) => one.payment_intent === body.payment_intent && one.status !== 'failed')) {
        return refused('Charge has already been refunded.', 'charge_already_refunded');
      }
      const refund = {
        id: newId('re'),
        object: 'refund',
        account,
        amount: session.amount_total,
        currency: session.currency,
        payment_intent: body.payment_intent,
        status: 'succeeded',
        failure_reason: null,
      };
      refunds.set(refund.id, refund);
      return [200, refund];
    }
    return [404, { error: { type: 'invalid_request_error', message: `Unrecognized request URL (${method}: ${path})` } }];
  }

  async function read(request) {
    let text = '';
    for await (const chunk of request) text += chunk;
    return Object.fromEntries(new URLSearchParams(text));
  }

  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://standin');
    const path = url.pathname;
    const json = (status, value) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(value));
    };
    const html = (status, value) => {
      response.writeHead(status, { 'content-type': 'text/html; charset=utf-8' });
      response.end(value);
    };
    const go = (to) => {
      response.writeHead(303, { location: to });
      response.end();
    };
    let match;
    try {
      if (path.startsWith('/v1/')) {
        if (down) return json(503, { error: { type: 'api_error', message: 'The stand-in is down' } });
        const body = request.method === 'GET' ? Object.fromEntries(url.searchParams) : await read(request);
        const account = request.headers['stripe-account'];
        requests.push({ method: request.method, path, account: account ?? null, body });
        const key = request.headers['idempotency-key'];
        const remember = key && request.method === 'POST' ? `${path}|${account ?? ''}|${key}` : undefined;
        if (remember && remembered.has(remember)) return json(...remembered.get(remember));
        const answer = api(request.method, path, body, account);
        if (remember && answer[0] < 500) remembered.set(remember, answer);
        return json(...answer);
      }
      if (request.method === 'POST' && path === '/_test/down') return (down = true), json(200, {});
      if (request.method === 'POST' && path === '/_test/up') return (down = false), json(200, {});
      if (request.method === 'GET' && path === '/_test/requests') return json(200, { requests });
      // A connected account's refunds, oldest first: the API never shows Stripe's ids.
      if (request.method === 'GET' && path === '/_test/refunds') {
        const account = url.searchParams.get('account');
        return json(200, { refunds: [...refunds.values()].filter((one) => one.account === account) });
      }
      if (request.method === 'POST' && (match = /^\/_test\/(pay|expire)\/([\w]+)$/.exec(path))) {
        const session = sessions.get(match[2]);
        if (!session || session.status !== 'open') return json(409, { error: 'not open' });
        (match[1] === 'pay' ? pay : expire)(session);
        return json(200, session);
      }
      if (request.method === 'POST' && (match = /^\/_test\/fail-refund\/([\w]+)$/.exec(path))) {
        const refund = refunds.get(match[1]);
        if (!refund) return json(404, { error: 'no refund' });
        refund.status = 'failed';
        refund.failure_reason = 'expired_or_canceled_card';
        await send('refund.failed', refund.account, refund);
        return json(200, refund);
      }
      if ((match = /^\/onboarding\/([\w]+)$/.exec(path))) {
        const account = accounts.get(match[1]);
        if (!account) return html(404, page('No such account', ''));
        if (request.method === 'GET') {
          return html(200, page('Stripe onboarding (stand-in)', `<p>Account ${escape(account.id)}</p>
<form method="post"><button type="submit">Finish onboarding</button></form>`));
        }
        account.charges_enabled = true;
        account.details_submitted = true;
        await send('account.updated', account.id, account);
        return go(account.return_url ?? '/');
      }
      if ((match = /^\/checkout\/([\w]+)(\/pay)?$/.exec(path))) {
        const session = sessions.get(match[1]);
        if (!session) return html(404, page('No such checkout', ''));
        if (request.method === 'GET' && !match[2]) {
          const amount = `${(session.amount_total / 100).toFixed(2)} ${String(session.currency).toUpperCase()}`;
          const open = session.status === 'open';
          return html(200, page('Checkout (stand-in)', `<p>${escape(amount)}</p>
${open ? `<form method="post" action="/checkout/${escape(session.id)}/pay"><button type="submit">Pay</button></form>` : `<p>This checkout is ${escape(session.status)}.</p>`}
<p><a href="${escape(session.cancel_url)}">Back</a></p>`));
        }
        if (request.method === 'POST' && match[2]) {
          if (session.status !== 'open') return html(409, page('This checkout is closed', ''));
          pay(session);
          return go(session.success_url.replace('{CHECKOUT_SESSION_ID}', session.id));
        }
      }
      if (path === '/health') return json(200, { ok: true });
      return json(404, { error: 'not found' });
    } catch (error) {
      console.error(error);
      return json(500, { error: { type: 'api_error', message: 'The stand-in failed' } });
    }
  });
  server.listen(port, '0.0.0.0');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}`;
  base ??= url;
  return {
    url,
    close: () => new Promise((done) => server.close(done)),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { PORT, PUBLIC_URL, WEBHOOK_URL, WEBHOOK_SECRET } = process.env;
  if (WEBHOOK_URL && !WEBHOOK_SECRET) throw new Error('Set WEBHOOK_SECRET');
  const { url } = await startStandin({
    port: Number(PORT ?? 12111),
    publicUrl: PUBLIC_URL,
    webhookUrl: WEBHOOK_URL,
    webhookSecret: WEBHOOK_SECRET,
  });
  console.log(`Stripe stand-in on ${url}`);
}
