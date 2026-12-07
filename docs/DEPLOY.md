# Deploying

One server runs everything with Docker Compose behind Caddy. It never builds anything: it pulls the
images that GitHub builds when a release tag is pushed.

Each block says where it runs: **your computer** or the **server**. Replace `example.com` with your
domain and `<owner>` with the GitHub account that holds the repository, in lower case.

## 1. The server

Rent a server with Ubuntu 24.04, 2 vCPU and 4 GB, with your SSH public key on it, and turn on the
provider's server backups.

**Server**, as `root`:

```bash
# Swap, so that a short peak in memory does not kill a container.
fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab

# A user to deploy with, reached with the same key. Being in the docker group is as good as being
# root on this server.
adduser --disabled-password --gecos "" deploy
install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
install -m 600 -o deploy -g deploy /root/.ssh/authorized_keys /home/deploy/.ssh/authorized_keys

# Keys only. The file name matters: the first setting sshd reads wins.
printf 'PasswordAuthentication no\nKbdInteractiveAuthentication no\nPermitRootLogin prohibit-password\n' \
  > /etc/ssh/sshd_config.d/00-keys-only.conf
sshd -t && systemctl restart ssh

# Security updates install themselves.
apt update && apt install -y unattended-upgrades
printf 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\n' \
  > /etc/apt/apt.conf.d/20auto-upgrades

ufw allow 22/tcp && ufw allow 80/tcp && ufw allow 443/tcp && ufw allow 443/udp && ufw --force enable
```

Before you close that session, check from **your computer** that `ssh deploy@example.com` works.

Ports that Docker publishes get past `ufw`, so set the same four rules (22/tcp, 80/tcp, 443/tcp,
443/udp, nothing else inbound) in the provider's firewall as well.

