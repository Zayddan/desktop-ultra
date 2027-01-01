# Design

Desktop Ultra's look is called Ultraviolet: a desktop with a menu bar, a Dock
and windows, in its own style. These rules keep every built-in app looking like
one product. Follow them when you add or change an app.

## Color

- **Use the accent color, never a fixed one.** Each person picks their accent in
  Settings → Appearance, and the page sets `--accent`, `--accent-hover`,
  `--accent-soft`, `--accent-ring` and `--accent-grad` from it. Write
  `var(--accent)` and the other variables in CSS, never a hex value of the default
  violet.
- Status colors mean a state, never a decoration: `--st-ok` running or healthy,
  `--st-warn` starting or degraded, `--st-err` failed, `--st-off` stopped. Pair
  them with a word (a dot next to "Running", a red line next to "failed").
- Text uses `--text`, `--text-2` (secondary) and `--text-3` (labels, hints).

## Windows

Every window has one of four chromes, set in `apps/registry.tsx`:

| Chrome | For | What it looks like |
|---|---|---|
| `sidebar` | apps with sections or a list to pick from: Files, Settings, Services, Logs, Users & Groups, Network, Apps, Packages, Containers | a barely see-through sidebar on the full height, with the app's icon and name on top; the content has a toolbar naming the current view |
| `toolbar` | apps with a single view: Activity, Disks, Software Update | the app's toolbar is the title bar: its icon, its name, then its tools |
| `standard` | windows about a document (Text Editor, Preview, Code), apps you install, About | a title bar naming the document |
| `dark` | Terminal | a dark title bar |

In `sidebar` and `toolbar` windows, the app draws its toolbar and the window
buttons float at its right end. Use the parts in `ui/frame.tsx`:

```tsx
<div class="my-app">
  <Sidebar app="myapp" top={<SearchField />} foot={<span>3 running</span>}>
    <SideTitle>Section</SideTitle>
    <SideItem icon={<IconX />} label="Item" count={4} current={view() === "x"} onClick={() => setView("x")} />
  </Sidebar>
  <section class="app-main">
    <Toolbar title="Item" subtitle="A short line">
      <button class="btn btn-small">Action</button>
    </Toolbar>
    …
  </section>
</div>
```

The details of the selected row go in a `SidePane` (`ui/sidepane.tsx`) at the
right of the list, as in Containers, Services, Scheduled Tasks, Users & Groups
and Activity. Sidebars and side panes can be resized: that comes with the parts.

A `toolbar` window starts with `<Toolbar app="myapp">…</Toolbar>`.

## Phones

Under 700 px wide (or on a phone held sideways), `<html>` has `data-phone` and
the shared parts adapt: a window fills the screen, the sidebar slides over the
content, the toolbar puts its tools under the title, menus open from the bottom
and a tap opens what a double click opens (`data-tap-opens` on the item).

- Build with `Sidebar`, `Toolbar` and `.sheet`, and most of it is done. Put
  what is left under `[data-phone]` in `styles.css`; use `phone()` from
  `phone.ts` only when the content itself differs.
- Rows and buttons are at least 32 px high, 44 px in lists.
- Everything a right click offers is also in a menu a finger can reach: a long
  press opens the context menu.
- Try the app at 390 px wide: nothing should scroll sideways but wide tables.

## Navigation and controls

- **Sections go in the sidebar.** Don't use tabs to move between the parts of an
  app.
- **A segmented control filters or switches within one view**: Running / All,
  Logs / Details. Keep it to two to four short choices.
- **The toolbar holds the view's actions**, right-aligned. The search field comes
  last. A primary button (`btn-primary`, filled with the accent) appears at most
  once per view, for the main action.
- **Selection is a soft accent tint**: `--accent-soft` behind the item and
  `--accent` for its text, in sidebars and in lists alike. A solid accent fill is
  only for a drop target and for primary buttons.
- Destructive actions ask first, in a sheet that names what is lost and whether it
  can be undone.
- Actions that need administrative access go through `withAdmin`, which asks for
  the password when needed. Say so near the action when it isn't obvious.

## Menus

The menu bar follows the window in front: the app's name (About, Hide, Quit),
its own menus, then Window and Help. Every app gives its menus with
`useMenus(() => props.win, () => [...])` from `wm/menus.ts`:

- **The menus hold the app's actions**: what the toolbar, the sidebar and the
  context menus do, with the same names, so everything can also be found from
  the menu bar.
- The usual order is File, Edit, View, then a menu named after what the app
  manages (Process, Service, User…), acting on the selection. An item that
  can't act now is disabled, not hidden.
- View lists the sections and filters, with a check on the current one.
- `editMenu(find)` gives the standard Edit menu; **Find…** puts the cursor in
  the app's search field.
- The menu bar adds Close Window (to File) and Enter Full Screen (to View) when
  an app doesn't have them.
- Show a shortcut (`hint`) only when the key really works in the app.
  Write it `keys("Ctrl S")` (`ui/keys.ts`), which shows ⌘S on a Mac. Give the
  Mac's keys when they aren't the same: `keys("Delete", "⌘⌫")`.

## Keyboard and screen readers

Everything a pointer can do, the keyboard can too. The pieces in `ui/` do most
of it; the rest is up to each app:

- F6 goes from the window in front to the menu bar, the Dock and the desktop,
  Shift F6 back. In a terminal, which keeps its keys, it's Ctrl F6 (⌘F6 on a Mac).
- A list is one stop for Tab, and the arrows move in it. Put `data-focus-first`
  on the app's main list: that is where the focus lands when it opens. Rows of
  a table take `data-row` and `rowKeys` (`ui/focus.ts`).
- The Menu key (or Shift F10) opens the context menu of the selection.
- A dialog uses `Sheet`, or `useModal`: Tab stays inside, Esc closes it, and the
  focus goes back where it was.
- A button with only an icon has an `aria-label`; a button that stays pressed has
  `aria-pressed`; a field has a label, visible or not.
- What appears on hover also appears on focus.
- The focus ring uses the accent color. Never remove it without showing the
  focus another way.

## Text

- The interface is in English. Use title case for buttons and menu items
  ("Remove Unused…"), and sentence case for sentences.
- An ellipsis (…) ends a button that opens a dialog before acting.
- Name things after what the user sees, not after the implementation.
- Never use the names or images of other companies' products: no Apple names
  (Finder, Spotlight, Control Center…), no trademarked logos.
