// A server simulated with Docker: built, deployed to by the deploy guide, tested from outside and
// removed again. This script plays the person at their own computer.
//
//   node ops/sim/run.mjs <step...>     see STEPS at the end, or `all`
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { BLOCKS, forComputer, forServer, fromGuide } from './guide.mjs';

const ROOT = resolve(import.meta.dirname, '../..');
const SIM = join(ROOT, 'ops/sim');
const STATE = join(SIM, '.state');
const SSH_CONFIG = join(STATE, 'ssh_config');
const CHECKOUT = join(STATE, 'checkout');
const KEY = join(STATE, 'booking-backup.key');
const ROOT_CERT = join(STATE, 'root.crt');
const ADMIN = join(STATE, 'admin');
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
  if (!existsSync(join(STATE, 'compose.env'))) {
    secretFile(
      'compose.env',
      `STORE_KEY=${randomBytes(12).toString('hex')}\nSTORE_SECRET=${randomBytes(24).toString('hex')}\n`,
    );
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
  await must('docker', ['compose', '-p', `${PROJECT}-restore`, 'down', '-v', '--remove-orphans']);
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

const storeKeys = () =>
  Object.fromEntries(
    readFileSync(join(STATE, 'compose.env'), 'utf8').trim().split('\n').map((line) => line.split('=')),
  );

// The guide's blocks for the user's own computer run in a copy of the repository.
function computer(script, env = {}) {
  return run('bash', ['-eo', 'pipefail', '-c', `exec 2>&1\n${forComputer(script)}`], {
    cwd: CHECKOUT,
    env: { ...process.env, ...env },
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
  console.log('  extra, section 1: the server is told to trust the registry, which speaks plain http');
  console.log('  by hand in the guide: the restore settings are filled in; the first sign-in uses the API\n');
}

async function setup() {
  printDifferences();
  const head = await freshCheckout();
  console.log(`building release-1 from ${head}`);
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
  const restore = join(CHECKOUT, '.env.restore');
  writeFileSync(
    restore,
    readFileSync(restore, 'utf8')
      .replace('SPACES_KEY=\n', `SPACES_KEY=${STORE_KEY}\n`)
      .replace('SPACES_SECRET=\n', `SPACES_SECRET=${STORE_SECRET}\n`)
      .replace('BACKUP_SPACES_BUCKET=\n', 'BACKUP_SPACES_BUCKET=booking-backups\n'),
  );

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
  });
}

const STEPS = { up, setup, journeys, down };
const ALL = ['up', 'setup', 'journeys', 'down'];

async function main(asked) {
  const wanted = asked.flatMap((name) => (name === 'all' ? ALL : [name]));
  const unknown = wanted.filter((name) => !Object.hasOwn(STEPS, name));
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
  console.log(`\n${totals.checks} checks, ${totals.failed} failed, ${notRun} steps not run`);
  if (totals.failed > 0) console.log('The server is left as it is. `node ops/sim/run.mjs down` removes it.');
  process.exitCode = totals.failed > 0 || notRun > 0 ? 1 : 0;
}

await main(process.argv.slice(2));
