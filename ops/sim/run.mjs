// A server simulated with Docker: built, deployed to by the deploy guide, tested from outside and
// removed again. This script plays the person at their own computer.
//
//   node ops/sim/run.mjs <step...>     see STEPS at the end, or `all`
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const ROOT = resolve(import.meta.dirname, '../..');
const SIM = join(ROOT, 'ops/sim');
const STATE = join(SIM, '.state');
const SSH_CONFIG = join(STATE, 'ssh_config');
const PROJECT = 'booking-sim';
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

const STEPS = { up, down };
const ALL = ['up', 'down'];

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
