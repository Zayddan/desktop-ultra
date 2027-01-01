# Using Desktop Ultra

A tour of the desktop, for after the [installation](install.md). You don't need
to read it in order.

- [The desktop](#the-desktop)
- [Administrative access](#administrative-access)
- [Files](#files)
- [Scheduled tasks](#scheduled-tasks)
- [Containers](#containers)
- [Updates](#updates)
- [Alerts](#alerts)
- [On a phone](#on-a-phone)
- [Apps](#apps)
- [Keyboard shortcuts](#keyboard-shortcuts)

## The desktop

- The **Dock** at the bottom holds your apps. Drag an icon to move it, or out of
  the Dock to remove it. The **Apps** app lists every app.
- The **menu bar** at the top shows the menus of the window in front. Most of
  what an app can do is there.
- **Right-click** almost anything for its menu.
- `Ctrl Space` (`⌘K` on a Mac) searches apps and files.
- The files on the desktop are those of your home folder.
- To add widgets, right-click the desktop and choose **Edit Widgets…**.

The look, the Dock, the language and the clock are in **Settings**. They are
saved with your account: every device you sign in from looks the same.

**Your windows come back.** After a reload, or on another computer, you find
your windows and your unsaved text again, for 7 days. A command running in the
Terminal goes on after a reload, but signing out ends it. To start with an empty
desktop each time, turn off **Settings → Desktop & Dock → Reopen Windows**.

## Administrative access

You can do what your Linux account can do, and no more. When something needs
more, such as restarting a service, Desktop Ultra asks for your password, like
`sudo`. Your account must be allowed to use `sudo`.

Access stays unlocked for 15 minutes after the last admin action. To lock it
sooner, choose **Lock Administrative Access** in the main menu, at the top left.

What was done with it is listed in **Logs → Admin Actions**.

## Files

- **Upload**: drag files from your computer into a folder. Any size works; keep
  the page open until the end. Click the ring in the menu bar to follow it or stop
  it.
- **Move** by dragging. Hold `Alt` (`⌥` on a Mac) to copy instead.
- **Delete** moves to the Trash. From there, **Put Back** returns a file to its
  folder, and **Delete Immediately…** removes it for good.
- **Search**: type to filter the folder, press `Enter` to search the folders
  inside it.
- **Open With** and **Compress** are in the right-click menu.
- Drag a folder to the sidebar to keep it there.

If a file changed on the server while you were editing it, the Text Editor asks
before replacing it.

To see what fills a disk, open **Disks** and choose **What's Using Space** under
it.

## Scheduled tasks

In **Scheduled Tasks**, choose **New Task…**, write a command and say when it
runs: every hour, every night, when the server starts, or with a cron
expression. **Run Now** tries it without waiting.

Each task shows its last result, its log and its next run. If it fails, you get
an alert.

Your cron jobs are listed too. Cron doesn't say how a job went: **Convert to
Task…** gives it a result and a log.

A task is a normal systemd timer. It runs when no one is signed in, and keeps
running if you uninstall Desktop Ultra.

## Containers

Docker must be installed: if it isn't, the app helps you find it in Packages.

- **New Project…** creates a Compose project from an example. **Open Existing
  Project…** adds one you already have, from its compose file.
- Edit `compose.yaml` and `.env`, then choose **Save & Deploy**. A file Docker
  doesn't accept isn't deployed, and your containers keep running.
- **Update** appears when a newer image is out. It updates one container or a
  whole project. **Update All** does them all.
- **Stop** keeps the container. **Remove Containers…** removes a project's
  containers, but keeps its volumes and images.
- **Networks** shows Docker's networks and the containers on each. Containers on
  the same network reach each other by name: create one, then connect them.

### Going back after an update

If an update goes wrong, open the container and choose **Previous Version…**. It
then runs the image it had before the update, with the same settings.

Two things to know:

- Your data isn't changed back. If the newer version changed its format, the
  older one may not be able to read it. For a database, make a copy of the data
  before a big update.
- The previous image is kept until you remove unused images. After that, there
  is nothing to go back to.

## Updates

**Software Update** lists the updates of Desktop Ultra, then those of your
system, with the security updates first. It tells you when the server needs a
restart.

To add or remove software, use **Packages**. Its sidebar has what you installed,
everything installed, and **Find Packages** to look for something new.

To return to an earlier version of Desktop Ultra, see the
[installation guide](install.md#going-back-to-an-earlier-version).

## Alerts

Problems show at the top right, in the menu bar: a disk almost full, a service
that failed, a drive that wears out. Choose what counts as a problem in
**Settings → Alerts**.

To get them when you aren't signed in, add a webhook there: Slack, Discord, or
ntfy for notifications on your phone. The
[installation guide](install.md#alerts-and-history) has the details.

## On a phone

Open the same address in your phone's browser.

- Apps fill the screen. The Dock keeps four of them: hold one to replace it.
- Hold your finger on something for its menu, like a right-click.
- The Terminal has the keys your phone's keyboard lacks: Esc, Tab, Ctrl and the
  arrows.
- With your browser's **Add to Home Screen**, it opens like an app.

## Apps

**Apps → Discover** lists apps written by the community. Before installing one,
you see what it is allowed to do. To write your own, read the
[app guide](apps.md).

The **Code** app is a full code editor. It needs code-server, which it offers to
install.

## Keyboard shortcuts

| | Windows, Linux | Mac |
|---|---|---|
| Search apps and files | `Ctrl Space` or `Ctrl K` | `⌘K` or `⌥Space` |
| Next part of the desktop | `F6` (`Ctrl F6` in a terminal) | `F6` (`⌘F6` in a terminal) |
| Menu of the selection | `Shift F10` | `⇧F10` |
| Open | `Enter` | `↩` |
| Rename | `F2` | `F2` |
| Move to Trash | `Delete` | `⌘⌫` |
| Copy, cut, paste | `Ctrl C`, `Ctrl X`, `Ctrl V` | `⌘C`, `⌘X`, `⌘V` |
| Select all | `Ctrl A` | `⌘A` |
| Go to the enclosing folder | `Backspace` | `⌘↑` |
| Back, forward | `Alt ←`, `Alt →` | `⌥←`, `⌥→` |
| Show hidden files | `Ctrl H` | `⌃H` |
| Save (Text Editor) | `Ctrl S` | `⌘S` |

On a Mac, press `fn` with the F keys if they change the brightness or the sound.

This list is also in the **Help** menu, under **Keyboard Shortcuts**.
