<div align="center" width="100%">
    <img src="docs/logo.svg" width="128" alt="Desktop Ultra logo" />
</div>

# Desktop Ultra

**Your Linux server, with a real desktop in your browser.**

Open a web page and you get windows, a Dock, your files, a terminal and every
tool you need to run your server. Click, drag and drop, just like on your own
computer. No commands to remember.

It is one small program, with no database. You sign in with your server's own
Linux accounts, and it uses about 25 MB of memory.

<a target="_blank" href="https://github.com/Zayddan/desktop-ultra/releases/latest"><img src="https://img.shields.io/github/v/release/Zayddan/desktop-ultra?label=release" /></a> <a target="_blank" href="https://github.com/Zayddan/desktop-ultra"><img src="https://img.shields.io/github/stars/Zayddan/desktop-ultra?style=flat" /></a> <a target="_blank" href="https://github.com/Zayddan/desktop-ultra/commits/main"><img src="https://img.shields.io/github/last-commit/Zayddan/desktop-ultra" /></a> <a target="_blank" href="LICENSE"><img src="https://img.shields.io/github/license/Zayddan/desktop-ultra" /></a>

<img src="docs/screenshots/demo.webp" width="800" alt="Desktop Ultra in use: opening Containers, updating a Compose project in one click, then running a command in the Terminal" />

## Why You Will Like It

- **It feels like a computer.** Windows, a Dock, a menu bar, drag and drop.
  You already know how to use it.
- **It is safe.** You sign in with your Linux account, and you can only do
  what that account can do. Admin tasks go through `sudo` and ask for your
  password first.
- **It is light.** One file under 20 MB, about 25 MB of memory. Nothing else
  to install.
- **You don't lose your work.** Reload the page, or come back from another
  computer: your windows and your unsaved text are still there. A reload even
  keeps your terminals running.

## What You Can Do

**Every day**

- **Files**: drag and drop, uploads, zip archives and a Trash. Your home folder is the desktop.
- **Terminal**, **text editor**, and a full code editor if you want one.

**Run your server**

- **Services** and **Logs**: start, stop, create and edit systemd services, and watch their logs live.
- **Scheduled Tasks**: run a command every night, every week or when you want. See its result and its log, and get an alert when it fails. Your cron jobs are listed too.
- **Software Update** and **Packages**: install updates and software with apt or dnf, no command to type.
- **Activity**, **Disks**, **Network**, **Users & Groups**, with desktop widgets for them.
- See the **CPU and GPU temperature**, and get an alert when the server overheats.
- See **what fills a disk**, folder by folder, and get an alert **before a drive fails**.
- **Mount drives** and connect to **network shares** (SMB, NFS), at startup too.
- Check your **RAID, ZFS and Btrfs** at a glance: failed drives, errors and rebuilds, with alerts.
- Open or close ports in the **firewall** (ufw, firewalld).

**Docker**

- **Containers**, images, volumes, networks and **Compose** projects.
- Edit `compose.yaml` and `.env`, with mistakes shown as you type.
- Read the logs of a whole stack, or one service at a time.
- See when newer images are out, and update one stack, or everything, in one click.
- An update went wrong? **Go back** to the previous version.

**Stay informed**

- A week of **activity history**.
- **Alerts** you choose (CPU, temperature, disks, services, tasks, containers, updates), sent to Slack, Discord, ntfy or any webhook, even when no one is signed in.
- A record of **who signed in** (SSH too) and **what was done** with admin rights.

**Make it yours**

- Use it **on your phone** too: apps fill the screen, and the Terminal has the keys your phone's keyboard lacks.
- Sign in with a **passkey**, a one-time link from SSH, or your password (if SSH accepts passwords).
- Light and dark themes, your own accent color and wallpapers.
- In **English** and **French**.
- Community **apps**, each one in its own sandbox. You can write your own too.

## Try It

Run this on your server:

```bash
curl -fsSL https://github.com/Zayddan/desktop-ultra/releases/latest/download/install.sh | sudo sh
```

The installer asks one question: how you will reach Desktop Ultra (directly,
or through a reverse proxy). Then it prints the address, `https://your-server:8443`
by default. Open it, sign in with your Linux account, and you're done. You can
change everything later in the Settings app.

New here? The [user guide](docs/guide.md) shows you around.

What you need:

- Platform
  - ✅ Major Linux distros with systemd: Debian 10+, Ubuntu 20.04+, Fedora, RHEL, AlmaLinux, Rocky 8+ etc.
  - ❌ Windows / macOS
  - ❌ Inside a container (it manages the host itself)
- Architecture
  - ✅ amd64 (x86_64)
  - ✅ arm64 (aarch64)
- Resources
  - About 25 MB of memory and almost no CPU when no one is signed in, plus about 35 MB for each person signed in
  - A single file under 20 MB: no database, nothing else to install, and a week of history fits in 400 KB

> [!TIP]
> Don't put the sign-in page on the open Internet. Reach it through a **VPN**
> (WireGuard, Tailscale…), or at least a reverse proxy with a real certificate.

### Advanced Installation

Prefer a package? Each release has a `.deb` and an `.rpm`
([how to install them](docs/install.md#as-a-package)).

Reverse proxies, VPN, certificates, backups, troubleshooting and every setting:
[docs/install.md](docs/install.md).

## How to Update

When a new version is out, the Software Update app installs it in one click.
You can also update from the command line:

```bash
sudo desktop-ultra update
```

If a new version causes a problem, you can
[go back to the one before](docs/install.md#going-back-to-an-earlier-version).

To uninstall, run `sudo /usr/local/share/desktop-ultra/uninstall.sh` (or remove
the package). Your settings and data go too: see [what stays](docs/install.md#uninstall).

## More Screenshots

The desktop, with Files, Activity and widgets:

<img src="docs/screenshots/desktop.webp" width="512" alt="The Desktop Ultra desktop: Files, Activity and widgets" />

Light mode, with a Compose project:

<img src="docs/screenshots/containers.webp" width="512" alt="The Containers app editing a compose.yaml" />

Services and their live logs:

<img src="docs/screenshots/services.webp" width="512" alt="The Services app with a service's status and journal" />

Sign-in:

<img src="docs/screenshots/login.webp" width="400" alt="The sign-in screen" />

## Why I Made It

- You shouldn't need a terminal for everything on a server, or a control
  panel that hides what it does.
- Cockpit and Webmin are great, but they don't feel like a computer.
- Everything should run as the person signed in, with Linux's own
  permissions, not as an all-powerful web user.

If you like the project, a star helps a lot.

## How AI Is Used

AI has been used extensively in writing the code for Desktop Ultra. The project direction, architecture, technical decisions, and feature requirements are mine. I decide what gets built and how it should work, review the generated code, and test new versions on my own server.

I personally sign every release.

Automated tests run before each release. However, Desktop Ultra has not yet undergone an independent security review.

I believe transparency about AI-assisted development and the project's current limitations is important, especially for software that interacts directly with the host system.

## Help and Ideas

Found a bug or have an idea? Open an
[issue](https://github.com/Zayddan/desktop-ultra/issues).

## Contributing

- [Contributing guide](CONTRIBUTING.md): how to set up, how it works, how releases are made
- [Writing an app](docs/apps.md), with
  [example apps](https://github.com/Zayddan/desktop-ultra-examples) to start
  from, and the [community catalog](https://github.com/Zayddan/desktop-ultra-apps)

## License

[GPL-3.0](LICENSE), copyright © 2026 Zayddan and contributors. Apps are separate works: their authors choose their own license.
