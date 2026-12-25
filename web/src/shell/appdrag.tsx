// Dragging an app icon (from the Dock, the Apps window or a desktop
// shortcut), Mac-style: the icon follows the pointer, the Dock opens a gap
// where it would land, it flies into place on release, and an icon dragged
// out of the Dock goes "poof".
import { createSignal, Show } from "solid-js";
import { findApp, inDock, keepInDock, setDock, dockKeys } from "../applist";
import { t } from "../i18n";

export type DragSource = "dock" | "apps" | "desktop";

interface DragState {
  key: string;
  source: DragSource;
  x: number;
  y: number;
  /** pointer offset inside the icon, so it doesn't jump */
  ox: number;
  oy: number;
  size: number;
  /** where it would go in the Dock (index among kept icons), or null */
  insert: number | null;
  /** dragged out of the Dock: released, it is removed */
  removing: boolean;
  phase: "drag" | "fly" | "poof" | "back";
  /** destination of the fly / back animation */
  to?: { x: number; y: number; size: number };
}

const [drag, setDrag] = createSignal<DragState | null>(null);
export const appDrag = drag;

const THRESHOLD = 5;
/** how far above the Dock an icon from the Dock must go to be removed */
const REMOVE_DISTANCE = 64;
/** the Dock catches icons a bit above itself */
const DOCK_MARGIN = 40;

/** Was the last pointer-up the end of a drag (so the click must be ignored)? */
let justDragged = false;
export const consumeDragClick = () => {
  const j = justDragged;
  justDragged = false;
  return j;
};

function dockRect() {
  return document.querySelector(".dock")?.getBoundingClientRect() ?? null;
}

/** Index among the Dock's kept icons where x would land (the dragged one left out). */
function insertIndex(x: number, skip: string) {
  let i = 0;
  for (const el of document.querySelectorAll<HTMLElement>(".dock .dock-item[data-kept]")) {
    if (el.dataset.key === skip) continue;
    const r = el.getBoundingClientRect();
    if (x > r.left + r.width / 2) i++;
  }
  return i;
}

/** Where the gap opened in the Dock is (the icon next to it carries a margin). */
function gapRect() {
  const before = document.querySelector<HTMLElement>(".dock .dock-item.gap-before");
  const after = document.querySelector<HTMLElement>(".dock .dock-item.gap-after");
  const el = before ?? after;
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const h = r.height;
  // the landed icon sits one Dock spacing (4px) away from its neighbour
  const left = before ? r.left - 4 - h : r.right + 4;
  return { left, top: r.top, width: h, height: h };
}

/** Swap Dock icons and gaps without the margin animation (one Dock change, not a slide). */
function settleDock() {
  document.body.classList.add("dock-settling");
  requestAnimationFrame(() => requestAnimationFrame(() => document.body.classList.remove("dock-settling")));
}

/** Call from pointerdown on an app icon. The drag starts once the pointer moves. */
export function startAppDrag(e: PointerEvent, key: string, source: DragSource, iconEl: HTMLElement, opts: { onDesktopDrop?: (x: number, y: number) => void } = {}) {
  // a finger scrolls the icons: the app's menu keeps, adds and removes them
  if (e.button !== 0 || e.pointerType === "touch") return;
  const sx = e.clientX;
  const sy = e.clientY;
  const r = iconEl.getBoundingClientRect();
  const size = Math.min(r.width, r.height) || 56;
  let started = false;

  const move = (m: PointerEvent) => {
    if (!started) {
      if (Math.hypot(m.clientX - sx, m.clientY - sy) < THRESHOLD) return;
      started = true;
      document.body.classList.add("app-dragging");
      // the icon leaves its slot and a gap opens in the same place
      if (source === "dock") settleDock();
    }
    const d = dockRect();
    let insert: number | null = null;
    let removing = false;
    if (d) {
      const overDock = m.clientY >= d.top - DOCK_MARGIN && m.clientX >= d.left - 30 && m.clientX <= d.right + 30;
      if (source === "dock") {
        removing = m.clientY < d.top - REMOVE_DISTANCE;
        if (!removing) insert = insertIndex(m.clientX, key);
      } else if (overDock) insert = insertIndex(m.clientX, key);
    }
    setDrag({ key, source, x: m.clientX, y: m.clientY, ox: sx - r.left, oy: sy - r.top, size, insert, removing, phase: "drag" });
  };

  const end = (u: PointerEvent) => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", end);
    window.removeEventListener("pointercancel", end);
    document.body.classList.remove("app-dragging");
    if (!started) return;
    justDragged = true;
    setTimeout(() => (justDragged = false), 80);
    const st = drag();
    if (!st) return;

    if (st.removing) {
      setDrag({ ...st, phase: "poof" });
      setTimeout(() => {
        keepInDock(key, false);
        setDrag(null);
      }, 260);
      return;
    }
    if (st.insert !== null) {
      // fly into the gap, then commit the new order
      const gap = gapRect();
      const keys = dockKeys().filter((k) => k !== key);
      keys.splice(st.insert, 0, key);
      const commit = () => {
        // the icon takes the gap's place at once: no margin animation, or the
        // whole Dock would slide while the gap closes
        settleDock();
        if (source === "dock" || inDock(key)) setDock(keys);
        else keepInDock(key, true, st.insert!);
        setDrag(null);
      };
      if (gap) {
        setDrag({ ...st, phase: "fly", to: { x: gap.left + gap.width / 2, y: gap.top + gap.height / 2, size: gap.height } });
        setTimeout(commit, 220);
      } else commit();
      return;
    }
    // dropped on the desktop: a shortcut there
    if (source === "apps" && opts.onDesktopDrop) {
      const under = document.elementFromPoint(u.clientX, u.clientY);
      if (under?.closest(".desktop-icons") && !under.closest(".window")) {
        opts.onDesktopDrop(u.clientX, u.clientY);
        setDrag(null);
        return;
      }
    }
    // nowhere useful: back to where it came from
    setDrag({ ...st, phase: "back", to: { x: r.left + r.width / 2, y: r.top + r.height / 2, size } });
    setTimeout(() => setDrag(null), 240);
  };

  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", end);
  window.addEventListener("pointercancel", end);
}

/** The floating icon, rendered once by the desktop. */
export function AppDragGhost() {
  return (
    <Show when={drag()}>
      {(d) => {
        const app = () => findApp(d().key);
        const style = () => {
          const s = d();
          if ((s.phase === "fly" || s.phase === "back") && s.to) {
            return { left: `${s.to.x - s.to.size / 2}px`, top: `${s.to.y - s.to.size / 2}px`, width: `${s.to.size}px`, height: `${s.to.size}px` };
          }
          const size = Math.max(52, s.size);
          return { left: `${s.x - (s.ox / s.size) * size}px`, top: `${s.y - (s.oy / s.size) * size}px`, width: `${size}px`, height: `${size}px` };
        };
        return (
          <div class={["app-ghost", d().phase, { removing: d().removing }]} style={style()}>
            {app()?.icon(100, "app-ghost-svg")}
            <Show when={d().removing && d().phase === "drag"}>
              <span class="app-ghost-tip">{t("common.remove")}</span>
            </Show>
          </div>
        );
      }}
    </Show>
  );
}
