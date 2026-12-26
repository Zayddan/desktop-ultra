// Widgets on the desktop: the layer under the windows where they live
// (moved by dragging, resized and removed from their menu), and the gallery
// ("Edit Widgets…") that adds them. Widgets come from the desktop's own
// apps (builtin.tsx) and from installed apps that declare some in their
// manifest (shown in a sandboxed frame, like their window).
import { createEffect, createMemo, createSignal, For, onSettled, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { api, type AppInfo } from "../../api";
import { findApp, isHidden, appKey } from "../../applist";
import { connectFrame, postToFrame } from "../../apps/appbridge";
import { installedApps, isAppEnabled } from "../../installed";
import { darkMode } from "../../state";
import { ClockAppIcon, IconPlus } from "../../ui/icons";
import { InstalledAppIcon } from "../../ui/appicon";
import { openMenu, type MenuItem } from "../../ui/overlays";
import {
  addWidget, editingWidgets, moveWidget, removeWidget, resizeWidget, setEditingWidgets, setWidgetConfig, SIZE_NAMES, sizePx,
  widgetItems, type WidgetInst, type WidgetSize,
} from "../../widgets";
import { MENUBAR_H } from "../../wm/store";
import { BUILTIN_WIDGETS, NOTE_COLORS, type BuiltinWidget } from "./builtin";
import { phone } from "../../phone";
import { t } from "../../i18n";

interface Source {
  key: string;
  name: string;
  icon: (size: number) => JSX.Element;
}

interface WidgetKind {
  kind: string;
  name: string;
  description: string;
  sizes: WidgetSize[];
  source: Source;
  builtin?: BuiltinWidget;
  installed?: { app: AppInfo; entry: string; id: string };
}

const DATETIME: Source = { key: "datetime", name: t("settings.panes.clock"), icon: (size) => <ClockAppIcon size={size} /> };

function sourceOf(key: string): Source | null {
  if (key === "datetime") return DATETIME;
  const a = findApp(key);
  if (!a || isHidden(a.key)) return null;
  return { key: a.key, name: a.name, icon: (size) => a.icon(size, "") };
}

/** every widget the user can add now (their app is there and not hidden) */
export function widgetKinds(): WidgetKind[] {
  const out: WidgetKind[] = [];
  for (const b of BUILTIN_WIDGETS) {
    const source = sourceOf(b.source);
    if (source) out.push({ kind: b.kind, name: b.name, description: b.description, sizes: b.sizes, source, builtin: b });
  }
  for (const app of installedApps()) {
    if (!isAppEnabled(app.id) || !app.widgets?.length) continue;
    const source: Source = { key: appKey(app.id), name: app.name, icon: (size) => <InstalledAppIcon app={app} size={size} /> };
    for (const w of app.widgets) {
      out.push({
        kind: `app:${app.id}/${w.id}`,
        name: w.name,
        description: w.description ?? "",
        sizes: w.sizes?.length ? w.sizes : ["small", "medium"],
        source,
        installed: { app, entry: w.entry, id: w.id },
      });
    }
  }
  return out;
}

/** an installed app's widget: its page in a sandboxed frame */
function WidgetFrame(props: { kind: WidgetKind; size: WidgetSize; preview?: boolean }) {
  const inst = props.kind.installed!;
  const [base, setBase] = createSignal("");
  let frame: HTMLIFrameElement | undefined;
  onSettled(() => {
    api.appFrame(inst.app.id).then((r) => setBase(r.base), () => {});
    return connectFrame(() => frame, { id: inst.app.id, widget: () => ({ id: inst.id, size: props.size }) });
  });
  createEffect(
    () => darkMode(),
    (dark) => postToFrame(frame, { du: 1, event: "theme", data: { dark } })
  );
  createEffect(
    () => props.size,
    (size) => postToFrame(frame, { du: 1, event: "widget", data: { id: inst.id, size } })
  );
  return (
    <Show when={base()}>
      <iframe
        ref={frame}
        class={["widget-frame", { preview: props.preview }]}
        src={base() + inst.entry.split("/").map(encodeURIComponent).join("/")}
        title={props.kind.name}
        // same color scheme as the page inside, or the browser paints it opaque
        style={{ "color-scheme": darkMode() ? "dark" : "light" }}
        sandbox="allow-scripts"
        tabindex={props.preview ? -1 : 0}
      />
    </Show>
  );
}

function noteStyle(b: BuiltinWidget | undefined, inst: WidgetInst): JSX.CSSProperties | undefined {
  const tint = b?.tinted?.(inst);
  const c = tint ? NOTE_COLORS[tint] : undefined;
  if (!c || !c.light) return undefined;
  return { "--wg-tint": darkMode() ? c.dark : c.light } as JSX.CSSProperties;
}

/** the card and what is in it, at its real size */
function WidgetBody(props: { kind: WidgetKind; inst: WidgetInst; size: WidgetSize; preview?: boolean }) {
  return (
    <Show
      when={props.kind.builtin}
      keyed
      fallback={<WidgetFrame kind={props.kind} size={props.size} preview={props.preview} />}
    >
      {(b) =>
        // keyed: drawn again for another kind; getters: it follows size and settings changes
        b.render({
          get inst() {
            return props.inst;
          },
          get size() {
            return props.size;
          },
          get preview() {
            return props.preview;
          },
          setConfig: (c) => setWidgetConfig(props.inst.id, c),
        })
      }
    </Show>
  );
}

interface Drag {
  /** a widget on the desktop, or a new one from the gallery */
  id?: string;
  kind: string;
  size: WidgetSize;
  /** top left, in desktop coordinates */
  x: number;
  y: number;
}
const [drag, setDrag] = createSignal<Drag | null>(null);

const THRESHOLD = 4;

/** Phones scroll the widgets: only a short press without moving counts. */
function onTap(e: PointerEvent, tap: () => void) {
  const from = performance.now();
  const off = () => {
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", off);
  };
  const up = (u: PointerEvent) => {
    off();
    if (Math.hypot(u.clientX - e.clientX, u.clientY - e.clientY) < 10 && performance.now() - from < 400) tap();
  };
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", off);
}

function startDrag(
  e: PointerEvent,
  what: { id?: string; kind: string; size: WidgetSize },
  from: { left: number; top: number },
  done: (moved: boolean, at: { x: number; y: number }, overGallery: boolean) => void
) {
  if (e.button !== 0) return;
  const sx = e.clientX;
  const sy = e.clientY;
  if (phone()) return onTap(e, () => done(false, { x: from.left, y: from.top }, false));
  const ox = sx - from.left;
  const oy = sy - from.top;
  let moved = false;
  let at = { x: from.left, y: from.top - MENUBAR_H };
  const move = (m: PointerEvent) => {
    if (!moved && Math.hypot(m.clientX - sx, m.clientY - sy) < THRESHOLD) return;
    if (!moved) document.body.classList.add("widget-dragging");
    moved = true;
    at = { x: m.clientX - ox, y: m.clientY - oy - MENUBAR_H };
    setDrag({ ...what, ...at });
  };
  const up = (u: PointerEvent) => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", up);
    document.body.classList.remove("widget-dragging");
    const overGallery = !!document.elementFromPoint(u.clientX, u.clientY)?.closest(".widget-gallery");
    setDrag(null);
    done(moved, at, overGallery);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", up);
}

function widgetMenu(w: WidgetInst, k: WidgetKind): MenuItem[] {
  const items: MenuItem[] = [];
  const open = k.builtin?.open;
  if (open) items.push({ label: t("widgets.open", { name: k.source.name }), action: () => open(w) }, "separator");
  if (k.sizes.length > 1) {
    for (const s of k.sizes) items.push({ label: SIZE_NAMES[s], checked: w.size === s, action: () => resizeWidget(w.id, s) });
    items.push("separator");
  }
  const extra = k.builtin?.menu?.(w, (c) => setWidgetConfig(w.id, c)) ?? [];
  if (extra.length) items.push(...extra, "separator");
  items.push({ label: t("menubar.editWidgets"), action: () => setEditingWidgets(true) }, { label: t("widgets.remove"), action: () => removeWidget(w.id) });
  return items;
}

export function WidgetLayer() {
  const kinds = createMemo(() => new Map(widgetKinds().map((k) => [k.kind, k])));
  const shown = () => widgetItems().filter((w) => kinds().has(w.kind));

  onSettled(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && editingWidgets()) setEditingWidgets(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <div class={["widget-layer", { editing: editingWidgets() }]} role="region" aria-label={t("widgets.title")}>
      <For each={shown()} keyed={(w) => w.id}>
        {(w) => {
          const k = () => kinds().get(w().kind)!;
          const dragging = () => drag()?.id === w().id;
          const pos = () => (dragging() ? drag()! : w());
          const px = () => sizePx(w().size);
          let el: HTMLDivElement | undefined;
          return (
            <div
              ref={el}
              class={[
                "widget",
                w().size,
                `wk-${k().builtin ? k().kind : "app"}`,
                { dragging: dragging(), tinted: !!noteStyle(k().builtin, w()), clickable: !!k().builtin?.open },
              ]}
              style={{ left: `${pos().x}px`, top: `${pos().y}px`, width: `${px().w}px`, height: `${px().h}px`, ...noteStyle(k().builtin, w()) }}
              data-widget={w().id}
              tabindex="0"
              role="group"
              aria-label={k().name}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return;
                const d = { ArrowLeft: [-8, 0], ArrowRight: [8, 0], ArrowUp: [0, -8], ArrowDown: [0, 8] }[e.key];
                if (editingWidgets() && d) moveWidget(w().id, { x: w().x + d[0], y: w().y + d[1] });
                else if (editingWidgets() && e.key === "Delete") removeWidget(w().id);
                else if (!editingWidgets() && e.key === "Enter") k().builtin?.open?.(w());
                else return;
                e.preventDefault();
              }}
              onPointerDown={(e) => {
                if ((e.target as HTMLElement).closest(".widget-remove")) return;
                const r = el!.getBoundingClientRect();
                startDrag(e, { id: w().id, kind: w().kind, size: w().size }, { left: r.left, top: r.top }, (moved, at) => {
                  if (moved) moveWidget(w().id, at);
                  else if (!editingWidgets()) k().builtin?.open?.(w());
                });
              }}
              onContextMenu={(e) => openMenu(e, widgetMenu(w(), k()))}
            >
              <div class="widget-clip">
                <WidgetBody kind={k()} inst={w()} size={w().size} />
                {/* an app's frame takes the pointer: while editing, a shield lets it be moved */}
                <Show when={!k().builtin && editingWidgets()}>
                  <div class="widget-shield" />
                </Show>
              </div>
              <Show when={editingWidgets()}>
                <button class="widget-remove" title={t("widgets.remove")} onClick={() => removeWidget(w().id)}>
                  <svg viewBox="0 0 16 16" width="10" height="10">
                    <path d="M3 8h10" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" />
                  </svg>
                </button>
              </Show>
            </div>
          );
        }}
      </For>
    </div>
  );
}

