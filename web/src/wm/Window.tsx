import { createEffect, createSignal, For, Match, Show, Switch, untrack } from "solid-js";
import {
  activeId,
  focusWindow,
  goHome,
  minimizeWindow,
  requestClose,
  setWindowRect,
  toggleMaximize,
  unmaximizeAt,
  windowTitle,
  DOCK_RESERVE,
  MENUBAR_H,
  type WinState,
} from "./store";
import { apps } from "../apps/registry";
import { installedApps } from "../installed";
import { InstalledAppIcon } from "../ui/appicon";
import AppHost from "../apps/AppHost";
import AppsApp from "../apps/Apps";
import Files from "../apps/Files";
import Terminal from "../apps/Terminal";
import Editor from "../apps/Editor";
import Preview from "../apps/Preview";
import About from "../apps/About";
import Services from "../apps/Services";
import Tasks from "../apps/Tasks";
import Activity from "../apps/Activity";
import Logs from "../apps/Logs";
import Code from "../apps/Code";
import Users from "../apps/Users";
import Network from "../apps/Network";
import Disks from "../apps/Disks";
import Updates from "../apps/Updates";
import Packages from "../apps/Packages";
import Containers from "../apps/Containers";
import Settings from "../apps/SettingsApp";
import { phone } from "../phone";
import { enterArea, modalOpen, tabbing } from "../ui/focus";
import { menuOpen } from "../ui/overlays";
import { t } from "../i18n";

const MIN_W = 360;
const MIN_H = 220;
type Dir = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
const DIRS: Dir[] = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];

/** Window buttons: minimize, zoom, close — on the right, glyphs always visible. */
export function WindowControls(props: { win: WinState }) {
  return (
    <div class="win-controls" data-no-drag>
      <Show
        when={!phone()}
        fallback={
          <button class="wc" aria-label={t("menubar.desktop")} onClick={goHome}>
            <svg viewBox="0 0 12 12"><path d="M1.8 5.8L6 2.2l4.2 3.6M3 5v4.8h6V5" /></svg>
          </button>
        }
      >
        <button class="wc wc-min" aria-label={t("menubar.minimize")} title={t("menubar.minimize")} onClick={() => minimizeWindow(props.win.id)}>
          <svg viewBox="0 0 12 12"><path d="M2.5 6h7" /></svg>
        </button>
        <button class="wc wc-max" aria-label={props.win.maximized ? t("window.restore") : t("menubar.zoom")} title={props.win.maximized ? t("window.restore") : t("menubar.zoom")} onClick={() => toggleMaximize(props.win.id)}>
          <Show when={props.win.maximized} fallback={<svg viewBox="0 0 12 12"><rect x="2.5" y="2.5" width="7" height="7" rx="1.6" /></svg>}>
            <svg viewBox="0 0 12 12"><rect x="2" y="4" width="6" height="6" rx="1.4" /><path d="M4.5 2.2h4a1.3 1.3 0 0 1 1.3 1.3v4" /></svg>
          </Show>
        </button>
      </Show>
      <button class="wc wc-close" aria-label={t("common.close")} title={t("common.close")} onClick={() => requestClose(props.win.id)}>
        <svg viewBox="0 0 12 12"><path d="M3 3l6 6M9 3l-6 6" /></svg>
      </button>
    </div>
  );
}

/** apps that start on their list on a phone: nothing to see before picking */
const LIST_FIRST = new Set(["services", "tasks", "settings"]);

