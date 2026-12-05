// A server simulated with Docker: built, deployed to by the deploy guide, tested from outside and
// removed again. This script plays the person at their own computer.
//
//   node ops/sim/run.mjs <step...>     see STEPS at the end, or `all`
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { arch, cpus, release as kernel, totalmem, type } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { BLOCKS, forComputer, forServer, fromGuide, replace, restoreRules } from './guide.mjs';

const ROOT = resolve(import.meta.dirname, '../..');
const SIM = join(ROOT, 'ops/sim');
const STATE = join(SIM, '.state');
const SSH_CONFIG = join(STATE, 'ssh_config');
const CHECKOUT = join(STATE, 'checkout');
const KEY = join(STATE, 'booking-backup.key');
const ROOT_CERT = join(STATE, 'root.crt');
const ADMIN = join(STATE, 'admin');
const RESULTS = join(STATE, 'results.json');
const PROJECT = 'booking-sim';
const SITE = 'https://localhost';
// Where the server finds the stand-ins.
const STORE = 'http://10.89.0.3:9000';
const REGISTRY = '10.89.0.4:5000';
const IMAGES = ['booking-web', 'booking-api', 'booking-migrate', 'booking-backup'];
const APP = '/opt/booking-platform';
// Kept by `down`: it holds figures, no key and no password.
const KEPT = ['results.json'];

const totals = { checks: 0, failed: 0 };

export function run(command, args, { input, cwd = ROOT, env, show = false } = {}) {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { cwd, env: env ?? process.env });
    let out = '';
    const keep = (chunk) => {
      out += chunk;
      if (show) process.stdout.write(chunk);
    };
    child.stdout.setEncoding('utf8').on('data', keep);
    child.stderr.setEncoding('utf8').on('data', keep);
    child.on('error', fail);
    child.on('close', (code) => done({ code: code ?? 1, out }));
    child.stdin.end(input ?? '');
  });
}

const tail = (text, lines = 30) => text.trimEnd().split('\n').slice(-lines).join('\n');

// For what has to work before anything can be checked.
async function must(command, args, options) {
  const result = await run(command, args, options);
  if (result.code !== 0) {
    throw new Error(`${command} ${args.join(' ')} ended with ${result.code}\n${tail(result.out)}`);
  }
  return result.out;
}

const results = () => (existsSync(RESULTS) ? JSON.parse(readFileSync(RESULTS, 'utf8')) : {});

// Every figure a run measures, so that nothing written about it comes from memory.
function record(figures) {
  mkdirSync(STATE, { recursive: true, mode: 0o700 });
  writeFileSync(RESULTS, `${JSON.stringify({ ...results(), ...figures }, null, 2)}\n`);
}

export function check(ok, what, detail = '') {
  totals.checks += 1;
  if (!ok) totals.failed += 1;
  console.log(`${ok ? 'ok:  ' : 'FAIL:'} ${what}`);
  if (!ok && detail) console.log(tail(detail));
  return ok;
}

// The script is read whole before it runs: a command inside it that reads its input, as
// `docker compose run` does, would otherwise eat the lines after it.
export function ssh(user, script) {
  return run('ssh', ['-F', SSH_CONFIG, `${user}@sim`, 'script=$(cat); exec bash -eo pipefail -c "$script" 2>&1'], {
    input: script,
  });
}

// For a command that deletes: only on a machine that says it is the simulated one.
export async function destroy(user, script) {
  const name = (await ssh(user, 'hostname')).out.trim();
  if (name !== PROJECT) throw new Error(`not deleting anything: the other end calls itself "${name}"`);
  return ssh(user, script);
}

const compose = (...args) => [
  'compose', '-p', PROJECT, '-f', join(SIM, 'compose.yml'),
  '--env-file', join(STATE, 'compose.env'), ...args,
];

const secretFile = (name, content) => {
  const path = join(STATE, name);
  writeFileSync(path, content, { mode: 0o600 });
  chmodSync(path, 0o600);
};

function ensureState() {
  mkdirSync(STATE, { recursive: true, mode: 0o700 });
  const file = join(STATE, 'compose.env');
  const kept = existsSync(file) ? readFileSync(file, 'utf8') : '';
  // Photos have a key of their own, as the guide asks; state from before photos or payments gains it.
  const missing = [
    ['STORE_KEY', 12], ['STORE_SECRET', 24], ['PHOTOS_KEY', 12], ['PHOTOS_SECRET', 24],
    ['STRIPE_WEBHOOK_SECRET', 24],
  ].filter(([name]) => !new RegExp(`^${name}=`, 'm').test(kept));
  if (missing.length > 0) {
    secretFile('compose.env', kept + missing.map(([name, size]) => `${name}=${randomBytes(size).toString('hex')}\n`).join(''));
  }
}

const names = async (args) => (await must('docker', args)).split('\n').filter(Boolean);
const volumes = () => names(['volume', 'ls', '--format', '{{.Name}}']);
const ours = (name) => name.startsWith(PROJECT);

async function until(seconds, probe) {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    const result = await probe();
    if (result.done || Date.now() > end) return result;
    await sleep(2000);
  }
}

