# Security model

For someone reviewing Desktop Ultra: what it protects, where the boundaries are
in the code, and what it doesn't try to prevent. How to install it safely is in
the [installation guide](install.md).

## What it promises

1. Nobody gets in without an account of this server: its password (PAM), a
   passkey registered from that account, or a one-time link asked for from its
   shell.
2. Once in, a session can do what that account can do over SSH, and no more.
3. Nothing is done as root unless `sudo` allows that account, and only from a
   fixed list of operations.
4. An app added by the user gets what its manifest declares and the user
   accepted, and nothing else.
5. An update is only installed if the project's key signed it.

## Processes and boundaries

| Process | Runs as | Trusts | Code |
|---|---|---|---|
| daemon | root | nothing it receives | `internal/server`, `internal/auth` |
| session | root | the daemon | `internal/spawn` |
| worker | the user | requests forwarded by the daemon | `internal/worker` |
| admin helper | root, through `sudo` | nothing the worker sends | `internal/admin`, `internal/sysmgr` |
| an app's program | the user, sandboxed | the worker | `internal/sandbox` |
| an app's page | the browser, opaque origin | | `web/src/apps/appbridge.ts` |

The boundaries, from the most exposed:

- **Network to daemon.** The only part reachable without signing in:
  `/api/login*`, `/api/hello` and the page's static files. Rate limiting is in
  `ratelimit.go`, passkeys in `passkeys.go`, links in `links.go` and
  `linksock_linux.go` (the caller is identified with `SO_PEERCRED`), the client's
  address behind a proxy in `proxy.go`.
- **Browser to session.** An HttpOnly, SameSite=Strict cookie, an
  `X-Desktop-Ultra` header on every request that changes something, and an
  `Origin` check on WebSockets: `session.go`, `server.go`.
- **Daemon to worker.** One worker per session, with the user's uid, gid and
  groups. The daemon proxies and doesn't touch the user's files.
- **Worker to admin helper.** The worker belongs to the user, so the helper
  treats every request as hostile: a fixed list of operations (`Dispatch` in
  `internal/admin/admin.go`), each checking its own arguments. An argument that
  becomes an option of a command, a path followed through a link, or a file
  changed between the check and its use would be a real problem.
- **App page to desktop.** A sandboxed frame without `allow-same-origin`, that
  only talks through `postMessage`. The desktop checks each call against the
  manifest, and what the user picked in the file picker. Its files are served
  from an address holding a secret token: `internal/server/appframes.go`.
- **App program to the server.** Landlock for files and seccomp for sockets,
  set before the program starts.
- **Updates.** A minisign signature, checked with the key built into the program:
  `internal/selfupdate`.

## Where a mistake would cost most

- Script running in the desktop's own page: with administrative access
  unlocked, it can do what the user can do as root. Look at what displays text
  from the server: file names, logs, containers, images, the catalog.
- `internal/admin` and `internal/sysmgr`: everything here runs as root with
  arguments from the user's side.
- The sign-in, and the client's address behind a proxy: rate limits depend
  on it.
- `internal/worker/docker.go`: containers with administrative access.
- `appbridge.ts`: an app reaching a file it wasn't given, or the API.

## What it doesn't prevent

- An account in the `docker` group is root in practice, here as over SSH.
- An app with the `account` permission, or on a kernel without Landlock, has the
  user's rights. The user is told before installing.
- The record of admin actions is not proof: an administrator can edit it.
- Someone with root on the server, or control of the user's browser.
- Filling the disk or the memory from an account that is signed in.
- Development mode (`-dev`) has no authentication. It listens on `127.0.0.1`.

The service has no systemd hardening (`ProtectSystem=`, `NoNewPrivileges=`):
sessions run real shells and `sudo`, which it would break.

## Trying it

```sh
docker compose up --watch                 # http://localhost:5173, demo / demo
docker buildx build --target test .       # the tests
```

For PAM, `sudo`, SELinux and the service itself, install a release on a virtual
machine: a container doesn't show how they really behave.
