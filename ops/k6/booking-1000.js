// The load the platform is built for: many visitors reading storefronts, a few of them booking or
// asking, owners at their dashboards, and a rush for the last places on one date.
//
//   BASE_URL=... SUPERADMIN_EMAIL=... SUPERADMIN_BOOTSTRAP_PASSWORD=... \
//     k6 run ops/k6/booking-1000.js
//
// Run from another machine than the server, from the repository root, against a stack with the
// limits of ops/k6/limits.env and with email off. It creates businesses of its own.
import { check, sleep } from 'k6';
import { hexEncode, randomBytes } from 'k6/crypto';
import { b64decode } from 'k6/encoding';
import exec from 'k6/execution';
import http from 'k6/http';
import { Counter } from 'k6/metrics';

const BASE_URL = required('BASE_URL').replace(/\/$/, '');
const VUS = Number(__ENV.VUS || 1000);
const RAMP = __ENV.RAMP || '2m';
const HOLD = __ENV.HOLD || '5m';
// A machine shared with other things, such as CI, cannot say anything about speed.
const ENFORCE_P95 = __ENV.ENFORCE_P95 !== 'false';

const BUSINESSES = 5;
const TOURS = 4;
const DAYS = 60;
const CAPACITY = 500;
const RUSH_PLACES = 20;
const RUSH_USERS = 50;
const SIGNED_IN_FOR_MS = 10 * 60 * 1000;
const PHOTOS = 3;
// A one-pixel PNG. Visitors never fetch photos here: browsers load them from storage, not the server.
const PNG = b64decode(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==',
);

const rushBooked = new Counter('rush_booked');
const rushGaveUp = new Counter('rush_gave_up');

function required(name) {
  if (!__ENV[name]) throw new Error(`Set ${name}`);
  return __ENV[name];
}

function seconds(duration) {
  const [, amount, unit] = /^(\d+)(s|m)$/.exec(duration) || [];
  if (!amount) throw new Error(`Give a time such as 30s or 5m, not ${duration}`);
  return Number(amount) * (unit === 'm' ? 60 : 1);
}

const within = (limit) => [ENFORCE_P95 ? `p(95)<${limit}` : 'p(95)>=0'];

export const options = {
  setupTimeout: '3m',
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
  scenarios: {
    visitors: {
      executor: 'ramping-vus',
      exec: 'visitor',
      startVUs: 0,
      stages: [
        { duration: RAMP, target: VUS },
        { duration: HOLD, target: VUS },
      ],
    },
    owners: {
      executor: 'constant-vus',
      exec: 'owner',
      vus: 5,
      duration: `${seconds(RAMP) + seconds(HOLD)}s`,
    },
    rush: {
      executor: 'per-vu-iterations',
      exec: 'rush',
      vus: RUSH_USERS,
      iterations: 1,
      startTime: `${seconds(RAMP) + Math.floor(seconds(HOLD) / 2)}s`,
    },
  },
  thresholds: {
    'http_req_duration{kind:read}': within(300),
    'http_req_duration{kind:write}': within(600),
    'http_req_duration{kind:dashboard}': ['p(95)>=0'],
    http_req_failed: ['rate<0.001'],
    checks: ['rate>0.999'],
    // None taken means the rush never happened; more than there are means it oversold.
    rush_booked: ['count>0', `count<=${RUSH_PLACES}`],
    rush_gave_up: ['count>=0'],
  },
};

// One caller of the API. Its cookies are carried by hand: they are marked Secure, and a rehearsal
// runs over plain http.
function caller(kind) {
  const cookies = {};

  function send(method, path, { name, body, tag = kind, headers = {}, expected } = {}) {
    const cookie = Object.keys(cookies)
      .map((key) => `${key}=${cookies[key]}`)
      .join('; ');
    const params = {
      headers: cookie ? { ...headers, cookie } : headers,
      jar: new http.CookieJar(),
      // Named, so that ids in an address do not each make a series of their own.
      tags: { kind: tag, name: name || path },
    };
    if (expected) params.responseCallback = expected;
    const payload = body === undefined ? null : JSON.stringify(body);
    const response = http.request(method, `${BASE_URL}${path}`, payload, params);
    for (const key in response.cookies) cookies[key] = response.cookies[key][0].value;
    return response;
  }

  function write(method, path, { headers = {}, ...rest } = {}) {
    const csrf = send('GET', '/api/auth/csrf', { tag: kind === 'setup' ? kind : 'read' });
    if (csrf.status !== 200) return csrf;
    return send(method, path, {
      ...rest,
      headers: {
        ...headers,
        origin: BASE_URL,
        // As the browser does: a request with no body says nothing of its type.
        ...(rest.body === undefined ? {} : { 'content-type': 'application/json' }),
        'x-csrf-token': csrf.json('csrfToken'),
      },
    });
  }

  return { send, write };
}

function need(response, what) {
  if (response.status >= 200 && response.status < 300) return response;
  throw new Error(`${what} answered ${response.status}: ${String(response.body).slice(0, 200)}`);
}