async function up() {
  ensureState();
  rmSync(RESULTS, { force: true });
  const before = new Set(await volumes());
  const key = join(STATE, 'id_ed25519');
  if (!existsSync(key)) await must('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', PROJECT, '-f', key]);
  await must('docker', compose('up', '-d', '--build'), { show: true });
  const inServer = (script, input) => run('docker', compose('exec', '-T', 'server', 'sh', '-c', script), { input });

  const state = await until(120, async () => {
    const { out } = await inServer('systemctl is-system-running');
    return { done: ['running', 'degraded'].includes(out.trim()), out: out.trim() };
  });
  check(
    state.out === 'running',
    'systemd reports running',
    `${state.out}\n${(await inServer('systemctl --failed --no-legend')).out}`,
  );

  // What a provider does when it hands a server over: the public key in, the host key out.
  const publicKey = (await must('cat', [`${key}.pub`]));
  await inServer('install -d -m 700 /root/.ssh && cat > /root/.ssh/authorized_keys && chmod 600 /root/.ssh/authorized_keys', publicKey);
  const hostKey = (await inServer('cat /etc/ssh/ssh_host_ed25519_key.pub')).out.trim().split(' ').slice(0, 2).join(' ');
  secretFile('known_hosts', `${PROJECT} ${hostKey}\n`);
  secretFile(
    'ssh_config',
    // Named `localhost` too, so that the guide's own `ssh` and `scp` lines reach the server.
    [
      'Host sim localhost',
      '  HostName 127.0.0.1',
      '  Port 2222',
      `  HostKeyAlias ${PROJECT}`,
      `  IdentityFile ${key}`,
      '  IdentitiesOnly yes',
      '  IdentityAgent none',
      `  UserKnownHostsFile ${join(STATE, 'known_hosts')}`,
      '  GlobalKnownHostsFile /dev/null',
      '  StrictHostKeyChecking yes',
      '  BatchMode yes',
      '  LogLevel ERROR',
      '',
    ].join('\n'),
  );

  const signedIn = await until(60, async () => {
    const result = await ssh('root', 'hostname');
    return { done: result.code === 0, ...result };
  });
  check(signedIn.out.trim() === PROJECT, 'root signs in with the generated key', signedIn.out);
  const limits = (await ssh('root', 'cat /sys/fs/cgroup/memory.max; nproc')).out.trim().split('\n');
  check(limits[0] === '4294967296', 'the server has 4 GB of memory', limits.join(' '));
  check(limits[1] === '2', 'the server has 2 processors', limits.join(' '));
  const made = (await volumes()).filter((name) => !before.has(name) && !ours(name));
  check(made.length === 0, 'every volume made is named for the simulation', made.join('\n'));
}

async function down() {
  ensureState();
  const others = (await volumes()).filter((name) => !ours(name)).sort();
  await must('docker', compose('down', '-v', '--remove-orphans'), { show: true });
  // Compose would otherwise read the `.env` beside the file, which is the user's.
  await must('docker', ['compose', '-p', `${PROJECT}-restore`, '--env-file', '/dev/null', 'down', '-v', '--remove-orphans']);
  for (const entry of readdirSync(STATE)) {
    if (!KEPT.includes(entry)) rmSync(join(STATE, entry), { recursive: true, force: true });
  }

  const left = [
    ...(await names(['ps', '-a', '--format', '{{.Names}}'])),
    ...(await volumes()),
    ...(await names(['network', 'ls', '--format', '{{.Name}}'])),
  ].filter(ours);
  check(left.length === 0, 'no container, volume or network of the simulation is left', left.join('\n'));
  const after = (await volumes()).filter((name) => !ours(name)).sort();
  check(after.join() === others.join(), 'every other volume is still there', `before ${others}\nafter ${after}`);
}

const guide = () => readFileSync(join(ROOT, 'docs/DEPLOY.md'), 'utf8');
const inApp = (script) => ssh('deploy', `cd ${APP}\n${script}`);
const exported = (values) =>
  Object.entries(values).map(([name, value]) => `export ${name}='${value}'\n`).join('');

async function thisComputer() {
  const docker = await must('docker', ['info', '--format', '{{.ServerVersion}}, {{.NCPU}} processors and {{.MemTotal}} bytes for Docker']);
  return {
    processor: `${cpus()[0].model}, ${cpus().length} cores, ${Math.round(totalmem() / 2 ** 30)} GB`,
    system: `${type()} ${kernel()} ${arch()}`,
    docker: docker.trim(),
    server: 'a container held to 2 of those processors and 4 GB',
  };
}

const storeKeys = () =>
  Object.fromEntries(
    readFileSync(join(STATE, 'compose.env'), 'utf8').trim().split('\n').map((line) => line.split('=')),
  );

// The guide's blocks for the user's own computer run in a copy of the repository.
function computer(script, env = {}, input = '') {
  return run('bash', ['-eo', 'pipefail', '-c', `exec 2>&1\n${forComputer(script)}`], {
    cwd: CHECKOUT,
    env: { ...process.env, ...env },
    input,
  });
}

async function freshCheckout() {
  rmSync(CHECKOUT, { recursive: true, force: true });
  const head = (await must('git', ['rev-parse', 'HEAD'])).trim();
  await must('git', ['clone', '--quiet', ROOT, CHECKOUT]);
  await must('git', ['-C', CHECKOUT, 'checkout', '--quiet', head]);
  return head.slice(0, 7);
}

