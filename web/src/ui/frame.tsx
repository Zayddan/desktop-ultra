// The parts every app window is made of (docs/design.md):
// - Sidebar: the see-through, full-height sidebar of "sidebar" windows, with
//   the app's icon and name on top;
// - SideItem / SideTitle: its entries and section titles;
// - Toolbar: the 52px bar on top of the content: the app's icon and name in
//   "toolbar" windows, the current view's title in "sidebar" windows; the
//   window controls float at its right end.
import { Show, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import { apps } from "../apps/registry";
import type { AppId } from "../wm/store";
import { keptWidth, Resizer } from "./resizer";

export function Sidebar(props: {
  app: AppId;
  class?: string;
  /** under the app's name, not scrolled (a search field, a filter) */
  top?: JSX.Element;
  /** at the bottom, not scrolled */
  foot?: JSX.Element;
  children?: JSX.Element;
}) {
  const width = keptWidth(untrack(() => `sidebar.${props.app}`));
  return (
    <aside class={["sidebar", props.class]} style={width.style()} data-drag-region>
      <div class="sidebar-head">
        {apps[props.app].icon({ size: 22 })}
        <span>{apps[props.app].name}</span>
      </div>
      <Show when={props.top}>
        <div class="sidebar-top">{props.top}</div>
      </Show>
      <div class="sidebar-body" onKeyDown={sideKeys}>
        {props.children}
      </div>
      <Show when={props.foot}>
        <div class="sidebar-foot">{props.foot}</div>
      </Show>
      <Resizer edge="right" width={width} min={160} max={420} rest={320} />
    </aside>
  );
}

function sideKeys(e: KeyboardEvent) {
  if (e.defaultPrevented || (e.key !== "ArrowDown" && e.key !== "ArrowUp") || !(e.target as HTMLElement).matches("button")) return;
  const all = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>("button:not(:disabled)")];
  all[all.indexOf(e.target as HTMLElement) + (e.key === "ArrowDown" ? 1 : -1)]?.focus();
  e.preventDefault();
  // Files moves its own selection with the arrows
  e.stopPropagation();
}

export function SideTitle(props: { children: JSX.Element; action?: JSX.Element }) {
  return (
    <div class="side-title">
      <span>{props.children}</span>
      <Show when={props.action}>{props.action}</Show>
    </div>
  );
}

export function SideItem(props: {
  icon?: JSX.Element;
  label: JSX.Element;
  /** a count or a short note at the right */
  count?: JSX.Element;
  current?: boolean;
  /** a warning tint for the count (failed services...) */
  alert?: boolean;
  title?: string;
  onClick: () => void;
  onContextMenu?: (e: MouseEvent) => void;
}) {
  return (
    <button class={["side-item", { current: !!props.current }]} aria-current={props.current ? "true" : undefined} title={props.title} onClick={() => props.onClick()} onContextMenu={(e) => props.onContextMenu?.(e)}>
      <Show when={props.icon}>
        <span class="side-icon">{props.icon}</span>
      </Show>
      <span class="side-label">{props.label}</span>
      <Show when={props.count !== undefined && props.count !== null && props.count !== ""}>
        <span class={["side-count", { alert: !!props.alert }]}>{props.count}</span>
      </Show>
    </button>
  );
}

export function Toolbar(props: {
  /** "toolbar" windows: the app's icon and name lead the bar */
  app?: AppId;
  /** what the view is about (an avatar...), before the title */
  icon?: JSX.Element;
  title?: JSX.Element;
  subtitle?: JSX.Element;
  class?: string;
  /** at the right, before the window controls */
  children?: JSX.Element;
}) {
  return (
    <div class={["app-toolbar", props.class]} data-drag-region>
      <Show when={props.app}>{(id) => <span class="app-toolbar-icon">{apps[id()].icon({ size: 24 })}</span>}</Show>
      <Show when={props.icon}>
        <span class="app-toolbar-icon">{props.icon}</span>
      </Show>
      <div class="app-toolbar-title">
        <Show when={props.title !== ""}>
          <h2>{props.title ?? (props.app ? apps[props.app].name : "")}</h2>
        </Show>
        <Show when={props.subtitle}>
          <p>{props.subtitle}</p>
        </Show>
      </div>
      <div class="toolbar-spacer" />
      {props.children}
    </div>
  );
}