// As the dashboard does it. Where photos are not set up, the API says so and tours go without.
function addPhotos(api, tourId) {
  const path = `/api/tenant/packages/${tourId}/photos`;
  for (let p = 1; p <= PHOTOS; p += 1) {
    const added = api.write('POST', path, {
      name: 'add photo',
      body: { contentType: 'image/png', bytes: PNG.byteLength, description: `Load photo ${p}` },
      expected: http.expectedStatuses(201, 503),
    });
    if (added.status === 503) return false;
    need(added, 'adding a photo');
    const upload = http.put(added.json('upload.url'), PNG, {
      headers: added.json('upload.headers'),
      tags: { kind: 'setup', name: 'upload photo' },
    });
    need(upload, 'uploading a photo');
    need(
      api.write('POST', `${path}/${added.json('photo.id')}/confirm`, { name: 'confirm photo' }),
      'confirming a photo',
    );
  }
  return true;
}

function signIn(account, kind) {
  const api = caller(kind);
  need(api.write('POST', '/api/auth/login', { body: account }), 'signing in');
  return api;
}

const day = (ahead) => new Date(Date.now() + ahead * 86400000).toISOString().slice(0, 10);

export function setup() {
  const run = Date.now().toString(36);
  const admin = signIn(
    { email: required('SUPERADMIN_EMAIL'), password: required('SUPERADMIN_BOOTSTRAP_PASSWORD') },
    'setup',
  );
  const businesses = [];
  let rushDate;
  let photos = true;

  for (let n = 1; n <= BUSINESSES; n += 1) {
    const slug = `load-${run}-${n}`;
    const name = `Load business ${run} ${n}`;
    const owner = { email: `owner-${slug}@example.com`, password: hexEncode(randomBytes(18)) };
    need(
      admin.write('POST', '/api/admin/tenants', {
        body: {
          slug,
          name,
          contactEmail: `hello-${slug}@example.com`,
          timezone: 'UTC',
          currency: 'EUR',
          owner: { name: 'Load Owner', ...owner },
        },
      }),
      'making a business',
    );
    const api = signIn(owner, 'setup');
    const tours = [];
    for (let t = 1; t <= TOURS; t += 1) {
      const tour = { slug: `tour-${t}`, title: `Load tour ${t}` };
      const made = need(
        api.write('POST', '/api/tenant/packages', {
          body: { ...tour, description: 'Only ever load.', priceCents: 2500, isPublished: true },
        }),
        'making a tour',
      );
      if (photos) photos = addPhotos(api, made.json('package.id'));
      const path = `/api/tenant/packages/${made.json('package.id')}/slots`;
      const everyDay = [1, 2, 3, 4, 5, 6, 7];
      const daily = { weekdays: everyDay, time: '10:00', from: day(1), until: day(DAYS) };
      need(
        api.write('POST', `${path}/repeat`, {
          name: 'repeat dates',
          body: { ...daily, capacity: CAPACITY },
        }),
        'making dates',
      );
      if (n === 1 && t === 1) {
        const extra = need(
          api.write('POST', path, {
            name: 'one date',
            body: { startsAt: `${day(DAYS + 2)}T15:00:00Z`, capacity: RUSH_PLACES },
          }),
          'making the date for the rush',
        );
        rushDate = { business: 0, path, slotId: extra.json('slot.id') };
      }
      const slots = need(api.send('GET', `${path}?limit=200`, { name: 'dates' }), 'reading dates')
        .json('slots')
        .filter((slot) => slot.capacity === CAPACITY);
      // Every sixth day: enough to spread the bookings, little enough to hand to a thousand users.
      tour.slots = slots
        .filter((_slot, i) => i % 6 === 0)
        .map((slot) => ({ id: slot.id, date: slot.startsAt.slice(0, 10) }));
      if (tour.slots.length === 0) throw new Error('No dates were made');
      tours.push(tour);
    }
    businesses.push({ slug, name, owner, tours });
  }
  console.log(photos ? `${PHOTOS} photos added to every tour` : 'photos are not set up');
  return { businesses, rushDate };
}

const pick = (list) => list[Math.floor(Math.random() * list.length)];
const think = () => sleep(3 + Math.random() * 6);

function read(api, path, name, shows) {
  const response = api.send('GET', path, { name });
  check(response, {
    'a page shows what was asked for': (r) => r.status === 200 && r.body.includes(shows),
  });
}

