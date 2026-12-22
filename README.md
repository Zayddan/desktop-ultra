<div align="center" width="100%">
    <img src="docs/logo.svg" width="128" alt="Desktop Ultra logo" />
</div>

# Desktop Ultra

Desktop Ultra is a desktop in your browser for running a Linux server: files,
terminal, services, containers and updates, in windows you already know how
to use. It's a single binary with no database, signs you in with your
server's own accounts, and uses about 25 MB of memory.

<a target="_blank" href="https://github.com/Zayddan/desktop-ultra/releases/latest"><img src="https://img.shields.io/github/v/release/Zayddan/desktop-ultra?label=release" /></a> <a target="_blank" href="https://github.com/Zayddan/desktop-ultra"><img src="https://img.shields.io/github/stars/Zayddan/desktop-ultra?style=flat" /></a> <a target="_blank" href="https://github.com/Zayddan/desktop-ultra/commits/main"><img src="https://img.shields.io/github/last-commit/Zayddan/desktop-ultra" /></a> <a target="_blank" href="LICENSE"><img src="https://img.shields.io/github/license/Zayddan/desktop-ultra" /></a>

<img src="docs/screenshots/desktop.webp" width="800" alt="The Desktop Ultra desktop: Files, Activity and widgets" />

## Features

- Sign in with your **Linux account**: you see exactly what you could see over SSH
- **Files** with drag and drop, uploads, zip archives and a Trash; your home folder is the desktop
- **Terminal**, **text editor**, and a full code editor if you want one
- **Services** and **Logs**: start, stop and follow systemd services and the journal
- **Containers**: Docker containers, images, volumes and **Compose** projects, with a live-checked editor
- **Software Update** and **Packages** with apt or dnf, no command to type
- **Activity**, **Disks**, **Network**, **Users & Groups**, and desktop widgets for them
- See **what fills a disk**, folder by folder, and open or close ports in the **firewall** (ufw, firewalld)
- A week of **activity history**, and **alerts** you choose (CPU, disks, services, containers, updates) sent to Slack, Discord, ntfy or any webhook, even when no one is signed in
- **Administrative access** through `sudo`, only when you unlock it, and a record of **who signed in** (SSH included) and **what was done** with it
- Sign in with a **passkey**, a one-time link from SSH, or a password where SSH accepts one
- Community **apps**, each in its own sandbox
- Light and dark themes, your own accent color and wallpapers
- In **English** and **French**, alerts included; apps can translate themselves too

## How to Install

```bash
curl -fsSL https://github.com/Zayddan/desktop-ultra/releases/latest/download/install.sh | sudo sh
```

The installer asks how you will reach Desktop Ultra (directly, or through a
reverse proxy), then prints its address, `https://your-server:8443` by
default. Open it and sign in with your Linux account. Everything can be
changed later in the Settings app.

Requirements:

- Platform
  - ✅ Major Linux distros with systemd: Debian 10+, Ubuntu 20.04+, Fedora, RHEL, AlmaLinux, Rocky 8+ etc.
  - ❌ Windows / macOS
  - ❌ Inside a container (it manages the host itself)
- Architecture
  - ✅ amd64 (x86_64)
  - ✅ arm64 (aarch64)
- Resources
  - About 25 MB of memory and next to no CPU when no one is signed in, plus about 35 MB for each person signed in
  - A single binary under 20 MB: no database, no runtime to install, and a week of history fits in 400 KB

> [!TIP]
> Keep the sign-in page off the open Internet: reach it through a **VPN**
> (WireGuard, Tailscale…), or at least a reverse proxy with a real certificate.

### Advanced Installation

Reverse proxies, VPN, certificates and every setting:
[docs/install.md](docs/install.md).

## How to Update

When a new version is available, the Software Update app lets you install it
in one click. You can also update from the command line:

```bash
sudo desktop-ultra update
```

To uninstall, run `sudo /usr/local/share/desktop-ultra/uninstall.sh` (your
settings and data are kept; see [docs/install.md](docs/install.md#uninstall)).

## More Screenshots

Light mode, with a Compose project:

<img src="docs/screenshots/containers.webp" width="512" alt="The Containers app editing a compose.yaml" />

Services and their live logs:

<img src="docs/screenshots/services.webp" width="512" alt="The Services app with a service's status and journal" />

Sign-in:

<img src="docs/screenshots/login.webp" width="400" alt="The sign-in screen" />

## Motivation

- A server shouldn't need a terminal for everything, nor a control panel that
  hides what it does.
- Cockpit and Webmin are great, but they don't feel like a computer.
- Everything should run as the person signed in, with Linux's own permissions,
  not as an all-powerful web user.

If you like the project, a star helps a lot.

## Help and Discussion

Found a bug or have an idea? Open an
[issue](https://github.com/Zayddan/desktop-ultra/issues).

## Contributions

- [Contributing guide](CONTRIBUTING.md): development setup, architecture, releases
- [Writing an app](docs/apps.md), with
  [example apps](https://github.com/Zayddan/desktop-ultra-examples) to start
  from, and the [community catalog](https://github.com/Zayddan/desktop-ultra-apps)

## License

[GPL-3.0](LICENSE). Apps are separate works: their authors choose their own license.
