// Widgets on the desktop: which ones, where, at what size, their settings.
// Saved as the "widgets" preference. What a widget kind is (built-in or
// declared by an app) lives in shell/widgets/.
import { createSignal } from "solid-js";
import { api } from "./api";
import { phone } from "./phone";
import { DOCK_RESERVE, MENUBAR_H } from "./wm/store";
import { t } from "./i18n";

export type WidgetSize = "small" | "medium" | "large";
export const WIDGET_SIZES: WidgetSize[] = ["small", "medium", "large"];
export const SIZE_NAMES: Record<WidgetSize, string> = { small: t("widgets.small"), medium: t("widgets.medium"), large: t("widgets.large") };

/** a small widget is one unit square; medium two units wide; large two by two */
export const UNIT = 164;
export const GAP = 16;
export const sizePx = (s: WidgetSize) => ({ w: s === "small" ? UNIT : UNIT * 2 + GAP, h: s === "large" ? UNIT * 2 + GAP : UNIT });

export interface WidgetInst {
  id: string;
  /** "clock", "system", … or "app:<app id>/<widget id>" for an app's widget */
  kind: string;
  size: WidgetSize;
  /** top-left corner, in desktop coordinates (under the menu bar) */
  x: number;
  y: number;
  config?: Record<string, unknown>;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const DEFAULTS: Omit<WidgetInst, "id">[] = [
  { kind: "clock", size: "small", x: 24, y: 24 },
  { kind: "system", size: "small", x: 24 + UNIT + GAP, y: 24 },
];

const [items, setItems] = createSignal<WidgetInst[]>([]);
const [loaded, setLoaded] = createSignal(false);
export const widgetItems = items;
export const widgetsLoaded = loaded;

const newId = () => Math.random().toString(36).slice(2, 10);

export async function loadWidgetPrefs() {
  const p = await api.getPref<{ items?: WidgetInst[] }>("widgets").catch(() => ({}) as { items?: WidgetInst[] });
  setItems(Array.isArray(p.items) ? p.items.filter((w) => w && typeof w.kind === "string" && WIDGET_SIZES.includes(w.size)) : DEFAULTS.map((d) => ({ ...d, id: newId() })));
  setLoaded(true);
}

let saveTimer = 0;
function update(fn: (l: WidgetInst[]) => WidgetInst[]) {
  setItems(fn);
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => api.putPref("widgets", { items: items() }).catch(() => {}), 300);
}

export const rectOf = (w: Pick<WidgetInst, "x" | "y" | "size">): Rect => ({ x: w.x, y: w.y, ...sizePx(w.size) });
/** where widgets are: desktop icons keep out of them */
export const widgetRects = () => items().map(rectOf);

/** where the desktop icons are (DesktopIcons keeps this up to date): new widgets keep out of them */
// the desktop is read again every few seconds: the same places are no change
const [iconRects, setIconRectsSignal] = createSignal<Rect[]>([], {
  equals: (a, b) => a.length === b.length && a.every((r, i) => r.x === b[i].x && r.y === b[i].y && r.w === b[i].w && r.h === b[i].h),
});
export const setIconRects = setIconRectsSignal;

const overlaps = (a: Rect, b: Rect, margin = GAP) =>
  a.x < b.x + b.w + margin && b.x < a.x + a.w + margin && a.y < b.y + b.h + margin && b.y < a.y + a.h + margin;

/** the area widgets can use, in desktop coordinates; a phone lists them, and
 *  places new ones for the next computer */
export const desktopArea = () => phone() ? { w: 1280, h: 640 } : ({ w: window.innerWidth, h: window.innerHeight - MENUBAR_H - DOCK_RESERVE });

const STEP = 8;
const snap = (v: number) => Math.round(v / STEP) * STEP;

/**
 * Nearest free place for a widget of this size around `near` (or the first
 * one from the top left), not on another widget (`except` left out) nor on
 * the desktop icons.
 */
export function freeSpot(size: WidgetSize, near?: { x: number; y: number }, except?: string) {
  const { w, h } = sizePx(size);
  const area = desktopArea();
  const maxX = Math.max(0, area.w - w - 8);
  const maxY = Math.max(0, area.h - h);
  const others = items()
    .filter((i) => i.id !== except)
    .map(rectOf);
  const icons = iconRects();
  const free = (x: number, y: number) => {
    const r = { x, y, w, h };
    return !others.some((o) => overlaps(r, o)) && !icons.some((o) => overlaps(r, o, 0));
  };
  if (near) {
    const sx = Math.min(maxX, Math.max(0, snap(near.x)));
    const sy = Math.min(maxY, Math.max(0, snap(near.y)));
    if (free(sx, sy)) return { x: sx, y: sy };
    // rings of growing distance around the wanted place
    for (let r = 1; r < 200; r++) {
      let best: { x: number; y: number; d: number } | null = null;
      for (let dx = -r; dx <= r; dx++) {
        for (const dy of Math.abs(dx) === r ? range(-r, r) : [-r, r]) {
          const x = sx + dx * STEP;
          const y = sy + dy * STEP;
          if (x < 0 || y < 0 || x > maxX || y > maxY || !free(x, y)) continue;
          const d = Math.hypot(x - near.x, y - near.y);
          if (!best || d < best.d) best = { x, y, d };
        }
      }
      if (best) return { x: best.x, y: best.y };
    }
    return { x: sx, y: sy };
  }
  // reading order from the top left, along the widgets' grid
  for (let y = 24; y <= maxY; y += STEP) {
    for (let x = 24; x <= maxX; x += STEP) if (free(x, y)) return { x, y };
  }
  return { x: 24, y: 24 };
}

function range(a: number, b: number) {
  const out: number[] = [];
  for (let i = a; i <= b; i++) out.push(i);
  return out;
}

export function addWidget(kind: string, size: WidgetSize, near?: { x: number; y: number }) {
  const at = freeSpot(size, near);
  const w: WidgetInst = { id: newId(), kind, size, ...at };
  update((l) => [...l, w]);
  return w;
}

export const removeWidget = (id: string) => update((l) => l.filter((w) => w.id !== id));

export function moveWidget(id: string, to: { x: number; y: number }) {
  const w = items().find((i) => i.id === id);
  if (!w) return;
  const at = freeSpot(w.size, to, id);
  update((l) => l.map((i) => (i.id === id ? { ...i, ...at } : i)));
}

export function resizeWidget(id: string, size: WidgetSize) {
  const w = items().find((i) => i.id === id);
  if (!w || w.size === size) return;
  const at = freeSpot(size, { x: w.x, y: w.y }, id);
  update((l) => l.map((i) => (i.id === id ? { ...i, size, ...at } : i)));
}

export function setWidgetConfig(id: string, config: Record<string, unknown>) {
  update((l) => l.map((i) => (i.id === id ? { ...i, config: { ...i.config, ...config } } : i)));
}

/** "Edit Widgets": the gallery is open, widgets show their remove button */
const [editing, setEditing] = createSignal(false);
export const editingWidgets = editing;
export const setEditingWidgets = setEditing;