export function visitor(data) {
  const n = exec.scenario.iterationInTest;
  const business = pick(data.businesses);
  const tour = pick(business.tours);
  const slot = pick(tour.slots);
  const base = `/t/${business.slug}`;
  const api = caller('read');

  read(api, base, 'storefront', business.name);
  think();
  read(api, `${base}/${tour.slug}`, 'tour page', tour.title);
  think();
  const onDate = `?month=${slot.date.slice(0, 7)}&date=${slot.date}`;
  read(api, `${base}/${tour.slug}${onDate}`, 'tour date', slot.id);
  if (n % 2 === 0) read(api, `/api${base}/packages`, 'catalog', tour.slug);
  think();

  const customer = { name: 'Load Visitor', email: `load-${n}@example.com` };
  const once = () => ({ 'idempotency-key': crypto.randomUUID() });
  // One visit in twenty books and one in fifty asks, counted so that a short run does both.
  if (n % 20 === 0) {
    const response = caller('write').write('POST', `/api${base}/bookings`, {
      name: 'book',
      headers: once(),
      body: {
        slotId: slot.id,
        partySize: 1,
        customerName: customer.name,
        customerEmail: customer.email,
      },
    });
    check(response, { 'a booking is taken': (r) => r.status === 201 });
  }
  if (n % 50 === 1) {
    const response = caller('write').write('POST', `/api${base}/inquiries`, {
      name: 'ask',
      headers: once(),
      body: { packageSlug: tour.slug, ...customer, message: 'Is there parking?' },
    });
    check(response, { 'a question is taken': (r) => r.status === 201 });
  }
}

// Each user keeps its own sign-ins, renewed before they run out.
const sessions = {};

export function owner(data) {
  const i = exec.scenario.iterationInTest % data.businesses.length;
  if (!sessions[i] || Date.now() - sessions[i].since > SIGNED_IN_FOR_MS) {
    sessions[i] = { api: signIn(data.businesses[i].owner, 'dashboard'), since: Date.now() };
  }
  const { api } = sessions[i];
  const answered = { 'a dashboard request is answered': (r) => r.status === 200 };
  check(api.send('GET', '/api/tenant/bookings?limit=25', { name: 'bookings' }), answered);
  check(api.send('GET', '/api/tenant/booking-counts', { name: 'counts' }), answered);
  const pending = '/api/tenant/bookings?status=PENDING&limit=1';
  const waiting = api.send('GET', pending, { name: 'waiting' });
  check(waiting, answered);
  const id = waiting.status === 200 ? waiting.json('bookings.0.id') : undefined;
  if (id) {
    const confirm = { name: 'confirm', body: { status: 'CONFIRMED' } };
    check(api.write('PATCH', `/api/tenant/bookings/${id}`, confirm), answered);
  }
  sleep(30);
}

export function rush(data) {
  const { business, slotId } = data.rushDate;
  const n = exec.scenario.iterationInTest;
  const { slug } = data.businesses[business];
  const response = caller('write').write('POST', `/api/t/${slug}/bookings`, {
    name: 'rush',
    headers: { 'idempotency-key': crypto.randomUUID() },
    // Full, or lost too many races in a row: both are fair answers to a rush.
    expected: http.expectedStatuses(201, 409),
    body: {
      slotId,
      partySize: 1,
      customerName: 'Load Rush',
      customerEmail: `rush-${n}@example.com`,
    },
  });
  check(response, { 'the rush is answered': (r) => r.status === 201 || r.status === 409 });
  if (response.status === 201) rushBooked.add(1);
  const gaveUp = response.status === 409 && String(response.body).includes('This slot is busy');
  if (gaveUp) rushGaveUp.add(1);
}

export function teardown(data) {
  const { business, path, slotId } = data.rushDate;
  const api = signIn(data.businesses[business].owner, 'setup');
  const dates = api.send('GET', `${path}?limit=200`, { name: 'dates' });
  const slot = need(dates, 'reading the rush date')
    .json('slots')
    .find((s) => s.id === slotId);
  console.log(`rush date: ${slot.booked} of ${slot.capacity} places taken`);
  if (slot.booked > RUSH_PLACES) throw new Error(`Oversold: ${slot.booked} of ${RUSH_PLACES}`);
}

export function handleSummary(data) {
  const { count, rate } = data.metrics.http_reqs.values;
  const lines = [`requests: ${count} (${rate.toFixed(1)}/s)`];
  for (const name of Object.keys(options.thresholds)) {
    const metric = data.metrics[name];
    if (!metric) {
      lines.push(`${name}: not measured`);
      continue;
    }
    const values = Object.keys(metric.values)
      .map((key) => `${key}=${Number(metric.values[key].toFixed(4))}`)
      .join(' ');
    const broken = Object.keys(metric.thresholds || {}).filter((t) => !metric.thresholds[t].ok);
    const wanted = broken.length ? ` (wanted ${broken.join(', ')})` : '';
    lines.push(`${broken.length ? 'FAIL' : 'ok  '} ${name}: ${values}${wanted}`);
  }
  for (const { name, passes, fails } of data.root_group.checks) {
    lines.push(`${fails ? 'FAIL' : 'ok  '} ${name}: ${passes} of ${passes + fails}`);
  }
  // Holds the passwords of the businesses the run made.
  delete data.setup_data;
  const at = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
  return {
    stdout: `${lines.join('\n')}\n`,
    [`ops/k6/results/${at}-${VUS}vus.json`]: JSON.stringify(data, null, 2),
  };
}
