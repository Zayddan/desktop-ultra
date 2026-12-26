# Installing and running Desktop Ultra

The short version is in the [README](../README.md#try-it). This page
covers the details: updates, how Desktop Ultra is reached, settings, signing
in and security.

One command, on a Linux server with systemd (amd64 or arm64):

```sh
curl -fsSL https://github.com/Zayddan/desktop-ultra/releases/latest/download/install.sh | sudo sh
```

The installer downloads the latest release, checks it against `SHA256SUMS`,
then asks how Desktop Ultra is reached:

1. **Directly**, over HTTPS with a self-signed certificate (testing, local
   network).
2. **Through a reverse proxy on this server** (nginx, Caddy…), with a domain
   name. Recommended.
3. **Through a reverse proxy in a Docker container** (Nginx Proxy Manager,
   Traefik…).

and on which port (8443 by default). It installs the binary,
`/etc/pam.d/desktop-ultra` (the Debian, RHEL or generic variant, detected
automatically) and the systemd unit, then starts the service. Every answer can
be changed later in the **Settings** app.

Without a terminal (cloud-init, Ansible…), or to skip the questions, set the
answers in advance: `DU_YES=1` takes the defaults, and `DU_PUBLIC_URL`,
`DU_PROXY=docker`, `DU_PORT` and `DU_VERSION` (a given version instead of
the latest) choose the rest:

```sh
curl -fsSL https://github.com/Zayddan/desktop-ultra/releases/latest/download/install.sh \
  | sudo DU_PUBLIC_URL=https://desktop.example.com sh
```

The installer also takes a local build: `sudo ./install.sh` in a `release/`
folder, or `sudo ./install.sh path/to/desktop-ultra`.

### As a package

Each release also has a `.deb` (Debian, Ubuntu) and an `.rpm` (Fedora, RHEL,
AlmaLinux, Rocky). On arm64, replace `amd64` with `arm64`.

```sh
# Debian, Ubuntu
curl -fLO https://github.com/Zayddan/desktop-ultra/releases/latest/download/desktop-ultra-linux-amd64.deb
sudo apt install ./desktop-ultra-linux-amd64.deb

# Fedora, RHEL, AlmaLinux, Rocky
sudo dnf install https://github.com/Zayddan/desktop-ultra/releases/latest/download/desktop-ultra-linux-amd64.rpm
```

It asks nothing and starts on port 8443, with a self-signed certificate; the
rest is in the **Settings** app. Unlike the installer, it doesn't touch the
firewall: open the port yourself if there is one
(`sudo ufw allow 8443/tcp`, or `sudo firewall-cmd --permanent --add-port=8443/tcp`
then `sudo firewall-cmd --reload`).

Over an installation made with the installer, the package takes its place and
keeps the settings and data. Updates come from **Software Update** or
`sudo desktop-ultra update`, like below, not from `apt upgrade` or
`dnf upgrade`: there is no package repository.

## Updates

- **Software Update** shows Desktop Ultra above the system packages, with an
  *Update to …* button when a new version is out (it checks GitHub at most
  every six hours). The update runs as root in its own systemd unit, then
  Desktop Ultra restarts and the page reloads.
- From a shell: `sudo desktop-ultra update` (`-check` only looks,
  `-version 0.2.0` installs a given version, `-y` doesn't ask).
- Running the install command again does the same.

An update keeps `/etc/desktop-ultra/config.json`, the PAM file (it only adds
the session lines if a file from an older version lacks them) and the data
in `/var/lib/desktop-ultra`. Before replacing anything, it checks that the
release is signed by the Desktop Ultra key built into the installed version
([minisign](https://jedisct1.github.io/minisign/)), then the download's
SHA-256. The first install trusts the download from GitHub; with `minisign`
installed on the server, the installer checks the signature too.

## Uninstall

If you installed the package: `sudo apt remove desktop-ultra` (`apt purge` also
removes the settings and data), or `sudo dnf remove desktop-ultra`. Otherwise:

```sh
sudo /usr/local/share/desktop-ultra/uninstall.sh
```

This stops the service and removes the binary, the systemd unit, the PAM file
and `/usr/local/share/desktop-ultra`, and closes the firewall ports the
installer opened. Your settings (`/etc/desktop-ultra`) and data
(`/var/lib/desktop-ultra`: certificate, passkeys, a week of activity
history, the audit trail) are kept, so reinstalling
picks up where you left off. To remove them too:

```sh
sudo /usr/local/share/desktop-ultra/uninstall.sh --purge
```

Each user's own files stay in their home folder: preferences in
`~/.config/desktop-ultra` and apps in `~/.local/share/desktop-ultra`. Delete
them by hand if you no longer want them. Programs installed separately, such
as code-server, are not touched. Scheduled tasks keep running: they are systemd
timers named `desktop-ultra-task-…`, in `/etc/systemd/system`.

## Where to expose it

Desktop Ultra gives whoever signs in a lot of power over the server. The less
of the Internet can reach its sign-in page, the better:

1. **Best: only through a VPN** (WireGuard, Tailscale, NetBird…). Nobody
   outside your VPN even sees the sign-in page.
2. **Recommended otherwise: behind a reverse proxy**, with a domain name and a
   real certificate.
3. **Direct access**, for testing or a local network.

### Best: only through a VPN

Install with direct access (answer **1** to the installer), then make Desktop
Ultra listen on the server's VPN address only: in the **Settings** app, under
**Listen on**, enter that address (for example `100.64.0.5` with Tailscale or
`10.8.0.1` with WireGuard). It starts even if the VPN comes up after it. The
installer opened port 8443 in the firewall: you can close it again, since
only VPN clients need to reach it.

To also use passkeys, give it a domain name and a trusted certificate inside
the VPN, for instance with a reverse proxy that listens on the VPN address.

### Recommended: behind a reverse proxy, with a domain name

The proxy (nginx, Caddy, Traefik…) handles HTTPS with a real certificate
(Let's Encrypt). That is what **passkeys** need, and only port 443 stays open.

Answer **2** to the installer and give the domain name.

Desktop Ultra then listens over HTTP on `127.0.0.1:8443`, **refuses every
connection that doesn't come from the proxy**, and takes the client's address
from `X-Forwarded-For`: only when the proxy sends it, and only the last entry,
the one the proxy wrote (the rest comes from the client and could be made
up). Every common proxy works without special settings. The session cookie
stays `Secure`. Ready-made configurations are installed in
`/usr/local/share/desktop-ultra/proxy/` (`/usr/share/desktop-ultra/proxy/` with
the package):

- **Caddy** (`Caddyfile`): three lines, automatic certificate.
- **nginx** (`nginx.conf`): with WebSockets (terminal), uploads without a size
  limit and long timeouts. `certbot --nginx` can provide the certificate.

#### A proxy in a Docker container

For Nginx Proxy Manager, Traefik, or nginx or Caddy in a container, answer
**3** to the installer.

- The container can't reach the host's `127.0.0.1`. Desktop Ultra listens on
  the `docker0` bridge instead (`172.17.0.1:8443`) and only accepts Docker
  networks (`-trusted-proxies docker`, that is `172.16.0.0/12`). This is not
  exposed to the Internet.
- From the proxy's container, the host is at the address the installer
  prints, usually `http://172.17.0.1:8443`. You can also use
  `http://host.docker.internal:8443` by adding
  `extra_hosts: ["host.docker.internal:host-gateway"]` to the proxy's compose
  file.
- Depending on the proxy:
  - **Nginx Proxy Manager:** *Hosts → Proxy Hosts → Add Proxy Host*, your
    domain, *Scheme* `http`, *Forward Hostname / IP* `172.17.0.1`,
    *Forward Port* `8443`, check **Websockets Support**; *SSL* tab: a new
    Let's Encrypt certificate, *Force SSL*. In the *Advanced* tab, for big
    files and terminals left open:
    `client_max_body_size 0; proxy_read_timeout 1h; proxy_send_timeout 1h;`
  - **Traefik:** `traefik.yml` (file provider).
  - **nginx:** `nginx-docker.conf`. **Caddy:** `Caddyfile`.
- With ufw, the installer allows Docker networks on that port; with
  firewalld, check that the `docker0` interface is in a zone that allows it.
- At boot, Desktop Ultra may start before Docker: it listens on `172.17.0.1`
  anyway (`IP_FREEBIND`).
- If the proxy's network is outside `172.16.0.0/12` (Docker moves to
  `192.168.x` when it has many networks), the journal says so ("refused a
  connection from … not a trusted proxy"): add that network to the trusted
  proxies in the **Settings** app.

The installer writes these settings to `/etc/desktop-ultra/config.json`;
afterwards, everything is changed from the **Settings** app (see below).

### Direct access (testing, local network)

Answer **1** to the installer. The service listens over HTTPS on port 8443
(or the port you chose), which the installer opens in firewalld or ufw. On
first start, a self-signed
certificate is generated in `/var/lib/desktop-ultra/tls`, and its SHA-256
fingerprint is printed in `journalctl -u desktop-ultra`. Set your own
certificate in the **Settings** app. Passkeys don't work with an IP address
or a self-signed certificate; sign-in links (`desktop-ultra login`) work
everywhere.

## The Code app (code-server)

The **Code** app opens a full code editor in a desktop window: extensions,
Git, debugging, an integrated terminal. It relies on
[code-server](https://github.com/coder/code-server), an open-source project
that isn't bundled with Desktop Ultra.

When code-server isn't installed, the app offers to install it in a Terminal,
either:
- for yourself only, in `~/.local`, without administrative rights;
- for the whole server, as a .deb or .rpm package (asks for sudo).

Desktop Ultra finds it in `PATH`, in `~/.local` or in `/usr/lib/code-server`.

How it works:
- Each session starts its own instance, as the user, the first time it's
  needed. It stops with the session.
- code-server listens on a private Unix socket (folder 0700, socket 0600) with
  `--auth none`: it can only be reached through the session's worker, under
  `/code/`. The desktop session is its authentication.
- No extra port and no proxy settings: `/code/` goes through the same address
  as the desktop.
- Ports of dev servers started in Code are reachable at `/code/proxy/<port>/`.
  Those pages are sandboxed: they can't use your session (anything on the
  server can listen on a local port, another user's program too), and
  cookies and local storage don't work in them.
- To open a folder: right-click it in Files or on the desktop, then "Open in
  Code".

Code runs in the same web origin as the desktop. An editor extension runs as
the user on the server anyway: install only extensions you trust.

## Settings

Desktop Ultra's own settings are changed from the desktop, in **Settings →
Server**:
- direct access or behind a reverse proxy;
- public address and where the proxy runs (same server, Docker or another
  machine);
- port and certificate;
- idle timeout, sign-in links, root sign-in;
- the app catalog.

For a proxy, the app generates the configuration to copy for Nginx Proxy
Manager, nginx, Caddy or Traefik.

Applying needs administrative access. The settings are written to
`/etc/desktop-ultra/config.json` and the service restarts; every session
closes. Sign in again and **confirm within 3 minutes**. Without confirmation,
or if the service doesn't start with the new settings, the previous ones come
back on their own: a mistake doesn't lock you out.

The file can also be edited by hand (then `systemctl restart desktop-ultra`).
Command-line options (`-listen`, `-public-url`, `-behind-proxy`,
`-trusted-proxies`, `-tls-cert`/`-tls-key`, `-idle-timeout`, `-allow-root`,
`-link-socket`, `-app-catalog`) take precedence over the file: a setting fixed
that way in the systemd unit shows as locked in the app.

Running the installer again keeps the file (binary update only), unless
`DU_RECONFIGURE=1` or other `DU_*` variables are set.

## Drives and network shares

In **Disks**, an administrator can mount a drive or connect to a network share
(SMB, NFS), now and at every startup:
- startup mounts are lines in `/etc/fstab`. Desktop Ultra only changes the ones
  it added (they carry the `x-desktop-ultra` option), and keeps a copy of the
  file from before its first change in `/etc/fstab.before-desktop-ultra`;
- they always have `nofail`: a missing drive or server doesn't stop the server
  from starting. **Mount** in Disks brings it back later;
- SMB shares need `cifs-utils`, NFS ones `nfs-common` (Debian, Ubuntu) or
  `nfs-utils` (Fedora). The password of an SMB share is kept in
  `/etc/desktop-ultra/shares`, which only root can read.

## Alerts and history

Desktop Ultra keeps watching the server when no one is signed in:
- every minute it records CPU, memory, network and disk activity, kept for 7
  days in `/var/lib/desktop-ultra/history.dat` (about 400 KB): **Activity**
  shows it over the last hour, day or week;
- every 2 minutes it checks for problems, which show in the menu bar.

In **Settings → Alerts**, an administrator chooses what counts as a problem:
- CPU or memory above a threshold for some minutes (90% for 10 minutes by
  default), a disk more than 90% full;
- a processor or graphics card that stays at 90 °C for 5 minutes. Virtual
  machines usually have no sensor; NVIDIA cards need NVIDIA's `nvidia-smi`, or
  the nouveau driver;
- a drive that reports errors, wears out or is about to fail. This needs
  `smartmontools`; drives are read every hour, without waking the ones asleep;
- a RAID array (mdadm), ZFS pool or Btrfs file system that loses a drive or
  finds errors;
- a service or a scheduled task that fails; a container that stops on an error, restarts over and
  over or turns unhealthy (one you stop is left alone); a newer image for a
  running container (off by default: the registry is asked every 6 hours);
- security updates, any update (off by default), a restart needed after an
  update.

Alerts can also go to a webhook: Slack, Discord, [ntfy](https://ntfy.sh)
(push notifications on a phone) or any service that accepts JSON. The server
sends it itself, once per problem, and optionally again when the problem is
resolved. The address is kept with these choices in
`/etc/desktop-ultra/alerts.json` (root, 0600) and never shown again in the app.

With JSON, the message can be written to fit the service (Gotify, Home
Assistant, a ticketing tool), with placeholders the server fills in:

```json
{
  "title": "{{title}}",
  "message": "{{text}}",
  "priority": 8,
  "level": "{{severity}}",
  "alerts": {{alerts}}
}
```

`{{title}}`, `{{text}}`, `{{host}}`, `{{severity}}` (critical, warning,
resolved or info), `{{status}}` (firing, resolved or test), `{{url}}` and
`{{time}}` are text and go between quotes; `{{timestamp}}`, `{{critical}}`,
`{{resolved}}` and `{{alerts}}` are JSON values. Extra headers, one
`Name: value` per line, carry the token a service asks for (JSON and ntfy).

## Signing in

### Passwords follow SSH

An account signs in with its password only if SSH would accept that password
too. On a server where SSH takes keys only (`PasswordAuthentication no`),
passwords are refused here as well, even for accounts that have one for
`sudo`: installing Desktop Ultra doesn't reopen what SSH closed.

- Desktop Ultra asks sshd itself (`sshd -T`), for the account and the
  address signing in: `Match` blocks count, and so does `AuthenticationMethods`
  (a password required together with a key is not enough). Keyboard-interactive
  with PAM counts as a password.
- Without an SSH server, every account with a password can use it.
- If sshd's configuration can't be read, passwords are refused (the reason is
  in the journal).
- Change it in **Settings → Server → Password sign-in**: *Like SSH* (the
  default), *Always*, *Never*. Or with `-password-sign-in ssh|always|never`.
- Passkeys and sign-in links are not affected. Administrative access still
  goes through `sudo`, with its own rules.
- A refused password gets the same answer as a wrong one, as late, and counts
  as a failed attempt: otherwise anyone could find accounts, and how SSH
  treats them, by trying names. The journal says why:
  `login failed for "<user>" … password sign-in refused: …`. On the sign-in
  screen, *Can't sign in?* explains what to do instead.

### Without a password: sign-in links

An account without a password, or one that signs in to SSH with a key only,
signs in through SSH, which has already checked the key:

```sh
ssh me@server desktop-ultra login
# Sign-in link for me (valid 60 seconds, works once):
#   https://server:8443/#login=…
```

- The command talks to the daemon over the local socket
  `/run/desktop-ultra-login.sock`. The daemon identifies the caller through the
  kernel (`SO_PEERCRED`): nobody can ask for a link for someone else.
- The link is valid for 60 seconds and works once. The token is in the
  fragment (`#`), so it never shows up in HTTP logs or `Referer` headers, and
  the page clears it from the address bar.
- The browser asks for confirmation ("Continue as me") before opening the
  session: a link sent by someone else can't sign you in without you noticing.
- The same rules as for a password apply: root and accounts without a shell
  are refused.
- The link's address is the machine's name and the daemon's port by default.
  Change it on the daemon with `-public-url https://desktop.example.com`, or
  on the command with `desktop-ultra login -url https://…` (or the
  `DESKTOP_ULTRA_URL` variable). Through an SSH tunnel:
  `ssh -L 8443:localhost:8443 server`, then
  `desktop-ultra login -url https://localhost:8443`.

### Passkeys

Once signed in (with a password or a link), add a passkey from the logo menu →
"Passkeys…" (it is also offered right after a link sign-in). From then on,
"Passkey" on the sign-in screen is enough: no SSH, no password.

- The private key stays with the user: a password manager (Bitwarden,
  1Password, Proton Pass, iCloud or Google keychain…), a device (Windows Hello,
  Touch ID, Android) or a security key. The server keeps only the public key,
  in `/var/lib/desktop-ultra/passkeys.json` (root, 0600).
- User verification (PIN, fingerprint, face) is required.
- The same rules as a sign-in: an existing account with the same UID, a login
  shell, root refused, and PAM's account stage (an expired account is
  refused).
- **Browser constraint:** a passkey is bound to a domain name. It only works
  when Desktop Ultra is opened through a **domain name** over **HTTPS with a
  trusted certificate** (Let's Encrypt, set in Settings or handled by a
  reverse proxy), or on `localhost`. Not with an IP address, nor with the
  self-signed certificate. See [behind a reverse proxy](#recommended-behind-a-reverse-proxy-with-a-domain-name).

### Administrative access

Everything that needs root (starting a service, reading the whole journal,
ending another user's process) goes through "Unlock Administrative Access".
The user types their password again, and their worker runs
`sudo -k -S -- desktop-ultra admin /var/lib/desktop-ultra`.

- **sudo** decides: only accounts sudoers allows (usually the `sudo` or
  `wheel` group) get access, and sudo logs every use as usual.
- When sudoers allows the account with `NOPASSWD` (common for SSH key
  accounts), the dialog asks for no password: clicking "Unlock" is enough.
- Access lasts until "Lock", sign-out, or 15 minutes without an
  administrative action (looking at the journal or the containers doesn't
  count; following a running update does), for this session only.
- The root process only runs a fixed list of validated operations (systemctl
  actions, reading the journal, signals…). No arbitrary command on the server;
  "Open Shell" in Containers does give a shell inside the container.
- The terminal stays apart: `sudo` typed there still asks for the password,
  even with access unlocked.
- Locking doesn't close the container shells already open.
- Without administrative access, you can already look at the services, your
  own logs and your own processes.

### Who signed in, and what they did

**Logs → Sign-ins** lists who signed in over SSH (read from sshd's journal) and
to Desktop Ultra, for the last 30 days, and the refused attempts grouped by
address with the accounts they tried. **Logs → Admin Actions** lists each use
of administrative access: who unlocked it, and every change made with it
("Restarted nginx.service", "Firewall: allow 443/tcp from anywhere"), with its
error when it failed. Looking (the journal, the containers) isn't recorded.

Both need administrative access to read. Desktop Ultra keeps its part in
`/var/lib/desktop-ultra/audit.log` (root, 0600, about 2 MB at most). It is a
record, not a safeguard: an administrator can edit it like any of root's
files, and sudo's own log stays the reference.

### Security

- `root` is refused by default (`-allow-root` allows it).
- Accounts without a shell (`nologin`, `false`) are refused.
- After 5 failed sign-ins, the IP and the account are blocked for 5 minutes.
  If someone keeps your account blocked, lift it from a shell on the server:
  `desktop-ultra unlock` for your own account, `sudo desktop-ultra unlock <user>`
  for someone else's, or `sudo desktop-ultra unlock` to clear every account and
  address.
- CSRF protection: an `X-Desktop-Ultra` header is required on every request
  that changes something, and the `Origin` of WebSockets is checked.
- Downloaded files are always served as attachments, under a strict CSP.
- An idle session closes after 1 hour (`-idle-timeout`), and any session after
  24 hours. Every 5 minutes, open sessions go through the sign-in checks
  again: disabling or deleting an account in Users & Groups ends its sessions.
- Terminals outlive an expired session: a command still running goes on until
  it finishes, and a terminal waiting for you is kept 12 hours. Sign in again
  to find them. A root shell left at its prompt ends after 2 minutes. Signing
  out kills the worker and all its shells, and so does restarting the service.
- Each sign-in opens a real PAM session, like SSH does: it shows up in
  `loginctl` and `last`, gets the account's limits (`limits.conf`) and its
  own `/run/user/<uid>`, and is closed at sign-out.
- Failed sign-ins are logged to the journal as
  `login failed for "<user>" from <ip>`, for fail2ban or similar.
- Members of the `docker` group control Docker, which amounts to root on the
  server: Containers works for them without administrative access.
- The sign-in screen gives nothing away before you sign in: no host name, no
  version.

## Apps

The **Apps** app lists every app:

- open or hide them;
- keep them in the Dock: drag an app to the Dock, drag an icon to move it,
  pull it out of the Dock to remove it;
- **Built-in** lists the apps that come with Desktop Ultra, what each one is
  for and whether it needs administrative access; hide the ones you don't use.

You can **add apps** written by the community. An added app is an HTML
interface that runs in an isolated window, optionally with a program on the
server. It can also offer itself in **Open With** for some file types.

- **Isolation.** The interface runs in a sandboxed frame, with its own origin.
  It has no access to the session, the API or the desktop. It goes through an
  SDK (`du-app.js`), and the desktop checks every call against the permissions
  declared in its `manifest.json`.
- **Before installing**, you see the list of those permissions. A program an
  app brings (the `backend` permission) is kept to its own data, unless the app
  asks for the whole account (`account`).
- **Where they go.** In `~/.local/share/desktop-ultra/apps`. An app placed by
  root in `/usr/local/share/desktop-ultra/apps` is seen by every account.
- **Where they come from:**
  - **Discover**, which shows the catalog set in Settings → Server
    (`appCatalog`, or `-app-catalog`);
  - an `https://` **address** of a `.tar.gz` archive, with a checked SHA-256;
  - a **folder on the server**.

For developers, the CLI has three commands:

- `desktop-ultra app new <id> [-backend]` creates an app that already works;
- `app check` validates it;
- `app pack` makes the archive, its SHA-256 and the catalog entry.

The full guide is in [docs/apps.md](apps.md).

The community catalog lives in a **separate repository**,
[desktop-ultra-apps](https://github.com/Zayddan/desktop-ultra-apps), the
default catalog. Each app has its own file there, added by its author with a
pull request; the `index.json` servers read is built from them. Its CI checks that each archive matches its entry and the
app's public source code, and that only the app's maintainers can change it.
