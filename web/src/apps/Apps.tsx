// Apps: every app of this desktop (built in or added) to open, keep in the
// Dock or hide; the apps you added; the community catalog ("Discover"), and
// installing from an address or a folder on this server. Nothing is
// installed before you have seen what it is allowed to do.
import { createEffect, createMemo, createSignal, For, onSettled, Show, untrack } from "solid-js";
import { appMenuItems, everyApp, hideApp, isHidden, resetDock, setHidden, setOnDesktop, type AppItem } from "../applist";
import { consumeDragClick, startAppDrag } from "../shell/appdrag";
import { api, tooOld, type CatalogEntry, type AppInfo, type DockerInfo, type StagedApp } from "../api";
import { apps, launch } from "./registry";
import { session } from "../state";
import { adminStatus, withAdmin } from "../admin";
import { installedApps, isAppEnabled, launchApp, loadInstalledApps, appInstalled, appWindows, setAppEnabled } from "../installed";
import { Field, Sheet, Switch, TextInput, errText } from "../ui/form";
import { IconBox, IconCheck, IconCompass, IconGrid, IconPlus, IconRefresh, IconSearch, IconWarning } from "../ui/icons";
import { InstalledAppIcon } from "../ui/appicon";
import { confirmAction, openMenu, toast, toastError, type MenuItem } from "../ui/overlays";
import { pickFile } from "../ui/filepicker";
import { closeWindow, MENUBAR_H, type WinState } from "../wm/store";
import { Sidebar, SideItem, Toolbar } from "../ui/frame";
import { editMenu, useMenus } from "../wm/menus";

type Tab = "apps" | "builtin" | "installed" | "catalog";
const tabOf = (t: unknown): Tab => (t === "installed" || t === "builtin" ? t : "apps");

