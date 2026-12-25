// The unified app list: built-in apps and the apps the user installed, seen the same way by the
// Dock, the Apps app, Spotlight and the desktop. Also the user's choices about
// them (saved as the "apps" preference): which are hidden, and what the Dock
// holds, in which order.
import { createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { api, type AppInfo } from "./api";
import { apps, launch, openApp } from "./apps/registry";
import { installedApps, launchApp, appWindows } from "./installed";
import { desktopPrefs, homeDir, saveDesktopPrefs, setDesktopPrefs } from "./state";
import type { MenuItem } from "./ui/overlays";
import { InstalledAppIcon } from "./ui/appicon";
import { activeId, focusWindow, requestClose, windows, windowsOf, type AppId, type WinState } from "./wm/store";
import { t } from "./i18n";

export interface AppItem {
  /** "files", or "installed:<id>" */
  key: string;
  name: string;
  kind: "builtin" | "installed";
  /** can't be hidden: the desktop needs it */
  required: boolean;
  /** built-in id (kind "builtin") */
  app?: AppId;
  installed?: AppInfo;
  icon: (size: number, cls?: string) => JSX.Element;
  /** focus its window, or open it */
  open: () => void;
  /** a new window, when the app has several */
  newWindow?: () => void;
  windows: () => WinState[];
}

/** Built-ins in their default order; the first ones form the default Dock. */
const BUILTIN_ORDER: AppId[] = ["files", "terminal", "editor", "code", "services", "tasks", "activity", "logs", "users", "network", "disks", "updates", "packages", "containers", "settings", "apps", "preview", "about"];
const DEFAULT_DOCK = ["files", "terminal", "editor", "code", "services", "activity", "logs", "users", "network", "disks", "updates", "settings", "apps"];
const REQUIRED = new Set<string>(["files", "terminal", "editor", "preview", "settings", "apps", "about"]);

export const appKey = (id: string) => `installed:${id}`;

function builtin(app: AppId): AppItem {
  const def = apps[app];
  return {
    key: app,
    name: def.name,
    kind: "builtin",
    required: REQUIRED.has(app),
    app,
    icon: (size, cls) => def.icon({ size, class: cls }),
    open: () => openApp(app),
    newWindow: def.single ? undefined : () => launch(app, app === "files" ? { path: homeDir() } : {}),
    windows: () => windowsOf(app),
  };
}

function fromInstalled(p: AppInfo): AppItem {
  return {
    key: appKey(p.id),
    name: p.name,
    kind: "installed",
    required: false,
    installed: p,
    icon: (size, cls) => InstalledAppIcon({ app: p, size, class: cls }),
    open: () => launchApp(p),
    windows: () => appWindows(p.id),
  };
}

interface AppPrefs {
  hidden: string[];
  /** keys in the Dock, in order; null: the default Dock */
  dock: string[] | null;
}

const [prefs, setPrefs] = createSignal<AppPrefs>({ hidden: [], dock: null });

export async function loadAppPrefs() {
  const p = await api.getPref<Partial<AppPrefs>>("apps").catch(() => ({}) as Partial<AppPrefs>);
  setPrefs({
    hidden: Array.isArray(p.hidden) ? p.hidden : [],
    dock: Array.isArray(p.dock) ? p.dock : null,
  });
}

let saveTimer = 0;
function update(fn: (p: AppPrefs) => AppPrefs) {
  setPrefs(fn);
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => api.putPref("apps", prefs()).catch(() => {}), 300);
}

export const isHidden = (key: string) => prefs().hidden.includes(key);

export function setHidden(key: string, hidden: boolean) {
  if (hidden && REQUIRED.has(key)) return;
  update((p) => ({
    hidden: hidden ? [...new Set([...p.hidden, key])] : p.hidden.filter((k) => k !== key),
    dock: p.dock,
  }));
}

/** Every app, hidden ones included, built-ins first. */
export function everyApp(): AppItem[] {
  return [
    ...BUILTIN_ORDER.map(builtin),
    ...installedApps()
      .filter((p) => p.app && !p.revoked)
      .map(fromInstalled)
      .sort((a, b) => a.name.localeCompare(b.name)),
  ];
}