export default function Window(props: { win: WinState }) {
  const app = () => apps[props.win.app];
  // phones: the sidebar slides over the content
  const [side, setSide] = createSignal(untrack(() => LIST_FIRST.has(props.win.app) && !Object.keys(props.win.props).length));

  // the window in front has the keyboard
  let el: HTMLDivElement | undefined;
  createEffect(
    () => activeId() === props.win.id && !props.win.minimized && !phone(),
    (front) => {
      if (!front) return;
      const timer = setTimeout(() => el && !modalOpen() && !menuOpen() && enterArea(el));
      return () => clearTimeout(timer);
    }
  );

  /** Track a pointer drag, calling onMove with the delta. */
  function drag(e: PointerEvent, el: HTMLElement, onMove: (dx: number, dy: number, ev: PointerEvent) => void) {
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    const sx = e.clientX;
    const sy = e.clientY;
    document.body.classList.add("dragging");
    const move = (ev: PointerEvent) => onMove(ev.clientX - sx, ev.clientY - sy, ev);
    const up = () => {
      document.body.classList.remove("dragging");
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  }

  /** Any element marked data-drag-region moves the window (title bars, toolbars). */
  function onPointerDown(e: PointerEvent) {
    focusWindow(props.win.id);
    if (e.button !== 0 || phone()) return;
    const t = e.target as HTMLElement;
    if (!t.closest("[data-drag-region]") || t.closest("button, input, textarea, select, a, [data-no-drag]")) return;
    const id = props.win.id;
    const ox = props.win.x;
    const oy = props.win.y;
    const wasMax = props.win.maximized;
    const w = props.win.w;
    let unmaxed = false;
    drag(e, e.currentTarget as HTMLElement, (dx, dy, ev) => {
      if (wasMax && !unmaxed) {
        if (Math.abs(dx) + Math.abs(dy) < 6) return;
        // pull out of zoom: keep the pointer at the same relative spot
        unmaxed = true;
        const rel = ev.clientX / window.innerWidth;
        unmaximizeAt(id, { x: ev.clientX - w * rel, y: MENUBAR_H });
        return;
      }
      if (unmaxed) {
        setWindowRect(id, { x: ev.clientX - w / 2, y: Math.max(MENUBAR_H, ev.clientY - 14) });
        return;
      }
      const maxY = window.innerHeight - 40;
      setWindowRect(id, { x: ox + dx, y: Math.min(maxY, Math.max(MENUBAR_H, oy + dy)) });
    });
  }

  function onDblClick(e: MouseEvent) {
    if (phone()) return;
    const t = e.target as HTMLElement;
    if (t.closest("[data-drag-region]") && !t.closest("button, input, textarea, [data-no-drag]")) toggleMaximize(props.win.id);
  }

  function startResize(e: PointerEvent, dir: Dir) {
    e.stopPropagation();
    const id = props.win.id;
    focusWindow(id);
    const { x, y, w, h } = props.win;
    drag(e, e.currentTarget as HTMLElement, (dx, dy) => {
      const r = { x, y, w, h };
      if (dir.includes("e")) r.w = Math.max(MIN_W, w + dx);
      if (dir.includes("s")) r.h = Math.max(MIN_H, h + dy);
      if (dir.includes("w")) {
        r.w = Math.max(MIN_W, w - dx);
        r.x = x + (w - r.w);
      }
      if (dir.includes("n")) {
        r.h = Math.max(MIN_H, h - dy);
        r.y = Math.max(MENUBAR_H, y + (h - r.h));
      }
      setWindowRect(id, r);
    });
  }

  const style = () =>
    phone()
      ? { "z-index": String(props.win.z) }
      : props.win.maximized
      ? {
          left: "0px",
          top: `${MENUBAR_H}px`,
          width: "100%",
          height: `calc(100% - ${MENUBAR_H + DOCK_RESERVE}px)`,
          "z-index": String(props.win.z),
        }
      : {
          left: `${props.win.x}px`,
          top: `${props.win.y}px`,
          width: `${props.win.w}px`,
          height: `${props.win.h}px`,
          "z-index": String(props.win.z),
        };

  return (
    <div
      class={[
        "window",
        `chrome-${app().chrome}`,
        `win-${props.win.app}`,
        {
          active: activeId() === props.win.id,
          maximized: props.win.maximized,
          minimized: props.win.minimized,
          "side-open": side(),
          closing: props.win.anim === "closing",
          minimizing: props.win.anim === "minimizing",
        },
      ]}
      ref={el}
      style={style()}
      tabindex="-1"
      onFocusIn={() => tabbing() && activeId() !== props.win.id && focusWindow(props.win.id)}
      onPointerDown={onPointerDown}
      onDblClick={onDblClick}
      role="dialog"
      aria-label={windowTitle(props.win)}
    >
      <Show
        when={app().chrome === "sidebar" || app().chrome === "toolbar"}
        fallback={
          <div class="titlebar" data-drag-region>
            <span class="titlebar-icon">
              {props.win.app === "app" ? <InstalledAppIcon app={installedApps().find((p) => p.id === props.win.props.appId)} size={18} /> : app().icon({ size: 18 })}
            </span>
            <span class="titlebar-title">{windowTitle(props.win)}</span>
            <WindowControls win={props.win} />
          </div>
        }
      >
        {/* these apps draw their own toolbar; the controls float at its right end */}
        <div class="floating-controls">
          <WindowControls win={props.win} />
        </div>
        <Show when={phone() && app().chrome === "sidebar"}>
          <button class="side-toggle" aria-label={t("phone.sidebar")} aria-expanded={side() ? "true" : "false"} onClick={() => setSide(true)}>
            <svg viewBox="0 0 18 18"><rect x="2" y="3" width="14" height="12" rx="2.5" /><path d="M7 3v12" /></svg>
          </button>
          <div class="side-scrim" onClick={() => setSide(false)} />
        </Show>
      </Show>
      <div
        class="window-body"
        onClick={(e) => (e.target as HTMLElement).closest(".sidebar") && (e.target as HTMLElement).closest(".side-item, .svc-row, .sidebar-foot .btn") && setSide(false)}
      >
        <Switch>
          <Match when={props.win.app === "files"}>
            <Files win={props.win} />
          </Match>
          <Match when={props.win.app === "terminal"}>
            <Terminal win={props.win} />
          </Match>
          <Match when={props.win.app === "editor"}>
            <Editor win={props.win} />
          </Match>
          <Match when={props.win.app === "preview"}>
            <Preview win={props.win} />
          </Match>
          <Match when={props.win.app === "tasks"}>
            <Tasks win={props.win} />
          </Match>
          <Match when={props.win.app === "services"}>
            <Services win={props.win} />
          </Match>
          <Match when={props.win.app === "activity"}>
            <Activity win={props.win} />
          </Match>
          <Match when={props.win.app === "logs"}>
            <Logs win={props.win} />
          </Match>
          <Match when={props.win.app === "app"}>
            <AppHost win={props.win} />
          </Match>
          <Match when={props.win.app === "apps"}>
            <AppsApp win={props.win} />
          </Match>
          <Match when={props.win.app === "code"}>
            <Code win={props.win} />
          </Match>
          <Match when={props.win.app === "users"}>
            <Users win={props.win} />
          </Match>
          <Match when={props.win.app === "network"}>
            <Network win={props.win} />
          </Match>
          <Match when={props.win.app === "disks"}>
            <Disks win={props.win} />
          </Match>
          <Match when={props.win.app === "updates"}>
            <Updates win={props.win} />
          </Match>
          <Match when={props.win.app === "packages"}>
            <Packages win={props.win} />
          </Match>
          <Match when={props.win.app === "containers"}>
            <Containers win={props.win} />
          </Match>
          <Match when={props.win.app === "settings"}>
            <Settings win={props.win} />
          </Match>
          <Match when={props.win.app === "about"}>
            <About win={props.win} />
          </Match>
        </Switch>
      </div>
      <Show when={!props.win.maximized && !phone()}>
        <For each={DIRS}>{(d) => <div class={["resize", `resize-${d}`]} onPointerDown={(e) => startResize(e, d)} />}</For>
      </Show>
    </div>
  );
}
