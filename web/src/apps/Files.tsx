import { createEffect, createMemo, createSignal, For, onSettled, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { api, isArchive, isImage, baseName, dirName, entryTitle, formatDate, formatSize, kindOf, type Entry, type Listing } from "../api";
import { clipboard, homeDir, onFsChange, session, trashDir } from "../state";
import { launch } from "./registry";
import { Sidebar } from "../ui/frame";
import { appOpeners } from "../installed";
import {
  addToSidebar, folderMoved, lookOf, moveSection, newSection, removeFromSidebar, renameSection, deleteSection,
  sidebarSections, toggleSection, type SidebarSection,
} from "../folders";
import { customizeFolder } from "../ui/foldercustom";
import { useAsWallpaper } from "../shell/wallpapers";
import { builtinVisible } from "../applist";
import { activeId, provideTitle, requestClose, type WinState } from "../wm/store";
import { provideMenus } from "../wm/menus";
import { goItems } from "../shell/go";
import { askText, confirmAction, openMenu, toastError, type MenuItem } from "../ui/overlays";
import { EntryIcon, InlineRename } from "../ui/fileicon";
import { startMarquee } from "../ui/marquee";
import { allowDrop, dropInto, endDrag, isInternal, draggedPaths, startDrag, accepts } from "../dnd";
import {
  compress, copyToClipboard, deleteForever, download, duplicate, extract, emptyTrash, inTrash, moveToTrash, newFolder, newTextFile,
  openEntry, paste, pickAndUpload, putBack, rename,
} from "../fileops";
import {
  IconBack, IconComputer, IconCopy, IconCut, IconDownload, IconEye, IconForward,
  IconGrid, IconHome, IconList, IconNewFolder, IconOpen, IconPaste, IconPrompt,
  IconRefresh, IconRename, IconRestore, IconSearch, IconTrash, IconGear, IconLogs, IconTmp, IconUpload, FolderIcon,
} from "../ui/icons";

type SortKey = "name" | "size" | "mtime" | "kind";

const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

export default function Files(props: { win: WinState }) {
  const [listing, setListing] = createSignal<Listing | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [selected, setSelected] = createSignal<Set<string>>(new Set());
  const [anchor, setAnchor] = createSignal<string | null>(null);
  const [view, setView] = createSignal<"icons" | "list">("icons");
  const [showHidden, setShowHidden] = createSignal(false);
  const [sort, setSort] = createSignal<{ key: SortKey; asc: boolean }>({ key: "name", asc: true });
  const [filter, setFilter] = createSignal("");
  const [search, setSearch] = createSignal<{ query: string; results: Entry[]; truncated: boolean } | null>(null);
  const [searching, setSearching] = createSignal(false);
  // results come best first: sorted only once a column is clicked
  const [searchSorted, setSearchSorted] = createSignal(false);
  const [renaming, setRenaming] = createSignal<string | null>(null);
  const [dropTarget, setDropTarget] = createSignal<string | null>(null);
  const [back, setBack] = createSignal<string[]>([]);
  const [fwd, setFwd] = createSignal<string[]>([]);
  const [sideHover, setSideHover] = createSignal<string | null>(null);

  let contentEl: HTMLDivElement | undefined;
  let searchEl: HTMLInputElement | undefined;

  const cwd = () => listing()?.path ?? props.win.props.path ?? homeDir();
  const isTrash = () => cwd() === trashDir();
  const isHome = () => cwd() === homeDir();

  const entries = createMemo(() => {
    const s = search();
    const l = listing();
    let list = s ? s.results.slice() : l ? l.entries.slice() : [];
    if (!showHidden()) list = list.filter((e) => !e.name.startsWith("."));
    const f = filter().trim().toLowerCase();
    if (f && !s) list = list.filter((e) => e.name.toLowerCase().includes(f));
    if (s && !searchSorted()) return list;
    const { key, asc } = sort();
    const dir = asc ? 1 : -1;
    return list.sort((a, b) => {
      if (key === "name" && a.dir !== b.dir) return a.dir ? -1 : 1;
      let c = 0;
      if (key === "size") c = (a.dir ? -1 : a.size) - (b.dir ? -1 : b.size);
      else if (key === "mtime") c = a.mtime - b.mtime;
      else if (key === "kind") c = collator.compare(kindOf(a), kindOf(b));
      if (c === 0) c = collator.compare(a.name, b.name);
      return c * dir;
    });
  });

  const selectedEntries = () => entries().filter((e) => selected().has(e.path));
  const selectedPaths = () => selectedEntries().map((e) => e.path);

  async function load(path: string, opts: { history?: boolean; keep?: boolean; select?: string } = {}) {
    setLoading(true);
    try {
      const l = await api.list(path);
      const prev = listing();
      if (opts.history !== false && prev && prev.path !== l.path) {
        setBack((b) => [...b, prev.path]);
        setFwd([]);
      }
      if (!opts.keep || (prev && prev.path !== l.path)) {
        setSelected(new Set<string>());
        setSearch(null);
        setFilter("");
      } else {
        const still = new Set(l.entries.map((e) => e.path));
        setSelected((s) => new Set([...s].filter((p) => still.has(p))));
      }
      setListing(l);
      setError(null);
      if (opts.select) {
        const sel = opts.select;
        select([sel], sel);
        requestAnimationFrame(() => contentEl?.querySelector(`[data-key="${CSS.escape(sel)}"]`)?.scrollIntoView({ block: "nearest" }));
      }
    } catch (e) {
      if (!listing()) setError(e instanceof Error ? e.message : String(e));
      else toastError(e);
    } finally {
      setLoading(false);
    }
  }

  const reload = () => {
    if (!search()) load(cwd(), { history: false, keep: true });
  };
  const go = (path: string) => load(path);
  const goUp = () => listing()?.parent && go(listing()!.parent);

  function goBack() {
    const b = back();
    if (!b.length) return;
    setFwd((f) => [cwd(), ...f]);
    setBack(b.slice(0, -1));
    load(b[b.length - 1], { history: false });
  }

  function goForward() {
    const f = fwd();
    if (!f.length) return;
    setBack((b) => [...b, cwd()]);
    setFwd(f.slice(1));
    load(f[0], { history: false });
  }

  createEffect(
    () => ({ path: props.win.props.path ?? homeDir(), select: props.win.props.select as string | undefined }),
    ({ path, select }) => {
      load(path, { history: false, select });
    }
  );

  /** go to an alias's original, selected */
  function showOriginal(e: Entry) {
    if (e.target) load(dirName(e.target), { select: e.target });
  }

  createEffect(
    () => props.win.id,
    (id) =>
      provideTitle(id, () => {
        const s = search();
        if (s) return `Searching “${s.query}”`;
        if (!listing()) return "Files";
        if (isTrash()) return "Trash";
        if (isHome()) return session()?.user.name ?? "Home";
        return baseName(listing()!.path);
      })
  );

  onSettled(() => {
    const off = onFsChange(() => reload());
    // pick up changes made elsewhere (e.g. in a terminal) while focused
    const poll = setInterval(() => {
      if (activeId() === props.win.id && !renaming() && document.visibilityState === "visible") reload();
    }, 5000);
    return () => {
      off();
      clearInterval(poll);
    };
  });

  function select(paths: string[], anchorPath?: string) {
    setSelected(new Set(paths));
    if (anchorPath !== undefined) setAnchor(anchorPath);
  }

  function clickEntry(e: MouseEvent, entry: Entry) {
    const list = entries();
    if (e.shiftKey && anchor()) {
      const a = list.findIndex((x) => x.path === anchor());
      const b = list.findIndex((x) => x.path === entry.path);
      const [from, to] = a < b ? [a, b] : [b, a];
      select(list.slice(from, to + 1).map((x) => x.path));
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      setSelected((s) => {
        const n = new Set(s);
        n.has(entry.path) ? n.delete(entry.path) : n.add(entry.path);
        return n;
      });
      setAnchor(entry.path);
      return;
    }
    select([entry.path], entry.path);
  }

  function open(entry: Entry) {
    if (inTrash(entry.path)) return; // like desktop OSes: put it back first
    if (entry.dir) go(entry.path);
    else if (isArchive(entry.name)) unpack(entry);
    else openEntry(entry);
  }

  async function pack(sel: Entry[]) {
    const e = await compress(sel);
    if (e) select([e.path], e.path);
  }

  async function unpack(entry: Entry) {
    const e = await extract(entry);
    if (e) select([e.path], e.path);
  }

  async function createFolder() {
    const e = await newFolder(cwd());
    if (e) {
      select([e.path], e.path);
      setRenaming(e.path);
    }
  }

  async function createFile() {
    const e = await newTextFile(cwd());
    if (e) {
      select([e.path], e.path);
      setRenaming(e.path);
    }
  }

  async function finishRename(entry: Entry, name: string | null) {
    setRenaming(null);
    if (name === null) return;
    const e = await rename(entry, name);
    if (e && entry.dir) folderMoved(entry.path, e.path);
    if (e) select([e.path], e.path);
  }

  function startRename(entry: Entry) {
    if (!inTrash(entry.path)) setRenaming(entry.path);
  }

  const trashSelection = () => (isTrash() ? deleteForever(selectedPaths()) : moveToTrash(selectedPaths()));

  let searchSeq = 0;
  function runSearch(q: string) {
    if (!q.trim()) return setSearch(null);
    const mine = ++searchSeq;
    setSearching(true);
    setSearchSorted(false);
    api
      .search(q.trim(), cwd())
      .then(
        (r) => mine === searchSeq && setSearch({ query: q.trim(), results: r.results, truncated: r.truncated }),
        () => {}
      )
      .finally(() => mine === searchSeq && setSearching(false));
  }

  function entryMenu(e: MouseEvent, entry: Entry) {
    let sel: Entry[];
    if (selected().has(entry.path)) sel = selectedEntries();
    else {
      sel = [entry];
      select([entry.path], entry.path);
    }
    const paths = sel.map((s) => s.path);
    const single = sel.length === 1;
    const items: MenuItem[] = [];
    if (isTrash()) {
      items.push(
        { label: "Put Back", icon: () => <IconRestore />, action: () => putBack(paths) },
        { label: "Delete Immediately…", icon: () => <IconTrash />, action: () => deleteForever(paths), danger: true },
        "separator",
        { label: "Empty Trash…", action: emptyTrash }
      );
      return openMenu(e, items);
    }
    items.push({ label: "Open", icon: () => <IconOpen />, action: () => sel.forEach(open) });
    if (single && entry.link) items.push({ label: "Show Original", disabled: !!entry.broken, action: () => showOriginal(entry) });
    if (single && entry.dir) {
      items.push(
        { label: "Open in New Window", action: () => launch("files", { path: entry.path }) },
        { label: "Open in Terminal", icon: () => <IconPrompt />, action: () => launch("terminal", { cwd: entry.path }) },
        ...(builtinVisible("code") ? [{ label: "Open in Code", action: () => launch("code", { path: entry.path }) }] : []),
        ...appOpeners(entry)
      );
    }
    if (single && !entry.dir)
      items.push({
        label: "Open With",
        submenu: [
          { label: "Text Editor", action: () => launch("editor", { path: entry.path }) },
          ...(builtinVisible("code") ? [{ label: "Code", action: () => launch("code", { file: entry.path }) }] : []),
          ...appOpeners(entry, true),
        ],
      });
    items.push(
      "separator",
      { label: "Move to Trash", icon: () => <IconTrash />, action: () => moveToTrash(paths), hint: "Del" },
      "separator",
      { label: "Rename", icon: () => <IconRename />, action: () => startRename(entry), disabled: !single, hint: "F2" },
      { label: "Duplicate", action: () => duplicate(sel) },
      { label: single ? `Compress “${entry.name}”` : `Compress ${sel.length} Items`, action: () => pack(sel) },
      ...(single && !entry.dir && isArchive(entry.name) ? [{ label: "Extract", action: () => unpack(entry) }] : []),
      { label: "Download", icon: () => <IconDownload />, action: () => download(sel) },
      "separator",
      { label: single ? `Copy “${entry.name}”` : `Copy ${sel.length} Items`, icon: () => <IconCopy />, action: () => copyToClipboard(paths, "copy"), hint: "Ctrl C" },
      { label: "Cut", icon: () => <IconCut />, action: () => copyToClipboard(paths, "cut"), hint: "Ctrl X" }
    );
    if (single && !entry.dir && isImage(entry) && !isTrash()) items.push("separator", { label: "Set as Wallpaper", action: () => useAsWallpaper(entry.path) });
    if (single && entry.dir && !isTrash()) {
      items.push("separator", addToSidebarMenu(entry.path), { label: "Customize Folder…", action: () => customizeFolder(entry.path) });
    }
    if (single && entry.dir && clipboard()) {
      items.push({ label: "Paste Into Folder", icon: () => <IconPaste />, action: () => paste(entry.path) });
    }
    if (search()) {
      items.push("separator", { label: "Show in Enclosing Folder", action: () => go(dirName(entry.path)) });
    }
    openMenu(e, items);
  }

  function backgroundMenu(e: MouseEvent) {
    select([]);
    if (isTrash()) {
      return openMenu(e, [{ label: "Empty Trash…", icon: () => <IconTrash />, action: emptyTrash, danger: true }]);
    }
    const cb = clipboard();
    openMenu(e, [
      { label: "New Folder", icon: () => <IconNewFolder />, action: createFolder },
      { label: "New Text File", action: createFile },
      { label: "Upload Files…", icon: () => <IconUpload />, action: () => pickAndUpload(cwd(), (s) => select(s.map((x) => x.path))) },
      "separator",
      { label: cb ? `Paste ${cb.paths.length === 1 ? "Item" : `${cb.paths.length} Items`}` : "Paste", icon: () => <IconPaste />, action: () => paste(cwd()), disabled: !cb, hint: "Ctrl V" },
      "separator",
      { label: "as Icons", action: () => setView("icons"), checked: view() === "icons" },
      { label: "as List", action: () => setView("list"), checked: view() === "list" },
      { label: "Show Hidden Files", action: () => setShowHidden((v) => !v), checked: showHidden(), hint: "Ctrl H" },
      "separator",
      { label: "Open in Terminal", icon: () => <IconPrompt />, action: () => launch("terminal", { cwd: cwd() }) },
      ...(builtinVisible("code") ? [{ label: "Open in Code", action: () => launch("code", { path: cwd() }) }] : []),
      { label: "Refresh", icon: () => <IconRefresh />, action: reload },
    ]);
  }

  createEffect(
    () => props.win.id,
    (id) =>
      provideMenus(id, () => [
        {
          label: "File",
          items: () => {
            const sel = selectedEntries();
            const one = sel.length === 1 ? sel[0] : null;
            return [
              { label: "New Files Window", action: () => launch("files", { path: cwd() }) },
              { label: "New Folder", action: createFolder, disabled: isTrash() },
              { label: "New Text File", action: createFile, disabled: isTrash() },
              "separator",
              { label: "Open", hint: "Enter", disabled: !sel.length, action: () => sel.forEach(open) },
              { label: "Open in Terminal", action: () => launch("terminal", { cwd: one?.dir ? one.path : cwd() }) },
              "separator",
              { label: "Upload Files…", disabled: isTrash(), action: () => pickAndUpload(cwd(), (x) => select(x.map((e) => e.path))) },
              { label: "Download", disabled: !sel.length, action: () => download(sel) },
              "separator",
              { label: "Rename", hint: "F2", disabled: !one, action: () => one && startRename(one) },
              { label: "Duplicate", disabled: !sel.length || isTrash(), action: () => duplicate(sel) },
              { label: "Compress", disabled: !sel.length || isTrash(), action: () => pack(sel) },
              isTrash()
                ? { label: "Delete Immediately…", hint: "Delete", disabled: !sel.length, action: trashSelection }
                : { label: "Move to Trash", hint: "Delete", disabled: !sel.length, action: trashSelection },
              "separator",
              { label: "Close Window", action: () => requestClose(id) },
            ];
          },
        },
        {
          label: "Edit",
          items: () => {
            const sel = selectedPaths();
            const cb = clipboard();
            return [
              { label: "Cut", hint: "Ctrl X", disabled: !sel.length || isTrash(), action: () => copyToClipboard(sel, "cut") },
              { label: "Copy", hint: "Ctrl C", disabled: !sel.length, action: () => copyToClipboard(sel, "copy") },
              { label: cb ? `Paste ${cb.paths.length === 1 ? "Item" : `${cb.paths.length} Items`}` : "Paste", hint: "Ctrl V", disabled: !cb || isTrash(), action: () => paste(cwd()) },
              "separator",
              { label: "Select All", hint: "Ctrl A", action: () => select(entries().map((x) => x.path)) },
              "separator",
              { label: "Find…", hint: "Ctrl F", action: () => searchEl?.focus() },
            ];
          },
        },
        {
          label: "View",
          items: () => [
            { label: "as Icons", checked: view() === "icons", action: () => setView("icons") },
            { label: "as List", checked: view() === "list", action: () => setView("list") },
            "separator",
            {
              label: "Sort By",
              submenu: (
                [
                  ["name", "Name"],
                  ["kind", "Kind"],
                  ["mtime", "Date Modified"],
                  ["size", "Size"],
                ] as [SortKey, string][]
              ).map(([k, l]) => ({ label: l, checked: sort().key === k, action: () => setSort({ key: k, asc: k === "name" || k === "kind" }) })),
            },
            { label: "Show Hidden Files", hint: "Ctrl H", checked: showHidden(), action: () => setShowHidden((v) => !v) },
            "separator",
            { label: "Refresh", hint: "F5", action: reload },
          ],
        },
        {
          label: "Go",
          items: () => [
            { label: "Back", hint: "Alt ←", disabled: !back().length, action: goBack },
            { label: "Forward", hint: "Alt →", disabled: !fwd().length, action: goForward },
            { label: "Enclosing Folder", hint: "Backspace", disabled: !listing()?.parent, action: goUp },
            "separator",
            ...goItems(go, cwd()),
          ],
        },
      ])
  );

  function onKeyDown(e: KeyboardEvent) {
    const t = e.target as HTMLElement;
    if (t.tagName === "INPUT" || t.tagName === "TEXTAREA") return;
    const mod = e.ctrlKey || e.metaKey;
    const sel = selectedEntries();
    const k = e.key.toLowerCase();
    let handled = true;
    if (e.key === "Delete" || (mod && e.key === "Backspace")) {
      if (e.shiftKey) deleteForever(sel.map((s) => s.path));
      else trashSelection();
    } else if (e.key === "F2" && sel.length === 1) startRename(sel[0]);
    else if (e.key === "F5") reload();
    else if ((e.key === "Enter" || (mod && k === "o") || (mod && e.key === "ArrowDown")) && sel.length) sel.forEach(open);
    else if (e.key === "Backspace" || (mod && e.key === "ArrowUp") || (e.altKey && e.key === "ArrowUp")) goUp();
    else if ((e.altKey || mod) && e.key === "ArrowLeft") goBack();
    else if ((e.altKey || mod) && e.key === "ArrowRight") goForward();
    else if (mod && k === "a") select(entries().map((x) => x.path));
    else if (mod && k === "c") copyToClipboard(sel.map((s) => s.path), "copy");
    else if (mod && k === "x") copyToClipboard(sel.map((s) => s.path), "cut");
    else if (mod && k === "v") paste(cwd());
    else if (mod && k === "h") setShowHidden((v) => !v);
    else if (mod && k === "f") searchEl?.focus();
    else if (e.key.startsWith("Arrow")) {
      const list = entries();
      if (!list.length) return;
      let cols = 1;
      if (view() === "icons" && contentEl) {
        const tile = contentEl.querySelector<HTMLElement>(".tile");
        if (tile) cols = Math.max(1, Math.floor(contentEl.clientWidth / tile.offsetWidth));
      }
      const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -cols, ArrowDown: cols }[e.key] ?? 0;
      if (view() === "list" && (e.key === "ArrowLeft" || e.key === "ArrowRight")) return;
      const cur = list.findIndex((x) => x.path === anchor());
      const next = Math.max(0, Math.min(list.length - 1, cur < 0 ? 0 : cur + (view() === "list" ? Math.sign(step) : step)));
      select([list[next].path], list[next].path);
      contentEl?.querySelector(`[data-key="${CSS.escape(list[next].path)}"]`)?.scrollIntoView({ block: "nearest" });
    } else handled = false;
    if (handled) e.preventDefault();
  }

  function itemDragStart(e: DragEvent, entry: Entry) {
    if (renaming() === entry.path) return e.preventDefault();
    let paths = selectedPaths();
    if (!selected().has(entry.path)) {
      paths = [entry.path];
      select(paths, entry.path);
    }
    startDrag(e, paths);
  }

  const folderDragOver = (e: DragEvent, target: string) => {
    if (allowDrop(e, target)) {
      e.stopPropagation();
      setDropTarget(target);
    }
  };

  async function dropOn(e: DragEvent, target: string) {
    setDropTarget(null);
    if (!accepts(e)) return;
    if (target === trashDir() && isInternal(e)) {
      e.preventDefault();
      e.stopPropagation();
      endDrag();
      return moveToTrash(draggedPaths(e));
    }
    const r = await dropInto(e, target);
    if (target === cwd()) select(r.paths.map((p) => (r.kind === "upload" ? p : `${target}/${baseName(p)}`)));
  }

  const sideLabel = (p: string) => (p === homeDir() ? (session()?.user.name ?? "Home") : p === "/" ? (session()?.hostname ?? "Computer") : baseName(p) || p);
  const sideIcon = (p: string) =>
    p === homeDir() ? <IconHome />
    : p === "/" ? <IconComputer />
    : p === trashDir() ? <IconTrash />
    // system folders keep their own symbol, unless the user customized them
    : !lookOf(p).color && !lookOf(p).icon && SYSTEM_ICONS[p] ? SYSTEM_ICONS[p]()
    : <FolderIcon size={16} color={lookOf(p).color} glyph={lookOf(p).icon} />;
  const SYSTEM_ICONS: Record<string, () => JSX.Element> = { "/etc": () => <IconGear />, "/var/log": () => <IconLogs />, "/tmp": () => <IconTmp /> };

  /** "Add to Sidebar" submenu for a folder */
  const addToSidebarMenu = (path: string): MenuItem => ({
    label: "Add to Sidebar",
    submenu: [
      ...sidebarSections().map((sec) => ({ label: sec.name, checked: sec.items.includes(path), action: () => addToSidebar(path, sec.id) })),
      "separator",
      {
        label: "New Section…",
        action: async () => {
          const name = await askText("New Sidebar Section", "", { confirm: "Create" });
          if (name?.trim()) newSection(name.trim(), path);
        },
      },
    ],
  });

  function sideItemMenu(e: MouseEvent, path: string, sectionId: string) {
    openMenu(e, [
      { label: "Open in New Window", action: () => launch("files", { path }) },
      { label: "Open in Terminal", icon: () => <IconPrompt />, action: () => launch("terminal", { cwd: path }) },
      "separator",
      {
        label: "Move to",
        submenu: sidebarSections()
          .filter((x) => x.id !== sectionId)
          .map((x) => ({ label: x.name, action: () => addToSidebar(path, x.id) })),
      },
      { label: "Remove from Sidebar", action: () => removeFromSidebar(path) },
      "separator",
      { label: "Customize Folder…", action: () => customizeFolder(path) },
    ]);
  }

  function sectionMenu(e: MouseEvent, sec: SidebarSection) {
    const all = sidebarSections();
    const i = all.findIndex((x) => x.id === sec.id);
    openMenu(e, [
      {
        label: "Rename Section…",
        action: async () => {
          const name = await askText("Rename Section", sec.name, { confirm: "Rename" });
          if (name?.trim()) renameSection(sec.id, name.trim());
        },
      },
      { label: "Move Up", disabled: i <= 0, action: () => moveSection(sec.id, -1) },
      { label: "Move Down", disabled: i >= all.length - 1, action: () => moveSection(sec.id, 1) },
      "separator",
      {
        label: "New Section…",
        action: async () => {
          const name = await askText("New Sidebar Section", "", { confirm: "Create" });
          if (name?.trim()) newSection(name.trim());
        },
      },
      {
        label: "Delete Section…",
        danger: true,
        action: async () => {
          if (!sec.items.length || (await confirmAction(`Delete “${sec.name}”?`, "The folders stay where they are; only their shortcuts are removed.", "Delete", true))) deleteSection(sec.id);
        },
      },
    ]);
  }

  // dragging in the sidebar: a sidebar item (to reorder) or folders from the file list (to add)
  const SIDE_MIME = "application/x-desktop-ultra-sidebar";
  const isSideDrag = (e: DragEvent) => !!e.dataTransfer?.types.includes(SIDE_MIME);

  function sideDragOver(e: DragEvent, key: string) {
    if (isSideDrag(e) || (isInternal(e) && key.startsWith("section:"))) {
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer!.dropEffect = isSideDrag(e) ? "move" : "link";
      setSideHover(key);
    }
  }

  /** drop on a section title (append) or on an item (insert before it) */
  async function sideDrop(e: DragEvent, sectionId: string, beforePath?: string) {
    setSideHover(null);
    const sec = sidebarSections().find((x) => x.id === sectionId);
    if (!sec) return;
    const at = beforePath ? sec.items.indexOf(beforePath) : undefined;
    if (isSideDrag(e)) {
      e.preventDefault();
      e.stopPropagation();
      const path = e.dataTransfer!.getData(SIDE_MIME);
      if (path && path !== beforePath) {
        // index after removal of the dragged one
        const items = sec.items.filter((p) => p !== path);
        addToSidebar(path, sectionId, beforePath ? items.indexOf(beforePath) : undefined);
      }
      return;
    }
    if (isInternal(e)) {
      e.preventDefault();
      e.stopPropagation();
      endDrag();
      for (const p of draggedPaths(e)) {
        const st = await api.stat(p).catch(() => null);
        if (st?.dir) addToSidebar(p, sectionId, at);
      }
    }
  }

  const crumbs = () => {
    const parts = cwd().split("/").filter(Boolean);
    const out = [{ name: session()?.hostname ?? "/", path: "/" }];
    let acc = "";
    for (const part of parts) {
      acc += "/" + part;
      out.push({ name: part, path: acc });
    }
    return out;
  };

  const sortBy = (key: SortKey) => {
    if (search()) setSearchSorted(true);
    setSort((s) => ({ key, asc: s.key === key ? !s.asc : true }));
  };
  const sortMark = (key: SortKey) => (sort().key === key ? (sort().asc ? "⌃" : "⌄") : "");

  const itemProps = (entry: () => Entry) => ({
    "data-key": entry().path,
    draggable: "true" as const,
    onClick: (e: MouseEvent) => clickEntry(e, entry()),
    onDblClick: () => open(entry()),
    onContextMenu: (e: MouseEvent) => entryMenu(e, entry()),
    onDragStart: (e: DragEvent) => itemDragStart(e, entry()),
    onDragEnd: endDrag,
    onDragOver: (e: DragEvent) => entry().dir && folderDragOver(e, entry().path),
    onDragLeave: () => dropTarget() === entry().path && setDropTarget(null),
    onDrop: (e: DragEvent) => entry().dir && dropOn(e, entry().path),
  });

  const isCut = (p: string) => clipboard()?.mode === "cut" && clipboard()!.paths.includes(p);

  return (
    <div class="files" onKeyDown={onKeyDown}>
      <Sidebar app="files">
        <For each={sidebarSections()} keyed={(sec) => sec.id}>
          {(sec) => (
            <div class="side-section">
              <button
                class={["side-title side-title-btn", { droptarget: sideHover() === `section:${sec().id}` }]}
                onClick={() => toggleSection(sec().id)}
                onContextMenu={(e) => sectionMenu(e, sec())}
                onDragOver={(e) => sideDragOver(e, `section:${sec().id}`)}
                onDragLeave={() => setSideHover(null)}
                onDrop={(e) => sideDrop(e, sec().id)}
                data-no-drag
              >
                <span>{sec().name}</span>
                <span class={["side-chevron", { collapsed: !!sec().collapsed }]}>›</span>
              </button>
              <Show when={!sec().collapsed}>
                <For each={sec().items} keyed={(p) => p}>
                  {(p) => (
                    <button
                      class={["side-item", { current: cwd() === p() && !search(), droptarget: dropTarget() === p(), "side-insert": sideHover() === `item:${p()}` }]}
                      draggable="true"
                      onDragStart={(e) => {
                        e.dataTransfer!.setData(SIDE_MIME, p());
                        e.dataTransfer!.effectAllowed = "move";
                      }}
                      onClick={() => go(p())}
                      onContextMenu={(e) => sideItemMenu(e, p(), sec().id)}
                      onDragOver={(e) => (isSideDrag(e) ? sideDragOver(e, `item:${p()}`) : folderDragOver(e, p()))}
                      onDragLeave={() => {
                        setDropTarget(null);
                        setSideHover(null);
                      }}
                      onDrop={(e) => (isSideDrag(e) ? sideDrop(e, sec().id, p()) : dropOn(e, p()))}
                      title={p()}
                      data-no-drag
                    >
                      <span class="side-icon">{sideIcon(p())}</span>
                      <span class="side-label">{sideLabel(p())}</span>
                    </button>
                  )}
                </For>
                <Show when={!sec().items.length}>
                  <div class="side-empty">Drag folders here</div>
                </Show>
              </Show>
            </div>
          )}
        </For>
        <div class="side-section">
          <div class="side-title">Locations</div>
          <For each={["/", trashDir()]}>
            {(p) => (
              <button
                class={["side-item", { current: cwd() === p && !search(), droptarget: dropTarget() === p }]}
                onClick={() => go(p)}
                onDragOver={(e) => folderDragOver(e, p)}
                onDragLeave={() => setDropTarget(null)}
                onDrop={(e) => dropOn(e, p)}
                data-no-drag
              >
                <span class="side-icon">{sideIcon(p)}</span>
                <span class="side-label">{p === "/" ? sideLabel(p) : "Trash"}</span>
              </button>
            )}
          </For>
        </div>
      </Sidebar>

      <section class="files-main">
        <header class="files-toolbar" data-drag-region>
          <div class="nav-buttons">
            <button class="tool" onClick={goBack} disabled={!back().length} title="Back">
              <IconBack size={18} />
            </button>
            <button class="tool" onClick={goForward} disabled={!fwd().length} title="Forward">
              <IconForward size={18} />
            </button>
          </div>
          <h2 class="files-title">{search() ? `Searching “${search()!.query}”` : isTrash() ? "Trash" : isHome() ? session()?.user.name : baseName(cwd())}</h2>
          <div class="toolbar-spacer" />
          <div class="segmented" data-no-drag>
            <button class={{ on: view() === "icons" }} onClick={() => setView("icons")} title="Icons">
              <IconGrid size={15} />
            </button>
            <button class={{ on: view() === "list" }} onClick={() => setView("list")} title="List">
              <IconList size={15} />
            </button>
          </div>
          <Show
            when={!isTrash()}
            fallback={
              <button class="btn btn-small" onClick={emptyTrash} disabled={!entries().length}>
                Empty
              </button>
            }
          >
            <button class="tool" onClick={createFolder} title="New Folder">
              <IconNewFolder size={18} />
            </button>
            <button class="tool" onClick={() => pickAndUpload(cwd(), (s) => select(s.map((x) => x.path)))} title="Upload Files">
              <IconUpload size={18} />
            </button>
            <button class="tool" onClick={trashSelection} disabled={!selected().size} title="Move to Trash">
              <IconTrash size={18} />
            </button>
          </Show>
          <button class={["tool", { on: showHidden() }]} onClick={() => setShowHidden((v) => !v)} title="Show Hidden Files">
            <IconEye size={18} />
          </button>
          <label class="search-field" data-no-drag>
            <IconSearch size={13} />
            <input data-bwignore="true" data-1p-ignore="true" data-lpignore="true"
              ref={searchEl}
              placeholder="Search"
              value={filter()}
              onInput={(e) => {
                setFilter(e.currentTarget.value);
                if (!e.currentTarget.value) setSearch(null);
              }}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") runSearch(e.currentTarget.value);
                if (e.key === "Escape") {
                  setFilter("");
                  setSearch(null);
                  e.currentTarget.blur();
                }
              }}
              title="Type to filter, Enter to search subfolders"
            />
          </label>
        </header>

        <div
          ref={contentEl}
          class={["files-content", `view-${view()}`, { droptarget: dropTarget() === cwd() }]}
          tabindex="0"
          onContextMenu={(e) => {
            if (!(e.target as HTMLElement).closest("[data-key]")) backgroundMenu(e);
          }}
          onPointerDown={(e) => {
            const t = e.target as HTMLElement;
            if (t.closest("[data-key]") || t.closest(".list-head")) return;
            contentEl?.focus();
            const additive = e.shiftKey || e.ctrlKey || e.metaKey ? new Set(selected()) : undefined;
            if (!additive) select([]);
            startMarquee(e, contentEl!, (keys) => setSelected(keys), { additive });
          }}
          onDragOver={(e) => {
            if (isTrash() && !isInternal(e)) return;
            if (allowDrop(e, cwd())) setDropTarget(cwd());
          }}
          onDragLeave={(e) => {
            if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setDropTarget(null);
          }}
          onDrop={(e) => dropOn(e, cwd())}
        >
          <Show when={error()}>
            <div class="placeholder">
              <FolderIcon size={64} />
              <p>{error()}</p>
              <button class="btn" onClick={() => load(homeDir(), { history: false })}>
                Go to Home Folder
              </button>
            </div>
          </Show>

          <Show when={listing() && !error() && view() === "icons"}>
            <div class="tile-grid">
              <For each={entries()} keyed={(e) => e.path}>
                {(entry) => (
                  <div
                    class={["tile", { selected: selected().has(entry().path), cut: isCut(entry().path), droptarget: dropTarget() === entry().path, hidden: entry().name.startsWith(".") }]}
                    {...itemProps(entry)}
                    title={entryTitle(entry())}
                  >
                    <div class="tile-icon" data-hit>
                      <EntryIcon entry={entry()} size={64} />
                    </div>
                    <Show when={renaming() === entry().path} fallback={<div class="tile-label" data-hit>{entry().name}</div>}>
                      <InlineRename name={entry().name} multiline onDone={(n) => finishRename(entry(), n)} />
                    </Show>
                  </div>
                )}
              </For>
            </div>
          </Show>

          <Show when={listing() && !error() && view() === "list"}>
            <div class="list">
              <div class="list-row list-head">
                <button onClick={() => sortBy("name")}>Name <span>{sortMark("name")}</span></button>
                <button onClick={() => sortBy("mtime")}>Date Modified <span>{sortMark("mtime")}</span></button>
                <button class="num" onClick={() => sortBy("size")}>Size <span>{sortMark("size")}</span></button>
                <button onClick={() => sortBy("kind")}>Kind <span>{sortMark("kind")}</span></button>
              </div>
              <For each={entries()} keyed={(e) => e.path}>
                {(entry) => (
                  <div
                    class={["list-row", { selected: selected().has(entry().path), cut: isCut(entry().path), droptarget: dropTarget() === entry().path, hidden: entry().name.startsWith(".") }]}
                    {...itemProps(entry)}
                  >
                    <span class="list-name" data-hit title={entryTitle(entry())}>
                      <EntryIcon entry={entry()} size={18} />
                      <Show when={renaming() === entry().path} fallback={<span class="name">{entry().name}</span>}>
                        <InlineRename name={entry().name} onDone={(n) => finishRename(entry(), n)} />
                      </Show>
                    </span>
                    <span class="muted">{formatDate(entry().mtime)}</span>
                    <span class="muted num">{entry().dir || entry().broken ? "--" : formatSize(entry().size)}</span>
                    <span class="muted">{kindOf(entry())}</span>
                  </div>
                )}
              </For>
            </div>
          </Show>

          <Show when={listing() && !error() && !entries().length}>
            <div class="empty-hint">{search() ? (searching() ? "Searching…" : "No results") : isTrash() ? "Trash is empty" : filter() ? "No matching items" : "This folder is empty"}</div>
          </Show>
        </div>

        <footer class="files-footer">
          <div class="pathbar">
            <For each={crumbs()} keyed={(c) => c.path}>
              {(c, i) => (
                <>
                  <Show when={i() > 0}>
                    <span class="path-sep">›</span>
                  </Show>
                  <button class="path-crumb" onClick={() => go(c().path)} onDragOver={(e) => folderDragOver(e, c().path)} onDrop={(e) => dropOn(e, c().path)}>
                    <FolderIcon size={14} />
                    {c().name}
                  </button>
                </>
              )}
            </For>
          </div>
          <span class="muted">
            {selected().size ? `${selected().size} of ${entries().length} selected` : `${entries().length} item${entries().length === 1 ? "" : "s"}`}
            {loading() ? " · Loading…" : ""}
            {searching() ? " · Searching…" : search()?.truncated ? " · Best matches only: search a smaller folder to see more" : ""}
          </span>
        </footer>
      </section>
    </div>
  );
}