Install Docker from [its own repository](https://docs.docker.com/engine/install/ubuntu/). **Server**,
as `root`:

```bash
apt install -y ca-certificates curl
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc
tee /etc/apt/sources.list.d/docker.sources <<EOF
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: $(. /etc/os-release && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}")
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
EOF
apt update
apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
usermod -aG docker deploy
install -d -o deploy -g deploy /opt/booking-platform
```

Automatic updates do not cover Docker: run `apt update && apt upgrade` yourself now and then.

## 2. DNS

Point the domain at the server with one `A` record. Add **no `AAAA` record** yet: Docker's networks
here are IPv4 only, so a visitor over IPv6 can arrive looking like Docker's own gateway, and every
such visitor would then share one request limit.

Before adding one, reach the site over IPv6 and look on the **server**:

```bash
docker compose exec redis redis-cli --scan --pattern 'limit:ip:*'
```

It must show your own network, never an address starting `172.28.`.

## 3. Backups: the key pair and the bucket

A backup is encrypted for a public key before it leaves the server. The private key stays with you.
**Whoever loses it loses every backup**, so keep a copy somewhere safe, such as a password manager.

In the provider's control panel, make a private Spaces bucket, and two *limited access* keys for that
bucket alone: one with Read/Write/Delete for the server, one with Read for your computer.

**Your computer**, in a checkout of the repository. Pasting this again keeps a key and settings that
are already there:

```bash
[ -e .env.restore ] || cat > .env.restore <<'EOF'
SITE_ADDRESS=http://localhost
APP_ORIGIN=http://localhost
POSTGRES_USER=restore
POSTGRES_PASSWORD=only-on-this-computer
POSTGRES_DB=restore
DATABASE_URL=unused
REDIS_URL=unused
JWT_ACCESS_SECRET=unused
COOKIE_SECRET=unused
SPACES_ENDPOINT=https://<region>.digitaloceanspaces.com
SPACES_KEY=
SPACES_SECRET=
BACKUP_SPACES_BUCKET=
EOF
chmod 600 .env.restore   # then fill in the bucket, and the key that can only read
R() { docker compose -p booking-restore --env-file .env.restore "$@"; }
R build backup
[ -s ~/booking-backup.key ] ||
  (umask 077 && R run --rm --no-deps -T backup age-keygen > ~/booking-backup.key)
grep 'public key' ~/booking-backup.key   # this line, from "age1" on, goes to the server
```

## 4. The first release

**Your computer.** Tag the commit to release and push the tag:

```bash
git tag release-1 && git push origin release-1
```

Wait for the "Release images" workflow. The first time, make the four packages it creates
(`booking-web`, `booking-api`, `booking-migrate`, `booking-backup`) public in the GitHub package
settings, or sign the server in to `ghcr.io` with a token that can read packages.

**Server**, as `deploy`:

```bash
git clone https://github.com/<owner>/booking-platform.git /opt/booking-platform
cd /opt/booking-platform && git checkout release-1
cp .env.example .env && chmod 600 .env

fill() { sed -i "s|^$1=[^#]*\$|$1=$2|" .env; }
fill SITE_ADDRESS example.com
fill APP_ORIGIN https://example.com
fill IMAGE_PREFIX 'ghcr.io/<owner>/'
fill IMAGE_TAG release-1
password=$(openssl rand -hex 32)
fill POSTGRES_USER booking
fill POSTGRES_PASSWORD "$password"
fill POSTGRES_DB booking
fill DATABASE_URL "postgresql://booking:$password@db:5432/booking"
unset password
fill REDIS_URL redis://redis:6379
fill JWT_ACCESS_SECRET "$(openssl rand -base64 48)"
fill COOKIE_SECRET "$(openssl rand -base64 48)"
fill SUPERADMIN_BOOTSTRAP_PASSWORD "$(openssl rand -base64 24)"
nano .env
```

In the editor, set `SUPERADMIN_EMAIL`, the backup settings (`SPACES_ENDPOINT`, `SPACES_KEY` and
`SPACES_SECRET` of the key that can write, `BACKUP_SPACES_BUCKET`, `BACKUP_AGE_RECIPIENT`), and note
the bootstrap password for the first sign-in. Leave `RESEND_API_KEY` and `EMAIL_FROM` empty for now.

The commands are chained so that nothing runs after a failure: Compose would build an image that was
not pulled, here on the server. If it stops before `images ok`, wait for the workflow, check
`IMAGE_PREFIX`, `IMAGE_TAG` and that the packages can be read, and paste it again.

```bash
docker compose --profile tools pull &&
  docker compose --profile tools config --images | xargs docker image inspect --format ok > /dev/null &&
  echo 'images ok' &&
  docker compose run --rm migrate &&
  docker compose run --rm seed &&
  docker compose up -d --wait --no-build

docker compose ps
curl -fsS https://example.com/api/ready
curl -fsS -o /dev/null -w '%{http_code}\n' https://example.com/
```

Sign in at `https://example.com/login`, change the password on the account page, then remove the
bootstrap password from the server:

```bash
sed -i 's/^SUPERADMIN_BOOTSTRAP_PASSWORD=.*/SUPERADMIN_BOOTSTRAP_PASSWORD=/' .env
```

## 5. Backups

**Server**, as `deploy`. Make one now, and see it in the bucket:

```bash
cd /opt/booking-platform && docker compose run --rm backup   # prints: backup ok <name> <bytes>
```

### Prove that it restores

Do this now, and then once a month. A wrong public key on the server shows nowhere else: every backup
would report success and none could be read.

**Your computer**, in the checkout. It restores the newest backup into a throwaway database here,
prints the rows in each table and drops it again:

```bash
R() { docker compose -p booking-restore --env-file .env.restore "$@"; }
R build backup
R run --rm -v "$HOME/booking-backup.key:/key:ro" backup restore-check.sh latest
R down -v
```

### Every night

**Server:** one at 03:15 server time, with `crontab -e`:

```
15 3 * * * cd /opt/booking-platform && docker compose run --rm -T backup >> /home/deploy/backup.log 2>&1
```

A run that fails writes `backup failed:` and why to that log, and deletes nothing. A run that
succeeds deletes backups older than `BACKUP_RETENTION_DAYS` (14). So the data of a customer who is
erased stays in backups for up to 14 days, and in the provider's server backups for as long as
those are kept.

### Restoring for real

**Your computer.** List the backups, then fetch and decrypt the one you want. The result holds every
customer's data in the clear:

```bash
R() { docker compose -p booking-restore --env-file .env.restore "$@"; }
R run --rm --no-deps -T backup bash -c 'rclone lsf "spaces:$BACKUP_SPACES_BUCKET/pg"'
(umask 077 && R run --rm --no-deps -T -v "$HOME/booking-backup.key:/key:ro" backup bash -c \
  'set -o pipefail; rclone cat "spaces:$BACKUP_SPACES_BUCKET/pg/<name>" | age --decrypt --identity /key' \
  > ~/restore.dump)
scp ~/restore.dump deploy@example.com:restore.dump && rm ~/restore.dump
```

**Server.** The backup is restored beside the live database, and the two are then swapped by name, so
nothing is lost if it fails half way. The site is down meanwhile.

```bash
cd /opt/booking-platform
docker compose stop caddy web api
docker compose run --rm backup   # keeps what there is now, if the database can still be read
docker compose exec -T db sh -c 'createdb -U "$POSTGRES_USER" restored'
docker compose exec -T db sh -c 'pg_restore -U "$POSTGRES_USER" --no-owner --exit-on-error -d restored' \
  < ~/restore.dump
```

Only if that ended without an error:

```bash
docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d postgres -v ON_ERROR_STOP=1 \
  -c "alter database \"$POSTGRES_DB\" rename to before_restore" \
  -c "alter database restored rename to \"$POSTGRES_DB\""'
docker compose run --rm migrate   # in case the backup is older than the release that is running
docker compose up -d --wait --no-build
rm ~/restore.dump
```

Once you are sure of the result, drop the database that was set aside. It still holds customer data,
and this cannot be undone:

```bash
docker compose exec -T db sh -c 'dropdb -U "$POSTGRES_USER" before_restore'
```

## 6. Later releases

**Your computer:** tag and push `release-2`, and wait for the workflow.

**Server**, as `deploy`. First look at what the release brings:

```bash
cd /opt/booking-platform
git fetch --tags
git diff --stat release-1 release-2 -- apps/api/prisma/migrations   # anything listed: it migrates
```

Then release it. Nothing runs after a step that fails:

```bash
docker compose run --rm backup &&
  git checkout release-2 &&
  sed -i 's/^IMAGE_TAG=.*/IMAGE_TAG=release-2/' .env &&
  docker compose --profile tools pull &&
  docker compose --profile tools config --images | xargs docker image inspect --format ok > /dev/null &&
  echo 'images ok' &&
  docker compose run --rm migrate &&
  docker compose up -d --wait --no-build &&
  curl -fsS https://example.com/api/ready
```

`migrate` changes nothing when the release brings no migration. If it stopped before `images ok`, the
old release is still running: go back (below), so that tonight's backup finds its image.

Compose replaces only the containers whose image or settings changed. Requests fail for the few
seconds the API takes to start again.

### Rolling back

If `up` reports a container that is not healthy (it takes about a minute to give up), or the checks
fail, go back. Until then the broken part stays broken: with a broken API the pages may still load,
but nothing can be booked. **Server:**

```bash
git checkout release-1
sed -i 's/^IMAGE_TAG=.*/IMAGE_TAG=release-1/' .env
docker compose up -d --wait --no-build
```

The database stays as it is: an older release runs on a newer schema as long as migrations only add.
Restore the backup taken before the release only if a migration damaged data.

## 7. The load test, before the first real business

Do this while the site holds nothing real, and with email off. One load generator is one address, so
the usual limits would refuse it.

**Server:**

```bash
cd /opt/booking-platform
docker compose --env-file .env --env-file ops/k6/limits.env up -d --no-build api
```

**Another computer than the server**, with [k6](https://grafana.com/docs/k6/latest/set-up/install-k6/),
in a checkout of the release. The platform admin's password is typed, so that it stays out of the
shell's history:

```bash
ulimit -n 20000
read -r SUPERADMIN_EMAIL; read -rs SUPERADMIN_BOOTSTRAP_PASSWORD; export SUPERADMIN_EMAIL SUPERADMIN_BOOTSTRAP_PASSWORD
BASE_URL=https://example.com k6 run ops/k6/booking-1000.js
```

Watch `docker stats` on the server meanwhile. Whatever the result, put the limits back and check:

```bash
docker compose up -d --no-build api
docker compose exec -T api sh -c 'env | grep ^RATE_LIMIT'
```

Then remove the data the test made. **This deletes the whole database and cannot be undone.** Do it
only while every business is one of the test's:

```bash
docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "select slug from \"Tenant\""'
```

If every name it prints starts with `load-`:

```bash
docker compose down
docker volume rm booking_pgdata
nano .env   # set SUPERADMIN_BOOTSTRAP_PASSWORD again
docker compose run --rm migrate
docker compose run --rm seed
docker compose up -d --wait --no-build
```

Sign in, change the password, and empty the bootstrap password again (section 4). Backups made during
the test hold only its data and age out.

## 8. Turning email on

Until then everything works, and mail waits in the database; mail older than two days is never sent.

1. Verify your sending domain at Resend.
2. On the server, set `RESEND_API_KEY` and `EMAIL_FROM` in `.env`.
3. `docker compose up -d --no-build api`. Mail of the last two days that is waiting goes out now.
4. Make one booking with your own address, and see that it arrives.

## 9. Turning photos on

Until then tours have no photos, and the dashboard says photos are not set up.

1. Create a Spaces bucket for photos, separate from the backups bucket, and turn on its CDN. Its
   address is where browsers read photos.
2. In the bucket's CORS settings, allow `PUT` from your site's origin, with the `Content-Type`
   header, and nothing else.
3. Create a key limited to that bucket, with read and write. Never the backup key: the API faces the
   internet, and the backup key can delete backups.
4. On the server, in the editor, set `PHOTOS_ENDPOINT` (`https://<region>.digitaloceanspaces.com`),
   `PHOTOS_REGION`, `PHOTOS_BUCKET`, `PHOTOS_KEY` and `PHOTOS_SECRET` of that key, and
   `MEDIA_BASE_URL`, the CDN address (`https://<photos bucket>.<region>.cdn.digitaloceanspaces.com`).
   Then start the API and the web server again, so that both read them:

```bash
cd /opt/booking-platform && nano .env   # set the photo settings
docker compose up -d --wait --no-build api web
curl -fsS https://example.com/api/ready
```

5. Add a photo to a tour, and see it on the tour's public page.

## 10. Turning payments on

Until then every business takes booking requests, which it confirms by hand. With payments on, a
business that connects its own Stripe account has visitors pay when they book; one that does not
goes on taking requests. Test mode only: the API refuses a live key.

1. In Stripe, in test mode, copy the secret key (`sk_test_...`) from the API keys page.
2. Turn on Connect for that account. Businesses connect their own Standard accounts from their
   settings, and are paid into them directly.
3. Add a webhook endpoint at `https://example.com/api/stripe/webhook` that listens to events on
   **connected accounts**, and choose these five: `account.updated`, `checkout.session.completed`,
   `checkout.session.expired`, `refund.updated` and `refund.failed`. Copy its signing secret
   (`whsec_...`).
4. On the server, in the editor, set `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`, and
   `PLATFORM_FEE_BPS`, the platform's share of each payment in hundredths of a percent (`250` is
   2.5%; `0` takes nothing). Leave `STRIPE_API_URL` empty: it is for the stand-in that tests use.
   Then start the API and the web server again, so that both read them:

```bash
cd /opt/booking-platform && nano .env   # set the payment settings
docker compose up -d --wait --no-build api web
curl -fsS https://example.com/api/ready
```

5. As a business owner, connect Stripe from the settings, and finish Stripe's onboarding with its
   test details. Book a tour on the public page, and pay with the card `4242 4242 4242 4242`. The
   booking shows as paid in the dashboard; cancel it, and it shows as refunded.

Three things that went wrong the first time, with Stripe's own test mode (see
[TESTING.md](TESTING.md#stripe-test-mode-by-hand)):

- **Stripe may refuse to create the account.** The API creates Connect accounts with Stripe's v1
  call. A Stripe account answers it only after "Accounts v1 support" is switched on in its dashboard,
  and the setting can take minutes to apply. Until then connecting fails with Stripe's own message.
- **The key, the webhook and the CLI must come from the same sandbox.** The secret key
  (`STRIPE_SECRET_KEY`), the webhook endpoint's signing secret (`STRIPE_WEBHOOK_SECRET`) and, when
  testing on a computer, the account the Stripe CLI is signed in to (`stripe listen`) have to be one
  and the same sandbox. With a key from one and a secret from another, events do not verify, or
  arrive for accounts the site does not know and are only logged.
- **Stripe's minimum charge depends on the business's country.** A price that is under it makes
  Stripe refuse the checkout, for example AED 2.00 (about $0.54) for a business in the United Arab
  Emirates. The API asks for payment from 50 cents up, so a business in such a country has to charge
  more; its visitors are told that the business cannot take payment right now.

## Not covered yet

Nothing alerts you when a backup or the site fails: look at `/home/deploy/backup.log` and open the
site. There is also no password reset.