// What the release workflow does on GitHub, for the registry of the simulation.
async function release(tag) {
  await must('git', ['-C', CHECKOUT, 'tag', '--force', tag]);
  const unused = ['POSTGRES_USER', 'POSTGRES_PASSWORD', 'POSTGRES_DB', 'DATABASE_URL', 'REDIS_URL', 'JWT_ACCESS_SECRET', 'COOKIE_SECRET'];
  const settings = join(CHECKOUT, '.env.release');
  writeFileSync(
    settings,
    `SITE_ADDRESS=http://localhost\nAPP_ORIGIN=http://localhost\nIMAGE_PREFIX=localhost:5001/\nIMAGE_TAG=${tag}\n${unused.map((name) => `${name}=unused\n`).join('')}`,
  );
  const images = (what) =>
    must('docker', ['compose', '-p', `${PROJECT}-build`, '--env-file', settings, '--profile', 'tools', what], { cwd: CHECKOUT });
  await images('build');
  await images('push');
  const pushed = [];
  for (const image of IMAGES) {
    const { body } = await web(`http://localhost:5001/v2/${image}/tags/list`);
    if (JSON.parse(body).tags?.includes(tag)) pushed.push(image);
  }
  check(pushed.length === IMAGES.length, `${tag}: the four images are in the registry`, pushed.join(' '));
}

// Stands for the server's `git clone` from GitHub.
async function sendRepository() {
  const bundle = join(STATE, 'repo.bundle');
  await must('git', ['-C', CHECKOUT, 'bundle', 'create', bundle, 'HEAD', '--branches', '--tags']);
  await must('scp', ['-q', '-F', SSH_CONFIG, bundle, 'root@sim:/srv/booking-platform.bundle']);
  await ssh('root', 'chmod 644 /srv/booking-platform.bundle');
}

function web(address, { method = 'GET', headers = {}, body, ca } = {}) {
  const send = address.startsWith('https:') ? httpsRequest : httpRequest;
  return new Promise((done, fail) => {
    const request = send(address, { method, headers, ca, timeout: 15_000 }, (response) => {
      let text = '';
      response.setEncoding('utf8').on('data', (chunk) => (text += chunk));
      response.on('end', () => done({ status: response.statusCode, headers: response.headers, body: text }));
    });
    request.on('timeout', () => request.destroy(new Error(`no answer from ${address}`)));
    request.on('error', fail);
    request.end(body);
  });
}

const site = (path, options = {}) => web(`${SITE}${path}`, { ...options, ca: readFileSync(ROOT_CERT) });

// One caller of the site with its own cookies, as a browser would be.
function visitor() {
  const jar = new Map();
  const set = [];
  async function call(method, path, body) {
    const headers = { origin: SITE };
    if (method !== 'GET') {
      headers['x-csrf-token'] = JSON.parse((await call('GET', '/api/auth/csrf')).body).csrfToken;
    }
    headers.cookie = [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
    if (body !== undefined) headers['content-type'] = 'application/json';
    const response = await site(path, { method, headers, body: body && JSON.stringify(body) });
    for (const line of response.headers['set-cookie'] ?? []) {
      set.push(line);
      const [pair] = line.split(';');
      jar.set(pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1));
    }
    if (response.status >= 400) throw new Error(`${method} ${path} answered ${response.status}`);
    return response;
  }
  return { call, set };
}

const admin = () => JSON.parse(readFileSync(ADMIN, 'utf8'));

// The guide: sign in, change the password on the account page.
async function firstSignIn(email) {
  const taken = await inApp("sed -n 's/^SUPERADMIN_BOOTSTRAP_PASSWORD=//p' .env");
  const currentPassword = taken.out.trim();
  const caller = visitor();
  await caller.call('POST', '/api/auth/login', { email, password: currentPassword });
  const password = randomBytes(18).toString('base64url');
  await caller.call('POST', '/api/auth/password', { currentPassword, newPassword: password });
  secretFile('admin', JSON.stringify({ email, password }));
  check(true, 'the platform admin signs in with the bootstrap password and changes it');
}

function printDifferences() {
  console.log('Where the guide is not followed to the letter:');
  for (const [name, { section, rules }] of Object.entries(BLOCKS)) {
    for (const [from, to] of rules) {
      const short = (text) => JSON.stringify(text.trim().split('\n')[0] + (text.trim().includes('\n') ? ' …' : ''));
      console.log(`  section ${section} ${name}: ${short(from)} -> ${to ? short(to) : 'left out'}`);
    }
  }
  console.log('  section 4: the tag is not pushed to GitHub; the same images are built here');
  console.log('  section 9: browsers upload to and read photos from 127.0.0.1, the API reaches the same store by its address');
  console.log('  section 10: a stand-in Stripe, which the API reaches by its address; the endpoint and Connect need no setting up');
  console.log('  extra, section 1: the server is told to trust the registry, which speaks plain http');
  console.log('  by hand in the guide: the restore settings are filled in, the stand-in bucket by its address;');
  console.log('    the first sign-in uses the API\n');
}

