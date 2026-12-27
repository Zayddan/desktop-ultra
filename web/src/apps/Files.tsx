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
import { activeId, provideState, provideTitle, requestClose, type WinState } from "../wm/store";
import { provideMenus } from "../wm/menus";
import { goItems } from "../shell/go";
import { menuOfSelected } from "../ui/focus";
import { askText, confirmAction, openMenu, toast, toastError, type MenuItem } from "../ui/overlays";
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
import { locale, t } from "../i18n";
import { keys } from "../ui/keys";

type SortKey = "name" | "size" | "mtime" | "kind";


const collator = new Intl.Collator(locale(), { numeric: true, sensitivity: "base" });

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
  const [search, setSearch] = createSignal<{ query: string; results: Entry[] } | null>(null);
  const [searching, setSearching] = createSignal(false);
  // a folder shows how many items it holds; its weight only when asked for
  const [counts, setCounts] = createSignal<Record<string, number>>({});
  const [sizes, setSizes] = createSignal<Map<string, number>>(new Map());
  const [measuring, setMeasuring] = createSignal<Set<string>>(new Set());
  const [scope, setScope] = createSignal<"folder" | "server">(props.win.props.scope === "server" ? "server" : "folder");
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

  createEffect(
    () => props.win.id,
    (id) => provideState(id, () => ({ path: cwd(), scope: scope() }))
  );
  const isTrash = () => cwd() === trashDir();
  const isHome = () => cwd() === homeDir();

  const sizeOf = (e: Entry) => (e.dir ? (sizes().get(e.path) ?? -1) : e.size);
  const sizeText = (e: Entry) => {
    if (e.broken) return "--";
    if (!e.dir) return formatSize(e.size);
    const n = sizes().get(e.path);
    if (n !== undefined) return formatSize(n);
    if (measuring().has(e.path)) return "…";
    const c = counts()[e.path];
    return c !== undefined ? t("files.items", { count: c }) : "--";
  };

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
      if (key === "size") c = sizeOf(a) - sizeOf(b);
      else if (key === "mtime") c = a.mtime - b.mtime;
      else if (key === "kind") c = collator.compare(kindOf(a), kindOf(b));
      if (c === 0) c = collator.compare(a.name, b.name);
      return c * dir;
    });
  });

  const selectedEntries = () => entries().filter((e) => selected().has(e.path));

  // read once per folder: the listing itself is read again every few seconds
  let measures = new AbortController();
  const shownFolder = createMemo(() => (search() ? null : (listing()?.path ?? null)));
  createEffect(shownFolder, (path) => {
    measures.abort();
    measures = new AbortController();
    setCounts({});
    setSizes(new Map());
    setMeasuring(new Set<string>());
    if (!path || path === trashDir()) return;
    const stop = measures;
    api.folderCounts(path, stop.signal).then((c) => !stop.signal.aborted && setCounts(c), () => {});
  });

  /** the weight of each folder, from the menu: leaving the folder stops it */
  async function calculateSize(dirs: Entry[]) {
    const stop = measures;
    setMeasuring((m) => new Set([...m, ...dirs.map((d) => d.path)]));
    await Promise.all(
      dirs.map(async (d) => {
        try {
          const u = await api.usage(d.path, stop.signal);
          if (stop.signal.aborted) return;
          setSizes((m) => new Map(m).set(d.path, u.size));
          if (view() !== "list") toast(t("files.sizeOf", { name: d.name, size: formatSize(u.size) }));
        } catch (e) {
          if (!stop.signal.aborted) toastError(e);
        } finally {
          setMeasuring((m) => {
            const n = new Set(m);
            n.delete(d.path);
            return n;
          });
        }
      })
    );
  }
  const selectedPaths = () => selectedEntries().map((e) => e.path);

  // answers may come in another order than they were asked for
  let loadSeq = 0;
  let navigating = false;

  async function load(path: string, opts: { history?: boolean; keep?: boolean; select?: string } = {}) {
    if (opts.keep && navigating) return;
    const mine = ++loadSeq;
    navigating = !opts.keep;
    setLoading(true);
    try {
      const l = await api.list(path);
      if (mine !== loadSeq) return;
      const prev = listing();
      if (opts.history !== false && prev && prev.path !== l.path) {
        setBack((b) => [...b, prev.path]);
        setFwd([]);
      }
      if (!opts.keep || (prev && prev.path !== l.path)) {
        setSelected(new Set<string>());
        stopSearch();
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
      if (mine !== loadSeq) return;
      if (!listing()) setError(e instanceof Error ? e.message : String(e));
      else toastError(e);
    } finally {
      if (mine === loadSeq) {
        navigating = false;
        setLoading(false);
      }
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
      load(path, { history: false, select }).then(() => {
        const q = props.win.props.search as string | undefined;
        if (q) {
          setFilter(q);
          runSearch(q);
        }
      });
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
        if (s) return t("files.searchingFor", { query: s.query });
        if (!listing()) return t("apps.files.name");
        if (isTrash()) return t("dock.trash");
        if (isHome()) return session()?.user.name ?? t("glyphs.home");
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
  function stopSearch() {
    searchSeq++;
    setSearch(null);
    setSearching(false);
  }
  function runSearch(q: string, where = scope()) {
    if (!q.trim()) return stopSearch();
    const mine = ++searchSeq;
    setSearching(true);
    setSearchSorted(false);
    api
      .search(q.trim(), where === "server" ? "/" : cwd())
      .then(
        (r) => mine === searchSeq && setSearch({ query: q.trim(), results: r.results }),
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
        { label: t("files.putBack"), icon: () => <IconRestore />, action: () => putBack(paths) },
        { label: t("files.deleteNow"), icon: () => <IconTrash />, action: () => deleteForever(paths), danger: true },
        "separator",
        { label: t("dock.emptyTrash"), action: emptyTrash }
      );
      return openMenu(e, items);
    }
    items.push({ label: t("common.open"), icon: () => <IconOpen />, action: () => sel.forEach(open) });
    const dirs = sel.filter((x) => x.dir && !x.link);
    if (dirs.length === sel.length) items.push({ label: t("files.calcSize"), action: () => calculateSize(dirs) });
    if (single && entry.link) items.push({ label: t("file.showOriginal"), disabled: !!entry.broken, action: () => showOriginal(entry) });
    if (single && entry.dir) {
      items.push(
        { label: t("files.openNewWindow"), action: () => launch("files", { path: entry.path }) },
        { label: t("file.openInTerminal"), icon: () => <IconPrompt />, action: () => launch("terminal", { cwd: entry.path }) },
        ...(builtinVisible("code") ? [{ label: t("file.openInCode"), action: () => launch("code", { path: entry.path }) }] : []),
        ...appOpeners(entry)
      );
    }
    if (single && !entry.dir)
      items.push({
        label: t("file.openWith"),
        submenu: [
          { label: t("apps.editor.name"), action: () => launch("editor", { path: entry.path }) },
          ...(builtinVisible("code") ? [{ label: t("apps.code.name"), action: () => launch("code", { file: entry.path }) }] : []),
          ...appOpeners(entry, true),
        ],
      });
    items.push(
      "separator",
      { label: t("file.moveToTrash"), icon: () => <IconTrash />, action: () => moveToTrash(paths), hint: keys("Del", "⌘⌫") },
      "separator",
      { label: t("common.rename"), icon: () => <IconRename />, action: () => startRename(entry), disabled: !single, hint: "F2" },
      { label: t("file.duplicate"), action: () => duplicate(sel) },
      { label: single ? t("file.compressOne", { name: entry.name }) : t("file.compressMany", { count: sel.length }), action: () => pack(sel) },
      ...(single && !entry.dir && isArchive(entry.name) ? [{ label: t("file.extract"), action: () => unpack(entry) }] : []),
      { label: t("file.download"), icon: () => <IconDownload />, action: () => download(sel) },
      "separator",
      { label: single ? t("file.copyOne", { name: entry.name }) : t("file.copyMany", { count: sel.length }), icon: () => <IconCopy />, action: () => copyToClipboard(paths, "copy"), hint: keys("Ctrl C") },
      { label: t("edit.cut"), icon: () => <IconCut />, action: () => copyToClipboard(paths, "cut"), hint: keys("Ctrl X") }
    );
    if (single && !entry.dir && isImage(entry) && !isTrash()) items.push("separator", { label: t("file.setWallpaper"), action: () => useAsWallpaper(entry.path) });
    if (single && entry.dir && !isTrash()) {
      items.push("separator", addToSidebarMenu(entry.path), { label: t("file.customizeFolder"), action: () => customizeFolder(entry.path) });
    }
    if (single && entry.dir && clipboard()) {
      items.push({ label: t("file.pasteInto"), icon: () => <IconPaste />, action: () => paste(entry.path) });
    }
    if (search()) {
      items.push("separator", { label: t("files.showEnclosing"), action: () => go(dirName(entry.path)) });
    }
    openMenu(e, items);
  }

  function backgroundMenu(e: MouseEvent) {
    select([]);
    if (isTrash()) {
      return openMenu(e, [{ label: t("dock.emptyTrash"), icon: () => <IconTrash />, action: emptyTrash, danger: true }]);
    }
    const cb = clipboard();
    openMenu(e, [
      { label: t("menubar.newFolder"), icon: () => <IconNewFolder />, action: createFolder },
      { label: t("menubar.newTextFile"), action: createFile },
      { label: t("file.upload"), icon: () => <IconUpload />, action: () => pickAndUpload(cwd(), (s) => select(s.map((x) => x.path))) },
      "separator",
      { label: cb ? t("file.pasteItems", { count: cb.paths.length }) : t("edit.paste"), icon: () => <IconPaste />, action: () => paste(cwd()), disabled: !cb, hint: keys("Ctrl V") },
      "separator",
      { label: t("files.asIcons"), action: () => setView("icons"), checked: view() === "icons" },
      { label: t("files.asList"), action: () => setView("list"), checked: view() === "list" },
      { label: t("picker.showHidden"), action: () => setShowHidden((v) => !v), checked: showHidden(), hint: keys("Ctrl H", "⌃H") },
      "separator",
      { label: t("file.openInTerminal"), icon: () => <IconPrompt />, action: () => launch("terminal", { cwd: cwd() }) },
      ...(builtinVisible("code") ? [{ label: t("file.openInCode"), action: () => launch("code", { path: cwd() }) }] : []),
      { label: t("files.refresh"), icon: () => <IconRefresh />, action: reload },
    ]);
  }

  createEffect(
    () => props.win.id,
    (id) =>
      provideMenus(id, () => [
        {
          label: t("menus.file"),
          items: () => {
            const sel = selectedEntries();
            const one = sel.length === 1 ? sel[0] : null;
            return [
              { label: t("menubar.newFilesWindow"), action: () => launch("files", { path: cwd() }) },
              { label: t("menubar.newFolder"), action: createFolder, disabled: isTrash() },
              { label: t("menubar.newTextFile"), action: createFile, disabled: isTrash() },
              "separator",
              { label: t("common.open"), hint: keys("Enter"), disabled: !sel.length, action: () => sel.forEach(open) },
              { label: t("file.openInTerminal"), action: () => launch("terminal", { cwd: one?.dir ? one.path : cwd() }) },
              "separator",
              { label: t("file.upload"), disabled: isTrash(), action: () => pickAndUpload(cwd(), (x) => select(x.map((e) => e.path))) },
              { label: t("file.download"), disabled: !sel.length, action: () => download(sel) },
              "separator",
              { label: t("common.rename"), hint: "F2", disabled: !one, action: () => one && startRename(one) },
              { label: t("file.duplicate"), disabled: !sel.length || isTrash(), action: () => duplicate(sel) },
              { label: t("files.compress"), disabled: !sel.length || isTrash(), action: () => pack(sel) },
              isTrash()
                ? { label: t("files.deleteNow"), hint: keys("Delete", "⌘⌫"), disabled: !sel.length, action: trashSelection }
                : { label: t("file.moveToTrash"), hint: keys("Delete", "⌘⌫"), disabled: !sel.length, action: trashSelection },
              "separator",
              { label: t("menubar.closeWindow"), action: () => requestClose(id) },
            ];
          },
        },
        {
          label: t("menus.edit"),
          items: () => {
            const sel = selectedPaths();
            const cb = clipboard();
            return [
              { label: t("edit.cut"), hint: keys("Ctrl X"), disabled: !sel.length || isTrash(), action: () => copyToClipboard(sel, "cut") },
              { label: t("edit.copy"), hint: keys("Ctrl C"), disabled: !sel.length, action: () => copyToClipboard(sel, "copy") },
              { label: cb ? t("file.pasteItems", { count: cb.paths.length }) : t("edit.paste"), hint: keys("Ctrl V"), disabled: !cb || isTrash(), action: () => paste(cwd()) },
              "separator",
              { label: t("edit.selectAll"), hint: keys("Ctrl A"), action: () => select(entries().map((x) => x.path)) },
              "separator",
              { label: t("edit.find"), hint: keys("Ctrl F"), action: () => searchEl?.focus() },
            ];
          },
        },
        {
          label: t("menus.view"),
          items: () => [
            { label: t("files.asIcons"), checked: view() === "icons", action: () => setView("icons") },
            { label: t("files.asList"), checked: view() === "list", action: () => setView("list") },
            "separator",
            {
              label: t("files.sortBy"),
              submenu: (
                [
                  ["name", t("picker.name")],
                  ["kind", t("picker.kind")],
                  ["mtime", t("picker.modified")],
                  ["size", t("picker.size")],
                ] as [SortKey, string][]
              ).map(([k, l]) => ({ label: l, checked: sort().key === k, action: () => setSort({ key: k, asc: k === "name" || k === "kind" }) })),
            },
            { label: t("picker.showHidden"), hint: keys("Ctrl H", "⌃H"), checked: showHidden(), action: () => setShowHidden((v) => !v) },
            "separator",
            { label: t("files.refresh"), hint: "F5", action: reload },
          ],
        },
        {
          label: t("menus.go"),
          items: () => [
            { label: t("picker.back"), hint: keys("Alt ←"), disabled: !back().length, action: goBack },
            { label: t("picker.forward"), hint: keys("Alt →"), disabled: !fwd().length, action: goForward },
            { label: t("files.enclosing"), hint: keys("Backspace", "⌘↑"), disabled: !listing()?.parent, action: goUp },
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
      trashSelection();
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

  const sideLabel = (p: string) => (p === homeDir() ? (session()?.user.name ?? t("glyphs.home")) : p === "/" ? (session()?.hostname ?? t("go.computer")) : baseName(p) || p);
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
    label: t("file.addToSidebar"),
    submenu: [
      ...sidebarSections().map((sec) => ({ label: sec.name, checked: sec.items.includes(path), action: () => addToSidebar(path, sec.id) })),
      "separator",
      {
        label: t("files.newSection"),
        action: async () => {
          const name = await askText(t("files.newSectionTitle"), "", { confirm: t("picker.create") });
          if (name?.trim()) newSection(name.trim(), path);
        },
      },
    ],
  });

  function sideItemMenu(e: MouseEvent, path: string, sectionId: string) {
    openMenu(e, [
      { label: t("files.openNewWindow"), action: () => launch("files", { path }) },
      { label: t("file.openInTerminal"), icon: () => <IconPrompt />, action: () => launch("terminal", { cwd: path }) },
      "separator",
      {
        label: t("files.moveTo"),
        submenu: sidebarSections()
          .filter((x) => x.id !== sectionId)
          .map((x) => ({ label: x.name, action: () => addToSidebar(path, x.id) })),
      },
      { label: t("files.removeFromSidebar"), action: () => removeFromSidebar(path) },
      "separator",
      { label: t("file.customizeFolder"), action: () => customizeFolder(path) },
    ]);
  }

  function sectionMenu(e: MouseEvent, sec: SidebarSection) {
    const all = sidebarSections();
    const i = all.findIndex((x) => x.id === sec.id);
    openMenu(e, [
      {
        label: t("files.renameSection"),
        action: async () => {
          const name = await askText(t("files.renameSectionTitle"), sec.name, { confirm: t("common.rename") });
          if (name?.trim()) renameSection(sec.id, name.trim());
        },
      },
      { label: t("files.moveUp"), disabled: i <= 0, action: () => moveSection(sec.id, -1) },
      { label: t("files.moveDown"), disabled: i >= all.length - 1, action: () => moveSection(sec.id, 1) },
      "separator",
      {
        label: t("files.newSection"),
        action: async () => {
          const name = await askText(t("files.newSectionTitle"), "", { confirm: t("picker.create") });
          if (name?.trim()) newSection(name.trim());
        },
      },
      {
        label: t("files.deleteSection"),
        danger: true,
        action: async () => {
          if (!sec.items.length || (await confirmAction(t("files.deleteSectionTitle", { name: sec.name }), t("files.deleteSectionText"), t("common.delete"), true))) deleteSection(sec.id);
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
    const trash = trashDir();
    const inTrash = !!trash && (cwd() + "/").startsWith(trash + "/");
    const parts = cwd().slice(inTrash ? trash.length : 0).split("/").filter(Boolean);
    const out = [inTrash ? { name: t("dock.trash"), path: trash } : { name: session()?.hostname ?? "/", path: "/" }];
    let acc = inTrash ? trash : "";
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

  const optionId = (path: string) => `w${props.win.id}-${encodeURIComponent(path)}`;
  const itemProps = (entry: () => Entry) => ({
    id: optionId(entry().path),
    "aria-selected": selected().has(entry().path) ? ("true" as const) : ("false" as const),
    "data-key": entry().path,
    "data-tap-opens": "",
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
                aria-expanded={sec().collapsed ? "false" : "true"}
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
                      aria-current={cwd() === p() && !search() ? "true" : undefined}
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
                  <div class="side-empty">{t("files.dragHere")}</div>
                </Show>
              </Show>
            </div>
          )}
        </For>
        <div class="side-section">
          <div class="side-title">{t("picker.locations")}</div>
          <For each={["/", trashDir()]}>
            {(p) => (
              <button
                class={["side-item", { current: cwd() === p && !search(), droptarget: dropTarget() === p }]}
                aria-current={cwd() === p && !search() ? "true" : undefined}
                onClick={() => go(p)}
                onDragOver={(e) => folderDragOver(e, p)}
                onDragLeave={() => setDropTarget(null)}
                onDrop={(e) => dropOn(e, p)}
                data-no-drag
              >
                <span class="side-icon">{sideIcon(p)}</span>
                <span class="side-label">{p === "/" ? sideLabel(p) : t("dock.trash")}</span>
              </button>
            )}
          </For>
        </div>
      </Sidebar>

      <section class="files-main">
        <header class="files-toolbar" data-drag-region>
          <div class="nav-buttons">
            <button class="tool" onClick={goBack} disabled={!back().length} title={t("picker.back")}>
              <IconBack size={18} />
            </button>
            <button class="tool" onClick={goForward} disabled={!fwd().length} title={t("picker.forward")}>
              <IconForward size={18} />
            </button>
          </div>
          <h2 class="files-title">{search() ? t("files.searchingFor", { query: search()!.query }) : isTrash() ? t("dock.trash") : isHome() ? session()?.user.name : baseName(cwd())}</h2>
          <div class="toolbar-spacer" />
          <div class="segmented" data-no-drag>
            <button class={{ on: view() === "icons" }} aria-pressed={view() === "icons" ? "true" : "false"} aria-label={t("files.icons")} onClick={() => setView("icons")} title={t("files.icons")}>
              <IconGrid size={15} />
            </button>
            <button class={{ on: view() === "list" }} aria-pressed={view() === "list" ? "true" : "false"} aria-label={t("files.list")} onClick={() => setView("list")} title={t("files.list")}>
              <IconList size={15} />
            </button>
          </div>
          <Show
            when={!isTrash()}
            fallback={
              <button class="btn btn-small" onClick={emptyTrash} disabled={!entries().length}>
                {t("dock.emptyTrashButton")}
              </button>
            }
          >
            <button class="tool" onClick={createFolder} title={t("menubar.newFolder")}>
              <IconNewFolder size={18} />
            </button>
            <button class="tool" onClick={() => pickAndUpload(cwd(), (s) => select(s.map((x) => x.path)))} title={t("files.uploadFiles")}>
              <IconUpload size={18} />
            </button>
            <button class="tool" onClick={trashSelection} disabled={!selected().size} title={t("file.moveToTrash")}>
              <IconTrash size={18} />
            </button>
          </Show>
          <button class={["tool", { on: showHidden() }]} aria-pressed={showHidden() ? "true" : "false"} onClick={() => setShowHidden((v) => !v)} title={t("picker.showHidden")}>
            <IconEye size={18} />
          </button>
          <label class="search-field" data-no-drag>
            <IconSearch size={13} />
            <input data-bwignore="true" data-1p-ignore="true" data-lpignore="true"
              ref={searchEl}
              aria-label={t("menubar.searchLabel")}
              placeholder={t("menubar.searchLabel")}
              value={filter()}
              onInput={(e) => {
                setFilter(e.currentTarget.value);
                if (!e.currentTarget.value) stopSearch();
              }}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") runSearch(e.currentTarget.value);
                if (e.key === "Escape") {
                  setFilter("");
                  stopSearch();
                  e.currentTarget.blur();
                }
              }}
              title={t("files.filterHint")}
            />
          </label>
        </header>
        <Show when={search() || searching()}>
          <div class="files-scope">
            <span>{t("files.searchIn")}</span>
            <div class="segmented segmented-text">
              <button class={{ on: scope() === "folder" }} aria-pressed={scope() === "folder" ? "true" : "false"} onClick={() => { setScope("folder"); runSearch(filter(), "folder"); }}>
                {t("files.searchFolder", { name: isHome() ? session()?.user.name ?? "~" : baseName(cwd()) || "/" })}
              </button>
              <button class={{ on: scope() === "server" }} aria-pressed={scope() === "server" ? "true" : "false"} onClick={() => { setScope("server"); runSearch(filter(), "server"); }}>
                {t("files.searchServer")}
              </button>
            </div>
          </div>
        </Show>

        <div
          ref={contentEl}
          class={["files-content", `view-${view()}`, { droptarget: dropTarget() === cwd() }]}
          tabindex="0"
          data-focus-first
          role={!entries().length ? "group" : view() === "list" ? "grid" : "listbox"}
          aria-label={baseName(cwd()) || "/"}
          aria-multiselectable={entries().length ? "true" : undefined}
          aria-activedescendant={anchor() && selected().has(anchor()!) ? optionId(anchor()!) : undefined}
          onContextMenu={(e) => {
            if (menuOfSelected(e, ".selected")) return;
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
                {t("files.goHome")}
              </button>
            </div>
          </Show>

          <Show when={listing() && !error() && view() === "icons"}>
            <div class="tile-grid" role="presentation">
              <For each={entries()} keyed={(e) => e.path}>
                {(entry) => (
                  <div
                    role="option"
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
            <div class="list" role="presentation">
              <div class="list-row list-head" role="row">
                <span role="columnheader"><button onClick={() => sortBy("name")}>{t("picker.name")} <span>{sortMark("name")}</span></button></span>
                <span role="columnheader"><button onClick={() => sortBy("mtime")}>{t("picker.modified")} <span>{sortMark("mtime")}</span></button></span>
                <span role="columnheader" class="num"><button class="num" onClick={() => sortBy("size")}>{t("picker.size")} <span>{sortMark("size")}</span></button></span>
                <span role="columnheader"><button onClick={() => sortBy("kind")}>{t("picker.kind")} <span>{sortMark("kind")}</span></button></span>
              </div>
              <For each={entries()} keyed={(e) => e.path}>
                {(entry) => (
                  <div
                    role="row"
                    class={["list-row", { selected: selected().has(entry().path), cut: isCut(entry().path), droptarget: dropTarget() === entry().path, hidden: entry().name.startsWith(".") }]}
                    {...itemProps(entry)}
                  >
                    <span class="list-name" role="gridcell" data-hit title={entryTitle(entry())}>
                      <EntryIcon entry={entry()} size={18} />
                      <Show when={renaming() === entry().path} fallback={<span class="name">{entry().name}</span>}>
                        <InlineRename name={entry().name} onDone={(n) => finishRename(entry(), n)} />
                      </Show>
                    </span>
                    <span class="muted" role="gridcell">{formatDate(entry().mtime)}</span>
                    <span class="muted num" role="gridcell">{sizeText(entry())}</span>
                    <span class="muted" role="gridcell">{kindOf(entry())}</span>
                  </div>
                )}
              </For>
            </div>
          </Show>

          <Show when={listing() && !error() && !entries().length}>
            <div class="empty-hint">{search() ? (searching() ? t("files.searching") : t("files.noResults")) : isTrash() ? t("files.trashEmpty") : filter() ? t("files.noMatch") : t("picker.empty")}</div>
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
                    <Show when={c().path === trashDir()} fallback={<FolderIcon size={14} />}>
                      <IconTrash size={13} />
                    </Show>
                    {c().name}
                  </button>
                </>
              )}
            </For>
          </div>
          <span class="muted">
            {selected().size ? t("files.selectedOf", { n: selected().size, count: entries().length }) : t("files.items", { count: entries().length })}
            {loading() ? " · " + t("common.loading") : ""}
            {searching() ? " · " + t("files.searching") : ""}
          </span>
        </footer>
      </section>
    </div>
  );
}