export default function AppsApp(props: { win: WinState }) {
  const [tab, setTab] = createSignal<Tab>(untrack(() => tabOf(props.win.props.tab)));
  const [broken, setBroken] = createSignal<{ folder: string; scope: string; error: string }[]>([]);
  const [hasCatalog, setHasCatalog] = createSignal(false);
  const [catalog, setCatalog] = createSignal<CatalogEntry[] | null>(null);
  const [catErr, setCatErr] = createSignal("");
  const [query, setQuery] = createSignal("");
  const [busy, setBusy] = createSignal<string | null>(null);
  const [sheet, setSheet] = createSignal<null | "from">(null);
  const [review, setReview] = createSignal<StagedApp | null>(null);
  const [dirs, setDirs] = createSignal({ system: "", user: "" });

  async function reload() {
    const r = await loadInstalledApps();
    if (r) {
      setBroken(r.broken ?? []);
      setHasCatalog(r.catalog);
      setDirs({ system: r.systemDir, user: r.userDir });
    }
  }

  async function loadCatalog(refresh = false) {
    setCatErr("");
    try {
      setCatalog((await api.appCatalog(refresh)).apps ?? []);
    } catch (e) {
      setCatErr(errText(e));
    }
  }

  onSettled(() => {
    reload();
  });

  const q = () => query().trim().toLowerCase();
  const match = (p: { name: string; id: string; description?: string }) =>
    !q() || p.name.toLowerCase().includes(q()) || p.id.includes(q()) || (p.description ?? "").toLowerCase().includes(q());
  const installed = createMemo(() => installedApps().filter(match));
  const matchApp = (a: AppItem) => !q() || a.name.toLowerCase().includes(q()) || (a.installed?.description ?? "").toLowerCase().includes(q());
  const shown = createMemo(() => everyApp().filter((a) => !isHidden(a.key) && matchApp(a)));
  const hiddenApps = createMemo(() => everyApp().filter((a) => isHidden(a.key) && matchApp(a)));

  // reopened from a menu ("Show in Apps") with another tab
  createEffect(
    () => props.win.props.tab as string | undefined,
    (t) => {
      if (t) setTab(tabOf(t));
    }
  );

  /** a: read where it is used, so the tile follows its app (name, icon…) */
  function tile(a: () => AppItem, hidden: boolean) {
    return (
      <button
        class={["app-tile", { hidden }]}
        title={a().installed?.description ?? a().name}
        onClick={() => {
          if (consumeDragClick()) return;
          hidden ? setHidden(a().key, false) : a().open();
        }}
        onPointerDown={(e) => {
          if (hidden) return;
          startAppDrag(e, a().key, "apps", e.currentTarget.querySelector(".app-tile-icon") as HTMLElement, {
            // the desktop's icon grid starts under the menu bar; center the icon on the pointer
            onDesktopDrop: (x, y) => setOnDesktop(a().key, true, { x: x - 48, y: y - MENUBAR_H - 36 }),
          });
        }}
        onContextMenu={(e) =>
          openMenu(
            e,
            hidden
              ? [{ label: "Show App", action: () => setHidden(a().key, false) }]
              : [
                  ...appMenuItems(a(), { from: "apps" }),
                  ...(a().kind === "installed"
                    ? (["separator", { label: "App Details…", action: () => setTab("installed") }] as MenuItem[])
                    : []),
                ]
          )
        }
      >
        <span class="app-tile-icon">{a().icon(64)}</span>
        <span class="app-tile-name">{a().name}</span>
        <Show when={hidden}>
          <span class="app-tile-badge">Show</span>
        </Show>
      </button>
    );
  }
  const catalogList = createMemo(() => (catalog() ?? []).filter(match));
  const installedVersion = (id: string) => installedApps().find((p) => p.id === id)?.version;

  async function stage(src: { url?: string; sha256?: string; id?: string; path?: string }, key: string) {
    setBusy(key);
    try {
      setReview(await api.appStage(src));
      setSheet(null);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  }

  async function remove(p: AppInfo) {
    const ok = await confirmAction(`Uninstall ${p.name}?`, "Its settings and data are kept, in case you install it again.", "Uninstall", true);
    if (!ok) return;
    setBusy(p.id);
    try {
      const done = await withAdmin(async () => {
        await api.appRemove(p.id, p.scope);
        return true;
      });
      if (done) {
        appWindows(p.id).forEach((w) => closeWindow(w.id));
        toast(`${p.name} uninstalled`);
        await reload();
      }
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  }

  let searchEl: HTMLInputElement | undefined;
  const discover = () => {
    setTab("catalog");
    if (catalog() === null && hasCatalog()) loadCatalog();
  };
  useMenus(() => props.win, () => [
    {
      label: "File",
      items: () => [
        { label: "Install From…", action: () => setSheet("from") },
        "separator",
        { label: "Restore Default Dock", action: resetDock },
      ],
    },
    editMenu(() => searchEl?.focus()),
    {
      label: "View",
      items: () => [
        { label: "All Apps", checked: tab() === "apps", action: () => setTab("apps") },
        { label: "Built-in", checked: tab() === "builtin", action: () => setTab("builtin") },
        { label: "Installed", checked: tab() === "installed", action: () => setTab("installed") },
        { label: "Discover", checked: tab() === "catalog", action: discover },
        "separator",
        { label: "Refresh Discover", disabled: !hasCatalog(), action: () => (discover(), loadCatalog(true)) },
      ],
    },
  ]);

  return (
    <div class="apps-app">
      <Sidebar app="apps">
        <SideItem icon={<IconGrid size={16} />} label="All Apps" current={tab() === "apps"} onClick={() => setTab("apps")} />
        <SideItem icon={<IconBox size={16} />} label="Built-in" count={everyApp().filter((a) => a.kind === "builtin").length} current={tab() === "builtin"} onClick={() => setTab("builtin")} />
        <SideItem icon={<IconCheck size={16} />} label="Installed" count={installedApps().length || ""} current={tab() === "installed"} onClick={() => setTab("installed")} />
        <SideItem
          icon={<IconCompass size={16} />}
          label="Discover"
          current={tab() === "catalog"}
          onClick={discover}
        />
      </Sidebar>
      <section class="app-main">
      <Toolbar title={tab() === "apps" ? "All Apps" : tab() === "builtin" ? "Built-in" : tab() === "installed" ? "Installed" : "Discover"}>
        <button class="btn btn-small" onClick={() => setSheet("from")}>
          <IconPlus size={12} /> Install From…
        </button>
        <label class="search-field" data-no-drag>
          <IconSearch size={13} />
          <input ref={searchEl} data-bwignore="true" data-1p-ignore="true" data-lpignore="true" placeholder="Search apps" value={query()} onInput={(e) => setQuery(e.currentTarget.value)} spellcheck={false} />
        </label>
      </Toolbar>

      <div class="apps-scroll">
        <Show when={tab() === "apps"}>
          <div class="apps-grid-wrap">
            <p class="apps-hint muted">Drag an app to the Dock to keep it there. Right-click for more options.</p>
            <div class="apps-grid">
              <For each={shown()} keyed={(a) => a.key}>
                {(a) => tile(a, false)}
              </For>
            </div>
            <Show when={!shown().length}>
              <div class="placeholder">No matching apps.</div>
            </Show>
            <Show when={hiddenApps().length}>
              <h3 class="apps-section">Hidden</h3>
              <p class="apps-hint muted">Not in the Dock, menus or search. Click one to show it again.</p>
              <div class="apps-grid">
                <For each={hiddenApps()} keyed={(a) => a.key}>
                  {(a) => tile(a, true)}
                </For>
              </div>
            </Show>
            <div class="apps-foot">
              <button class="btn btn-small" onClick={resetDock}>
                Restore Default Dock
              </button>
            </div>
          </div>
        </Show>
        <Show when={tab() === "builtin"}>
          <BuiltinList match={matchApp} />
        </Show>
        <Show when={tab() === "installed"}>
          <Show when={installedApps().length || broken().length} fallback={
            <div class="placeholder">
              <span>No apps added yet.</span>
              <small class="muted">Find community apps in Discover, or install one from an address or a folder.</small>
            </div>
          }>
            <div class="apps-list">
              <For each={installed()} keyed={(p) => p.id + p.scope}>
                {(p) => (
                  <article class={["apps-card", { off: !isAppEnabled(p().id), revoked: !!p().revoked }]}>
                    <InstalledAppIcon app={p()} size={48} />
                    <div class="apps-main">
                      <div class="apps-title">
                        <strong>{p().name}</strong>
                        <span class="muted">{p().version}</span>
                      </div>
                      <p class="muted">{p().description || p().id}</p>
                      <Show when={p().revoked}>
                        <p class="apps-revoked">
                          <IconWarning size={13} />
                          <span>
                            Withdrawn from the app catalog{p().revoked!.reason ? `: ${p().revoked!.reason}` : ""}. It's turned off; uninstall it.
                          </span>
                        </p>
                      </Show>
                      <Perms list={p().permissions} text={p().permissionText} />
                      <p class="apps-meta muted">
                        {p().id}
                        {p().author ? ` · ${p().author}` : ""}
                        {p().license ? ` · ${p().license}` : ""}
                        <Show when={p().homepage}>
                          <span>
                            {" · "}
                            <a href={p().homepage} target="_blank" rel="noopener noreferrer">
                              Website
                            </a>
                          </span>
                        </Show>
                      </p>
                    </div>
                    <div class="apps-actions">
                      <Show when={!p().revoked}>
                        <Switch on={isAppEnabled(p().id)} label="Shown" onChange={(on) => setAppEnabled(p().id, on)} />
                        <button class="btn btn-small" disabled={!isAppEnabled(p().id)} onClick={() => launchApp(p())}>
                          Open
                        </button>
                      </Show>
                      <button class="btn btn-small" disabled={busy() === p().id} onClick={() => remove(p())}>
                        Uninstall
                      </button>
                    </div>
                  </article>
                )}
              </For>
              <For each={broken()} keyed={(b) => b.scope + b.folder}>
                {(b) => (
                  <div class="banner banner-err apps-broken">
                    <IconWarning size={15} />
                    <span>
                      <strong>{b().folder}</strong> can't be loaded ({b().scope === "system" ? dirs().system : dirs().user}): {b().error}
                    </span>
                  </div>
                )}
              </For>
            </div>
          </Show>
        </Show>

        <Show when={tab() === "catalog"}>
          <Show
            when={hasCatalog()}
            fallback={
              <div class="placeholder">
                <span>No app catalog is configured.</span>
                <small class="muted">Set one in Settings › Server. You can still install apps from an address or a folder.</small>
              </div>
            }
          >
            <div class="apps-cat-bar">
              <span class="muted">Community apps are not reviewed by the Desktop Ultra project: check what each one is allowed to do.</span>
              <button class="btn btn-small" onClick={() => loadCatalog(true)}>
                <IconRefresh size={13} /> Refresh
              </button>
            </div>
            <Show when={catErr()}>
              <div class="banner banner-err">
                <IconWarning size={15} />
                <span>{catErr()}</span>
              </div>
            </Show>
            <Show when={catalog()} fallback={<div class="placeholder">{catErr() ? "" : "Loading the catalog…"}</div>}>
              <div class="apps-list">
                <For each={catalogList()} keyed={(c) => c.id}>
                  {(c) => (
                    <article class="apps-card">
                      <InstalledAppIcon size={48} src={c().icon ? api.catalogIconUrl(c()) : undefined} />
                      <div class="apps-main">
                        <div class="apps-title">
                          <strong>{c().name}</strong>
                          <span class="muted">{c().version}</span>
                        </div>
                        <p class="muted">{c().description || c().id}</p>
                        <Perms list={c().permissions} />
                        <p class="apps-meta muted">
                          {c().id}
                          {c().author ? ` · ${c().author}` : ""}
                          <Show when={c().source}>
                            <span>
                              {" · "}
                              <a href={`${c().source!.repo}/tree/${c().source!.tag}${c().source!.path ? "/" + c().source!.path : ""}`} target="_blank" rel="noopener noreferrer">
                                Source
                              </a>
                            </span>
                          </Show>
                          <Show when={c().homepage}>
                            <span>
                              {" · "}
                              <a href={c().homepage} target="_blank" rel="noopener noreferrer">
                                Website
                              </a>
                            </span>
                          </Show>
                        </p>
                      </div>
                      <div class="apps-actions">
                        <Show
                          when={!tooOld(c().requires, session()?.version)}
                          fallback={
                            <>
                              <span class="apps-needs muted">Needs Desktop Ultra {c().requires} or later</span>
                              <button class="btn btn-small" onClick={() => launch("updates")}>
                                Update Desktop Ultra…
                              </button>
                            </>
                          }
                        >
                          <button
                            class="btn btn-small btn-primary"
                            disabled={!!busy() || installedVersion(c().id) === c().version}
                            onClick={() => stage({ url: c().download, sha256: c().sha256, id: c().id }, c().id)}
                          >
                            {busy() === c().id ? "Downloading…" : installedVersion(c().id) === c().version ? "Installed" : installedVersion(c().id) ? "Update…" : "Install…"}
                          </button>
                        </Show>
                      </div>
                    </article>
                  )}
                </For>
                <Show when={!catalogList().length}>
                  <div class="placeholder">No matching apps.</div>
                </Show>
              </div>
            </Show>
          </Show>
        </Show>
      </div>
      </section>

      <Show when={sheet() === "from"}>
        <FromSheet busy={!!busy()} onCancel={() => setSheet(null)} onStage={(src) => stage(src, "from")} />
      </Show>
      <Show when={review()}>
        {(r) => (
          <ReviewSheet
            staged={r()}
            onCancel={() => setReview(null)}
            onDone={async (p) => {
              setReview(null);
              await reload();
              appInstalled(p);
              toast(`${p.name} installed`);
            }}
          />
        )}
      </Show>
    </div>
  );
}

/** the apps that come with Desktop Ultra: what each is for, what it needs, shown or hidden */
function BuiltinList(props: { match: (a: AppItem) => boolean }) {
  const [docker, setDocker] = createSignal<DockerInfo | null>(null);
  onSettled(() => {
    api.dockerInfo().then(setDocker, () => {});
  });
  const list = createMemo(() => everyApp().filter((a) => a.kind === "builtin" && props.match(a)));
  const groups = createMemo(() => [
    { title: "Essentials", hint: "The desktop needs them: always shown.", apps: list().filter((a) => a.required) },
    { title: "Managing the Server", hint: "Admin: some of what they do needs administrative access, asked for when needed.", apps: list().filter((a) => !a.required && apps[a.app!].uses?.includes("admin")) },
    { title: "Tools", hint: "", apps: list().filter((a) => !a.required && !apps[a.app!].uses?.includes("admin")) },
  ]);
  const note = (a: AppItem) => {
    if (!apps[a.app!].uses?.includes("docker") || !docker()) return "";
    const d = docker()!;
    return !d.installed ? "Docker isn't installed on this server." : d.running === false ? "Docker is installed, but not running." : "";
  };
  return (
    <div class="apps-list builtin-list">
      <For each={groups()} keyed={(g) => g.title}>
        {(g) => (
          <Show when={g().apps.length}>
            <div class="apps-group-head">
              <h3 class="apps-section">{g().title}</h3>
              <Show when={g().hint}>
                <span class="muted">{g().hint}</span>
              </Show>
            </div>
            <div class="builtin-box">
              <For each={g().apps} keyed={(a) => a.key}>
                {(a) => (
                  <div class={["builtin-row", { off: isHidden(a().key) }]}>
                    <button class="builtin-open" title={isHidden(a().key) ? "Hidden" : `Open ${a().name}`} disabled={isHidden(a().key)} onClick={() => a().open()}>
                      {a().icon(32)}
                    </button>
                    <div class="builtin-main">
                      <div class="builtin-title">
                        <strong>{a().name}</strong>
                        <Show when={apps[a().app!].uses?.includes("admin")}>
                          <span class="chip warn" title="Some of what it does needs administrative access, asked for when needed">Admin</span>
                        </Show>
                        <Show when={apps[a().app!].uses?.includes("docker")}>
                          <span class="chip">Docker</span>
                        </Show>
                      </div>
                      <p class="muted">{apps[a().app!].description}</p>
                      <Show when={note(a())}>
                        <p class="apps-note">
                          <IconWarning size={12} /> {note(a())}
                        </p>
                      </Show>
                    </div>
                    <Switch on={!isHidden(a().key)} disabled={a().required} label={a().required ? "Always shown" : "Shown"} onChange={(on) => (on ? setHidden(a().key, false) : hideApp(a()))} />
                  </div>
                )}
              </For>
            </div>
          </Show>
        )}
      </For>
      <Show when={!list().length}>
        <div class="placeholder">No matching apps.</div>
      </Show>
    </div>
  );
}

function Perms(props: { list?: string[]; text?: Record<string, string> }) {
  return (
    <div class="apps-perms">
      <Show when={props.list?.length} fallback={<span class="chip">No special permissions</span>}>
        <For each={props.list ?? []} keyed={(p) => p}>
          {(p) => (
            <span class={["chip", { warn: p() === "backend" || p() === "fs.write" || p() === "network" }]} title={props.text?.[p()] ?? p()}>
              {props.text?.[p()] ?? p()}
            </span>
          )}
        </For>
      </Show>
    </div>
  );
}

function FromSheet(props: { busy: boolean; onCancel: () => void; onStage: (src: { url?: string; sha256?: string; path?: string }) => void }) {
  const [kind, setKind] = createSignal<"url" | "path">("url");
  const [url, setUrl] = createSignal("");
  const [sum, setSum] = createSignal("");
  const [path, setPath] = createSignal("");
  const valid = () => (kind() === "url" ? /^https:\/\/\S+$/.test(url().trim()) : path().trim().startsWith("/"));
  return (
    <Sheet
      title="Install an App From…"
      confirm={props.busy ? "Getting it…" : "Continue"}
      busy={props.busy}
      disabled={!valid()}
      onCancel={props.onCancel}
      onSubmit={() => props.onStage(kind() === "url" ? { url: url().trim(), sha256: sum().trim() || undefined } : { path: path().trim() })}
    >
      <div class="segmented segmented-text">
        <button type="button" class={{ on: kind() === "url" }} onClick={() => setKind("url")}>
          An address
        </button>
        <button type="button" class={{ on: kind() === "path" }} onClick={() => setKind("path")}>
          A folder on this server
        </button>
      </div>
      <Show
        when={kind() === "url"}
        fallback={
          <Field label="Folder or .tar.gz archive" hint="For app developers: install the folder you are working on, and again to see your changes.">
            <div class="input-row">
              <TextInput value={path()} mono autofocus placeholder="/home/you/my-app" onInput={setPath} />
              <button
                type="button"
                class="btn"
                onClick={async (e) => {
                  e.preventDefault();
                  const p = await pickFile({
                    title: "Choose an App",
                    message: "Its folder (with a manifest.json), or a .tar.gz archive.",
                    confirm: "Choose",
                    folders: true,
                    accept: (f) => /\.(tar\.gz|tgz)$/i.test(f.name),
                  });
                  if (p) setPath(p);
                }}
              >
                Choose…
              </button>
            </div>
          </Field>
        }
      >
        <Field label="Archive address (.tar.gz)">
          <TextInput value={url()} mono autofocus placeholder="https://github.com/…/releases/download/v1.0.0/my-app.tar.gz" onInput={setUrl} />
        </Field>
        <Field label="SHA-256 checksum (optional)" hint="Given by the author: proves the download is the file they published.">
          <TextInput value={sum()} mono onInput={setSum} />
        </Field>
      </Show>
      <p class="field-hint">Next, you'll see what the app is allowed to do before anything is installed.</p>
    </Sheet>
  );
}

function ReviewSheet(props: { staged: StagedApp; onCancel: () => void; onDone: (p: AppInfo) => void }) {
  const m = () => props.staged.manifest;
  const [busy, setBusy] = createSignal(false);
  const [err, setErr] = createSignal("");
  async function install() {
    setBusy(true);
    setErr("");
    try {
      props.onDone(await api.appInstall(props.staged.stage, "user"));
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Sheet
      title={props.staged.installed ? `Update ${m().name}?` : `Install ${m().name}?`}
      confirm={busy() ? "Installing…" : props.staged.installed ? "Update" : "Install"}
      busy={busy()}
      error={err()}
      wide
      onCancel={props.onCancel}
      onSubmit={install}
    >
      <div class="apps-review-head">
        <InstalledAppIcon size={48} src={m().icon ? api.stageIconUrl(props.staged.stage) : undefined} />
        <div>
          <strong>
            {m().name} {m().version}
          </strong>
          <p class="muted">
            {m().id}
            {m().author ? ` · by ${m().author}` : ""}
          </p>
          <Show when={props.staged.installed}>
            <p class="muted">
              Version {props.staged.installed!.version} is installed.
            </p>
          </Show>
        </div>
      </div>
      <Show when={m().description}>
        <p class="sheet-text">{m().description}</p>
      </Show>
      <div class="field">
        <span class="field-label">It will be able to</span>
        <ul class="apps-perm-list">
          <li>Show its own window (isolated from the desktop and your session)</li>
          <For each={m().permissions ?? []} keyed={(p) => p}>
            {(p) => <li class={{ warn: p() === "backend" || p() === "fs.write" || p() === "network" }}>{props.staged.permissionText[p()] ?? p()}</li>}
          </For>
          <Show when={m().opens?.length}>
            <li>Open the files it supports, when you choose “Open With {m().name}”</li>
          </Show>
        </ul>
        <Show when={m().backend}>
          <small class="field-hint">
            Its program (<code>{m().backend!.command.join(" ")}</code>) runs with your rights on this server: install it only if you trust its author.
          </small>
        </Show>
      </div>
      <Show when={props.staged.sha256}>
        <small class="field-hint mono">sha256 {props.staged.sha256}</small>
      </Show>
    </Sheet>
  );
}