async function setup() {
  printDifferences();
  const head = await freshCheckout();
  console.log(`building release-1 from ${head}`);
  record({ date: new Date().toISOString(), commit: head, computer: await thisComputer() });
  await release('release-1');
  await sendRepository();

  let result = await ssh('root', forServer(fromGuide(guide(), 'server')));
  check(result.code === 0, 'section 1: the server is set up', result.out);
  result = await ssh('deploy', 'id -un');
  check(result.out.trim() === 'deploy', 'section 1: the deploy user signs in with the key', result.out);
  result = await run('ssh', ['-F', SSH_CONFIG, '-o', 'PubkeyAuthentication=no', '-o', 'PreferredAuthentications=password,keyboard-interactive', 'deploy@sim', 'true']);
  check(result.code !== 0 && result.out.includes('Permission denied (publickey)'), 'signing in over SSH with a password is refused', result.out);
  result = await ssh('root', 'ufw status verbose');
  const allowed = new Set([...result.out.matchAll(/^(\S+)(?: \(v6\))?\s+ALLOW IN/gm)].map(([, port]) => port));
  check(
    result.out.includes('Status: active') && result.out.includes('deny (incoming)') &&
      [...allowed].sort().join() === '22/tcp,443/tcp,443/udp,80/tcp',
    'the firewall lets in 22/tcp, 80/tcp, 443/tcp and 443/udp, and nothing else',
    result.out,
  );

  result = await ssh('root', forServer(fromGuide(guide(), 'docker')));
  check(result.code === 0, 'section 1: Docker is installed from its own repository', result.out);
  result = await ssh('root', `printf '{"insecure-registries":["${REGISTRY}"]}\\n' > /etc/docker/daemon.json\nsystemctl restart docker`);
  check(result.code === 0, 'extra: the server trusts the registry of the simulation', result.out);
  result = await ssh('deploy', 'docker compose version');
  check(result.code === 0, 'the deploy user runs Docker', result.out);

  result = await computer(fromGuide(guide(), 'keys'), { SIM_KEY: KEY });
  const recipient = result.out.match(/age1[0-9a-z]{20,}/)?.[0];
  check(result.code === 0 && Boolean(recipient), 'section 3: a key pair for the backups is made here', result.out);
  const { STORE_KEY, STORE_SECRET } = storeKeys();
  const resolved = await must('docker', compose('exec', '-T', 'store', 'getent', 'ahostsv4', 'host.docker.internal'));
  const restore = join(CHECKOUT, '.env.restore');
  const rules = restoreRules({ address: resolved.split(/\s/)[0], key: STORE_KEY, secret: STORE_SECRET, bucket: 'booking-backups' });
  writeFileSync(restore, replace(readFileSync(restore, 'utf8'), rules));

  const email = 'admin@example.com';
  const settings = exported({
    SIM_EMAIL: email,
    SIM_STORE: STORE,
    SIM_STORE_KEY: STORE_KEY,
    SIM_STORE_SECRET: STORE_SECRET,
    SIM_RECIPIENT: recipient,
  });
  result = await ssh('deploy', forServer(settings + fromGuide(guide(), 'clone') + fromGuide(guide(), 'release')));
  check(
    result.code === 0 && result.out.includes('images ok') && result.out.includes('"status":"ready"') && /200$/m.test(result.out),
    'section 4: the first release is pulled, migrated, seeded and answering',
    result.out,
  );

  result = await inApp('docker compose exec -T caddy cat /data/caddy/pki/authorities/local/root.crt');
  writeFileSync(ROOT_CERT, result.out);
  check(result.out.startsWith('-----BEGIN CERTIFICATE-----'), "Caddy's authority is copied here", result.out);
  await firstSignIn(email);
  result = await inApp(forServer(fromGuide(guide(), 'forget')));
  check(result.code === 0, 'section 4: the bootstrap password is emptied', result.out);

  const photos = storeKeys();
  result = await ssh('deploy', forServer(exported({
    SIM_STORE: STORE,
    SIM_UPLOAD: 'http://127.0.0.1:9900',
    SIM_MEDIA: 'http://127.0.0.1:9901',
    SIM_PHOTOS_KEY: photos.PHOTOS_KEY,
    SIM_PHOTOS_SECRET: photos.PHOTOS_SECRET,
  }) + fromGuide(guide(), 'photos')));
  check(result.code === 0 && result.out.includes('"status":"ready"'), 'section 9: photos are turned on', result.out);

  result = await ssh('deploy', forServer(exported({
    SIM_STRIPE_KEY: 'sk_test_sim_standin',
    SIM_STRIPE_SECRET: storeKeys().STRIPE_WEBHOOK_SECRET,
    SIM_STRIPE: 'http://10.89.0.5:12111',
  }) + fromGuide(guide(), 'payments')));
  check(result.code === 0 && result.out.includes('"status":"ready"'), 'section 10: payments are turned on', result.out);

  await checkFromOutside();
}

async function checkFromOutside() {
  let response = await web('http://localhost/');
  check(
    [301, 308].includes(response.status) && response.headers.location === `${SITE}/`,
    'plain http is sent on to https',
    `${response.status} ${response.headers.location}`,
  );
  response = await site('/api/ready');
  check(response.status === 200, "the site is ready over https, trusted through Caddy's authority", response.body);
  response = await site('/');
  check(
    response.status === 200 && /max-age=\d+/.test(response.headers['strict-transport-security'] ?? '') &&
      (response.headers['alt-svc'] ?? '').includes('h3='),
    'the front page comes with HSTS and offers HTTP/3',
    `${response.status} ${JSON.stringify(response.headers)}`,
  );

  const caller = visitor();
  await caller.call('POST', '/api/auth/login', admin());
  for (const name of ['__Host-access', '__Host-csrf', '__Secure-refresh']) {
    const line = caller.set.find((cookie) => cookie.startsWith(`${name}=`)) ?? '';
    const attributes = line.slice(line.indexOf(';'));
    check(
      ['; Secure', '; HttpOnly', '; SameSite=Strict'].every((wanted) => attributes.includes(wanted)),
      `${name} is Secure, HttpOnly and SameSite=Strict`,
      attributes || 'not set',
    );
  }

  let result = await inApp(
    'stat -c %a .env\ngrep -c "^SUPERADMIN_BOOTSTRAP_PASSWORD=$" .env\ndocker compose exec -T api env | grep -c ^SUPERADMIN || true',
  );
  check(result.out.trim() === '600\n1\n0', 'the settings are private, and no bootstrap password is left in them or in the API', result.out);
  result = await inApp("docker compose ps --format '{{.Service}} {{.Status}}'");
  const lines = result.out.trim().split('\n').sort();
  check(
    lines.map((line) => line.split(' ')[0]).join() === 'api,caddy,db,redis,web' &&
      lines.every((line) => / Up /.test(line) && (line.startsWith('caddy ') || line.includes('(healthy)'))),
    'all five containers are up and healthy',
    result.out,
  );
}

