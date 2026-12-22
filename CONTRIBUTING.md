# Contributing

Issues and pull requests are welcome. For a bigger change, open an issue first
so we can agree on the approach.

- **Writing an app?** You don't need to touch this repository: read the
  [app guide](docs/apps.md), then publish it in the
  [community catalog](https://github.com/Zayddan/desktop-ultra-apps).
- **Designing an app or a window?** Follow [docs/design.md](docs/design.md).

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
`docker build --target test .`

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
   GitHub release with `desktop-ultra-linux-amd64.tar.gz`,
   `desktop-ultra-linux-arm64.tar.gz`, `install.sh` and `SHA256SUMS`.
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
docs/                  installation guide, app developer guide, design rules, logo, screenshots
docker/                entrypoint and systemd units of the dev container
Dockerfile             web + Go build (cgo/PAM), release, demo, dev
compose.yaml           dev environment (docker compose up --watch)
scripts/               install / uninstall, signing a release
.github/workflows/     tests, and releases built from v* tags
```

## Roadmap

- [x] PAM sign-in, lock screen, desktop = home, menu bar, Dock
- [x] File manager (browse, drag-and-drop upload, download a file or a folder
      as a zip, copy/cut/paste, rename, delete)
- [x] Terminal (xterm.js, login shell, resizing)
- [x] Text editor
- [x] Preview: images (zoom, ← →), video, audio, PDF
- [x] Full code editor: the Code app (code-server, installed separately)
- [x] systemd services
- [x] System monitor (CPU, memory, processes)
- [x] Logs (journalctl)
- [x] Administrative access through sudo (the Cockpit model), NOPASSWD included
- [x] Sign-in for SSH key accounts (`desktop-ultra login`)
- [x] Passkeys (WebAuthn)
- [x] Users and groups (create, password, disable, administrators, groups)
- [x] Network (interfaces, traffic, open ports, firewall, host name)
- [x] Disks (space used, devices)
- [x] Desktop Ultra's settings in the app (reverse proxy, port, certificate),
      with automatic rollback when something goes wrong
- [x] The Apps app and a customizable Dock; added apps (isolated interface +
      server program, catalog, developer CLI)
- [x] Files: sidebar sections, folder colors and icons
- [x] Settings: theme, accent color, your own wallpapers, Dock, clock
- [x] Desktop widgets (clock, calendar, system, storage, network, services,
      containers, note); installed apps can provide their own
- [x] Software updates (check, install all or some, restart) and packages
      (search, install, remove, with a preview of the dependencies), with apt
      or dnf, in a systemd unit that survives closing the tab
- [x] Docker containers: state, live CPU and memory, start/stop, logs, a shell
      inside, images (pull) and volumes; Compose projects (create, edit the
      compose file with live checking, deploy); new containers from an image;
      without the docker group, through administrative access
- [x] Trash, image thumbnails, search, light/dark theme
- [x] English and French; apps can translate themselves
- [ ] Several people signed in at the same time:
  - [ ] See who else is connected, and since when
  - [x] No silent overwrite: warn when a file changed on disk since it was
        opened, before saving over it
  - [ ] A warning when a file is already open or being edited by someone else
  - [ ] The same checks for settings, services and Compose projects changed
        from two sessions
- [ ] .deb / .rpm packages
