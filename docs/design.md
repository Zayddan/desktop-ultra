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
| `sidebar` | apps with sections or a list to pick from: Files, Settings, Services, Users & Groups, Network, Apps, Containers | a barely see-through sidebar on the full height, with the app's icon and name on top; the content has a toolbar naming the current view |
| `toolbar` | apps with a single view: Activity, Logs, Disks, Software Update, Packages | the app's toolbar is the title bar: its icon, its name, then its tools |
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

A `toolbar` window starts with `<Toolbar app="myapp">…</Toolbar>`.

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

## Text

- The interface is in English. Use title case for buttons and menu items
  ("Remove Unused…"), and sentence case for sentences.
- An ellipsis (…) ends a button that opens a dialog before acting.
- Name things after what the user sees, not after the implementation.
- Never use the names or images of other companies' products: no Apple names
  (Finder, Spotlight, Control Center…), no trademarked logos.
