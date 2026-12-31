# Contributing

Issues and pull requests are welcome. For a bigger change, open an issue first
so we can agree on the approach.

- **Writing an app?** You don't need to touch this repository: read the
  [app guide](docs/apps.md), then publish it in the
  [community catalog](https://github.com/Zayddan/desktop-ultra-apps).
- **Designing an app or a window?** Follow [docs/design.md](docs/design.md).
- **Looking for security problems?** Start with [docs/security.md](docs/security.md).

## The rights on your contribution

You keep the rights on what you write. Before a pull request is merged, you
give the maintainer a license on it, who may then also offer Desktop Ultra
under another license than the GPL-3.0, a commercial one included.

Read the [contributor license agreement](CLA.md), then accept it with the comment it
gives, once per pull request. Translations need it too. Issues, ideas and apps
for the catalog don't.

## Architecture

```
Browser (SolidJS 2: desktop, windows, apps)
        │  HTTPS + WebSocket, port 8443
        ▼
desktop-ultra (daemon, root)
  ├─ PAM authentication (/etc/pam.d/desktop-ultra)
  ├─ sessions (HttpOnly, SameSite=Strict cookie)
  └─ proxies each session to its worker  ──►  private Unix socket
                                                     │
                                 desktop-ultra session  (root, PAM session)
                                                     │
                                                     ▼
                                 desktop-ultra worker  (the user's uid/gid)
                                   ├─ files, terminal (PTY + login shell)
                                   ├─ services, logs, containers, packages…
                                   └─ installed apps and their backends
```

The daemon **never** reads or writes files on a user's behalf. Each session
has its own worker process, started with the user's uid, gid and groups, so
normal Unix permissions apply: a user sees exactly what they could see over
SSH.

The daemon creates the worker's socket in a root-only folder and hands it to
the worker as a file descriptor: nobody else can connect to it.

Between the two, a small root process (`desktop-ultra session`) opens the PAM
session, starts the worker and closes the session when the worker ends. Session
modules (pam_systemd, pam_loginuid, pam_limits) act on the process that calls
them, so this can't happen in the daemon itself.

## Docker: to develop and build, not for production

Development and builds all go through Docker, and work the same way on macOS,
Windows and Linux. The only requirement is Docker Desktop (or Docker Engine
with buildx).

In production, Desktop Ultra runs **natively** on the server, under systemd:
it has to see the host's real accounts, files and shells, not a container's.

### Develop

```sh
docker compose up --watch
```

Then open http://localhost:5173 and sign in with **demo / demo**.

- `web`: Vite with hot reload. Changes in `web/src` sync instantly.
- `backend`: the real daemon, run from source in Debian with **systemd as
  PID 1**, with real PAM, per-user workers, terminals and sudo. A change in
  `cmd/` or `internal/` rebuilds and restarts it (a few seconds).
  - The `demo` account is in the `sudo` group: its password (`demo`) unlocks
    administrative access.
  - The `keyuser` account has no password and `NOPASSWD` sudo, like an SSH
    key account. To get a sign-in link:
    `docker compose exec -u keyuser backend desktop-ultra login -url http://localhost:5173`
  - To try passkeys, open http://localhost:5173 (not 127.0.0.1: passkeys
    refuse IP addresses).
  - Two demo services feed Services and Logs: `demo-heartbeat` writes to the
    journal every 5 s, with a warning now and then, and `demo-broken` fails at
    start.
  - A Docker engine of its own runs inside, with a demo Compose project, for
    the Containers app.
  - Running systemd in a container needs `privileged` mode: development only.
- A dependency change (`go.mod`, `package.json`) rebuilds the image.

Open a shell in the dev server with `docker compose exec backend bash`.
Run the tests (vet and unit tests, on Linux with cgo) with
`docker build --target test .`, and those of the frontend with `npm test` in
`web/` (the frontend build runs them too).

Files saved by an older version must stay readable: settings, alerts, passkeys,
preferences. The `compat_test.go` files and `web/test/saved.test.mjs` hold what
older versions wrote. When you change a saved format, add the old form there.

What changes from one distribution to another (the installer, the packages, updating from
the latest release, signing in, sudo, services, the journal, packages, tasks)
is tested on Debian, Ubuntu, Fedora and AlmaLinux, each in a container with
its own systemd. It runs on every pull request and before each release; here:

```sh
docker buildx build --target release --build-arg VERSION=0.0.0-test --output release .
docker buildx build --target packages --build-arg VERSION=0.0.0-test --output release .
scripts/test-distros.sh release              # all of them
scripts/test-distros.sh release debian:13    # one
```

### Build a release

