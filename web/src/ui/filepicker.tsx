// The file picker: one panel for every app that needs a file or a folder
// (open, save, choose a folder), instead of typing paths. Apps await
// pickFiles / pickSavePath / pickFolder; installed apps reach it through
// du.dialog.open / save / folder (appbridge.ts).
import { createEffect, createMemo, createSignal, For, onSettled, Show, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import { api, baseName, dirName, extOf, formatDate, formatSize, entryTitle, joinPath, kindOf, type Entry } from "../api";
import { sidebarSections } from "../folders";
import { homeDir, session } from "../state";
import { EntryIcon } from "./fileicon";
import { errText } from "./form";
import { FolderIcon, IconBack, IconChevronDown, IconComputer, IconEye, IconForward, IconGear, IconHome, IconLogs, IconNewFolder, IconSearch, IconTmp } from "./icons";
import { useModal } from "./focus";
import { askText, confirmAction } from "./overlays";
import { t } from "../i18n";

export interface PickOptions {
  /** the panel's title ("Open", "Choose a Picture"…) */
  title?: string;
  /** a line under the title */
  message?: string;
  /** the main button ("Open", "Save", "Choose"…) */
  confirm?: string;
  /** where it starts (default: the last folder used, or home) */
  directory?: string;
  /** only these files can be picked (extensions without the dot) */
  extensions?: string[];
  /** or any other rule (for files) */
  accept?: (e: Entry) => boolean;
  /** open: folders can be chosen too (with nothing selected, the folder shown is chosen) */
  folders?: boolean;
}

type Mode = "open" | "save" | "folder";

interface PickerReq extends PickOptions {
  mode: Mode;
  multiple?: boolean;
  /** save: the proposed name */
  name?: string;
  resolve: (paths: string[] | null) => void;
}

const [req, setReq] = createSignal<PickerReq | null>(null);
let lastDir = "";

function open(r: Omit<PickerReq, "resolve">) {
  return new Promise<string[] | null>((resolve) => {
    // a second request replaces the first, which is cancelled
    req()?.resolve(null);
    setReq({ ...r, resolve });
  });
}

/** Pick one file (or several with multiple). Resolves to the paths, or null if cancelled. */
export async function pickFiles(opts: PickOptions & { multiple?: boolean } = {}) {
  return open({ mode: "open", ...opts });
}
export async function pickFile(opts: PickOptions = {}) {
  return (await pickFiles(opts))?.[0] ?? null;
}
/** Choose where to save: resolves to the full path (the user agreed to replace it if it exists). */
export async function pickSavePath(opts: PickOptions & { name?: string } = {}) {
  return (await open({ mode: "save", ...opts }))?.[0] ?? null;
}
export async function pickFolder(opts: PickOptions = {}) {
  return (await open({ mode: "folder", ...opts }))?.[0] ?? null;
}

const SYSTEM_ICONS: Record<string, () => JSX.Element> = { "/etc": () => <IconGear />, "/var/log": () => <IconLogs />, "/tmp": () => <IconTmp /> };

function Picker(props: { req: PickerReq }) {
  const r = untrack(() => props.req);
  const start = r.directory || lastDir || untrack(homeDir);
  const [dir, setDir] = createSignal(start);
  const [entries, setEntries] = createSignal<Entry[]>([]);
  const [error, setError] = createSignal("");
  const [loading, setLoading] = createSignal(false);
  const [selected, setSelected] = createSignal<Set<string>>(new Set());
  const [query, setQuery] = createSignal("");
  const [hidden, setHidden] = createSignal(false);
  const [name, setName] = createSignal(r.name ?? "");
  const [back, setBack] = createSignal<string[]>([]);
  const [fwd, setFwd] = createSignal<string[]>([]);
  const [pathMenu, setPathMenu] = createSignal(false);
  let list: HTMLDivElement | undefined;
  let nameInput: HTMLInputElement | undefined;

  const close = (paths: string[] | null) => {
    if (paths) lastDir = r.mode === "folder" ? dirName(paths[0]) || paths[0] : dirName(paths[0]);
    setReq(null);
    r.resolve(paths);
  };

  let seq = 0;
  async function load(d: string) {
    const mine = ++seq;
    setLoading(true);
    try {
      const l = await api.list(d);
      if (mine !== seq) return;
      setEntries(l.entries);
      setError("");
    } catch (e) {
      if (mine !== seq) return;
      setEntries([]);
      setError(errText(e));
    } finally {
      if (mine === seq) setLoading(false);
    }
  }
  createEffect(
    () => dir(),
    (d) => {
      setSelected(new Set<string>());
      setQuery("");
      load(d);
    }
  );

  function go(d: string) {
    if (d === dir()) return;
    setBack((b) => [...b, dir()]);
    setFwd([]);
    setDir(d);
  }
  const goBack = () => {
    const b = back();
    if (!b.length) return;
    setFwd((f) => [dir(), ...f]);
    setBack(b.slice(0, -1));
    setDir(b[b.length - 1]);
  };
  const goFwd = () => {
    const f = fwd();
    if (!f.length) return;
    setBack((b) => [...b, dir()]);
    setFwd(f.slice(1));
    setDir(f[0]);
  };

  /** can this entry be the answer? (folders are always shown, to go into) */
  const pickable = (e: Entry) => {
    if (r.mode === "folder") return e.dir;
    if (e.dir) return r.mode === "open" && !!r.folders;
    if (r.mode === "save") return true;
    if (r.extensions?.length && !r.extensions.includes(extOf(e.name))) return false;
    return r.accept ? r.accept(e) : true;
  };

  const shown = createMemo(() => {
    const q = query().trim().toLowerCase();
    return entries()
      .filter((e) => (hidden() || !e.name.startsWith(".")) && (!q || e.name.toLowerCase().includes(q)))
      .sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }) : a.dir ? -1 : 1));
  });

  function click(e: Entry, ev: MouseEvent) {
    if (!e.dir && !pickable(e)) return;
    if (r.mode === "save" && !e.dir) setName(e.name);
    const multi = r.mode === "open" && r.multiple && (ev.ctrlKey || ev.metaKey || ev.shiftKey);
    setSelected((s) => {
      if (!multi) return new Set([e.path]);
      const n = new Set(s);
      n.has(e.path) ? n.delete(e.path) : n.add(e.path);
      return n;
    });
  }

  function activate(e: Entry) {
    if (e.dir) return go(e.path);
    if (!pickable(e)) return;
    if (r.mode === "save") {
      setName(e.name);
      return confirm();
    }
    close([e.path]);
  }

  async function confirm() {
    if (!canConfirm()) return;
    if (r.mode === "save") {
      const n = name().trim();
      if (!n || n.includes("/")) return nameInput?.focus();
      const path = joinPath(dir(), n);
      const exists = entries().find((e) => e.name === n);
      if (exists?.dir) return go(exists.path);
      if (exists && !(await confirmAction(t("picker.exists", { name: n }), t("picker.replaceText"), t("fileops.replace"), true)))
        return;
      return close([path]);
    }
    const sel = [...selected()];
    if (r.mode === "folder") return close([sel[0] ?? dir()]);
    if (r.folders) {
      const chosen = sel.filter((p) => {
        const e = entries().find((x) => x.path === p);
        return e && pickable(e);
      });
      return close(chosen.length ? chosen : [dir()]);
    }
    const files = sel.filter((p) => {
      const e = entries().find((x) => x.path === p);
      return e && !e.dir && pickable(e);
    });
    if (files.length) return close(files);
    // a selected folder: go into it
    const d = entries().find((x) => x.path === sel[0] && x.dir);
    if (d) go(d.path);
  }

  const canConfirm = () => {
    // until the folder is read, a file with that name would be replaced without asking
    if (r.mode === "save") return !!name().trim() && !loading();
    if (r.mode === "folder" || r.folders) return true;
    return [...selected()].some((p) => {
      const e = entries().find((x) => x.path === p);
      return !!e && (e.dir || pickable(e));
    });
  };
  const confirmLabel = () => {
    if (r.confirm) return r.confirm;
    if (r.mode === "save") return t("common.save");
    if (r.mode === "folder") return t("picker.choose");
    return t("common.open");
  };

  async function newFolder() {
    const n = await askText(t("menubar.newFolder"), t("file.untitledFolder"), { confirm: t("picker.create") });
    if (!n) return;
    try {
      const e = await api.mkdir(joinPath(dir(), n));
      await load(dir());
      setSelected(new Set([e.path]));
    } catch (err) {
      setError(errText(err));
    }
  }

  // keyboard: arrows move, Enter opens/confirms, Backspace goes up
  function onKey(e: KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      return close(null);
    }
    const inInput = (e.target as HTMLElement).tagName === "INPUT";
    if (e.key === "Enter") {
      if ((e.target as HTMLElement).tagName === "BUTTON") return;
      e.preventDefault();
      const sel = [...selected()];
      const one = sel.length === 1 ? entries().find((x) => x.path === sel[0]) : undefined;
      if (!inInput && one?.dir && r.mode !== "folder") return go(one.path);
      return canConfirm() && confirm();
    }
    if (inInput) return;
    if (e.key === "Backspace" || (e.key === "ArrowUp" && (e.ctrlKey || e.metaKey))) {
      e.preventDefault();
      if (dir() !== "/") go(dirName(dir()) || "/");
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const l = shown();
      if (!l.length) return;
      const cur = l.findIndex((x) => selected().has(x.path));
      const next = Math.max(0, Math.min(l.length - 1, cur < 0 ? 0 : cur + (e.key === "ArrowDown" ? 1 : -1)));
      const ent = l[next];
      setSelected(new Set([ent.path]));
      if (r.mode === "save" && !ent.dir) setName(ent.name);
      list?.querySelector(`[data-path="${CSS.escape(ent.path)}"]`)?.scrollIntoView({ block: "nearest" });
    }
  }

  onSettled(() => {
    if (r.mode === "save" && nameInput) {
      nameInput.focus();
      const dot = name().lastIndexOf(".");
      nameInput.setSelectionRange(0, dot > 0 ? dot : name().length);
    } else list?.focus();
  });

  const rowId = (path: string) => `pick-${encodeURIComponent(path)}`;
  let box: HTMLDivElement | undefined;
  useModal(() => box);

  const sideLabel = (p: string) => (p === homeDir() ? (session()?.user.name ?? t("glyphs.home")) : p === "/" ? (session()?.hostname ?? t("go.computer")) : baseName(p) || p);
  const sideIcon = (p: string) =>
    p === homeDir() ? <IconHome /> : p === "/" ? <IconComputer /> : SYSTEM_ICONS[p] ? SYSTEM_ICONS[p]() : <FolderIcon size={16} />;
  const sections = () => [...sidebarSections().filter((s) => s.items.length), { id: "locations", name: t("picker.locations"), items: ["/"] }];

  /** the current folder and its parents, for the path menu */
  const ancestors = () => {
    const out: string[] = [];
    let p = dir();
    while (p) {
      out.push(p);
      if (p === "/") break;
      p = dirName(p) || "/";
    }
    return out;
  };

  const title = () => r.title ?? (r.mode === "save" ? t("common.save") : r.mode === "folder" ? t("picker.chooseFolder") : t("common.open"));

  return (
    <div class="modal-backdrop picker-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close(null)}>
      <div ref={box} class={["picker", r.mode]} onKeyDown={onKey} role="dialog" aria-modal="true" aria-label={title()}>
        <div class="picker-head">
          <div class="picker-title">{title()}</div>
          <Show when={r.message}>
            <div class="picker-msg">{r.message}</div>
          </Show>
          <Show when={r.mode === "save"}>
            <label class="picker-name">
              <span>{t("picker.saveAs")}</span>
              <input
                ref={nameInput}
                class="input"
                value={name()}
                onInput={(e) => setName(e.currentTarget.value)}
                spellcheck={false}
                data-1p-ignore="true"
                data-lpignore="true"
              />
            </label>
          </Show>
        </div>
        <div class="picker-body">
          <div class="picker-side">
            <For each={sections()} keyed={(s) => s.id}>
              {(s) => (
                <div class="picker-section">
                  <div class="picker-section-title">{s().name}</div>
                  <For each={s().items}>
                    {(p) => (
                      <button class={["picker-side-item", { current: dir() === p }]} onClick={() => go(p)} title={p}>
                        {sideIcon(p)}
                        <span>{sideLabel(p)}</span>
                      </button>
                    )}
                  </For>
                </div>
              )}
            </For>
          </div>
          <div class="picker-main">
            <div class="picker-bar">
              <div class="picker-nav">
                <button class="icon-btn" title={t("picker.back")} disabled={!back().length} onClick={goBack}>
                  <IconBack />
                </button>
                <button class="icon-btn" title={t("picker.forward")} disabled={!fwd().length} onClick={goFwd}>
                  <IconForward />
                </button>
              </div>
              <div class="picker-path-wrap">
                <button class="picker-path" onClick={() => setPathMenu(!pathMenu())} title={dir()}>
                  <FolderIcon size={16} />
                  <span>{sideLabel(dir())}</span>
                  <IconChevronDown size={12} />
                </button>
                <Show when={pathMenu()}>
                  <div class="picker-path-menu" onPointerLeave={() => setPathMenu(false)}>
                    <For each={ancestors()}>
                      {(p) => (
                        <button
                          onClick={() => {
                            setPathMenu(false);
                            go(p);
                          }}
                        >
                          {p === "/" ? <IconComputer size={14} /> : <FolderIcon size={14} />}
                          {sideLabel(p)}
                        </button>
                      )}
                    </For>
                  </div>
                </Show>
              </div>
              <div class="picker-tools">
                <button class={["icon-btn", { on: hidden() }]} aria-pressed={hidden() ? "true" : "false"} title={hidden() ? t("picker.hideHidden") : t("picker.showHidden")} onClick={() => setHidden(!hidden())}>
                  <IconEye />
                </button>
                <button class="icon-btn" title={t("menubar.newFolder")} onClick={newFolder}>
                  <IconNewFolder />
                </button>
                <label class="picker-search">
                  <IconSearch size={13} />
                  <input placeholder={t("menubar.searchLabel")} value={query()} onInput={(e) => setQuery(e.currentTarget.value)} spellcheck={false} />
                </label>
              </div>
            </div>
            <div class="picker-cols">
              <span>{t("picker.name")}</span>
              <span>{t("picker.modified")}</span>
              <span>{t("picker.size")}</span>
              <span>{t("picker.kind")}</span>
            </div>
            <div
              class="picker-list"
              ref={list}
              tabindex="0"
              role={shown().length && !error() ? "listbox" : "group"}
              aria-label={sideLabel(dir())}
              aria-activedescendant={selected().size === 1 ? rowId([...selected()][0]) : undefined}
            >
              <Show when={!error()} fallback={<div class="picker-empty">{error()}</div>}>
                <For each={shown()} keyed={(e) => e.path}>
                  {(e) => (
                    <div
                      id={rowId(e().path)}
                      role="option"
                      aria-selected={selected().has(e().path) ? "true" : "false"}
                      class={["picker-row", { selected: selected().has(e().path), disabled: !e().dir && !pickable(e()), dir: e().dir }]}
                      data-path={e().path}
                      data-tap-opens={e().dir ? "" : undefined}
                      title={entryTitle(e())}
                      onClick={(ev) => click(e(), ev)}
                      onDblClick={() => activate(e())}
                    >
                      <span class="picker-cell-name">
                        <EntryIcon entry={e()} size={18} />
                        <span class="picker-file-name">{e().name}</span>
                      </span>
                      <span>{formatDate(e().mtime)}</span>
                      <span>{e().dir ? "--" : formatSize(e().size)}</span>
                      <span>{kindOf(e())}</span>
                    </div>
                  )}
                </For>
                <Show when={!loading() && !shown().length}>
                  <div class="picker-empty">{query() ? t("picker.noMatch") : t("picker.empty")}</div>
                </Show>
              </Show>
            </div>
          </div>
        </div>
        <div class="picker-foot">
          <Show when={r.extensions?.length && r.mode === "open"}>
            <span class="picker-filter">{t("picker.filter", { types: r.extensions!.map((x) => x.toUpperCase()).join(", ") })}</span>
          </Show>
          <Show when={r.mode === "folder" || (r.folders && r.mode === "open")}>
            <span class="picker-filter">
              {selected().size ? baseName([...selected()][0]) : sideLabel(dir())}
            </span>
          </Show>
          <div class="picker-actions">
            <button type="button" class="btn" onClick={() => close(null)}>
              {t("common.cancel")}
            </button>
            <button type="button" class="btn btn-primary" disabled={!canConfirm()} onClick={confirm}>
              {confirmLabel()}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function FilePickerHost() {
  return (
    // keyed by the request: a new request gets a fresh panel
    <For each={req() ? [req()!] : []} keyed={(r) => r}>
      {(r) => <Picker req={r()} />}
    </For>
  );
}
