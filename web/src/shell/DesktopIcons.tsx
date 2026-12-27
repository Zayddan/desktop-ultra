// The desktop shows the user's home folder: every (non-hidden) file and
// folder is an icon that can be moved around (positions are saved), renamed,
// dragged into folders or windows, and receives drops from anywhere.
import { createEffect, createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { api, baseName, dirName, entryTitle, extOf, isArchive, isImage, type Entry } from "../api";
import { launch } from "../apps/registry";
import { appMenuItems, builtinVisible, findApp, isHidden, onDesktop, setOnDesktop, visibleApps, type AppItem } from "../applist";
import { launchApp } from "../installed";
import { addToSidebar, folderMoved, sidebarSections } from "../folders";
import { customizeFolder } from "../ui/foldercustom";
import { appOpeners } from "../installed";
import { allowDrop, dropInto, endDrag, hasOsFiles, isInternal, draggedPaths, startDrag, accepts, setDraggingApps, osDropItems } from "../dnd";
import {
  compress, copyToClipboard, download, duplicate, extract, moveToTrash, newFolder, newTextFile, openEntry, paste, pickAndUpload,
  rename, upload,
} from "../fileops";
import { clipboard, desktopPrefs, homeDir, onFsChange, saveDesktopPrefs, setDesktopPrefs, setWallpaper, uiPrefs } from "../state";
import { EntryIcon, InlineRename } from "../ui/fileicon";
import { IconCopy, IconCut, IconDownload, IconNewFolder, IconOpen, IconPaste, IconPrompt, IconRename, IconTrash, IconUpload } from "../ui/icons";
import { startMarquee } from "../ui/marquee";
import { menuOfSelected, usingKeyboard } from "../ui/focus";
import { openMenu, toastError, type MenuItem } from "../ui/overlays";
import { activeId, blurWindows, DOCK_RESERVE, MENUBAR_H, type AppId } from "../wm/store";
import { setEditingWidgets, setIconRects, widgetRects } from "../widgets";
import { customId, useAsWallpaper, wallpaperName, WALLPAPERS } from "./wallpapers";
import { phone } from "../phone";
import { t } from "../i18n";

const CELL_W = 96;
const CELL_H = 106;
const MARGIN = 12;
const DESK_MIME = "application/x-desktop-ultra-desk";

type Item =
  | { key: string; kind: "file"; entry: Entry }
  | { key: string; kind: "app"; app: AppItem };

export default function DesktopIcons() {
  const [entries, setEntries] = createSignal<Entry[]>([]);
  const [selected, setSelected] = createSignal<Set<string>>(new Set());
  const [renaming, setRenaming] = createSignal<string | null>(null);
  const [dropTarget, setDropTarget] = createSignal<string | null>(null);
  const [area, setArea] = createSignal({ w: window.innerWidth, h: window.innerHeight - MENUBAR_H });
  let el: HTMLDivElement | undefined;

  async function load(polling = false) {
    try {
      const l = await api.list(homeDir());
      const visible = l.entries.filter((e) => !e.name.startsWith("."));
      setEntries(visible);
      // forget positions of files that are gone
      const names = new Set(visible.map((e) => e.name));
      const stale = Object.keys(desktopPrefs.positions).filter((k) => !k.startsWith("app:") && !names.has(k));
      if (stale.length) {
        setDesktopPrefs((d) => {
          for (const k of stale) delete d.positions[k];
        });
        saveDesktopPrefs();
      }
    } catch (e) {
      if (!polling) toastError(e);
    }
  }

  onSettled(() => {
    load();
    const off = onFsChange(() => load());
    const poll = setInterval(() => {
      if (document.visibilityState === "visible" && !renaming()) load(true);
    }, 6000);
    const onResize = () => setArea({ w: window.innerWidth, h: window.innerHeight - MENUBAR_H });
    window.addEventListener("resize", onResize);
    return () => {
      off();
      clearInterval(poll);
      window.removeEventListener("resize", onResize);
    };
  });

  const items = createMemo<Item[]>(() => [
    ...desktopPrefs.apps
      .map(findApp)
      .filter((a): a is AppItem => !!a && !isHidden(a.key))
      .map((a) => ({ key: `app:${a.key}`, kind: "app" as const, app: a })),
    ...entries().map((e) => ({ key: e.name, kind: "file" as const, entry: e })),
  ]);

  // ---------- layout: saved positions, the rest flows from the top right ----------

  const rowsPerCol = () => Math.max(1, Math.floor((area().h - MARGIN - DOCK_RESERVE) / CELL_H));
  const cellPos = (col: number, row: number) => ({ x: area().w - MARGIN - CELL_W * (col + 1), y: MARGIN + row * CELL_H });
  const cellOf = (p: { x: number; y: number }) => ({
    col: Math.max(0, Math.round((area().w - MARGIN - CELL_W - p.x) / CELL_W)),
    row: Math.max(0, Math.round((p.y - MARGIN) / CELL_H)),
  });
  const cellKey = (c: { col: number; row: number }) => `${c.col}:${c.row}`;
  /** cells under a widget stay free of icons */
  const underWidget = (c: { col: number; row: number }) => {
    const p = cellPos(c.col, c.row);
    return widgetRects().some((r) => p.x < r.x + r.w && r.x < p.x + CELL_W && p.y < r.y + r.h && r.y < p.y + CELL_H);
  };

  const layout = createMemo(() => {
    const pos: Record<string, { x: number; y: number }> = {};
    const used = new Set<string>();
    const maxX = area().w - CELL_W;
    const maxY = area().h - DOCK_RESERVE - CELL_H + 20;
    for (const it of items()) {
      const p = desktopPrefs.positions[it.key];
      if (p) {
        const q = { x: Math.max(0, Math.min(maxX, p.x)), y: Math.max(0, Math.min(maxY, p.y)) };
        pos[it.key] = q;
        used.add(cellKey(cellOf(q)));
      }
    }
    let col = 0;
    let row = 0;
    for (const it of items()) {
      if (pos[it.key]) continue;
      while (used.has(cellKey({ col, row })) || underWidget({ col, row })) {
        if (++row >= rowsPerCol()) {
          row = 0;
          col++;
        }
      }
      pos[it.key] = cellPos(col, row);
      used.add(cellKey({ col, row }));
    }
    return pos;
  });
  // new widgets keep out of the icons
  createEffect(
    () => Object.values(layout()),
    (ps) => {
      setIconRects(ps.map((p) => ({ x: p.x, y: p.y, w: CELL_W, h: CELL_H })));
    }
  );

  /** Nearest free cell to p, ignoring `except` keys (the ones being moved). */
  function freeCellNear(p: { x: number; y: number }, taken: Set<string>) {
    const c = cellOf(p);
    for (let radius = 0; radius < 30; radius++) {
      for (let dc = -radius; dc <= radius; dc++) {
        for (let dr = -radius; dr <= radius; dr++) {
          if (Math.max(Math.abs(dc), Math.abs(dr)) !== radius) continue;
          const cand = { col: c.col + dc, row: c.row + dr };
          if (cand.col < 0 || cand.row < 0 || cand.row >= rowsPerCol()) continue;
          if (!taken.has(cellKey(cand)) && !underWidget(cand)) {
            taken.add(cellKey(cand));
            return cellPos(cand.col, cand.row);
          }
        }
      }
    }
    return p;
  }

  function placeKeys(keys: string[], at: { x: number; y: number }[]) {
    if (phone()) return; // a list there: the places are the computer's
    const moving = new Set(keys);
    const taken = new Set<string>();
    for (const [k, p] of Object.entries(layout())) if (!moving.has(k)) taken.add(cellKey(cellOf(p)));
    const placed = keys.map((_, i) => freeCellNear(at[i], taken));
    setDesktopPrefs((d) => {
      keys.forEach((k, i) => (d.positions[k] = placed[i]));
    });
    saveDesktopPrefs();
  }

  function cleanUp() {
    setDesktopPrefs((d) => {
      d.positions = {};
    });
    saveDesktopPrefs();
  }

  const selectedItems = () => items().filter((it) => selected().has(it.key));
  const selectedFiles = () => selectedItems().flatMap((it) => (it.kind === "file" ? [it.entry] : []));

  function click(e: MouseEvent, it: Item) {
    e.stopPropagation();
    el?.focus();
    blurWindows();
    if (e.ctrlKey || e.metaKey || e.shiftKey) {
      setSelected((s) => {
        const n = new Set(s);
        n.has(it.key) ? n.delete(it.key) : n.add(it.key);
        return n;
      });
    } else setSelected(new Set([it.key]));
  }

  function open(it: Item) {
    if (it.kind === "app") it.app.open();
    else openEntry(it.entry);
  }

  async function createFolder(at?: { x: number; y: number }) {
    const e = await newFolder(homeDir());
    if (!e) return;
    if (at) placeKeys([e.name], [at]);
    setSelected(new Set([e.name]));
    setRenaming(e.name);
  }

  async function createFile(at?: { x: number; y: number }) {
    const e = await newTextFile(homeDir());
    if (!e) return;
    if (at) placeKeys([e.name], [at]);
    setSelected(new Set([e.name]));
    setRenaming(e.name);
  }

  async function finishRename(entry: Entry, name: string | null) {
    setRenaming(null);
    if (name === null || name.trim() === entry.name) return;
    const old = layout()[entry.name];
    const e = await rename(entry, name);
    if (e && entry.dir) folderMoved(entry.path, e.path);
    if (e && old && (!phone() || desktopPrefs.positions[entry.name])) {
      setDesktopPrefs((d) => {
        d.positions[e.name] = phone() ? d.positions[entry.name] : old;
        delete d.positions[entry.name];
      });
      saveDesktopPrefs();
    }
    if (e) setSelected(new Set([e.name]));
  }

  function addApp(key: string, at: { x: number; y: number }) {
    setDesktopPrefs((d) => {
      if (!d.apps.includes(key)) d.apps.push(key);
      if (!phone()) d.positions[`app:${key}`] = at;
    });
    saveDesktopPrefs();
  }

  function itemMenu(e: MouseEvent, it: Item) {
    if (!selected().has(it.key)) setSelected(new Set([it.key]));
    const files = selected().has(it.key) ? selectedFiles() : it.kind === "file" ? [it.entry] : [];
    const paths = files.map((f) => f.path);
    if (it.kind === "app") {
      return openMenu(e, appMenuItems(it.app, { from: "desktop" }));
    }
    const single = files.length === 1;
    const items: MenuItem[] = [
      { label: t("common.open"), icon: () => <IconOpen />, action: () => files.forEach((f) => openEntry(f)) },
    ];
    if (single && it.entry.link)
      items.push({ label: t("file.showOriginal"), disabled: !!it.entry.broken, action: () => launch("files", { path: dirName(it.entry.target!), select: it.entry.target }) });
    if (single && it.entry.dir) items.push({ label: t("file.openInTerminal"), icon: () => <IconPrompt />, action: () => launch("terminal", { cwd: it.entry.path }) });
    if (single && it.entry.dir && builtinVisible("code")) items.push({ label: t("file.openInCode"), action: () => launch("code", { path: it.entry.path }) });
    if (single && it.entry.dir) items.push(...appOpeners(it.entry));
    if (single && !it.entry.dir)
      items.push({
        label: t("file.openWith"),
        submenu: [
          { label: t("apps.editor.name"), action: () => launch("editor", { path: it.entry.path }) },
          ...(builtinVisible("code") ? [{ label: t("apps.code.name"), action: () => launch("code", { file: it.entry.path }) }] : []),
          ...appOpeners(it.entry, true),
        ],
      });
    items.push(
      "separator",
      { label: t("file.moveToTrash"), icon: () => <IconTrash />, action: () => moveToTrash(paths) },
      "separator",
      { label: t("common.rename"), icon: () => <IconRename />, action: () => setRenaming(it.key), disabled: !single },
      { label: t("file.duplicate"), action: () => duplicate(files) },
      { label: single ? t("file.compressOne", { name: it.entry.name }) : t("file.compressMany", { count: files.length }), action: () => compress(files) },
      ...(single && !it.entry.dir && isArchive(it.entry.name) ? [{ label: t("file.extract"), action: () => extract(it.entry) }] : []),
      { label: t("file.download"), icon: () => <IconDownload />, action: () => download(files) },
      "separator",
      { label: single ? t("file.copyOne", { name: it.entry.name }) : t("file.copyMany", { count: files.length }), icon: () => <IconCopy />, action: () => copyToClipboard(paths, "copy") },
      { label: t("edit.cut"), icon: () => <IconCut />, action: () => copyToClipboard(paths, "cut") }
    );
    if (single && it.entry.dir && clipboard()) items.push({ label: t("file.pasteInto"), icon: () => <IconPaste />, action: () => paste(it.entry.path) });
    if (single && !it.entry.dir && isImage(it.entry)) items.push("separator", { label: t("file.setWallpaper"), action: () => useAsWallpaper(it.entry.path) });
    if (single && it.entry.dir) {
      const path = it.entry.path;
      items.push(
        "separator",
        {
          label: t("file.addToSidebar"),
          submenu: sidebarSections().map((sec) => ({ label: sec.name, checked: sec.items.includes(path), action: () => addToSidebar(path, sec.id) })),
        },
        { label: t("file.customizeFolder"), action: () => customizeFolder(path) }
      );
    }
    openMenu(e, items);
  }

  function backgroundMenu(e: MouseEvent) {
    const at = { x: e.clientX - CELL_W / 2, y: e.clientY - MENUBAR_H - 30 };
    const cb = clipboard();
    const missing = visibleApps().filter((a) => !onDesktop(a.key));
    openMenu(e, [
      { label: t("menubar.newFolder"), icon: () => <IconNewFolder />, action: () => createFolder(at) },
      { label: t("menubar.newTextFile"), action: () => createFile(at) },
      { label: t("file.upload"), icon: () => <IconUpload />, action: () => pickAndUpload(homeDir()) },
      "separator",
      { label: cb ? t("file.pasteItems", { count: cb.paths.length }) : t("edit.paste"), icon: () => <IconPaste />, action: () => paste(homeDir()), disabled: !cb },
      "separator",
      { label: t("desktop.openHome"), action: () => launch("files", { path: homeDir() }) },
      { label: t("file.openInTerminal"), icon: () => <IconPrompt />, action: () => launch("terminal", { cwd: homeDir() }) },
      "separator",
      {
        label: t("desktop.addApp"),
        disabled: !missing.length,
        submenu: missing.map((a) => ({ label: a.name, action: () => addApp(a.key, at) })),
      },
      { label: t("desktop.cleanUp"), action: cleanUp },
      { label: t("menubar.editWidgets"), action: () => setEditingWidgets(true) },
      "separator",
      {
        label: t("settings.panes.wallpaper"),
        submenu: [
          ...[...WALLPAPERS.map((w) => w.id as string), ...uiPrefs.customWallpapers.map(customId)].map((id) => ({
            label: wallpaperName(id),
            checked: uiPrefs.wallpaper === id,
            action: () => setWallpaper(id),
          })),
          "separator",
          { label: t("desktop.wallpaperSettings"), action: () => launch("settings", { pane: "wallpaper" }) },
        ],
      },
    ]);
  }

  const optionId = (key: string) => `desk-${encodeURIComponent(key)}`;
  const current = () => [...selected()].at(-1);

  /** the arrows go to the nearest icon on that side */
  function moveSelection(key: string) {
    const lay = layout();
    const from = lay[current() ?? ""];
    let best: { key: string; far: number } | undefined;
    for (const it of items()) {
      const at = lay[it.key];
      if (!at) continue;
      let far = at.x + at.y * 10;
      if (from) {
        const dx = at.x - from.x;
        const dy = at.y - from.y;
        const [ahead, aside] = { ArrowLeft: [-dx, dy], ArrowRight: [dx, dy], ArrowUp: [-dy, dx], ArrowDown: [dy, dx] }[key]!;
        if (ahead < 10) continue;
        far = ahead + Math.abs(aside) * 3;
      }
      if (!best || far < best.far) best = { key: it.key, far };
    }
    if (best) setSelected(new Set([best.key]));
  }

  function onKeyDown(e: KeyboardEvent) {
    if ((e.target as HTMLElement).tagName === "TEXTAREA") return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    const files = selectedFiles();
    let handled = true;
    if (e.key === "Delete" || (mod && e.key === "Backspace")) {
      // files go to the Trash; an app's icon only leaves the desktop (the app stays)
      for (const it of selectedItems()) if (it.kind === "app") setOnDesktop(it.app.key, false);
      if (files.length) moveToTrash(files.map((f) => f.path));
    }
    else if (e.key === "F2" && files.length === 1) setRenaming(files[0].name);
    else if (e.key === "Enter" || (mod && k === "o")) selectedItems().forEach(open);
    else if (mod && k === "a") setSelected(new Set(items().map((i) => i.key)));
    else if (mod && k === "c") copyToClipboard(files.map((f) => f.path), "copy");
    else if (mod && k === "x") copyToClipboard(files.map((f) => f.path), "cut");
    else if (mod && k === "v") paste(homeDir());
    else if (e.key.startsWith("Arrow")) moveSelection(e.key);
    else if (e.key === "Escape") setSelected(new Set<string>());
    else handled = false;
    if (handled) e.preventDefault();
  }

  function dragStart(e: DragEvent, it: Item) {
    if (renaming() === it.key) return e.preventDefault();
    let keys = [...selected()];
    if (!selected().has(it.key)) {
      keys = [it.key];
      setSelected(new Set(keys));
    }
    const files = items().filter((x) => keys.includes(x.key) && x.kind === "file") as Extract<Item, { kind: "file" }>[];
    startDrag(
      e,
      files.map((f) => f.entry.path),
      { [DESK_MIME]: JSON.stringify({ keys, x: e.clientX, y: e.clientY }) }
    );
    setDraggingApps(items().flatMap((x) => (keys.includes(x.key) && x.kind === "app" ? [x.app.key] : [])));
  }

  const fromDesktop = (e: DragEvent) => !!e.dataTransfer?.types.includes(DESK_MIME);

  function onDragOver(e: DragEvent) {
    if (fromDesktop(e)) {
      e.preventDefault();
      e.dataTransfer!.dropEffect = "move";
      return;
    }
    if (accepts(e)) allowDrop(e, homeDir());
  }

  async function onDrop(e: DragEvent) {
    e.preventDefault();
    setDropTarget(null);
    const at = { x: e.clientX - CELL_W / 2, y: e.clientY - MENUBAR_H - 30 };
    if (fromDesktop(e)) {
      endDrag();
      const { keys, x, y } = JSON.parse(e.dataTransfer!.getData(DESK_MIME));
      const dx = e.clientX - x;
      const dy = e.clientY - y;
      const lay = layout();
      placeKeys(keys, keys.map((k: string) => ({ x: (lay[k]?.x ?? 0) + dx, y: (lay[k]?.y ?? 0) + dy })));
      return;
    }
    if (isInternal(e)) {
      // from a Files window: move (or copy with Alt) into home, where dropped
      const paths = draggedPaths(e).filter((p) => dirName(p) !== homeDir());
      const names = paths.map(baseName);
      await dropInto(e, homeDir());
      placeKeys(names, names.map((_, i) => ({ x: at.x - (i % 4) * CELL_W, y: at.y + Math.floor(i / 4) * CELL_H })));
      setSelected(new Set(names));
      return;
    }
    if (hasOsFiles(e)) {
      endDrag();
      const saved = await upload(await osDropItems(e), homeDir());
      const names = saved.map((s) => s.name);
      placeKeys(names, names.map((_, i) => ({ x: at.x - (i % 4) * CELL_W, y: at.y + Math.floor(i / 4) * CELL_H })));
      setSelected(new Set(names));
    }
  }

  async function dropOnItem(e: DragEvent, it: Item) {
    setDropTarget(null);
    if (it.kind === "file" && it.entry.dir) {
      if (fromDesktop(e) && (selected().has(it.key) || !isInternal(e))) return; // dropped on itself
      await dropInto(e, it.entry.path);
      return;
    }
    if (it.kind === "app" && isInternal(e)) {
      e.preventDefault();
      e.stopPropagation();
      endDrag();
      const paths = draggedPaths(e);
      const app = it.app.app;
      for (const p of paths) {
        const st = await api.stat(p).catch(() => null);
        if (!st) continue;
        if (it.app.installed) {
          if (it.app.installed.opens?.some((o) => (st.dir ? o.folders : !o.folders && (!o.extensions?.length || o.extensions.includes(extOf(st.name)))))) launchApp(it.app.installed, { file: p });
        } else if (app === "editor" && !st.dir) launch("editor", { path: p });
        else if (app === "preview" && !st.dir) launch("preview", { path: p });
        else if (app === "code") launch("code", st.dir ? { path: p } : { file: p });
        else if ((app === "files" || app === "terminal") && st.dir) launch(app, app === "files" ? { path: p } : { cwd: p });
      }
    }
  }

  const isDropFolder = (it: Item) => it.kind === "file" && it.entry.dir;
  const isCut = (it: Item) => it.kind === "file" && clipboard()?.mode === "cut" && clipboard()!.paths.includes(it.entry.path);

  return (
    <div
      ref={el}
      class={["desktop-icons", { focused: activeId() === null }]}
      tabindex="0"
      role={items().length ? "listbox" : "group"}
      aria-label={t("menubar.desktop")}
      aria-multiselectable={items().length ? "true" : undefined}
      aria-activedescendant={current() ? optionId(current()!) : undefined}
      onFocus={() => {
        if (!usingKeyboard()) return;
        blurWindows();
        if (!selected().size) moveSelection("ArrowDown");
      }}
      onKeyDown={onKeyDown}
      onPointerDown={(e) => {
        if ((e.target as HTMLElement).closest("[data-key]")) return;
        blurWindows();
        el?.focus();
        if (e.button !== 0) return;
        const additive = e.shiftKey || e.ctrlKey || e.metaKey ? new Set(selected()) : undefined;
        if (!additive) setSelected(new Set<string>());
        startMarquee(e, el!, (keys) => setSelected(keys), { additive });
      }}
      onContextMenu={(e) => {
        if (menuOfSelected(e, ".selected") || (e.target as HTMLElement).closest("[data-key]")) return;
        blurWindows();
        setSelected(new Set<string>());
        backgroundMenu(e);
      }}
      onDragOver={onDragOver}
      onDrop={onDrop}
    >
      <For each={items()} keyed={(it) => it.key}>
        {(it) => (
          <div
            id={optionId(it().key)}
            role="option"
            aria-selected={selected().has(it().key) ? "true" : "false"}
            class={["desk-item", { selected: selected().has(it().key), droptarget: dropTarget() === it().key, cut: isCut(it()) }]}
            style={{ left: `${layout()[it().key]?.x ?? 0}px`, top: `${layout()[it().key]?.y ?? 0}px` }}
            data-key={it().key}
            data-tap-opens
            draggable="true"
            onClick={(e) => click(e, it())}
            onDblClick={() => open(it())}
            onContextMenu={(e) => {
              e.stopPropagation();
              blurWindows();
              itemMenu(e, it());
            }}
            onDragStart={(e) => dragStart(e, it())}
            onDragEnd={endDrag}
            onDragOver={(e) => {
              const cur = it();
              if (isDropFolder(cur) && cur.kind === "file" && !selected().has(cur.key) && allowDrop(e, cur.entry.path)) {
                e.stopPropagation();
                setDropTarget(cur.key);
              } else if (cur.kind === "app" && isInternal(e)) {
                e.preventDefault();
                e.stopPropagation();
                setDropTarget(cur.key);
              }
            }}
            onDragLeave={() => dropTarget() === it().key && setDropTarget(null)}
            onDrop={(e) => {
              const cur = it();
              if ((isDropFolder(cur) && !selected().has(cur.key)) || (cur.kind === "app" && isInternal(e))) dropOnItem(e, cur);
            }}
            title={it().kind === "file" ? entryTitle((it() as Extract<Item, { kind: "file" }>).entry) : (it() as Extract<Item, { kind: "app" }>).app.name}
          >
            <div class="desk-icon" data-hit>
              <Show when={it().kind === "app"} fallback={<EntryIcon entry={(it() as Extract<Item, { kind: "file" }>).entry} size={58} />}>
                {(it() as Extract<Item, { kind: "app" }>).app.icon(58)}
              </Show>
            </div>
            <Show
              when={renaming() === it().key && it().kind === "file"}
              fallback={
                <div class="desk-label" data-hit>
                  {it().kind === "file" ? (it() as Extract<Item, { kind: "file" }>).entry.name : (it() as Extract<Item, { kind: "app" }>).app.name}
                </div>
              }
            >
              <InlineRename
                name={(it() as Extract<Item, { kind: "file" }>).entry.name}
                multiline
                onDone={(n) => finishRename((it() as Extract<Item, { kind: "file" }>).entry, n)}
              />
            </Show>
          </div>
        )}
      </For>
    </div>
  );
}