/** Above the windows: the gallery, and a new widget being dragged out of it. */
export function WidgetGalleryHost() {
  const kinds = createMemo(() => new Map(widgetKinds().map((k) => [k.kind, k])));
  return (
    <div class="widget-top">
        {/* a new widget dragged out of the gallery */}
        <Show when={drag() && !drag()!.id ? drag() : null}>
          {(d) => {
            const k = () => kinds().get(d().kind);
            return (
              <Show when={k()}>
                <div
                  class={["widget", "dragging", "new", d().size]}
                  style={{ left: `${d().x}px`, top: `${d().y}px`, width: `${sizePx(d().size).w}px`, height: `${sizePx(d().size).h}px` }}
                >
                  <div class="widget-clip">
                    <WidgetBody kind={k()!} inst={{ id: "new", kind: d().kind, size: d().size, x: 0, y: 0 }} size={d().size} preview />
                  </div>
                </div>
              </Show>
            );
          }}
        </Show>
        <Show when={editingWidgets()}>
          <WidgetGallery />
        </Show>
    </div>
  );
}

const PREVIEW_SCALE = 0.62;

function WidgetGallery() {
  const [source, setSource] = createSignal<string | null>(null);
  const [chosen, setChosen] = createSignal<Record<string, WidgetSize>>({});
  const kinds = () => widgetKinds();
  const sources = createMemo(() => {
    const seen = new Map<string, Source>();
    for (const k of kinds()) if (!seen.has(k.source.key)) seen.set(k.source.key, k.source);
    return [...seen.values()];
  });
  const list = () => kinds().filter((k) => !source() || k.source.key === source());
  const sizeOf = (k: WidgetKind) => chosen()[k.kind] ?? k.sizes[0];

  return (
    <div class="widget-gallery" onContextMenu={(e) => e.preventDefault()}>
      <div class="wgal-side">
        <div class="wgal-heading">{t("widgets.title")}</div>
        <button class={["wgal-source", { active: source() === null }]} aria-pressed={source() === null ? "true" : "false"} onClick={() => setSource(null)}>
          <span class="wgal-all">
            <svg viewBox="0 0 20 20" width="14" height="14">
              <rect x="2" y="2" width="7" height="7" rx="2" fill="currentColor" />
              <rect x="11" y="2" width="7" height="7" rx="2" fill="currentColor" />
              <rect x="2" y="11" width="16" height="7" rx="2" fill="currentColor" />
            </svg>
          </span>
          {t("widgets.all")}
        </button>
        <For each={sources()} keyed={(s) => s.key}>
          {(s) => (
            <button class={["wgal-source", { active: source() === s().key }]} aria-pressed={source() === s().key ? "true" : "false"} onClick={() => setSource(s().key)}>
              {s().icon(22)}
              {s().name}
            </button>
          )}
        </For>
      </div>
      <div class="wgal-main">
        <div class="wgal-list">
          <For each={list()} keyed={(k) => k.kind}>
            {(k) => {
              const size = () => sizeOf(k());
              const px = () => sizePx(size());
              let card: HTMLDivElement | undefined;
              return (
                <div class="wgal-item">
                  <div
                    ref={card}
                    class="wgal-preview"
                    role="button"
                    tabindex="0"
                    aria-label={t("widgets.add", { name: k().name })}
                    onKeyDown={(e) => {
                      if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
                      e.preventDefault();
                      addWidget(k().kind, size());
                    }}
                    style={{ width: `${px().w * PREVIEW_SCALE}px`, height: `${px().h * PREVIEW_SCALE}px` }}
                    title={t("widgets.clickToAdd")}
                    onPointerDown={(e) => {
                      const r = card!.getBoundingClientRect();
                      // the widget grows to its real size under the pointer
                      const left = e.clientX - (e.clientX - r.left) / PREVIEW_SCALE;
                      const top = e.clientY - (e.clientY - r.top) / PREVIEW_SCALE;
                      startDrag(e, { kind: k().kind, size: size() }, { left, top }, (moved, at, overGallery) => {
                        if (!moved) {
                          const { id } = addWidget(k().kind, size());
                          // the gallery covers half of a phone: bring the new one above it
                          if (phone()) setTimeout(() => document.querySelector(`[data-widget="${id}"]`)?.scrollIntoView({ block: "start", behavior: "smooth" }), 50);
                        }
                        else if (!overGallery) addWidget(k().kind, size(), at);
                      });
                    }}
                  >
                    <div
                      class={["widget", "in-gallery", size(), `wk-${k().builtin ? k().kind : "app"}`, { tinted: k().kind === "note" }]}
                      style={{ width: `${px().w}px`, height: `${px().h}px`, transform: `scale(${PREVIEW_SCALE})` }}
                    >
                      <div class="widget-clip">
                        <WidgetBody kind={k()} inst={{ id: `preview-${k().kind}`, kind: k().kind, size: size(), x: 0, y: 0 }} size={size()} preview />
                      </div>
                    </div>
                    <span class="wgal-add">
                      <IconPlus size={12} />
                    </span>
                  </div>
                  <div class="wgal-name">{k().name}</div>
                  <div class="wgal-desc">{k().description}</div>
                  <Show when={k().sizes.length > 1}>
                    <div class="wgal-sizes">
                      <For each={k().sizes}>
                        {(s) => (
                          <button class={{ active: size() === s }} aria-pressed={size() === s ? "true" : "false"} title={SIZE_NAMES[s]} onClick={() => setChosen((c) => ({ ...c, [k().kind]: s }))}>
                            {SIZE_NAMES[s][0]}
                          </button>
                        )}
                      </For>
                    </div>
                  </Show>
                </div>
              );
            }}
          </For>
        </div>
        <div class="wgal-foot">
          <span class="wgal-hint">{phone() ? t("widgets.phoneHint") : t("widgets.hint")}</span>
          <button class="btn btn-primary" onClick={() => setEditingWidgets(false)}>
            {t("common.done")}
          </button>
        </div>
      </div>
    </div>
  );
}
