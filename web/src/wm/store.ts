// Window manager state. Client-only app: a module-scope store is fine here.
//
// Solid 2 note: setters are batched and applied on the next microtask, so a
// read right after a write still sees the previous value. Helpers below
// therefore compute from what they know instead of re-reading the store.
import { createSignal, createStore } from "solid-js";
import { phone } from "../phone";

export type AppId =
  | "files"
  | "terminal"
  | "editor"
  | "code"
  | "app"
  | "apps"
  | "preview"
  | "services"
  | "tasks"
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
  /** times it was opened on something while open already, maybe the same as before */
  asked?: number;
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
  // a phone doesn't use the size: keep the app's own for the next computer
  const w = phone() ? size.w : Math.min(size.w, vw - 24);
  const h = phone() ? size.h : Math.min(size.h, vh - 16);
  const off = (cascade++ % 8) * 26;
  // its buttons stay within reach: not off the screen, not under the Dock
  const x = Math.max(12, Math.min(Math.round((vw - w) / 2) - 90 + off, vw - w - 12));
  const y = MENUBAR_H + Math.max(8, Math.min(Math.round((vh - h) / 2) - 50 + off, vh - h - 8));
  const id = nextId++;
  const win: WinState = {
    id, app, title, props, x, y, w, h, z: ++topZ, minimized: false, maximized: false, anim: null,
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
  closeHooks.get(id)?.();
  closeHooks.delete(id);
  update(id, (d) => {
    d.anim = "closing";
  });
  if (activeId() === id) focusTopmost(id);
  setTimeout(() => setWindows((ws) => ws.filter((w) => w.id !== id)), 140);
}

// Closing a window, not signing out or reloading: the app lets go of what it
// kept for later (the terminal's shell, the editor's draft).
const closeHooks = new Map<number, () => void>();

export function onWindowClose(id: number, fn: () => void) {
  closeHooks.set(id, fn);
  return () => {
    if (closeHooks.get(id) === fn) closeHooks.delete(id);
  };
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

/** Phones: back to the desktop, everything stays open. */
export function goHome() {
  for (const w of windows) if (!w.minimized && !w.anim) minimizeWindow(w.id);
  setActiveId(null);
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

/** an app already open is asked to show something */
export function askWindow(id: number, props: Record<string, any>) {
  update(id, (d) => {
    Object.assign(d.props, props);
    d.asked = (d.asked ?? 0) + 1;
  });
}

export function setWindowTitle(id: number, title: string) {
  update(id, (d) => {
    d.title = title;
  });
}

// What an app needs to come back where it was after a reload (the folder
// shown, the open project...): merged into its props when the session is
// saved. See wm/session.ts.
const [stateSources, setStateSources] = createSignal<Record<number, () => Record<string, unknown>>>({});

/** Register the state to keep for window `id`; returns the unregister function. */
export function provideState(id: number, state: () => Record<string, unknown>) {
  setStateSources((s) => ({ ...s, [id]: state }));
  return () =>
    setStateSources((s) => {
      const next = { ...s };
      delete next[id];
      return next;
    });
}

export type SavedWindow = Pick<WinState, "app" | "title" | "props" | "x" | "y" | "w" | "h" | "z" | "minimized" | "maximized">;

/** The windows as they should come back, in stacking order. */
export function windowsSnapshot(): SavedWindow[] {
  const sources = stateSources();
  return windows
    .filter((w) => w.anim !== "closing")
    .sort((a, b) => a.z - b.z)
    .map((w) => ({
      app: w.app,
      title: w.title,
      props: { ...w.props, ...(sources[w.id]?.() ?? {}) },
      x: w.x,
      y: w.y,
      w: w.w,
      h: w.h,
      z: w.z,
      minimized: w.minimized,
      maximized: w.maximized,
    }));
}

/** Reopen saved windows, kept inside this screen. */
export function restoreWindows(saved: SavedWindow[], active: boolean) {
  const vw = window.innerWidth;
  const vh = window.innerHeight - DOCK_RESERVE;
  const list: WinState[] = saved.map((s) => {
    const w = Math.min(s.w, vw - 24);
    const h = Math.min(s.h, vh - MENUBAR_H - 16);
    const place = phone() ? {} : { w, h, x: Math.max(0, Math.min(s.x, vw - w)), y: Math.max(MENUBAR_H, Math.min(s.y, vh - h)) };
    return {
      ...s,
      ...place,
      id: nextId++,
      z: ++topZ,
      anim: null,
    };
  });
  setWindows((ws) => {
    ws.unshift(...list);
  });
  const top = [...list].reverse().find((w) => !w.minimized);
  if (active && top) setActiveId(top.id);
}
