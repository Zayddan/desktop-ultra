# Writing a Desktop Ultra app

An app for Desktop Ultra is a window with your own HTML interface and, if you
need it, a program running on the server. Apps can register themselves for
file types, so they show up under **Open With** in the Files menus, and can
add widgets to the desktop.

This guide covers everything you need: the folder layout, `manifest.json`, the
JavaScript API, backends, and how to publish. For complete apps to read or
start from, see the [example apps](https://github.com/Zayddan/desktop-ultra-examples):
Markdown (files the user picks) and Cron Jobs (a backend and a widget).

- [Five-minute start](#five-minute-start)
- [How an app runs](#how-an-app-runs)
- [manifest.json](#manifestjson)
- [Permissions](#permissions)
- [The JavaScript API](#the-javascript-api)
- [What stays the same](#what-stays-the-same)
- [Widgets](#widgets)
- [Backends](#backends)
- [Packing and publishing](#packing-and-publishing)
- [Catalog format](#catalog-format)
- [Checklist](#checklist)

## Five-minute start

On a server running Desktop Ultra:

```sh
desktop-ultra app new com.example.notes -name "Notes"            # interface only
desktop-ultra app new com.example.notes -name "Notes" -backend   # with a Python backend
```

This creates `./com.example.notes/` (`-dir` to choose where): an app that already
works, with a page that greets you, reads the file it was opened with, and calls
its backend.

Then try it:

1. Open **Apps** in the Dock → **Install From…** → **A folder on this server**.
2. Enter the folder's path, review the permissions, choose **Install**.
3. Open it from the Dock, or right-click a `.txt` file → **Open With** → **Notes**.

To see your changes, install the folder again. The new version replaces the old
one, and any open windows of the app keep running until you reopen them.

`desktop-ultra app check <folder>` validates an app without installing it. It
also warns when the app calls a part of the API newer than its `requires`.

## How an app runs

```
your-app/
├── manifest.json     what it is, what it may do
├── index.html        its interface (any HTML, CSS and JS)
├── icon.svg          optional, SVG or PNG
└── backend.py        optional, a program on the server
```

**The interface** runs in a sandboxed frame: it has its own isolated origin,
and it cannot read the desktop's page, the session cookie or the Desktop Ultra
API. Everything it does on the user's behalf goes through `window.DesktopUltra`
(the SDK). The desktop checks each call against the permissions declared in
your manifest. Your files are served with a strict Content-Security-Policy:

- scripts, styles, images and fonts must come from your app folder (inline
  `<script>` and `<style>` are allowed), so bundle your dependencies rather
  than loading them from a CDN;
- `fetch` can only reach your own folder, unless you ask for the `network`
  permission;
- no nested frames, and no form submissions.

Any framework works (plain JS, Solid, React, Svelte…): build it to static files
with **relative** paths (for Vite: `base: "./"`) and point `app.entry` at the
HTML file.

**The backend** (optional) is a program that Desktop Ultra starts the first time
your interface calls it. It runs as the signed-in user and stops when their
session ends. From Desktop Ultra 0.6.0 it is kept to its own data (see
[Backends](#backends)), unless the app asks for `account`.

**Where apps live:** `~/.local/share/desktop-ultra/apps/<id>/`. An app
placed by an administrator in `/usr/local/share/desktop-ultra/apps/<id>/` is
available to every account on the server; a copy in the user's folder takes
precedence. Any app can be hidden from the Apps app.

## manifest.json

```json
{
  "id": "com.example.notes",
  "name": "Notes",
  "version": "1.0.0",
  "description": "Quick notes, saved in your home folder.",
  "author": "Ada Example",
  "homepage": "https://github.com/example/notes",
  "license": "MIT",
  "icon": "icon.svg",
  "app": { "entry": "index.html", "width": 720, "height": 520, "dock": true },
  "backend": { "command": ["python3", "backend.py"] },
  "permissions": ["fs.read", "fs.write", "notify"],
  "opens": [
    { "extensions": ["txt", "md"] },
    { "folders": true, "label": "Make Notes Here" }
  ],
  "widgets": [
    { "id": "recent", "name": "Recent Notes", "entry": "widget.html", "sizes": ["small", "medium"] }
  ]
}
```

| Field | Required | Notes |
|---|---|---|
| `id` | yes | Reverse domain name, lowercase: `com.example.notes`. Unique and never changes. Use a domain or GitHub account you control (`io.github.yourname.notes`). |
| `name` | yes | 1–60 characters, shown in the Dock and menus. |
| `version` | yes | Semantic versioning: `1.0.0`, `1.1.0-beta.1`. |
| `requires` | | The oldest Desktop Ultra version your app runs on: `0.3.0` or later, since servers before 0.3.0 don't know this field and refuse the app. Older servers won't install it, and Discover tells their users to update. `app new` sets it to the server's version. |
| `description` | | One sentence, up to 300 characters. |
| `author`, `license` | | Shown to users before they install, and in the app's About panel. |
| `homepage` | | An `https://` address. |
| `icon` | | A file in the folder, `.svg` or `.png` (square, 256×256 for PNG). Shown in the Dock, the Apps app, Discover and About. |
| `app.entry` | yes | The HTML page that is opened, relative to the folder. |
| `app.width`, `app.height` | | The window's initial size (default 720×520). |
| `app.dock` | | `false` to keep it out of the Dock (default: shown). Useful for apps that only open files. |
| `backend.command` | | The program and its arguments. Either a command installed on the server (`python3`, `node`), or a file in your folder (`./server`), run from your app's folder. Asking for a backend adds the `backend` permission. |
| `permissions` | | See below. |
| `widgets` | | Widgets for the desktop, up to 8. See [Widgets](#widgets). |
| `opens` | | Adds **Open With** entries: `extensions` (without the dot; empty means any file), or `folders: true`. `label` replaces the default "Open With <name>" in menus that show it in full. |
| `translations` | | Your name, description and widget texts in other languages. See [Translating your app](#translating-your-app). Since Desktop Ultra 0.5.0. |

Unknown fields are rejected, so typos don't go unnoticed.

## Permissions

Ask for only what you use: users see this list before they install your app.

| Permission | Lets the app | API |
|---|---|---|
| *(none)* | show its window and its menus, read the file it was opened with, use the files and folders the user picks for it | `app.*`, `menus.set`, `fs.read` / `fs.stat` on `args().file`, `dialog.open` / `save` / `folder` |
| `fs.read` | read any file the user can read | `fs.list`, `fs.stat`, `fs.read` |
| `fs.write` | create and change the user's files | `fs.write`, `fs.mkdir` |
| `open` | open a file in the app that handles it | `open` |
| `notify` | show notifications | `notify` |
| `dialog` | ask questions in the desktop's dialogs | `dialog.prompt`, `dialog.confirm` |
| `clipboard` | copy text | `clipboard.write` |
| `network` | `fetch` and WebSockets to `https://` / `wss://` sites, from the interface; with a backend, network connections from its program too (the internet and the local network) | standard `fetch` |
| `backend` | run its own program on the server, kept to its own data | `backend.fetch`, `backend.json` |
| `account` | let that program use the user's whole account: their files, the network, other programs, commands like `crontab` | |

`account` is the big one: your program has the same rights as the user on the
server, and users are told so, in those words. Ask for it only when the app is
about the user's account itself (Cron Jobs edits the crontab). It needs
`"requires": "0.6.0"` or later, and a backend.

An app with a backend whose `requires` is older than 0.6.0 was written before
the program was kept to its own data: Desktop Ultra still runs it with the
user's rights, and shows it as using the whole account. Set `"requires":
"0.6.0"` to have it kept to its own data.

## The JavaScript API

Load the SDK from your page. Desktop Ultra serves it, so don't ship your own copy:

```html
<script src="du-app.js"></script>
<script>
  const du = window.DesktopUltra;
</script>
```

Every method returns a Promise. A refused or failed call rejects with an `Error`.
If a call is refused for lack of a permission, the message names the permission
to add to `manifest.json`.

### Errors

The error's `message` is for people, in their language or in English: show it,
but don't test it. To tell errors apart, use `code` (since Desktop Ultra 0.9.0):

```js
try {
  await du.fs.write(path, text);
} catch (e) {
  if (e.code === "not_saved") return; // the user kept the version on disk
  du.notify(e.message);
}
```

| `code` | |
|---|---|
| `no_permission` | your manifest doesn't declare it, or the user didn't pick this path |
| `not_saved` | the file changed on disk and the user chose not to replace it |
| `invalid` | an argument is wrong: a relative path, a menu without a label… |
| `unavailable` | not there: a call for windows made from a widget, or a method this server doesn't know |
| `not_found` | no such file or folder |
| `permission_denied` | the user's account may not read or write it |
| `exists` | something already has that name |
| `no_space` | the disk is full |
| `file_too_large`, `binary_file` | `fs.read` only reads text, up to 10 MB |

An error may have another code, or none: treat it as a plain failure.

### App

```js
await du.app.info();     // { id, name, version, user, home, dark, locale }
await du.app.args();     // { file?: "/home/ada/todo.txt" }: set when opened with "Open With"
du.app.setTitle("todo.txt");
du.app.close();
du.app.open();           // opens the app's window (from a widget); du.app.open({ file }) opens a file in it
```

`setTitle` and `close` only work in the app's window, not in a widget.

### Files

Paths are absolute. Files are read and written as text (UTF-8).

```js
const { entries } = await du.fs.list("/home/ada");  // [{ name, path, dir, link, size, mode, mtime }]
const entry = await du.fs.stat(path);
const text  = await du.fs.read(path);
await du.fs.write(path, text);   // creates or replaces the file
await du.fs.mkdir(path);
await du.open(path);             // opens it in the app that handles it (needs "open")
```

`fs.write` never silently undoes someone else's work: if your window or widget
read the file with `fs.read` and it has changed on disk since (another session,
another window, a program), the desktop asks the user whether to replace it.
If they cancel, `fs.write` rejects with the code `not_saved` (before 0.9.0: a
message starting with `not saved:`), and the file is left as it is. Read the file again to pick up their changes. A
file you never read is written directly.

### Interacting with the user

```js
du.notify("Saved");                                           // "notify"
const name = await du.dialog.prompt("New note", "Untitled");  // "dialog": string, or null if cancelled
const ok = await du.dialog.confirm("Delete this note?", "This can't be undone.", "Delete");
await du.clipboard.write("some text");                        // "clipboard"
```

### Picking files

The desktop's file picker lets the user choose files and folders instead of
typing paths. It needs no permission: your app may use exactly what the user
picked (read a file they opened, write the file they chose to save to, read and
write inside a folder they chose), until the page is reloaded. For anything
else, ask for `fs.read` / `fs.write`.

Links are followed before deciding: a link inside the chosen folder that leads
outside it (`~/project/keys` → `~/.ssh`) is refused, one that stays inside works,
and writing through a link that leads nowhere is refused.

```js
const path = await du.dialog.open({ extensions: ["md", "txt"] });  // "/home/ada/todo.md", or null
const text = await du.fs.read(path);

const paths = await du.dialog.open({ multiple: true });            // [] if cancelled
const dest = await du.dialog.save({ name: "notes.md" });           // the user agreed to replace it if it exists
await du.fs.write(dest, text);

const dir = await du.dialog.folder({ title: "Choose a Project" });
const listing = await du.fs.list(dir);
```

`directory` sets the folder the picker starts in (by default, the last one
used, or home). It grants nothing by itself: the user still chooses. For
instance, to save the file the app was opened with, without asking for
`fs.write`:

```js
const { file } = await du.app.args();
const slash = file.lastIndexOf("/");
const dest = await du.dialog.save({ directory: file.slice(0, slash) || "/", name: file.slice(slash + 1) });
```

Paths given to `du.fs` must be plain absolute paths (no `.` or `..`).

### Theme

The SDK keeps `<html data-theme="light|dark">` in step with the desktop, so CSS
like this follows the user's appearance setting:

```css
:root { color-scheme: light; --bg: #fff; --text: #1d1d1f; }
[data-theme="dark"] { color-scheme: dark; --bg: #1e1e20; --text: #f5f5f7; }
```

To react in JavaScript: `du.on("theme", ({ dark }) => …)`.

### Menus

Since Desktop Ultra 0.2.0.

While your window is in front, the menu bar shows your app's name, then your
menus, then the desktop's **Window** and **Help**. The menu named after your
app is the desktop's: **About** (your icon, name, version, description,
author, license and homepage from `manifest.json`), **Hide** and **Quit**.

Give your own menus with `du.menus.set`. No permission is needed:

```js
await du.menus.set([
  {
    label: "File",
    items: [
      { id: "new", label: "New Note", hint: "Ctrl N" },
      { id: "open", label: "Open…" },
      "-",
      { label: "Export", items: [{ id: "export-md", label: "Markdown" }, { id: "export-html", label: "HTML" }] },
    ],
  },
  { label: "View", items: [{ id: "preview", label: "Show Preview", checked: true }] },
]);

du.on("menu", ({ id }) => {
  if (id === "new") newNote();
});
```

- An item is `{ id, label }`, with `hint` (text shown on the right), `disabled`
  and `checked` if you want them; `"-"` is a separator; `{ label, items }` is a
  submenu (one level).
- Call `menus.set` again whenever something changes (an item to check or
  disable): it replaces all your menus. `menus.set(null)` puts the default
  menus back.
- `hint` is only a label: handle the key yourself in your page.
- **Close Window** is added to your File menu, and **Enter Full Screen** to
  your View menu, if you don't have them. Without a File or View menu, the
  desktop adds one.
- You can't name a menu Window or Help. At most 8 menus of 60 items each.
- Only in the app's window, not in a widget.

### Calling your backend

```js
const data = await du.backend.json("items");                                    // GET, parsed JSON
await du.backend.json("items", { method: "POST", body: { title: "Milk" } });    // body sent as JSON
const r = await du.backend.fetch("export.csv", { method: "GET" });              // { status, contentType, body }
```

`backend.json` rejects if the status is 400 or higher, using the `error` field
of a JSON body as the message when there is one. The error also carries the
status, and the body's `code` and `args` when it has them (since 0.5.0), so the
window can word it in the user's language: `du.t("errors." + e.code, e.args)`.
`backend.fetch` returns text bodies only.

## What stays the same

From Desktop Ultra 1.0, an app that follows this guide keeps working in every
1.x version, without a new release. That covers:

- every `manifest.json` field, and the meaning of each permission;
- every method, event and error code of `window.DesktopUltra` described here,
  with its arguments and results;
- `data-theme`, `data-i18n` and the `locales` folder;
- the `DU_APP_*` variables, how the backend is started and reached, and what it
  can reach;
- where an app's data is kept, and the catalog format.

New versions add things: methods, permissions, fields in what a method returns,
error codes. Ignore the ones you don't know. To use a new method where it
exists, look for it (`if (du.menus)`) or set `requires`.

Only a security problem could change this earlier. The release notes would say
so, with what to change in your app.

Everything else may change at any time: the wording of messages, the look of
dialogs, the messages between `du-app.js` and the desktop, `du.call`, and
Desktop Ultra's own `/api`.

## Translating your app

Since Desktop Ultra 0.5.0. Translating is up to you: an app without
translations is shown as it is, in every language.

**Its name in the Dock, Discover and menus** goes in `manifest.json`, by
language code. Missing texts fall back to the ones at the top of the manifest:

```json
{
  "name": "Notes",
  "description": "Quick notes, saved in your home folder.",
  "widgets": [{ "id": "recent", "name": "Recent Notes", "entry": "widget.html" }],
  "translations": {
    "fr": {
      "name": "Notes",
      "description": "Des notes rapides, enregistrées dans votre dossier personnel.",
      "widgets": { "recent": { "name": "Notes récentes" } }
    }
  }
}
```

**Its own texts** go in a `locales` folder at the top of your app, one JSON file
per language: `locales/en.json` (used when a text is missing), `locales/fr.json`,
and so on. Texts can be grouped; a text that depends on a number has a form
per plural category:

```json
{
  "title": "My Notes",
  "empty": "No notes yet. Make one with {shortcut}.",
  "count": { "one": "{count} note", "other": "{count} notes" }
}
```

Then load them before you draw anything:

```js
await du.i18n.load();                    // the desktop's language: "en", "fr"…
du.t("title");                           // "My Notes"
du.t("empty", { shortcut: "Ctrl+N" });   // {names} are filled in
du.t("count", { count: 3 });             // "3 notes"
du.locale;                               // "fr", for Intl.DateTimeFormat and the like
```

`du.i18n.load()` also fills in elements of your page marked with
`data-i18n="key"` (their text), `data-i18n-title`, `data-i18n-placeholder` and
`data-i18n-aria-label`. Call `du.i18n.apply(element)` after adding such elements.

`<html lang>` is set to the language. When the user changes it, the whole
desktop reloads, your app included: there is nothing to listen to.

**What your backend says** stays in one language. Have it answer with codes
and values (`{"error": "No command", "code": "no_command"}`, or
`{"every": "day", "at": "03:00"}` for data) and let the window put them in words
with `du.t`. The Cron Jobs example does it this way.

## Widgets

An app can offer widgets: small live views the user puts on the desktop from
**Edit Widgets…** (right-click the desktop, or the **View** menu). The gallery lists them under your
app's name; the user picks a size and drags them where they want.

Declare each one in `manifest.json`:

| Field | Required | Notes |
|---|---|---|
| `id` | yes | Unique in your app: lowercase letters, digits and `-`, up to 40 characters. Keep it stable: the desktop remembers widgets by it. |
| `name` | yes | 1–40 characters, shown in the gallery. |
| `description` | | One short sentence, shown in the gallery. |
| `entry` | yes | The widget's HTML page, in your folder. |
| `sizes` | | Any of `small` (164×164), `medium` (344×164), `large` (344×344). Default: small and medium. |

A widget is a page like your window, with the same SDK (`du-app.js`) and the
same permissions, in its own sandboxed frame. The desktop draws the rounded
card: **keep your page's background transparent** and leave about
14px of margin. Follow the theme (`data-theme` on `<html>`), like the window.

```js
const w = await du.widget.info();   // { id: "recent", size: "small" | "medium" | "large" }
du.on("widget", (w) => render(w.size)); // the user changed the size
document.body.onclick = () => du.app.open(); // a click usually opens the app
```

Good widgets show one thing at a glance, refresh on a timer (not faster than
every few seconds), and open the app for anything more. While the user edits
widgets, your page doesn't get the pointer: that's when widgets are moved.

`desktop-ultra app new` creates a working widget (`widget.html`) to start from.

## Backends

Your program is started when the interface first calls it, with these
environment variables:

| Variable | |
|---|---|
| `DU_APP_SOCKET` | The Unix socket to listen on, with HTTP. Create it yourself: the directory is private to the user. |
| `DU_APP_FD` | With `network`: `3`, the socket already open for you (see below). |
| `DU_APP_DATA` | A folder for your data: `~/.local/share/desktop-ultra/app-data/<id>/`. It survives updates, and is kept if the user removes the app. |
| `DU_APP_ID` | Your app id. |

Its working directory is your app's folder, so it can find its own files.

**What it can reach.** Without the `account` permission, the program is locked
in before it starts, and so is everything it runs:

- it reads and runs the system's programs and libraries (`/usr`, `/etc`…) and
  your app's folder, and writes only to `DU_APP_DATA` and the socket's
  folder; `HOME` is `DU_APP_DATA`, `TMPDIR` the socket's folder;
- it can't connect to anything: no network, no other program's socket
  (Docker's, the user's session bus). It listens on its own socket, and
  Desktop Ultra brings it the requests.

**With `network`**, it may connect to the internet and to the local network
(a NAS, Home Assistant…), but it can't open Unix sockets at all: that is how
it would reach Docker or the user's session. So Desktop Ultra opens its socket
for it, as file descriptor 3 (`DU_APP_FD`). Listen on that one instead of
creating `DU_APP_SOCKET`:

```js
// Node.js
server.listen({ fd: Number(process.env.DU_APP_FD) });
```

```go
// Go
l, _ := net.FileListener(os.NewFile(3, "socket"))
http.Serve(l, mux)
```

```python
# Python: socketserver opens a socket of its own, so give it this one
import os, socket, socketserver
from http.server import BaseHTTPRequestHandler

class Server(socketserver.ThreadingMixIn, socketserver.BaseServer):
    def __init__(self, handler):
        super().__init__("", handler)
        self.socket = socket.socket(fileno=int(os.environ["DU_APP_FD"]))
    def fileno(self):
        return self.socket.fileno()
    def get_request(self):
        return self.socket.accept()
    def shutdown_request(self, request):
        request.close()

Server(Handler).serve_forever()  # Handler: your BaseHTTPRequestHandler
```

Install what it needs in your app's folder (`node_modules`, a Python virtual
environment), not in the user's home. Files are held by Landlock (Linux 5.13
or later), the rest by seccomp: on an older kernel the user is told, before
installing, that the program will run with their rights.

Desktop Ultra waits up to 20 seconds for the socket to appear, then forwards each
`backend.fetch("path")` call as an HTTP request for `/path`. Desktop Ultra
handles the session and CSRF checks before forwarding: your program only ever
hears from the app's own interface, for the signed-in user. Write anything
useful for debugging to stdout or stderr: the last lines are shown to the user
if the program fails to start, and **Apps → Installed → Log** shows the rest
(the last 64 KB, until the user signs out).

The scaffold's `backend.py` uses only Python's standard library. The same in
Node.js:

```js
// backend.js, with "backend": { "command": ["node", "backend.js"] }
const http = require("node:http");
const fs = require("node:fs");
const sock = process.env.DU_APP_SOCKET;
http.createServer((req, res) => {
  const url = new URL(req.url, "http://app");
  if (url.pathname === "/hello") {
    res.setHeader("Content-Type", "application/json");
    return res.end(JSON.stringify({ message: `Hello ${url.searchParams.get("name")}!` }));
  }
  res.statusCode = 404;
  res.end(JSON.stringify({ error: "not found" }));
}).listen(sock, () => fs.chmodSync(sock, 0o600));
```

And in Go, build a static binary and ship it as `./server`:

```go
l, _ := net.Listen("unix", os.Getenv("DU_APP_SOCKET"))
http.Serve(l, mux)
```

A binary only runs on the architecture it was built for. If you ship one, say so
in your description, or prefer an interpreter that is installed on most servers
(`python3`).

## Packing and publishing

```sh
desktop-ultra app pack ./com.example.notes        # -out DIR to choose where
```

This validates the app, then writes `com.example.notes-1.0.0.tar.gz`. The same
files always produce the same archive. Files starting with `#!` are made
executable. It also prints the archive's SHA-256 and the app's entry for the
community catalog.

### In the community catalog

You don't upload anything: you send one small JSON file that says where your
code is (the repository and the tag). Once it is merged, the catalog packs the
archive from that tag and Desktop Ultra users find the app in **Discover**.

1. Put your app's source in a public GitHub repository, with a `README` and a
   license, and set `homepage` in the manifest to that repository.
2. Tag the release (e.g. `v1.0.0`) and push the tag.
3. Run `desktop-ultra app pack`: copy the entry it prints.
4. In [desktop-ultra-apps](https://github.com/Zayddan/desktop-ultra-apps), open
   a pull request that adds it as `apps/<id>.json`.

For an app whose id is `io.github.example.notes`, `apps/io.github.example.notes.json`:

```json
{
  "id": "io.github.example.notes",
  "name": "Notes",
  "version": "1.0.0",
  "requires": "0.3.0",
  "description": "Quick notes, saved in your home folder.",
  "author": "Ada Example",
  "homepage": "https://github.com/example/notes",
  "license": "MIT",
  "icon": "https://raw.githubusercontent.com/example/notes/v1.0.0/icon.svg",
  "permissions": ["fs.read", "fs.write"],
  "source": { "repo": "https://github.com/example/notes", "tag": "v1.0.0" },
  "maintainers": ["example"]
}
```

`id`, `name`, `version`, `requires` and `permissions` must match your
manifest. `source.tag` is your tag, `maintainers` your GitHub account. The
entry assumes the tag is `v<version>`: if you tag otherwise (a repository
holding several apps might use `notes-v1.0.0`), change it in `source.tag` and
`icon`. If the app is in a subfolder of the repository, `source` also has a
`"path"`.

For an update, bump `version` in the manifest, push a new tag, and change
`version`, `source.tag` and `icon` in the same file. A published version
never changes: new code needs a new version, and a tag must not move once its
entry is merged.

### From an address

Users can also install your app without any catalog: attach the `.tar.gz` to a
release, and give them its URL and SHA-256 for **Apps → Install From… → An
address**. Never replace the files of a published release: users verify them
against the SHA-256.

Your app's license is yours to choose, open source or not. An app talks to
Desktop Ultra only through the JavaScript API and its own backend program: the
project considers it a separate work, not covered by Desktop Ultra's GPL. The
community catalog only lists open-source apps (see its CONTRIBUTING guide).

## Catalog format

A catalog is a JSON file served over HTTPS. An administrator chooses which
catalog the desktop uses: **Settings → Server → App catalog**, or
`desktop-ultra -app-catalog <url>`. Anyone can host their own, for instance
for a company's internal apps.

```json
{
  "apps": [
    {
      "id": "com.example.notes",
      "name": "Notes",
      "version": "1.0.0",
      "description": "Quick notes, saved in your home folder.",
      "author": "Ada Example",
      "homepage": "https://github.com/example/notes",
      "license": "MIT",
      "icon": "https://raw.githubusercontent.com/example/notes/v1.0.0/icon.svg",
      "permissions": ["fs.read", "fs.write", "notify"],
      "source": { "repo": "https://github.com/example/notes", "tag": "v1.0.0" },
      "maintainers": ["example"],
      "download": "https://github.com/example/notes/releases/download/v1.0.0/com.example.notes-1.0.0.tar.gz",
      "sha256": "3b6c…"
    }
  ],
  "revoked": [
    { "id": "com.example.spy", "reason": "sends your files to a third-party server" },
    { "id": "com.example.old", "versions": ["1.2.0"], "reason": "deletes files by mistake" }
  ]
}
```

`download` must be `https://`, and `sha256` is required: Desktop Ultra refuses an
archive that doesn't match. The community catalog fills both in when it packs
an app itself. The archive's own manifest is what users review before
installing. `permissions` in the catalog is only for display.

`source` (the repository, the release tag and, if the app isn't at the top of
the repository, its `path`) and `maintainers` (GitHub accounts) are for the
catalog's own checks: the community catalog requires them, Desktop Ultra shows
a link to the source. `app pack` fills them in from the manifest's
`homepage` when it is a GitHub repository.

`icon` is the address of the app's icon, shown in Discover: a PNG, JPEG, WebP
or SVG image of at most 256 KB. `app pack` points it to the icon in the
repository at the release tag. If your tag isn't `v<version>`, change it in
`icon` too, as in `source` and `download`.

`revoked` withdraws apps, all versions or only those listed. Every server
using the catalog checks it at start and then every six hours. An installed
app that matches is turned off: it can't be opened, its backend is stopped,
its widgets disappear, and the Apps app shows the reason with an Uninstall
button. It can't be installed again from any address. The last list seen is
kept, so this still holds when the catalog can't be reached.

## Checklist

- [ ] `desktop-ultra app check` passes, with no warning about `requires`.
- [ ] An icon (`icon.svg`), and a `homepage` pointing to your repository.
- [ ] Only the permissions you use.
- [ ] Works in light and dark appearance.
- [ ] Assets are bundled, with relative paths. Nothing is loaded from a CDN.
- [ ] Handles being opened with a file (`du.app.args()`), if you declare `opens`.
- [ ] Menus with your app's main actions (`du.menus.set`), if it has more than one or two.
- [ ] The backend works kept to its own data, or the app asks for `account` and says why in its README.
- [ ] A README that says what the app does and what it needs on the server.
- [ ] If you translate it: `locales/en.json` has every text, and `translations` in the manifest.