async function ready(seconds) {
  const result = await until(seconds, async () => {
    try {
      const { status, body } = await site('/api/ready');
      return { done: status === 200, out: `${status} ${body}` };
    } catch (error) {
      return { done: false, out: error.message };
    }
  });
  return result.done ? '' : result.out;
}

// Guide section 7: one computer is one address, which the usual limits would refuse.
async function withRaisedLimits(work) {
  let result = await ssh('deploy', forServer(fromGuide(guide(), 'raise')));
  const down = result.code === 0 ? await ready(120) : result.out;
  check(down === '', 'section 7: the limits are raised and the API answers', down);
  try {
    await work();
  } finally {
    result = await inApp(forServer(fromGuide(guide(), 'lower')));
    const usual = Object.fromEntries(
      [...readFileSync(join(ROOT, '.env.example'), 'utf8').matchAll(/^(RATE_LIMIT_\w+)=(\d+)/gm)].map(([, name, value]) => [name, value]),
    );
    const now = Object.fromEntries([...result.out.matchAll(/^(RATE_LIMIT_\w+)=(\d*)/gm)].map(([, name, value]) => [name, value]));
    check(
      result.code === 0 && Object.keys(usual).length === 4 && Object.entries(usual).every(([name, value]) => now[name] === value),
      'section 7: the usual limits are back',
      result.out,
    );
    // What was sent under the raised limits stays counted for a minute: until then the usual
    // limits refuse whatever this computer does next.
    await sleep(61_000);
    check((await ready(120)) === '', 'the API answers again');
  }
}

// What the user's own computer runs in the repository, with this Node.
const here = (command, args, env) =>
  run(command, args, {
    env: { ...process.env, PATH: `${dirname(process.execPath)}:${process.env.PATH}`, ...env },
    show: true,
  });

async function journeys() {
  const { email, password } = admin();
  await withRaisedLimits(async () => {
    const { code, out } = await here('pnpm', ['--filter', 'web', 'e2e'], {
      E2E_BASE_URL: SITE,
      E2E_IGNORE_HTTPS_ERRORS: 'true',
      NODE_EXTRA_CA_CERTS: ROOT_CERT,
      SUPERADMIN_EMAIL: email,
      SUPERADMIN_BOOTSTRAP_PASSWORD: password,
      FORCE_COLOR: '0',
    });
    const passed = out.match(/^\s*(\d+) passed/m)?.[1];
    check(
      code === 0 && Number(passed) > 0 && !/^\s*\d+ (failed|flaky|skipped|did not run|interrupted)/m.test(out),
      `every browser journey passes over https (${passed ?? 0} passed)`,
      out,
    );
    record({ journeys: { passed: Number(passed ?? 0) } });
  });
}

const of = (name) => fromGuide(guide(), name);
const DUMP = join(STATE, 'restore.dump');

// A business with one published tour that runs tomorrow, as the browser journeys make one.
async function newBusiness() {
  const id = randomBytes(5).toString('hex');
  const slug = `sim-${id}`;
  const owner = { email: `owner-${id}@example.com`, password: randomBytes(18).toString('base64url') };
  const platform = visitor();
  await platform.call('POST', '/api/auth/login', admin());
  await platform.call('POST', '/api/admin/tenants', {
    slug,
    name: `Harbour Trips ${id}`,
    contactEmail: `hello-${id}@example.com`,
    timezone: 'UTC',
    currency: 'EUR',
    owner: { name: 'Olive Owner', ...owner },
  });
  const own = visitor();
  await own.call('POST', '/api/auth/login', owner);
  const created = await own.call('POST', '/api/tenant/packages', {
    slug: 'harbour-walk',
    title: 'Harbour walk',
    description: 'An hour along the water.',
    priceCents: 2500,
    isPublished: true,
  });
  const tour = JSON.parse(created.body).package.id;
  const date = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  await own.call('POST', `/api/tenant/packages/${tour}/slots/repeat`, {
    weekdays: [new Date(`${date}T12:00:00Z`).getUTCDay() || 7],
    time: '10:00',
    from: date,
    until: date,
    capacity: 20,
  });
  const listed = await own.call('GET', `/api/tenant/packages/${tour}/slots`);
  return { slug, slotId: JSON.parse(listed.body).slots[0].id };
}

const book = (business) =>
  visitor().call('POST', `/api/t/${business.slug}/bookings`, {
    slotId: business.slotId,
    partySize: 2,
    customerName: 'Gale Guest',
    customerEmail: `guest-${randomBytes(5).toString('hex')}@example.com`,
  });

const COUNT_ROWS = `select tablename || ' ' || (xpath('/row/c/text()',
  query_to_xml(format('select count(*) as c from %I', tablename), false, true, '')))[1]::text
  from pg_tables where schemaname = 'public'`;

// "Table rows" lines, in one order, wherever they came from.
const rowsIn = (text) => text.split('\n').filter((line) => /^\w+ \d+$/.test(line)).sort().join('\n');

