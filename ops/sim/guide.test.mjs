// node --test ops/sim/*.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { BLOCKS, block, forComputer, forServer, fromGuide, replace, restoreRules } from './guide.mjs';

const doc = `# Guide

## 1. One

\`\`\`bash
echo first
\`\`\`

### A part of it

\`\`\`
15 3 * * * run nightly
\`\`\`

## 2. Two

\`\`\`bash
echo second
\`\`\`

\`\`\`bash
echo second again
\`\`\`

\`\`\`js
const other = 'language';
\`\`\`
`;

test('picks the block of the section that holds the text', () => {
  assert.equal(block(doc, '1.', 'first'), 'echo first\n');
  assert.equal(block(doc, '2.', 'again'), 'echo second again\n');
});

test('takes an untagged block, such as the cron line, from a part of a section', () => {
  assert.equal(block(doc, '1.', 'nightly'), '15 3 * * * run nightly\n');
});

test('refuses when no block or more than one matches', () => {
  assert.throws(() => block(doc, '1.', 'second'), /no block/);
  assert.throws(() => block(doc, '2.', 'second'), /2 blocks/);
  assert.throws(() => block(doc, '2.', 'language'), /no block/);
  assert.throws(() => block(doc, '3.', 'first'), /no section/);
});

test('replaces every match, in the order given', () => {
  assert.equal(replace('a b a', [['a', 'c'], ['c b', 'd']]), 'd c');
});

test('refuses a replacement that matches nothing, naming it', () => {
  assert.throws(() => replace('a b', [['a', 'c'], ['zebra', 'd']]), /zebra/);
});

test('finds every block the simulation asks for in the real guide, with every replacement', () => {
  const guide = readFileSync(join(import.meta.dirname, '../../docs/DEPLOY.md'), 'utf8');
  for (const name of Object.keys(BLOCKS)) assert.doesNotThrow(() => fromGuide(guide, name), name);
});

test('leaves nothing of the real server in the blocks it runs', () => {
  const guide = readFileSync(join(import.meta.dirname, '../../docs/DEPLOY.md'), 'utf8');
  for (const name of Object.keys(BLOCKS)) {
    const script = fromGuide(guide, name);
    assert.doesNotMatch(script, /example\.com|<owner>|<region>|ghcr\.io|\bnano\b/, name);
    assert.doesNotThrow(() => (BLOCKS[name].on === 'computer' ? forComputer : forServer)(script), name);
  }
});

test('refuses on the server what would change the shared kernel', () => {
  for (const script of ['swapon /swapfile', 'mkswap /x', 'mount /dev/vda1 /mnt', 'modprobe overlay']) {
    assert.throws(() => forServer(script), /shared kernel/, script);
  }
  assert.equal(forServer('usermod -aG docker deploy'), 'usermod -aG docker deploy');
});

test('refuses on the computer to reach into the home folder or remove another project', () => {
  assert.throws(() => forComputer('cat ~/booking-backup.key'), /home folder/);
  assert.throws(() => forComputer('ls "$HOME/x"'), /home folder/);
  assert.throws(() => forComputer('R() { docker compose -p booking "$@"; }\nR down -v'), /down -v/);
  assert.throws(() => forComputer('docker compose down -v'), /down -v/);
  assert.doesNotThrow(() => forComputer('R() { docker compose -p booking-sim-restore "$@"; }\nR down -v'));
});

test('has the commands of sections 5 and 6, with only the name of a backup left to fill in', () => {
  const guide = readFileSync(join(import.meta.dirname, '../../docs/DEPLOY.md'), 'utf8');
  const of = (name) => fromGuide(guide, name);
  for (const name of ['backup', 'check', 'restore', 'swap', 'drop', 'look', 'later', 'back']) {
    // Comments may name what a command prints.
    assert.doesNotMatch(of(name).replace(/#.*/g, ''), /<\w+>/, name);
  }
  assert.deepEqual(of('fetch').match(/<\w+>/g), ['<name>']);
  assert.match(of('nightly'), /^15 3 \* \* \* [^\n]+backup[^\n]+\n$/);
  // What the guide deletes on the computer goes with the project of the simulation.
  assert.match(of('check'), /-p booking-sim-restore[\s\S]*R down -v/);
});

test('runs the load test and the wipe of section 7, with the private certificate accepted', () => {
  const guide = readFileSync(join(import.meta.dirname, '../../docs/DEPLOY.md'), 'utf8');
  assert.match(fromGuide(guide, 'k6'), /k6 run --insecure-skip-tls-verify ops\/k6\/booking-1000\.js/);
  assert.match(fromGuide(guide, 'k6'), /BASE_URL=https:\/\/localhost /);
  assert.match(fromGuide(guide, 'names'), /from \\"Tenant\\"/);
  assert.match(fromGuide(guide, 'wipe'), /docker volume rm booking_pgdata\nsed -i /);
});

test('the restore settings are filled line by line, and a line the guide no longer has fails', () => {
  const guide = readFileSync(join(import.meta.dirname, '../../docs/DEPLOY.md'), 'utf8');
  const settings = fromGuide(guide, 'keys').match(/<<'EOF'\n([\s\S]*?\n)EOF\n/)[1];
  const rules = restoreRules({ address: '192.0.2.7', key: 'k1', secret: 's1', bucket: 'b1' });
  const filled = replace(settings, rules);
  for (const line of ['SPACES_ENDPOINT=http://192.0.2.7:9900', 'SPACES_KEY=k1', 'SPACES_SECRET=s1', 'BACKUP_SPACES_BUCKET=b1']) {
    assert.ok(filled.split('\n').includes(line), line);
  }
  assert.throws(() => replace(settings.replace('SPACES_SECRET=\n', ''), rules), /no longer says "SPACES_SECRET="/);
});

test('turns photos on with the stand-in bucket, which browsers reach at another address', () => {
  const guide = readFileSync(join(import.meta.dirname, '../../docs/DEPLOY.md'), 'utf8');
  const script = fromGuide(guide, 'photos');

  assert.doesNotMatch(script, /nano/);
  for (const line of [
    'fill PHOTOS_ENDPOINT "$SIM_STORE"',
    'fill PHOTOS_UPLOAD_ENDPOINT "$SIM_UPLOAD"',
    'fill PHOTOS_KEY "$SIM_PHOTOS_KEY"',
    'fill PHOTOS_SECRET "$SIM_PHOTOS_SECRET"',
    'fill MEDIA_BASE_URL "$SIM_MEDIA"',
    'docker compose up -d --wait --no-build api web',
    'curl -fsSk https://localhost/api/ready',
  ]) {
    assert.ok(script.includes(line), line);
  }
});

test('turns payments on with the stand-in Stripe, which the API reaches by its address', () => {
  const guide = readFileSync(join(import.meta.dirname, '../../docs/DEPLOY.md'), 'utf8');
  const script = fromGuide(guide, 'payments');

  assert.doesNotMatch(script, /nano/);
  for (const line of [
    'fill STRIPE_SECRET_KEY "$SIM_STRIPE_KEY"',
    'fill STRIPE_WEBHOOK_SECRET "$SIM_STRIPE_SECRET"',
    'fill STRIPE_API_URL "$SIM_STRIPE"',
    'fill PLATFORM_FEE_BPS 250',
    'docker compose up -d --wait --no-build api web',
    'curl -fsSk https://localhost/api/ready',
  ]) {
    assert.ok(script.includes(line), line);
  }
});
