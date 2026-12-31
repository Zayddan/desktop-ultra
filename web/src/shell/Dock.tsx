// The Dock: the apps the user keeps there (in their order), then the open
// apps that aren't kept, then the Trash. Dragging icons (to move, remove or
// add them) is handled in appdrag.tsx; the Dock opens a gap where one lands.
import { createSignal, For, onSettled, Show } from "solid-js";
import { api, extOf } from "../api";
import { appMenuItems, dockKeys, findApp, runningOutsideDock, setDock, type AppItem } from "../applist";
import { appDrag, consumeDragClick, startAppDrag } from "./appdrag";
import { apps, launch } from "../apps/registry";
import { dragging, draggedPaths, draggingApps, endDrag, isInternal } from "../dnd";
import { emptyTrash, moveToTrash } from "../fileops";
import { launchApp } from "../installed";
import { onFsChange, trashDir, uiPrefs } from "../state";
import { TrashIcon } from "../ui/icons";
import { openMenu } from "../ui/overlays";
import { activeId, windows } from "../wm/store";
import { phone } from "../phone";
import { t } from "../i18n";

const MAX_SCALE = 1.55;
const RANGE = 150;

export default function Dock() {
  const [trashFull, setTrashFull] = createSignal(false);
  const [bouncing, setBouncing] = createSignal<string | null>(null);
  /** where app shortcuts dragged from the desktop would land among the kept icons */
  const [deskInsert, setDeskInsert] = createSignal<number | null>(null);
  const [dropOn, setDropOn] = createSignal<string | null>(null);
  let dockEl: HTMLDivElement | undefined;
  const BASE = () => (phone() ? 54 : uiPrefs.dockSize || 50);

  const refreshTrash = () => api.trashInfo().then((t) => setTrashFull(t.count > 0), () => {});

  onSettled(() => {
    refreshTrash();
    const off = onFsChange(refreshTrash);
    return () => {
      off();
      cancelAnimationFrame(frame);
    };
  });

  /** kept apps, without the one being dragged out of the Dock */
  const kept = () => {
    const d = appDrag();
    return dockKeys()
      .filter((k) => !(d && d.source === "dock" && k === d.key) && !(deskInsert() !== null && deskApps()?.includes(k)))
      .map(findApp)
      .filter((a): a is AppItem => !!a);
  };
  /** where the gap opens: before kept()[i], or after the last one */
  const gapAt = () => {
    const d = appDrag();
    if (!d) return deskInsert();
    return d.phase !== "poof" && d.phase !== "back" && !d.removing ? d.insert : null;
  };
  const running = (a: AppItem) => a.windows().some((w) => w.anim !== "closing");
  const front = (a: AppItem) => {
    const w = windows.find((x) => x.id === activeId());
    return !!w && a.windows().includes(w);
  };

  // ---------- magnification ----------
  // Drawn at most once per frame: all the positions are read, then all the
  // sizes written. The icon is scaled, never resized, so the browser doesn't
  // draw it again (Safari is slow at that).

  const grown = new Map<HTMLElement, { now: number; to: number }>();
  let pointerX: number | null = null;
  let moved = false;
  let frame = 0;
  let lastFrame = 0;
  const still = matchMedia("(prefers-reduced-motion: reduce)");

  function wake() {
    if (frame) return;
    lastFrame = performance.now();
    frame = requestAnimationFrame(draw);
  }

  function draw(now: number) {
    frame = 0;
    if (!dockEl) return;
    if (moved) {
      moved = false;
      const x = pointerX;
      for (const el of dockEl.querySelectorAll<HTMLElement>(".dock-item")) {
        const g = grown.get(el) ?? { now: 1, to: 1 };
        grown.set(el, g);
        if (x === null) {
          g.to = 1;
          continue;
        }
        const r = el.getBoundingClientRect();
        const near = Math.max(0, 1 - Math.abs(x - r.left - r.width / 2) / RANGE);
        g.to = 1 + ((MAX_SCALE - 1) * (1 - Math.cos(near * Math.PI))) / 2;
      }
    }
    const step = still.matches ? 1 : 1 - Math.exp(-Math.max(8, now - lastFrame) / 35);
    lastFrame = now;
    let busy = false;
    for (const [el, g] of grown) {
      g.now += (g.to - g.now) * step;
      if (Math.abs(g.to - g.now) < 0.002) g.now = g.to;
      else busy = true;
      const px = g.now === 1 ? "" : `${BASE() * g.now}px`;
      el.style.width = el.style.height = px;
      const icon = el.querySelector<HTMLElement>(".dock-icon");
      if (icon) icon.style.transform = px && `scale(${g.now / MAX_SCALE})`;
    }
    if (busy) wake();
    else if (pointerX === null) {
      grown.clear();
      dockEl.classList.remove("magnified");
    }
  }

  function magnify(e: PointerEvent) {
    if (appDrag()) return reset();
    if (!uiPrefs.dockMagnify || !dockEl || e.pointerType === "touch") return;
    pointerX = e.clientX;
    moved = true;
    dockEl.classList.add("magnified");
    wake();
  }

  function reset() {
    if (pointerX === null) return;
    pointerX = null;
    moved = true;
    wake();
  }

  function click(a: AppItem) {
    if (consumeDragClick()) return;
    if (!running(a)) {
      setBouncing(a.key);
      setTimeout(() => setBouncing((b) => (b === a.key ? null : b)), 700);
    }
    a.open();
  }

  // ---------- app shortcuts dragged from the desktop (HTML drag, not appdrag) ----------

  /** the apps dragged from the desktop, when no file comes with them */
  const deskApps = () => {
    const keys = draggingApps()?.filter((k) => findApp(k));
    return keys?.length && !dragging()?.length ? keys : null;
  };

  function deskIndex(x: number, skip: string[]) {
    let i = 0;
    for (const el of dockEl?.querySelectorAll<HTMLElement>(".dock-item[data-kept]") ?? []) {
      if (skip.includes(el.dataset.key ?? "")) continue;
      const r = el.getBoundingClientRect();
      if (x > r.left + r.width / 2) i++;
    }
    return i;
  }

  function deskDragOver(e: DragEvent) {
    const keys = deskApps();
    if (!keys) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = "copy";
    reset();
    setDeskInsert(deskIndex(e.clientX, keys));
  }

  function deskDragLeave(e: DragEvent) {
    if (!dockEl?.contains(e.relatedTarget as Node | null)) setDeskInsert(null);
  }

  function deskDrop(e: DragEvent) {
    const keys = deskApps();
    setDeskInsert(null);
    if (!keys) return;
    e.preventDefault();
    endDrag();
    const order = dockKeys().filter((k) => !keys.includes(k));
    order.splice(deskIndex(e.clientX, keys), 0, ...keys);
    setDock(order);
  }

  const acceptsFiles = (a: AppItem) => (a.kind === "installed" ? !!a.installed?.opens?.length : a.app !== "about" && a.app !== "apps");

  async function dropFiles(e: DragEvent, a: AppItem) {
    setDropOn(null);
    if (!isInternal(e) || deskApps()) return;
    e.preventDefault();
    endDrag();
    for (const p of draggedPaths(e)) {
      const st = await api.stat(p).catch(() => null);
      if (!st) continue;
      if (a.installed) {
        const ok = a.installed.opens?.some((o) => (st.dir ? o.folders : !o.folders && (!o.extensions?.length || o.extensions.includes(extOf(st.name)))));
        if (ok) launchApp(a.installed, { file: p });
        continue;
      }
      if (a.app === "editor" && !st.dir) launch("editor", { path: p });
      if (a.app === "files" && st.dir) launch("files", { path: p });
      if (a.app === "terminal" && st.dir) launch("terminal", { cwd: p });
      if (a.app === "code") launch("code", st.dir ? { path: p } : { file: p });
      if (a.app === "preview" && !st.dir) launch("preview", { path: p });
    }
  }

  /** a count on the icon (Software Update), 0: none */
  const badgeOf = (it: AppItem) => (it.app ? (apps[it.app].badge?.() ?? 0) : 0);

  /** a: read where it is used, so the icon follows its app */
  const item = (a: () => AppItem, keptItem: boolean, gap: () => "before" | "after" | null = () => null) => (
    <button
      class={[
        "dock-item",
        {
          running: running(a()),
          front: front(a()),
          bounce: bouncing() === a().key,
          droptarget: dropOn() === a().key,
          "gap-before": gap() === "before",
          "gap-after": gap() === "after",
        },
      ]}
      data-key={a().key}
      data-kept={keptItem ? "" : undefined}
      onClick={() => click(a())}
      onPointerDown={(e) => {
        reset();
        startAppDrag(e, a().key, keptItem ? "dock" : "apps", e.currentTarget.querySelector(".dock-icon") as HTMLElement);
      }}
      onContextMenu={(e) => openMenu(e, appMenuItems(a(), { from: "dock" }))}
      onDragOver={(e) => {
        if (isInternal(e) && !deskApps() && acceptsFiles(a())) {
          e.preventDefault();
          setDropOn(a().key);
        }
      }}
      onDragLeave={() => setDropOn(null)}
      onDrop={(e) => dropFiles(e, a())}
      aria-label={badgeOf(a()) ? `${a().name} (${badgeOf(a())})` : a().name}
    >
      <span class="dock-tip">{a().name}</span>
      <span class="dock-icon">{a().icon(100, "dock-svg")}</span>
      <Show when={badgeOf(a())}>
        {(n) => <span class="dock-badge">{n() > 99 ? "99+" : n()}</span>}
      </Show>
      <span class="dock-dot" />
    </button>
  );

  return (
    <nav class="dock-wrap" aria-label={t("dock.name")}>
      <div
        ref={dockEl}
        class="dock"
        role="toolbar"
        aria-label={t("dock.name")}
        onKeyDown={(e) => {
          if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
          e.preventDefault();
          const all = [...e.currentTarget.querySelectorAll<HTMLElement>(".dock-item")];
          const at = all.indexOf(document.activeElement as HTMLElement);
          all[(at + (e.key === "ArrowRight" ? 1 : -1) + all.length) % all.length]?.focus();
        }}
        style={{ "--dock-size": `${BASE()}px`, "--dock-max": MAX_SCALE }}
        onPointerMove={magnify}
        onPointerLeave={reset}
        onContextMenu={(e) => e.preventDefault()}
        onDragOver={deskDragOver}
        onDragLeave={deskDragLeave}
        onDrop={deskDrop}
      >
        <For each={kept()} keyed={(a) => a.key}>
          {(a, i) => item(a, true, () => (gapAt() === i() ? "before" : gapAt() === kept().length && i() === kept().length - 1 ? "after" : null))}
        </For>
        <Show when={phone() && findApp("apps")}>{(a) => item(a, false)}</Show>
        <Show when={!phone() && runningOutsideDock().length}>
          <span class="dock-sep" />
          <For each={runningOutsideDock()} keyed={(a) => a.key}>
            {(a) => item(a, false)}
          </For>
        </Show>
        <Show when={!phone()}>
          <span class="dock-sep" />
          <button
            class={["dock-item", { droptarget: dropOn() === "trash" }]}
            onClick={() => launch("files", { path: trashDir() })}
            onContextMenu={(e) =>
              openMenu(e, [
                { label: t("common.open"), action: () => launch("files", { path: trashDir() }) },
                "separator",
                { label: t("dock.emptyTrash"), action: emptyTrash, disabled: !trashFull(), danger: true },
              ])
            }
            onDragOver={(e) => {
              if (isInternal(e) && !deskApps()) {
                e.preventDefault();
                e.dataTransfer!.dropEffect = "move";
                setDropOn("trash");
              }
            }}
            onDragLeave={() => setDropOn(null)}
            onDrop={(e) => {
              setDropOn(null);
              if (!isInternal(e) || deskApps()) return;
              e.preventDefault();
              endDrag();
              moveToTrash(draggedPaths(e));
            }}
            aria-label={t("dock.trash")}
          >
            <span class="dock-tip">{t("dock.trash")}</span>
            <span class="dock-icon">
              <Show when={trashFull()} fallback={<TrashIcon size={100} class="dock-svg" />}>
                <TrashIcon size={100} class="dock-svg" full />
              </Show>
            </span>
            <span class="dock-dot" />
          </button>
        </Show>
      </div>
    </nav>
  );
}