async function counts() {
  const result = await inApp(`docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At' <<'SQL'\n${COUNT_ROWS}\nSQL`);
  const rows = rowsIn(result.out);
  if (result.code !== 0 || !rows) throw new Error(`the rows could not be counted\n${result.out}`);
  return rows;
}

// A command of the sim's own against the bucket, from the computer, as the guide's blocks do it.
const fromBucket = (command) =>
  computer(`R() { docker compose -p booking-sim-restore --env-file .env.restore "$@"; }\nR run --rm --no-deps -T backup bash -c '${command}' 2>/dev/null`);

async function storedBackups() {
  const listed = await fromBucket('rclone lsf "spaces:$BACKUP_SPACES_BUCKET/pg"');
  return listed.out.split('\n').filter((name) => name.endsWith('.dump.age'));
}

async function oneBackup() {
  const result = await ssh('deploy', forServer(of('backup')));
  const name = result.out.match(/^backup ok (booking-\w+\.dump\.age) \d+/m)?.[1];
  check(result.code === 0 && Boolean(name), 'section 5: one backup is made', result.out);
  record({ backup: { bytes: Number(result.out.match(/^backup ok \S+ (\d+)/m)?.[1] ?? 0) } });
  return name;
}

async function backups() {
  const business = await newBusiness();
  await book(business);
  await book(business);
  const name = await oneBackup();
  let result = await fromBucket(`rclone cat "spaces:$BACKUP_SPACES_BUCKET/pg/${name}" | head -c 18`);
  check(result.out.startsWith('age-encryption.org'), 'what the bucket holds is encrypted', result.out.slice(0, 80));

  let live = await counts();
  result = await computer(of('check'), { SIM_KEY: KEY });
  check(
    result.code === 0 && result.out.includes(`restore ok ${name}`) && rowsIn(result.out) === live,
    'section 5: the newest backup restores on this computer with the live row counts',
    `live:\n${live}\n${result.out}`,
  );

  const line = of('nightly').trim();
  const crontab = (text) => ssh('deploy', `crontab - <<'CRON'\n${text}\nCRON\ncrontab -l`);
  await crontab(replace(line, [['15 3 * * *', '* * * * *']]));
  const logged = await until(150, async () => {
    const { out } = await ssh('deploy', 'cat /home/deploy/backup.log 2>/dev/null || true');
    return { done: /^backup (ok|failed)/m.test(out), out };
  });
  check(
    /^backup ok /m.test(logged.out) && (await storedBackups()).length >= 2,
    'section 5: cron makes a backup on its own (the line run every minute for this)',
    logged.out,
  );
  result = await crontab(line);
  check(result.out.trim() === line, 'section 5: the nightly line is left in place as written', result.out);

  // Restoring for real.
  const chosen = await oneBackup();
  const then = await counts();
  await book(business);
  live = await counts();
  check(live !== then, 'a booking made after that backup is in the live database', live);
  result = await computer(replace(of('fetch'), [['<name>', chosen]]), { SIM_KEY: KEY, SIM_DUMP: DUMP, SIM_SSH: SSH_CONFIG });
  check(result.code === 0 && !existsSync(DUMP), 'section 5: it is fetched, decrypted, sent to the server and removed here', result.out);
  result = await inApp(forServer(of('restore')));
  if (!check(result.code === 0, 'section 5: it restores beside the live database', result.out)) return;
  result = await destroy('deploy', `cd ${APP}\n${forServer(of('swap'))}`);
  check(result.code === 0, 'section 5: the two are swapped and the site is started', result.out);
  const down = await ready(120);
  check(down === '', 'the site is ready after the restore', down);
  live = await counts();
  check(live === then, "the live database has the backup's row counts", `backup:\n${then}\nlive:\n${live}`);
  result = await destroy('deploy', `cd ${APP}\n${forServer(of('drop'))}\ntest ! -e ~/restore.dump`);
  check(result.code === 0, 'section 5: the database set aside is dropped, and no dump is left on the server', result.out);
}

async function running(tag, what) {
  const result = await inApp("docker compose ps --format '{{.Service}} {{.Image}} {{.Status}}'");
  const lines = result.out.trim().split('\n');
  check(
    ['api', 'web'].every((service) => lines.some((line) => line.startsWith(`${service} `) && line.includes(`:${tag} `) && line.includes('(healthy)'))),
    what,
    result.out,
  );
}

// A release whose API starts and never answers.
async function brokenRelease(tag) {
  const good = (await must('git', ['-C', CHECKOUT, 'rev-parse', 'HEAD'])).trim();
  const dockerfile = join(CHECKOUT, 'apps/api/Dockerfile');
  writeFileSync(
    dockerfile,
    replace(readFileSync(dockerfile, 'utf8'), [['CMD ["node", "dist/server.js"]', 'CMD ["node", "-e", "setInterval(() => {}, 60000)"]']]),
  );
  await must('git', ['-C', CHECKOUT, '-c', 'user.name=simulation', '-c', 'user.email=simulation@example.com', 'commit', '--quiet', '--all', '--message', 'a release whose API never answers']);
  await release(tag);
  await must('git', ['-C', CHECKOUT, 'checkout', '--quiet', good]);
}

