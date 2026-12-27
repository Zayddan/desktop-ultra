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
import { closeWindow, MENUBAR_H, provideState, type WinState } from "../wm/store";
import { Sidebar, SideItem, Toolbar } from "../ui/frame";
import { editMenu, useMenus } from "../wm/menus";
import { hasText, t, tAround } from "../i18n";
import { phone } from "../phone";

type Tab = "apps" | "builtin" | "installed" | "catalog";
const tabOf = (t: unknown): Tab => (t === "installed" || t === "builtin" ? t : "apps");

export default function AppsApp(props: { win: WinState }) {
  const [tab, setTab] = createSignal<Tab>(untrack(() => tabOf(props.win.props.tab)));

  createEffect(
    () => props.win.id,
    (id) => provideState(id, () => ({ tab: tab() }))
  );
  const [broken, setBroken] = createSignal<{ folder: string; scope: string; error: string }[]>([]);
  const [hasCatalog, setHasCatalog] = createSignal(false);
  const [catalog, setCatalog] = createSignal<CatalogEntry[] | null>(null);
  const [catErr, setCatErr] = createSignal("");
  const [query, setQuery] = createSignal("");
  const [busy, setBusy] = createSignal<string | null>(null);
  const [sheet, setSheet] = createSignal<null | "from">(null);
  const [review, setReview] = createSignal<StagedApp | null>(null);
  const [logOf, setLogOf] = createSignal<AppInfo | null>(null);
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
              ? [{ label: t("appsapp.showApp"), action: () => setHidden(a().key, false) }]
              : [
                  ...appMenuItems(a(), { from: "apps" }),
                  ...(a().kind === "installed"
                    ? (["separator", { label: t("appsapp.details"), action: () => setTab("installed") }] as MenuItem[])
                    : []),
                ]
          )
        }
      >
        <span class="app-tile-icon">{a().icon(64)}</span>
        <span class="app-tile-name">{a().name}</span>
        <Show when={hidden}>
          <span class="app-tile-badge">{t("appsapp.show")}</span>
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
    const ok = await confirmAction(t("appsapp.uninstallTitle", { name: p.name }), t("appsapp.uninstallText"), t("appsapp.uninstall"), true);
    if (!ok) return;
    setBusy(p.id);
    try {
      const done = await withAdmin(async () => {
        await api.appRemove(p.id, p.scope);
        return true;
      });
      if (done) {
        appWindows(p.id).forEach((w) => closeWindow(w.id));
        toast(t("appsapp.uninstalled", { name: p.name }));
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
      label: t("menus.file"),
      items: () => [
        { label: t("appsapp.installFrom"), action: () => setSheet("from") },
        "separator",
        { label: t("appsapp.restoreDock"), action: resetDock },
      ],
    },
    editMenu(() => searchEl?.focus()),
    {
      label: t("menus.view"),
      items: () => [
        { label: t("appsapp.all"), checked: tab() === "apps", action: () => setTab("apps") },
        { label: t("appsapp.builtin"), checked: tab() === "builtin", action: () => setTab("builtin") },
        { label: t("appsapp.installedTab"), checked: tab() === "installed", action: () => setTab("installed") },
        { label: t("appsapp.discover"), checked: tab() === "catalog", action: discover },
        "separator",
        { label: t("appsapp.refreshDiscover"), disabled: !hasCatalog(), action: () => (discover(), loadCatalog(true)) },
      ],
    },
  ]);

  return (
    <div class="apps-app">
      <Sidebar app="apps">
        <SideItem icon={<IconGrid size={16} />} label={t("appsapp.all")} current={tab() === "apps"} onClick={() => setTab("apps")} />
        <SideItem icon={<IconBox size={16} />} label={t("appsapp.builtin")} count={everyApp().filter((a) => a.kind === "builtin").length} current={tab() === "builtin"} onClick={() => setTab("builtin")} />
        <SideItem icon={<IconCheck size={16} />} label={t("appsapp.installedTab")} count={installedApps().length || ""} current={tab() === "installed"} onClick={() => setTab("installed")} />
        <SideItem
          icon={<IconCompass size={16} />}
          label={t("appsapp.discover")}
          current={tab() === "catalog"}
          onClick={discover}
        />
      </Sidebar>
      <section class="app-main">
      <Toolbar title={tab() === "apps" ? t("appsapp.all") : tab() === "builtin" ? t("appsapp.builtin") : tab() === "installed" ? t("appsapp.installedTab") : t("appsapp.discover")}>
        <button class="btn btn-small" onClick={() => setSheet("from")}>
          <IconPlus size={12} /> {t("appsapp.installFrom")}
        </button>
        <label class="search-field" data-no-drag>
          <IconSearch size={13} />
          <input ref={searchEl} data-bwignore="true" data-1p-ignore="true" data-lpignore="true" placeholder={t("appsapp.search")} value={query()} onInput={(e) => setQuery(e.currentTarget.value)} spellcheck={false} />
        </label>
      </Toolbar>

      <div class="apps-scroll">
        <Show when={tab() === "apps"}>
          <div class="apps-grid-wrap">
            <Show when={phone()} fallback={<p class="apps-hint drag-hint muted">{t("appsapp.dragHint")}</p>}>
              <p class="apps-hint muted">{t("appsapp.touchHint")}</p>
            </Show>
            <div class="apps-grid">
              <For each={shown()} keyed={(a) => a.key}>
                {(a) => tile(a, false)}
              </For>
            </div>
            <Show when={!shown().length}>
              <div class="placeholder">{t("appsapp.noMatch")}</div>
            </Show>
            <Show when={hiddenApps().length}>
              <h3 class="apps-section">{t("appsapp.hidden")}</h3>
              <p class="apps-hint muted">{t("appsapp.hiddenHint")}</p>
              <div class="apps-grid">
                <For each={hiddenApps()} keyed={(a) => a.key}>
                  {(a) => tile(a, true)}
                </For>
              </div>
            </Show>
            <div class="apps-foot">
              <button class="btn btn-small" onClick={resetDock}>
                {t("appsapp.restoreDock")}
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
              <span>{t("appsapp.noneAdded")}</span>
              <small class="muted">{t("appsapp.noneAddedHint")}</small>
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
                            {p().revoked!.reason ? t("appsapp.withdrawnWhy", { reason: p().revoked!.reason }) : t("appsapp.withdrawn")}
                          </span>
                        </p>
                      </Show>
                      <Perms list={p().permissions} text={p().permissionText} full={p().fullAccount} />
                      <p class="apps-meta muted">
                        {p().id}
                        {p().author ? ` · ${p().author}` : ""}
                        {p().license ? ` · ${p().license}` : ""}
                        <Show when={p().homepage}>
                          <span>
                            {" · "}
                            <a href={p().homepage} target="_blank" rel="noopener noreferrer">
                              {t("about.website")}
                            </a>
                          </span>
                        </Show>
                      </p>
                    </div>
                    <div class="apps-actions">
                      <Show when={!p().revoked}>
                        <Switch on={isAppEnabled(p().id)} label={t("appsapp.shown")} onChange={(on) => setAppEnabled(p().id, on)} />
                        <button class="btn btn-small" disabled={!isAppEnabled(p().id)} onClick={() => launchApp(p())}>
                          {t("common.open")}
                        </button>
                      </Show>
                      <Show when={p().backend}>
                        <button class="btn btn-small" onClick={() => setLogOf(p())}>
                          {t("appsapp.log")}
                        </button>
                      </Show>
                      <button class="btn btn-small" disabled={busy() === p().id} onClick={() => remove(p())}>
                        {t("appsapp.uninstall")}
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
                      {tAround("appsapp.broken", "folder", { dir: b().scope === "system" ? dirs().system : dirs().user, error: b().error })[0]}
                      <strong>{b().folder}</strong>
                      {tAround("appsapp.broken", "folder", { dir: b().scope === "system" ? dirs().system : dirs().user, error: b().error })[1]}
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
                <span>{t("appsapp.noCatalog")}</span>
                <small class="muted">{t("appsapp.noCatalogHint")}</small>
              </div>
            }
          >
            <div class="apps-cat-bar">
              <span class="muted">{t("appsapp.catalogNote")}</span>
              <button class="btn btn-small" onClick={() => loadCatalog(true)}>
                <IconRefresh size={13} /> {t("files.refresh")}
              </button>
            </div>
            <Show when={catErr()}>
              <div class="banner banner-err">
                <IconWarning size={15} />
                <span>{catErr()}</span>
              </div>
            </Show>
            <Show when={catalog()} fallback={<div class="placeholder">{catErr() ? "" : t("appsapp.loadingCatalog")}</div>}>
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
                        <Perms list={c().permissions} full={writtenBeforeSandbox(c())} />
                        <p class="apps-meta muted">
                          {c().id}
                          {c().author ? ` · ${c().author}` : ""}
                          <Show when={c().source}>
                            <span>
                              {" · "}
                              <a href={`${c().source!.repo}/tree/${c().source!.tag}${c().source!.path ? "/" + c().source!.path : ""}`} target="_blank" rel="noopener noreferrer">
                                {t("appsapp.source")}
                              </a>
                            </span>
                          </Show>
                          <Show when={c().homepage}>
                            <span>
                              {" · "}
                              <a href={c().homepage} target="_blank" rel="noopener noreferrer">
                                {t("about.website")}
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
                              <span class="apps-needs muted">{t("appsapp.needs", { version: c().requires ?? "" })}</span>
                              <button class="btn btn-small" onClick={() => launch("updates")}>
                                {t("appsapp.updateDu")}
                              </button>
                            </>
                          }
                        >
                          <Show
                            when={installedVersion(c().id) !== c().version}
                            fallback={
                              <span class="apps-have">
                                <IconCheck size={13} /> {t("appsapp.installedOne")}
                              </span>
                            }
                          >
                            <button class="btn btn-small btn-primary" disabled={!!busy()} onClick={() => stage({ url: c().download, sha256: c().sha256, id: c().id }, c().id)}>
                              {busy() === c().id ? t("appsapp.downloading") : installedVersion(c().id) ? t("appsapp.updateEllipsis") : t("appsapp.installEllipsis")}
                            </button>
                          </Show>
                        </Show>
                      </div>
                    </article>
                  )}
                </For>
                <Show when={!catalogList().length}>
                  <div class="placeholder">{t("appsapp.noMatch")}</div>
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
      <Show when={logOf()}>{(p) => <LogSheet app={p()} onClose={() => setLogOf(null)} />}</Show>
      <Show when={review()}>
        {(r) => (
          <ReviewSheet
            staged={r()}
            onCancel={() => setReview(null)}
            onDone={async (p) => {
              setReview(null);
              await reload();
              appInstalled(p);
              toast(t("appsapp.installed", { name: p.name }));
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
    { title: t("appsapp.essentials"), hint: t("appsapp.essentialsHint"), apps: list().filter((a) => a.required) },
    { title: t("appsapp.managing"), hint: t("appsapp.managingHint"), apps: list().filter((a) => !a.required && apps[a.app!].uses?.includes("admin")) },
    { title: t("appsapp.tools"), hint: "", apps: list().filter((a) => !a.required && !apps[a.app!].uses?.includes("admin")) },
  ]);
  const note = (a: AppItem) => {
    if (!apps[a.app!].uses?.includes("docker") || !docker()) return "";
    const d = docker()!;
    return !d.installed ? t("appsapp.noDocker") : d.running === false ? t("appsapp.dockerStopped") : "";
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
                    <button class="builtin-open" title={isHidden(a().key) ? t("appsapp.hidden") : t("appsapp.openName", { name: a().name })} disabled={isHidden(a().key)} onClick={() => a().open()}>
                      {a().icon(32)}
                    </button>
                    <div class="builtin-main">
                      <div class="builtin-title">
                        <strong>{a().name}</strong>
                        <Show when={apps[a().app!].uses?.includes("admin")}>
                          <span class="chip warn" title={t("appsapp.adminTitle")}>{t("appsapp.admin")}</span>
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
                    <Show when={!a().required}>
                      <Switch on={!isHidden(a().key)} label={t("appsapp.shown")} onChange={(on) => (on ? setHidden(a().key, false) : hideApp(a()))} />
                    </Show>
                  </div>
                )}
              </For>
            </div>
          </Show>
        )}
      </For>
      <Show when={!list().length}>
        <div class="placeholder">{t("appsapp.noMatch")}</div>
      </Show>
    </div>
  );
}

