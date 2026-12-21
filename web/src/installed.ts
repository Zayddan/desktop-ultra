// Installed apps as the desktop sees them: list, per-user on/off,
// launching, and their "Open With" entries in context menus.
import { createSignal } from "solid-js";
import { isHidden, keepInDock, appKey, setHidden } from "./applist";
import { api, extOf, type Entry, type AppInfo } from "./api";
import { openWindow, windows, focusWindow } from "./wm/store";
import { toast, type MenuItem } from "./ui/overlays";
import { t } from "./i18n";

const [list, setList] = createSignal<AppInfo[]>([]);
export const installedApps = list;
/** turned off = hidden in the app list (Apps app) */
export const isAppEnabled = (id: string) => !isHidden(appKey(id)) && !list().find((p) => p.id === id)?.revoked;
export const enabledApps = () => list().filter((p) => isAppEnabled(p.id));

export async function loadInstalledApps() {
  try {
    const r = await api.installedApps();
    setList(r.apps);
    announceRevoked(r.apps);
    return r;
  } catch {
    return null;
  }
}

const SEEN = "du-revoked-seen";

/** Tells once per app version that it was turned off. */
function announceRevoked(apps: AppInfo[]) {
  let seen: string[] = [];
  try {
    seen = JSON.parse(localStorage.getItem(SEEN) || "[]");
  } catch {}
  const fresh = apps.filter((p) => p.revoked && !seen.includes(`${p.id}@${p.version}`));
  for (const p of fresh) {
    toast(p.revoked!.reason ? t("installed.revokedWhy", { name: p.name, reason: p.revoked!.reason }) : t("installed.revoked", { name: p.name }), "error");
  }
  if (fresh.length) localStorage.setItem(SEEN, JSON.stringify([...seen, ...fresh.map((p) => `${p.id}@${p.version}`)].slice(-100)));
}

export function setAppEnabled(id: string, on: boolean) {
  setHidden(appKey(id), !on);
}

/** After installing: into the Dock, unless its manifest says otherwise. */
export function appInstalled(p: AppInfo) {
  if (p.app && p.app.dock !== false) keepInDock(appKey(p.id), true);
}

export const appWindows = (id: string) => windows.filter((w) => w.app === "app" && w.props.appId === id);

/** Open the app's window (a new one when a file is given). */
export function launchApp(p: AppInfo, args: { file?: string } = {}) {
  if (!args.file) {
    const open = appWindows(p.id);
    if (open.length) return focusWindow(open[open.length - 1].id);
  }
  const title = args.file ? `${args.file.split("/").pop()} — ${p.name}` : p.name;
  openWindow("app", title, { appId: p.id, name: p.name, ...args }, { w: p.app?.width || 720, h: p.app?.height || 520 });
}

/** "Open With <app>" entries for a file or folder (short: just the name, for an "Open With" submenu). */
export function appOpeners(entry: Entry, short = false): MenuItem[] {
  const out: MenuItem[] = [];
  const ext = extOf(entry.name);
  for (const p of enabledApps()) {
    const o = p.opens?.find((o) => (entry.dir ? o.folders : !o.folders && (!o.extensions?.length || o.extensions.includes(ext))));
    if (o) out.push({ label: short ? p.name : o.label || t("installed.openWith", { name: p.name }), action: () => launchApp(p, { file: entry.path }) });
  }
  return out;
}