async function releases() {
  const before = await counts();
  const unchanged = async (what) => {
    const now = await counts();
    check(now === before, what, `before:\n${before}\nnow:\n${now}`);
  };

  await brokenRelease('release-2');
  await sendRepository();
  let result = await inApp(forServer(of('look')));
  check(result.code === 0 && !result.out.includes('migration.sql'), 'section 6: release-2 brings no migration', result.out);
  let started = Date.now();
  result = await inApp(forServer(of('later')));
  const took = Math.round((Date.now() - started) / 1000);
  check(
    result.code !== 0 && result.out.includes('images ok') && /unhealthy|not healthy/i.test(result.out),
    `section 6: a release whose API never answers does not come up (given up after ${took} s)`,
    result.out,
  );
  started = Date.now();
  result = await inApp(forServer(of('back')));
  const answered = result.code === 0 && (await ready(120)) === '';
  const back = Math.round((Date.now() - started) / 1000);
  check(answered, `section 6: going back brings the site up (${back} s)`, result.out);
  record({ rollback: { givenUpAfterSeconds: took, backAfterSeconds: back } });
  await running('release-1', 'release-1 is running again');
  await unchanged('going back left every row as it was');

  await release('release-3');
  await sendRepository();
  const third = (name) => replace(of(name), [['release-2', 'release-3']]);
  result = await inApp(forServer(third('look')));
  check(result.code === 0, 'section 6: release-3 is looked at', result.out);
  result = await inApp(forServer(third('later')));
  check(result.code === 0 && result.out.includes('"status":"ready"'), 'section 6: a good release is backed up for, pulled, migrated and started', result.out);
  await running('release-3', 'release-3 is running');
  await unchanged('the release left every row as it was');
}

async function drills() {
  const business = await newBusiness();
  await book(business);
  const before = await counts();
  const pages = [`/t/${business.slug}`, `/t/${business.slug}/harbour-walk`];
  const statuses = async () => (await Promise.all(pages.map((page) => site(page)))).map(({ status }) => status).join(' ');
  async function holds(what) {
    const down = await ready(180);
    check(down === '', `${what}: the site is ready again`, down);
    const [now, shown] = [await counts(), await statuses()];
    check(now === before && shown === '200 200', `${what}: no row is lost and the storefront is there`, `${shown}\nbefore:\n${before}\nnow:\n${now}`);
  }

  const serverStarted = async () => Date.parse((await must('docker', ['inspect', '--format', '{{.State.StartedAt}}', `${PROJECT}-server-1`])).trim());
  const first = await serverStarted();
  const began = Date.now();
  await must('docker', compose('restart', 'server'));
  const down = await ready(180);
  const away = Math.round((Date.now() - began) / 1000);
  check(down === '', `the server is restarted and the site comes back with no command run on it (${away} s, the restart included)`, down);
  record({ serverRestart: { readyAfterSeconds: away } });
  let result = await ssh('root', "docker inspect -f '{{.State.StartedAt}}' booking-caddy-1");
  const again = await serverStarted();
  check(again > first && Date.parse(result.out.trim()) > again, 'both the server and the application in it were started anew', result.out);
  result = await ssh('root', 'ufw status');
  check(result.out.startsWith('Status: active'), 'the firewall is up again too', result.out);
  await holds('after the server restart');

  const restarts = async () => Number((await ssh('root', "docker inspect -f '{{.RestartCount}}' booking-api-1")).out.trim());
  const was = await restarts();
  await ssh('root', `kill -9 "$(docker inspect -f '{{.State.Pid}}' booking-api-1)"`);
  const revived = await until(60, async () => ({ done: (await restarts()) > was }));
  check(revived.done, 'a killed API process is started again by itself');
  await holds('after the API was killed');

  await inApp('docker compose stop redis');
  const stillUp = (await inApp('docker compose ps --status running --services')).out.split('\n');
  const shown = await statuses();
  check(
    stillUp.includes('api') && !stillUp.includes('redis') && shown === '200 200',
    'with Redis stopped, the storefront and the tour page still answer',
    `running: ${stillUp.join(' ')}\npages: ${shown}`,
  );
  await inApp('docker compose start redis');
  await holds('after Redis was away');

  result = await inApp('docker compose restart db');
  check(result.code === 0, 'Postgres is restarted', result.out);
  await holds('after Postgres restarted');
}

// What the server's two processors and its memory do meanwhile.
function sampling(container) {
  const samples = [];
  let on = true;
  let last = Date.now();
  let longest = 0;
  const done = (async () => {
    while (on) {
      const { out } = await run('docker', ['stats', '--no-stream', '--format', '{{.CPUPerc}} {{.MemUsage}}', container]);
      const found = out.match(/([\d.]+)% ([\d.]+)(MiB|GiB)/);
      if (found) samples.push({ cpu: Number(found[1]), mib: Number(found[2]) * (found[3] === 'GiB' ? 1024 : 1) });
      // The reading itself takes a second or two.
      await sleep(3500);
      longest = Math.max(longest, Date.now() - last);
      last = Date.now();
    }
  })();
  return async () => {
    on = false;
    await done;
    return { samples, longestPause: Math.round(longest / 1000) };
  };
}

