// The commands the simulation runs are the ones in docs/DEPLOY.md. What has to differ is listed
// here, and nowhere else.

const FENCE = /^```(\w*)\n([\s\S]*?)^```$/gm;

// The one `bash` or untagged block of a `## ` section that holds the text.
export function block(markdown, section, containing) {
  const part = markdown.split(/^(?=## )/m).find((text) => text.startsWith(`## ${section}`));
  if (!part) throw new Error(`the guide has no section "${section}"`);
  const found = [...part.matchAll(FENCE)]
    .filter(([, language, body]) => ['', 'bash'].includes(language) && body.includes(containing))
    .map(([, , body]) => body);
  if (found.length === 0) throw new Error(`section ${section} has no block with "${containing}"`);
  if (found.length > 1) throw new Error(`section ${section} has ${found.length} blocks with "${containing}"`);
  return found[0];
}

export function replace(script, rules) {
  return rules.reduce((text, [from, to]) => {
    if (!text.includes(from)) throw new Error(`the guide no longer says "${from.trim()}"`);
    return text.replaceAll(from, () => to);
  }, script);
}

const SWAP = `# Swap, so that a short peak in memory does not kill a container.
fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab

`;

// Stands for `nano .env`: what the guide says to set in the editor.
const EDITOR = `fill SUPERADMIN_EMAIL "$SIM_EMAIL"
fill SPACES_ENDPOINT "$SIM_STORE"
fill SPACES_KEY "$SIM_STORE_KEY"
fill SPACES_SECRET "$SIM_STORE_SECRET"
fill BACKUP_SPACES_BUCKET booking-backups
fill BACKUP_AGE_RECIPIENT "$SIM_RECIPIENT"
`;

// Stands for `nano .env` in section 9. The API reaches the stand-in by its address on the
// simulation's network, a browser on this computer by another, so the upload address is set too.
const PHOTOS_EDITOR = `fill() { sed -i "s|^$1=[^#]*\\$|$1=$2|" .env; }
fill PHOTOS_ENDPOINT "$SIM_STORE"
fill PHOTOS_UPLOAD_ENDPOINT "$SIM_UPLOAD"
fill PHOTOS_REGION us-east-1
fill PHOTOS_BUCKET booking-photos
fill PHOTOS_KEY "$SIM_PHOTOS_KEY"
fill PHOTOS_SECRET "$SIM_PHOTOS_SECRET"
fill MEDIA_BASE_URL "$SIM_MEDIA"
`;

// Stands for `nano .env` in section 10. The API reaches the stand-in Stripe by its address on the
// simulation's network, which Stripe itself never needs.
const PAYMENTS_EDITOR = `fill() { sed -i "s|^$1=[^#]*\\$|$1=$2|" .env; }
fill STRIPE_SECRET_KEY "$SIM_STRIPE_KEY"
fill STRIPE_WEBHOOK_SECRET "$SIM_STRIPE_SECRET"
fill STRIPE_API_URL "$SIM_STRIPE"
fill PLATFORM_FEE_BPS 250
`;

const RESTORE_PROJECT = ['booking-restore', 'booking-sim-restore'];
const DOMAIN = ['example.com', 'localhost'];
// The certificate is from Caddy's own authority, which the server itself does not know.
const OWN_AUTHORITY = ['curl -fsS https://', 'curl -fsSk https://'];
const OWN_KEY = ['$HOME/booking-backup.key', '$SIM_KEY'];

// What the guide leaves to be filled into the restore settings by hand. The store goes in by
// address: a name makes the S3 client look for `<bucket>.<name>`, which only a real storage service
// answers.
export const restoreRules = ({ address, key, secret, bucket }) => [
  ['host.docker.internal', address],
  ['SPACES_KEY=\n', `SPACES_KEY=${key}\n`],
  ['SPACES_SECRET=\n', `SPACES_SECRET=${secret}\n`],
  ['BACKUP_SPACES_BUCKET=\n', `BACKUP_SPACES_BUCKET=${bucket}\n`],
];

export const BLOCKS = {
  // A container has no swap file of its own; the memory limit of the simulated server stands for it.
  server: { on: 'server', section: '1.', containing: 'fallocate', rules: [[SWAP, '']] },
  docker: { on: 'server', section: '1.', containing: 'download.docker.com/linux/ubuntu/gpg', rules: [] },
  keys: {
    on: 'computer',
    section: '3.',
    containing: 'age-keygen',
    rules: [
      RESTORE_PROJECT,
      ['https://<region>.digitaloceanspaces.com', 'http://host.docker.internal:9900'],
      // So that the image built here is not taken for the computer's own.
      ['DATABASE_URL=unused\n', 'DATABASE_URL=unused\nIMAGE_PREFIX=localhost:5001/\nIMAGE_TAG=sim-restore\n'],
      ['~/booking-backup.key', '"$SIM_KEY"'],
    ],
  },
  clone: {
    on: 'server',
    section: '4.',
    containing: 'git clone',
    rules: [
      ['https://github.com/<owner>/booking-platform.git', '/srv/booking-platform.bundle'],
      ["'ghcr.io/<owner>/'", '10.89.0.4:5000/'],
      DOMAIN,
      ['nano .env\n', EDITOR],
    ],
  },
  release: {
    on: 'server',
    section: '4.',
    containing: 'compose run --rm seed',
    rules: [OWN_AUTHORITY, ['curl -fsS -o', 'curl -fsSk -o'], DOMAIN],
  },
  forget: { on: 'server', section: '4.', containing: "SUPERADMIN_BOOTSTRAP_PASSWORD=/' .env", rules: [] },
  backup: { on: 'server', section: '5.', containing: '# prints: backup ok', rules: [] },
  check: { on: 'computer', section: '5.', containing: 'restore-check.sh latest', rules: [RESTORE_PROJECT, OWN_KEY] },
  nightly: { on: 'server', section: '5.', containing: '15 3 * * *', rules: [] },
  fetch: {
    on: 'computer',
    section: '5.',
    containing: 'scp ~/restore.dump',
    rules: [RESTORE_PROJECT, OWN_KEY, ['~/restore.dump', '"$SIM_DUMP"'], ['scp ', 'scp -F "$SIM_SSH" '], DOMAIN],
  },
  restore: { on: 'server', section: '5.', containing: 'createdb -U "$POSTGRES_USER" restored', rules: [] },
  swap: { on: 'server', section: '5.', containing: 'rename to before_restore', rules: [] },
  drop: { on: 'server', section: '5.', containing: 'dropdb -U "$POSTGRES_USER" before_restore', rules: [] },
  look: { on: 'server', section: '6.', containing: 'git diff --stat release-1 release-2', rules: [] },
  later: { on: 'server', section: '6.', containing: 'git checkout release-2 &&', rules: [OWN_AUTHORITY, DOMAIN] },
  back: { on: 'server', section: '6.', containing: "IMAGE_TAG=release-1/' .env", rules: [] },
  k6: {
    on: 'computer',
    section: '7.',
    containing: 'k6 run ops/k6/booking-1000.js',
    rules: [DOMAIN, ['k6 run ', 'k6 run --insecure-skip-tls-verify ']],
  },
  names: { on: 'server', section: '7.', containing: 'select slug from', rules: [] },
  wipe: {
    on: 'server',
    section: '7.',
    containing: 'docker volume rm booking_pgdata',
    rules: [
      [
        'nano .env   # set SUPERADMIN_BOOTSTRAP_PASSWORD again',
        'sed -i "s|^SUPERADMIN_BOOTSTRAP_PASSWORD=.*|SUPERADMIN_BOOTSTRAP_PASSWORD=$(openssl rand -base64 24)|" .env',
      ],
    ],
  },
  raise: { on: 'server', section: '7.', containing: '--env-file ops/k6/limits.env', rules: [] },
  photos: {
    on: 'server',
    section: '9.',
    containing: 'set the photo settings',
    rules: [['nano .env   # set the photo settings\n', `\n${PHOTOS_EDITOR}`], OWN_AUTHORITY, DOMAIN],
  },
  payments: {
    on: 'server',
    section: '10.',
    containing: 'set the payment settings',
    rules: [['nano .env   # set the payment settings\n', `\n${PAYMENTS_EDITOR}`], OWN_AUTHORITY, DOMAIN],
  },
  lower: { on: 'server', section: '7.', containing: 'grep ^RATE_LIMIT', rules: [] },
};

export function fromGuide(markdown, name) {
  const { section, containing, rules } = BLOCKS[name];
  return replace(block(markdown, section, containing), rules);
}

// The simulated server shares the kernel of Docker's virtual machine.
export function forServer(script) {
  const found = script.match(/\b(swapon|swapoff|mkswap|modprobe|insmod|mount|umount)\b/);
  if (found) throw new Error(`not run: "${found[0]}" would change the shared kernel`);
  return script;
}

// The computer is the real one.
export function forComputer(script) {
  if (/~\/|\$\{?HOME\b/.test(script)) throw new Error('not run: it reaches into the home folder');
  if (/\bdown\s+-v\b/.test(script)) {
    const projects = [...script.matchAll(/(?:-p|--project-name)[ =](\S+)/g)].map(([, name]) => name);
    if (projects.length === 0 || !projects.every((name) => name.startsWith('booking-sim'))) {
      throw new Error('not run: down -v may only remove a project of the simulation');
    }
  }
  return script;
}