```sh
# for your machine's architecture
docker buildx build --target release --output release .

# for a given server (from an Apple Silicon Mac, for example)
docker buildx build --platform linux/amd64 --target release --output release .
docker buildx build --platform linux/arm64 --target release --output release-arm64 .
```

The `release/` folder holds everything needed to install: `desktop-ultra`,
`install.sh`, `uninstall.sh` and `packaging/`. Copy it to a server and run
`sudo ./install.sh` there to install that build.

`--target packages` makes the same build as a `.deb` and an `.rpm` (their
contents and scripts are in `scripts/package/`). Give it a version:
`--build-arg VERSION=0.9.0`.

### Publish a version

Releases are signed with [minisign](https://jedisct1.github.io/minisign/).
Servers refuse an update whose `SHA256SUMS` isn't signed by the key built
into them, so someone who takes over the GitHub account still can't push one.
The signing key never goes to GitHub: it is kept in a password manager and
used on the maintainer's machine.

**Once, before the first release:** create the key pair, with a password.

```sh
minisign -G -E -f -p internal/selfupdate/minisign.pub -s desktop-ultra.key
```

`-E` makes an Ed25519 key, the kind servers check. minisign 2 otherwise makes
an SLH-DSA key, which Desktop Ultra and the minisign of most distributions
can't read: the tests, the Release workflow and `scripts/sign-release.sh`
refuse it.

Commit `internal/selfupdate/minisign.pub`. Store `desktop-ultra.key` and its
password in a password manager, then delete the file. Until the public key
is committed, the Release workflow stops and builds refuse every update.

**For each version:**

1. Push a tag: `git tag v0.2.0 && git push origin v0.2.0`. The **Release**
   workflow builds amd64 and arm64 (on AlmaLinux 8, so the binary runs on
   glibc 2.28 and later: Debian 10+, Ubuntu 20.04+, RHEL 8+) and drafts a
   GitHub release with, for each, `desktop-ultra-linux-<arch>.tar.gz`, `.deb`
   and `.rpm`, then `install.sh` and `SHA256SUMS`.
2. Run `scripts/sign-release.sh v0.2.0` and paste the secret key when asked
   (or set `MINISIGN_KEY` to a key file). It checks the draft's files against
   `SHA256SUMS`, signs it for that version, checks the signature with
   `minisign.pub`, uploads `SHA256SUMS.minisig` and publishes the release.
   It needs `gh` and `minisign` (`brew install minisign`,
   `winget install jedisct1.minisign`).

A tag such as `v0.2.0-rc.1` makes a pre-release, which servers don't pick up
as the latest version.

To change keys, add the new public key to `minisign.pub` below the old one
(the last one is the key `install.sh` checks),
release with the new key, and remove the old one a few versions later.

### Try it without installing anything

```sh
docker build --target demo -t desktop-ultra:demo .
docker run --rm -p 8443:8443 desktop-ultra:demo   # https://localhost:8443, demo / demo
```

### Without Docker

To build directly on a Linux machine, you need Go ≥ 1.26, Node ≥ 22.12, gcc
and the PAM headers (`libpam0g-dev` or `pam-devel`):

```sh
(cd web && npm ci && npm run build)
CGO_ENABLED=1 go build -trimpath -o release/desktop-ultra ./cmd/desktop-ultra
```

There is also a `-dev` mode (`go run ./cmd/desktop-ultra -dev`): no PAM,
everything runs as your account, on 127.0.0.1 only. **Never expose it.**

### Frontend

The frontend uses Solid 2.0 (`solid-js` + `@solidjs/web`). Things to know:

- Setters apply on the next microtask: don't read a signal right after
  setting it, compute the value locally.
- Stores change through a "draft" setter: `setStore(s => { s.x = 1 })`.
- `createEffect(compute, apply)` takes two arguments.
- `onSettled` replaces `onMount`; it can return a cleanup function.
- `class={{...}}` / `class={[...]}` replace `classList`.

The full reference is in `web/node_modules/solid-js/CHEATSHEET.md`. Every app
follows the design rules in [docs/design.md](docs/design.md).

### Translations

Every text the interface shows comes from `web/src/locales/<language>.json`
through `t("section.key", { values })`: never write a sentence in a component.
`en.json` is the reference, and the text used when a translation is missing.
`node scripts/check-locales.mjs` (run by the build) checks that every key used
exists, that every language has every text, and that they use the same
`{values}`.

- A plural is an object, `{ "one": "...", "other": "..." }`, chosen by
  `count`: never name a key `other` anywhere else.
- The backend doesn't write sentences for the interface: an error carries a
  code and values (`badCode` in the worker, shown as `errors.<code>`), and so
  do alerts (`alertText.<code>`) and the actions in the audit log
  (`auditAction.<code>`). The English text stays next to the code, for the
  logs and for older interfaces.
- Webhook messages are written by the server, in the language of whoever set
  the webhook up: their texts are in `internal/monitor/lang.go`.
- Commands, file contents and what other programs print (systemd, Docker,
  apt) stay as they are.

To add a language: copy `en.json` to `<code>.json` and translate it, then
add it to `Locale`, `LOCALES` and `loaders` in `web/src/i18n.ts`, and to
`internal/monitor/lang.go` for webhooks.

## Layout

```
cmd/desktop-ultra/     entry point (daemon, "login", "unlock", "update", "session", "worker", "admin", "app")
internal/auth/         PAM (cgo)
internal/server/       sign-in, sign-in links, passkeys, sessions, proxy, TLS, rate limiting
internal/loginlink/    the "desktop-ultra login" and "unlock" commands (over SSH)
internal/spawn/        PAM session, starting workers, dropping privileges
internal/worker/       file, terminal and system APIs (runs as the user)
internal/sysmgr/       services, journal, processes, accounts, network, disks, packages
internal/docker/       Docker Engine API, Compose projects, new containers
internal/config/       settings (/etc/desktop-ultra/config.json), confirmation and rollback
internal/apps/         added apps: manifest, installation, developer CLI (app new/check/pack)
internal/admin/        the root process started through sudo (administrative access)
internal/selfupdate/   updating Desktop Ultra from GitHub releases
internal/sysuser/      account lookup (NSS, shell)
web/                   SolidJS 2 frontend (embedded in the binary)
packaging/             systemd unit, PAM files, nginx/Caddy/Traefik examples (proxy/)
docs/                  user guide, installation guide, app developer guide, design rules, logo, screenshots
docker/                entrypoint and systemd units of the dev container; distros/: the test of each distribution
Dockerfile             web + Go build (cgo/PAM), release, demo, dev
compose.yaml           dev environment (docker compose up --watch)
scripts/               install / uninstall, testing the distributions, signing a release; package/: the .deb and .rpm
.github/workflows/     tests, and releases built from v* tags
```

## Roadmap

What Desktop Ultra already does is in the [README](README.md#what-you-can-do).
This is the plan up to 1.0, for one person looking after their own server. It
has no dates and may change: open an issue to discuss it.

A feature goes in the core only when an app can't do it. The rest is better as
an app for the [catalog](https://github.com/Zayddan/desktop-ultra-apps).

### 0.6: Safer Apps, Nothing Lost

- [x] An app's program runs in a sandbox, kept to its own data unless it asks
      for more
- [x] Container updates: one container, one project or everything
- [x] Project logs and `.env` in Containers
- [x] Windows, unsaved text and terminals come back after a reload; a running
      command goes on until it finishes

### 0.7: Storage

- [x] Drive health (SMART), with an alert before a drive fails
- [x] CPU and GPU temperature in Activity, with an overheating alert
- [x] RAID, ZFS and Btrfs: state and errors, with alerts
- [x] Mount and unmount drives, at startup too
- [x] Connect to network shares (SMB, NFS)

### 0.8: Everyday Care, and Smartphones

- [x] Smartphone compatibility:
  - [x] Apps fill the screen, with a simple way to switch between them
  - [x] Touch: larger targets, long press for the context menu
  - [x] A Terminal with the keys a phone keyboard lacks (Esc, Tab, Ctrl,
        arrows)
  - [x] Add to the home screen, like an app
- [x] Scheduled Tasks, built in: cron jobs and systemd timers in one list, with
      their last result, their log and an alert when one fails. Replaces the
      Cron Jobs app
- [x] Create and edit a systemd service, checked before it is saved
- [x] Go back to the previous image when a container update goes wrong

### 0.9: Ready for Everyone

- [x] .deb and .rpm packages
- [x] Every release tested on Debian, Ubuntu, Fedora and AlmaLinux, updates
      from the previous version included
- [x] Everything reachable with the keyboard and readable by a screen reader
- [ ] A security review by someone outside the project
- [x] The app API settled, with what 1.0 will keep

### 1.0: Stable

No new features: fixes from 0.9, then a promise.

- [x] Settings and apps made for 1.0 keep working in every 1.x
- [ ] No known bug that loses data or locks you out
- [x] Guides complete: installing, updating, going back, writing an app

### After 1.0

- [ ] Several people on the same server: who is connected, a warning when
      someone else is editing the same file, service or project
- [ ] Rules set by an administrator, such as which apps can be installed
