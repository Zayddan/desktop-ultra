// Window manager state. Client-only app: a module-scope store is fine here.
//
// Solid 2 note: setters are batched and applied on the next microtask, so a
// read right after a write still sees the previous value. Helpers below
// therefore compute from what they know instead of re-reading the store.
import { createSignal, createStore } from "solid-js";

export type AppId =
  | "files"
  | "terminal"
  | "editor"
  | "code"
  | "app"
  | "apps"
  | "preview"
  | "services"
  | "activity"
  | "logs"
  | "users"
  | "network"
  | "disks"
  | "updates"
  | "packages"
  | "containers"
  | "settings"
  | "about";

export interface WinState {
  id: number;
  app: AppId;
  title: string;
  props: Record<string, any>;
  x: number;
  y: number;
  w: number;
  h: number;
  z: number;
  minimized: boolean;
  maximized: boolean;
  /** transient animation state */
  anim: "closing" | "minimizing" | null;
}

export const MENUBAR_H = 28;
/** Space kept for the Dock when a window is zoomed. */
export const DOCK_RESERVE = 84;

const [windows, setWindows] = createStore<WinState[]>([]);
const [activeId, setActiveId] = createSignal<number | null>(null);
export { windows, activeId };

let nextId = 1;
let topZ = 10;
let cascade = 0;

function update(id: number, fn: (w: WinState) => void) {
  setWindows((ws) => {
    const w = ws.find((x) => x.id === id);
    if (w) fn(w);
  });
}

const find = (id: number) => windows.find((w) => w.id === id);

export function openWindow(app: AppId, title: string, props: Record<string, any>, size: { w: number; h: number }) {
  const vw = window.innerWidth;
  const vh = window.innerHeight - MENUBAR_H - DOCK_RESERVE;
  const w = Math.min(size.w, vw - 24);
  const h = Math.min(size.h, vh - 16);
  const off = (cascade++ % 8) * 26;
  const x = Math.max(12, Math.round((vw - w) / 2) - 90 + off);
  const y = MENUBAR_H + Math.max(10, Math.round((vh - h) / 2) - 50 + off);
  const id = nextId++;
  const win: WinState = {
    id, app, title, props, x, y, w, h, z: ++topZ, minimized: false, maximized: vw < 700, anim: null,
  };
  setWindows((ws) => {
    ws.push(win);
  });
  setActiveId(id);
  return id;
}

/** Focus the highest visible window other than `exclude`. */
function focusTopmost(exclude: number) {
  let best: WinState | undefined;
  for (const w of windows) {
    if (w.id !== exclude && !w.minimized && !w.anim && (!best || w.z > best.z)) best = w;
  }
  setActiveId(best ? best.id : null);
}

/** Close with the closing animation. */
export function closeWindow(id: number) {
  closeGuards.delete(id);
  update(id, (d) => {
    d.anim = "closing";
  });
  if (activeId() === id) focusTopmost(id);
  setTimeout(() => setWindows((ws) => ws.filter((w) => w.id !== id)), 140);
}

// Apps (e.g. the editor) can veto closing, to protect unsaved work.
const closeGuards = new Map<number, () => boolean | Promise<boolean>>();

export function setCloseGuard(id: number, guard: (() => boolean | Promise<boolean>) | null) {
  if (guard) closeGuards.set(id, guard);
  else closeGuards.delete(id);
}

/** Close unless the app's guard says no (the red button). */
export async function requestClose(id: number) {
  const guard = closeGuards.get(id);
  if (guard && !(await guard())) return;
  closeWindow(id);
}

export function focusWindow(id: number) {
  const w = find(id);
  if (!w || w.anim === "closing") return;
  if (w.z !== topZ || w.minimized) {
    const z = ++topZ;
    update(id, (d) => {
      d.z = z;
      d.minimized = false;
      d.anim = null;
    });
  }
  setActiveId(id);
}

/** Clicking the desktop: no window is active. */
export function blurWindows() {
  setActiveId(null);
}

export function minimizeWindow(id: number) {
  update(id, (d) => {
    d.anim = "minimizing";
  });
  if (activeId() === id) focusTopmost(id);
  setTimeout(
    () =>
      update(id, (d) => {
        if (d.anim === "minimizing") {
          d.anim = null;
          d.minimized = true;
        }
      }),
    260
  );
}

export function toggleMaximize(id: number) {
  update(id, (d) => {
    d.maximized = !d.maximized;
  });
}

export function setWindowRect(id: number, r: Partial<Pick<WinState, "x" | "y" | "w" | "h">>) {
  update(id, (d) => {
    Object.assign(d, r);
  });
}

export function unmaximizeAt(id: number, r: Pick<WinState, "x" | "y">) {
  update(id, (d) => {
    d.maximized = false;
    d.x = r.x;
    d.y = r.y;
  });
}

export function closeAllWindows() {
  setWindows(() => []);
  setActiveId(null);
}

/** Windows of an app, most recently focused first. */
export function windowsOf(app: AppId) {
  return windows.filter((w) => w.app === app && w.anim !== "closing").sort((a, b) => b.z - a.z);
}

/** Dock click: bring the app's windows forward (restoring minimized ones). */
export function activateApp(app: AppId) {
  const ws = windowsOf(app);
  if (!ws.length) return false;
  const visible = ws.filter((w) => !w.minimized);
  focusWindow((visible[0] ?? ws[0]).id);
  return true;
}

export function bringAllToFront() {
  const visible = windows.filter((w) => !w.minimized && !w.anim).sort((a, b) => a.z - b.z);
  for (const w of visible) focusWindow(w.id);
}

// Apps derive their title (folder name, "● file" when modified...). Instead
// of copying it into the store with an effect (a frame late), each app
// provides an accessor that the title bar and menus read directly.
const [titleSources, setTitleSources] = createSignal<Record<number, () => string>>({});

/** Register a derived title for window `id`; returns the unregister function. */
export function provideTitle(id: number, title: () => string) {
  setTitleSources((s) => ({ ...s, [id]: title }));
  return () =>
    setTitleSources((s) => {
      const next = { ...s };
      delete next[id];
      return next;
    });
}

/** The title to display: the app's derived title, else the stored one. */
export function windowTitle(w: WinState) {
  const derived = titleSources()[w.id];
  return derived ? derived() : w.title;
}

/** Set the stored title (for titles that come from outside, e.g. a shell). */
/** Merge props into a window's (e.g. reopening a single-window app on another tab). */
export function setWindowProps(id: number, props: Record<string, any>) {
  update(id, (d) => {
    Object.assign(d.props, props);
  });
}

export function setWindowTitle(id: number, title: string) {
  update(id, (d) => {
    d.title = title;
  });
}