// The newest summary the load test wrote, in the copy of the repository it ran in.
function summary() {
  const folder = join(CHECKOUT, 'ops/k6/results');
  const newest = readdirSync(folder).filter((name) => name.endsWith('.json')).sort().at(-1);
  const { metrics, state } = JSON.parse(readFileSync(join(folder, newest), 'utf8'));
  const times = (kind) => {
    const values = metrics[`http_req_duration{kind:${kind}}`]?.values;
    return values && { p95ms: Math.round(values['p(95)']), p99ms: Math.round(values['p(99)']) };
  };
  return {
    seconds: Math.round(state.testRunDurationMs / 1000),
    requests: metrics.http_reqs.values.count,
    perSecond: Number(metrics.http_reqs.values.rate.toFixed(1)),
    failedRate: metrics.http_req_failed.values.rate,
    checkRate: metrics.checks.values.rate,
    reads: times('read'),
    writes: times('write'),
    dashboard: times('dashboard'),
    rushBooked: metrics.rush_booked?.values.count ?? 0,
    rushGaveUp: metrics.rush_gave_up?.values.count ?? 0,
  };
}

const containers = async () =>
  (await inApp("docker inspect -f '{{.Name}} started {{.State.StartedAt}}, restarts {{.RestartCount}}, out of memory {{.State.OOMKilled}}' $(docker compose ps -q) | sort")).out.trim();
const killedForMemory = async () => (await ssh('root', "sed -n 's/^oom_kill //p' /sys/fs/cgroup/memory.events")).out.trim();

async function load() {
  const { email, password } = admin();
  const settings = { users: process.env.VUS ?? '1000', ramp: process.env.RAMP ?? '2m', hold: process.env.HOLD ?? '5m' };
  let passed = false;
  await withRaisedLimits(async () => {
    const before = await containers();
    const stop = sampling(`${PROJECT}-server-1`);
    console.log(`k6: ${settings.users} users, ${settings.ramp} up and ${settings.hold} held`);
    const result = await computer(of('k6'), {}, `${email}\n${password}\n`);
    const { samples, longestPause } = await stop();
    console.log(result.out.split('\n').filter((line) => /^(requests: |ok {2}|FAIL )|rush date/.test(line)).join('\n'));
    const met = check(result.code === 0, 'section 7: every threshold of the load test is met', result.out);
    check(result.out.includes('3 photos added to every tour'), 'the load test runs with photos on every tour', result.out);
    // A computer that slept stops the users and the clock alike, and the figures mean nothing.
    const awake = check(longestPause < 30, 'the computer stayed awake through the load test', `nothing was seen for ${longestPause} s`);
    passed = met && awake;
    const after = await containers();
    const killed = await killedForMemory();
    check(
      after === before && !after.includes('out of memory true') && killed === '0',
      'no container on the server restarted or was killed for memory under load',
      `${before}\n${after}\nkilled for memory: ${killed}`,
    );
    const busy = samples.map(({ cpu }) => cpu).sort((a, b) => a - b);
    record({
      load: { ...settings, ...summary() },
      serverUnderLoad: {
        samples: samples.length,
        processorPercentOf200: { median: busy[Math.floor(busy.length / 2)], peak: busy.at(-1) },
        peakMemoryMiB: Math.round(Math.max(...samples.map(({ mib }) => mib))),
      },
    });
  });
  if (!passed) return;

  let result = await inApp(forServer(of('names')));
  const slugs = result.out.trim().split('\n').filter(Boolean);
  if (!check(result.code === 0 && slugs.length > 0 && slugs.every((slug) => slug.startsWith('load-')), "section 7: every business is one of the load test's", result.out)) return;
  result = await destroy('deploy', `cd ${APP}\n${forServer(of('wipe'))}`);
  check(result.code === 0, "section 7: the test's data is wiped and the site started again", result.out);
  check((await ready(120)) === '', 'the site is ready after the wipe');
  await firstSignIn(email);
  result = await inApp(forServer(of('forget')));
  check(result.code === 0, 'section 4: the bootstrap password is emptied again', result.out);
  result = await inApp(`docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "select (select count(*) from \\"User\\"), (select count(*) from \\"Tenant\\")"'`);
  check(result.out.trim() === '1|0', 'after the wipe there is one user and no business', result.out);
}

const STEPS = { up, setup, load, journeys, backups, releases, drills, down };
// The load test comes first: its wipe is only allowed while every business is one of its own.
const ALL = ['up', 'setup', 'load', 'journeys', 'backups', 'releases', 'drills', 'down'];

async function main(asked) {
  const wanted = asked.flatMap((name) => (name === 'all' ? ALL : [name]));
  const unknown = wanted.filter((name) => !Object.hasOwn(STEPS, name));
  // Keeps an idle Mac awake until this run ends. Nothing keeps it awake with the lid closed.
  if (process.platform === 'darwin') {
    spawn('caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' }).on('error', () => {}).unref();
  }
  if (wanted.length === 0 || unknown.length > 0) {
    console.error(`Name the steps to run, of: ${Object.keys(STEPS).join(', ')}, all`);
    process.exit(2);
  }

  let ran = 0;
  for (const name of wanted) {
    console.log(`\n== ${name}`);
    const failed = totals.failed;
    try {
      await STEPS[name]();
    } catch (error) {
      check(false, `${name} stopped`, error instanceof Error ? error.message : String(error));
    }
    ran += 1;
    // Later steps build on this one, and the server is left standing to be looked at.
    if (totals.failed > failed) break;
  }

  const notRun = wanted.length - ran;
  if (existsSync(RESULTS)) record({ outcome: { steps: wanted, ...totals, notRun } });
  console.log(`\n${totals.checks} checks, ${totals.failed} failed, ${notRun} steps not run`);
  if (totals.failed > 0) console.log('The server is left as it is. `node ops/sim/run.mjs down` removes it.');
  process.exitCode = totals.failed > 0 || notRun > 0 ? 1 : 0;
}

await main(process.argv.slice(2));