export const visibleApps = () => everyApp().filter((a) => !isHidden(a.key));

export const findApp = (key: string) => everyApp().find((a) => a.key === key);

/** Is this built-in available (not hidden)? For "Open in Code" and the like. */
export const builtinVisible = (app: AppId) => !isHidden(app);

export function appOfWindow(w: WinState): AppItem | undefined {
  return w.app === "app" ? findApp(appKey(w.props.appId)) : findApp(w.app);
}

function defaultDock(): string[] {
  const added = installedApps()
    .filter((p) => p.app && p.app.dock !== false)
    .map((p) => appKey(p.id));
  return [...DEFAULT_DOCK, ...added];
}

/** Keys kept in the Dock, in order (hidden or uninstalled apps left out). */
export function dockKeys(): string[] {
  const all = new Set(visibleApps().map((a) => a.key));
  return (prefs().dock ?? defaultDock()).filter((k) => all.has(k));
}

export const inDock = (key: string) => dockKeys().includes(key);

/** Put the Dock in this order (keys from dockKeys). */
export function setDock(keys: string[]) {
  update((p) => ({ hidden: p.hidden, dock: [...new Set(keys)] }));
}

export function keepInDock(key: string, keep: boolean, at?: number) {
  const cur = (prefs().dock ?? defaultDock()).filter((k) => k !== key);
  if (keep) cur.splice(at ?? cur.length, 0, key);
  setDock(cur);
}

/** Open apps that are not kept in the Dock: shown after the kept ones, like on a Mac. */
export function runningOutsideDock(): AppItem[] {
  const kept = new Set(dockKeys());
  const seen = new Set<string>();
  const out: AppItem[] = [];
  for (const w of windows) {
    const a = appOfWindow(w);
    if (a && !kept.has(a.key) && !seen.has(a.key)) {
      seen.add(a.key);
      out.push(a);
    }
  }
  return out;
}

export const resetDock = () => update((p) => ({ hidden: p.hidden, dock: null }));

export const onDesktop = (key: string) => desktopPrefs.apps.includes(key);

/** at: where to put the icon (desktop coordinates, below the menu bar) */
export function setOnDesktop(key: string, on: boolean, at?: { x: number; y: number }) {
  setDesktopPrefs((d) => {
    if (on) {
      if (!d.apps.includes(key)) d.apps.push(key);
      if (at) d.positions[`app:${key}`] = at;
    } else {
      d.apps = d.apps.filter((a) => a !== key);
      delete d.positions[`app:${key}`];
    }
  });
  saveDesktopPrefs();
}

export function appMenuItems(a: AppItem, opts: { from: "dock" | "apps" | "desktop" }): MenuItem[] {
  const ws = a.windows();
  const items: MenuItem[] = [];
  if (opts.from === "dock" && ws.length) {
    for (const w of ws) items.push({ label: w.title || a.name, checked: w.id === activeId(), action: () => focusWindow(w.id) });
    items.push("separator");
  }
  items.push({ label: t("common.open"), action: a.open });
  if (a.newWindow) items.push({ label: t("applist.newWindow"), action: a.newWindow });
  items.push("separator", {
    label: t("applist.options"),
    submenu: [
      { label: t("applist.keepInDock"), checked: inDock(a.key), action: () => keepInDock(a.key, !inDock(a.key)) },
      { label: t("applist.showOnDesktop"), checked: onDesktop(a.key), action: () => setOnDesktop(a.key, !onDesktop(a.key)) },
      ...(a.required ? [] : (["separator", { label: t("applist.hide"), action: () => hideApp(a) }] as MenuItem[])),
    ],
  });
  if (opts.from !== "apps") items.push({ label: t("applist.showInApps"), action: () => launch("apps", a.kind === "installed" ? { tab: "installed" } : {}) });
  if (ws.length) items.push("separator", { label: t("applist.quit"), action: () => ws.forEach((w) => requestClose(w.id)) });
  return items;
}

/** Hide an app: out of the Dock, the desktop and menus; it stays listed in Apps. */
export function hideApp(a: AppItem) {
  a.windows().forEach((w) => requestClose(w.id));
  setHidden(a.key, true);
  if (onDesktop(a.key)) setOnDesktop(a.key, false);
}