const permText = (p: string, server?: string) => (hasText(`perms.${p}`) ? t(`perms.${p}`) : (server ?? p));
/** with the whole account, "backend" (kept to its own data) would say the opposite */
const shownPerms = (list?: string[], full?: boolean) => {
  if (!full && !list?.includes("account")) return list ?? [];
  const l = (list ?? []).filter((p) => p !== "backend");
  return l.includes("account") ? l : [...l, "account"];
};
/** Desktop Ultra runs the program of an app written for an older version with the user's rights */
const writtenBeforeSandbox = (c: CatalogEntry) => {
  return !!c.permissions?.includes("backend") && (!c.requires || tooOld("0.6.0", c.requires));
};
const risky = (p: string) => p === "account" || p === "backend" || p === "fs.write" || p === "network";

function Perms(props: { list?: string[]; text?: Record<string, string>; full?: boolean }) {
  return (
    <div class="apps-perms">
      <Show when={props.list?.length} fallback={<span class="chip">{t("appsapp.noPerms")}</span>}>
        <For each={shownPerms(props.list, props.full)} keyed={(p) => p}>
          {(p) => (
            <span class={["chip", { warn: risky(p()) }]} title={permText(p(), props.text?.[p()])}>
              {permText(p(), props.text?.[p()])}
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
      title={t("appsapp.fromTitle")}
      confirm={props.busy ? t("appsapp.getting") : t("appsapp.continue")}
      busy={props.busy}
      disabled={!valid()}
      onCancel={props.onCancel}
      onSubmit={() => props.onStage(kind() === "url" ? { url: url().trim(), sha256: sum().trim() || undefined } : { path: path().trim() })}
    >
      <div class="segmented segmented-text">
        <button type="button" class={{ on: kind() === "url" }} aria-pressed={kind() === "url" ? "true" : "false"} onClick={() => setKind("url")}>
          {t("appsapp.anAddress")}
        </button>
        <button type="button" class={{ on: kind() === "path" }} aria-pressed={kind() === "path" ? "true" : "false"} onClick={() => setKind("path")}>
          {t("appsapp.aFolder")}
        </button>
      </div>
      <Show
        when={kind() === "url"}
        fallback={
          <Field label={t("appsapp.folderLabel")} hint={t("appsapp.folderHint")}>
            <div class="input-row">
              <TextInput value={path()} mono autofocus placeholder="/home/you/my-app" onInput={setPath} />
              <button
                type="button"
                class="btn"
                onClick={async (e) => {
                  e.preventDefault();
                  const p = await pickFile({
                    title: t("appsapp.chooseApp"),
                    message: t("appsapp.chooseAppText"),
                    confirm: t("appsapp.choose"),
                    folders: true,
                    accept: (f) => /\.(tar\.gz|tgz)$/i.test(f.name),
                  });
                  if (p) setPath(p);
                }}
              >
                {t("appsapp.chooseEllipsis")}
              </button>
            </div>
          </Field>
        }
      >
        <Field label={t("appsapp.archiveUrl")}>
          <TextInput value={url()} mono autofocus placeholder="https://github.com/…/releases/download/v1.0.0/my-app.tar.gz" onInput={setUrl} />
        </Field>
        <Field label={t("appsapp.checksum")} hint={t("appsapp.checksumHint")}>
          <TextInput value={sum()} mono onInput={setSum} />
        </Field>
      </Show>
      <p class="field-hint">{t("appsapp.nextHint")}</p>
    </Sheet>
  );
}

function LogSheet(props: { app: AppInfo; onClose: () => void }) {
  const [log, setLog] = createSignal<{ running: boolean; log: string } | null>(null);
  const [err, setErr] = createSignal("");
  async function load() {
    setErr("");
    try {
      setLog(await api.appLog(props.app.id));
    } catch (e) {
      setErr(errText(e));
    }
  }
  onSettled(() => {
    load();
  });
  return (
    <Sheet
      title={t("appsapp.logTitle", { name: props.app.name })}
      confirm={t("files.refresh")}
      cancel={t("common.close")}
      error={err()}
      wide
      onCancel={props.onClose}
      onSubmit={load}
    >
      <Show when={log()}>
        {(l) => (
          <>
            <p class="muted">{l().running ? t("appsapp.logRunning") : t("appsapp.logStopped")}</p>
            <Show when={l().log}>
              <pre class="unit-file apps-log">{l().log}</pre>
            </Show>
          </>
        )}
      </Show>
    </Sheet>
  );
}

const had = (i: { permissions?: string[]; fullAccount?: boolean }, p: string) =>
  (i.permissions ?? []).includes(p) || (p === "account" && !!i.fullAccount);

function ReviewSheet(props: { staged: StagedApp; onCancel: () => void; onDone: (p: AppInfo) => void }) {
  const m = () => props.staged.manifest;
  const backendNote = () =>
    props.staged.fullAccount
      ? "appsapp.backendNote"
      : props.staged.sandbox?.files === false
        ? "appsapp.backendUnisolated"
        : m().permissions?.includes("network")
          ? "appsapp.backendNetwork"
          : "appsapp.backendSandboxed";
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
      title={props.staged.installed ? t("appsapp.updateTitle", { name: m().name }) : t("packages.installTitle", { name: m().name })}
      confirm={busy() ? t("appsapp.installing") : props.staged.installed ? t("updates.update") : t("packages.install")}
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
            {m().author ? " · " + t("appsapp.by", { author: m().author! }) : ""}
          </p>
          <Show when={props.staged.installed}>
            <p class="muted">
              {t("appsapp.versionInstalled", { version: props.staged.installed!.version })}
            </p>
          </Show>
        </div>
      </div>
      <Show when={m().description}>
        <p class="sheet-text">{m().description}</p>
      </Show>
      <div class="field">
        <span class="field-label">{t("appsapp.ableTo")}</span>
        <ul class="apps-perm-list">
          <li>{t("appsapp.ownWindow")}</li>
          <For each={shownPerms(m().permissions, props.staged.fullAccount)} keyed={(p) => p}>
            {(p) => (
              <li class={{ warn: risky(p()) }}>
                {permText(p(), props.staged.permissionText[p()])}
                <Show when={props.staged.installed && !had(props.staged.installed, p())}>
                  <span class="chip apps-perm-new">{t("appsapp.newPerm")}</span>
                </Show>
              </li>
            )}
          </For>
          <Show when={m().opens?.length}>
            <li>{t("appsapp.opensFiles", { name: m().name })}</li>
          </Show>
        </ul>
        <Show when={m().backend}>
          <small class="field-hint">
            {tAround(backendNote(), "cmd")[0]}
            <code>{m().backend!.command.join(" ")}</code>
            {tAround(backendNote(), "cmd")[1]}
          </small>
        </Show>
      </div>
      <Show when={props.staged.sha256}>
        <small class="field-hint mono">sha256 {props.staged.sha256}</small>
      </Show>
    </Sheet>
  );
}
