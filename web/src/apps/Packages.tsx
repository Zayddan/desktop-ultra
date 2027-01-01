// Packages: what's installed (what you installed, or everything), finding
// packages in the repositories, installing and removing them. Before any
// change, the package manager says what it would do (dependencies installed
// or removed along), and that's shown for confirmation.
import { createEffect, createMemo, createSignal, For, onSettled, Show, untrack } from "solid-js";
import { api, formatSize, type Package, type PackagePlan } from "../api";
import { withAdmin } from "../admin";
import { jobRunning, onJobDone, startPackageJob } from "../packages";
import JobCard from "../ui/jobcard";
import { errText, Sheet } from "../ui/form";
import { IconBox, IconSearch, IconUser, IconWarning } from "../ui/icons";
import { toastError } from "../ui/overlays";
import { Sidebar, SideItem, SideTitle, Toolbar } from "../ui/frame";
import { SearchField } from "../ui/searchfield";
import { provideState, type WinState } from "../wm/store";
import { editMenu, useMenus } from "../wm/menus";
import { t } from "../i18n";

const SHOWN = 300; // rows drawn at once: refine the search for the rest

type View = "manual" | "all" | "find";

type Pending = { action: "install" | "remove"; pkg: Package; plan: PackagePlan };

export default function Packages(props: { win: WinState }) {
  const [installed, setInstalled] = createSignal<Package[]>([]);
  const [manager, setManager] = createSignal<string | null>(null);
  const asked = untrack(() => props.win.props);
  const [view, setView] = createSignal<View>(asked.query ? "find" : asked.view === "all" || asked.view === "find" ? asked.view : "manual");
  /** narrows the installed packages */
  const [filter, setFilter] = createSignal("");
  /** looks in the repositories */
  const [query, setQuery] = createSignal("");
  const [results, setResults] = createSignal<Package[] | null>(null);
  const [searching, setSearching] = createSignal(false);
  const [error, setError] = createSignal("");
  const [searchError, setSearchError] = createSignal("");
  const [planning, setPlanning] = createSignal(""); // the package being looked at
  const [pending, setPending] = createSignal<Pending | null>(null);

  async function loadInstalled() {
    try {
      const d = await api.installedPackages();
      setInstalled(d.packages ?? []);
      setManager(d.manager);
      setError("");
    } catch (e) {
      setManager("");
      setError(errText(e));
    }
  }

  // search the repositories, a moment after typing stops
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  let searchSeq = 0;
  function onQuery(q: string) {
    setQuery(q);
    clearTimeout(searchTimer);
    searchSeq++;
    setSearchError("");
    if (q.trim().length < 2) {
      setResults(null);
      setSearching(false);
      return;
    }
    setSearching(true);
    searchTimer = setTimeout(() => search(q), 350);
  }
  async function search(q: string) {
    const seq = ++searchSeq;
    try {
      const d = await api.searchPackages(q.trim());
      if (seq !== searchSeq) return;
      setResults(d.packages ?? []);
      setSearchError("");
    } catch (e) {
      if (seq === searchSeq) {
        setResults([]);
        setSearchError(errText(e));
      }
    } finally {
      if (seq === searchSeq) setSearching(false);
    }
  }

  const byYou = createMemo(() => installed().filter((p) => p.manual));
  const shownInstalled = createMemo(() => {
    const list = view() === "manual" ? byYou() : installed();
    const q = filter().trim().toLowerCase();
    return q ? list.filter((p) => p.name.toLowerCase().includes(q) || p.summary.toLowerCase().includes(q)) : list;
  });
  const listed = () => (view() === "find" ? (results() ?? []) : shownInstalled());

  let searchEl: HTMLInputElement | undefined;
  function open(v: View) {
    setView(v);
    if (v === "find") requestAnimationFrame(() => searchEl?.focus());
  }
  function find(q: string) {
    onQuery(q);
    open("find");
  }

  createEffect(
    () => props.win.id,
    (id) => provideState(id, () => ({ view: view(), query: view() === "find" ? query() : "" }))
  );
  // asked to look for something (Containers: "docker"), maybe while already open
  createEffect(
    () => ({ q: props.win.props.query as string | undefined, asked: props.win.asked }),
    ({ q }) => {
      if (q) find(q);
    }
  );

  async function ask(action: "install" | "remove", pkg: Package) {
    setPlanning(pkg.name);
    try {
      const plan = await withAdmin(() => api.planPackages(action, [pkg.name]));
      if (plan) setPending({ action, pkg, plan });
    } catch (e) {
      toastError(e);
    } finally {
      setPlanning("");
    }
  }

  async function confirm() {
    const p = pending();
    if (!p) return;
    setPending(null);
    await startPackageJob(p.action, [p.pkg.name]);
  }

  onSettled(() => {
    loadInstalled();
    return onJobDone((j) => {
      if (j.kind === "refresh") return;
      loadInstalled();
      if (results() && query().trim().length >= 2) search(query());
    });
  });

  useMenus(() => props.win, () => [
    editMenu(() => searchEl?.focus()),
    {
      label: t("menus.view"),
      items: () => [
        { label: t("packages.byYou"), checked: view() === "manual", action: () => open("manual") },
        { label: t("packages.all"), checked: view() === "all", action: () => open("all") },
        { label: t("packages.findShort"), checked: view() === "find", action: () => open("find") },
        "separator",
        { label: t("files.refresh"), action: loadInstalled },
      ],
    },
  ]);

  return (
    <div class="pkgs">
      <Sidebar app="packages">
        <SideTitle>{t("packages.onServer")}</SideTitle>
        <SideItem icon={<IconUser size={16} />} label={t("packages.byYou")} title={t("packages.byYouTitle")} count={byYou().length || undefined} current={view() === "manual"} onClick={() => open("manual")} />
        <SideItem icon={<IconBox size={16} />} label={t("packages.all")} count={installed().length || undefined} current={view() === "all"} onClick={() => open("all")} />
        <SideTitle>{t("packages.repositories")}</SideTitle>
        <SideItem icon={<IconSearch size={16} />} label={t("packages.findShort")} current={view() === "find"} onClick={() => open("find")} />
      </Sidebar>
      <section class="app-main">
        <Show
          when={view() === "find"}
          fallback={
            <Toolbar title={view() === "manual" ? t("packages.byYou") : t("packages.all")} subtitle={manager() === null ? t("common.loading") : t("packages.count", { count: shownInstalled().length })}>
              <SearchField ref={(el) => (searchEl = el)} value={filter()} onInput={setFilter} placeholder={t("packages.filter")} />
            </Toolbar>
          }
        >
          <Toolbar
            title={t("packages.findShort")}
            subtitle={searching() ? t("files.searching") : results() ? t(results()!.length >= 200 ? "packages.foundMany" : "packages.found", { count: results()!.length }) : undefined}
          >
            <SearchField ref={(el) => (searchEl = el)} value={query()} onInput={onQuery} placeholder={manager() === "dnf" ? t("packages.byName") : t("packages.byNameOrText")} />
          </Toolbar>
        </Show>

        <div class="pkgs-job">
          <JobCard />
        </div>

        <Show when={(view() === "find" && searchError()) || (error() && manager() !== "")}>
          <div class="banner banner-err">
            <IconWarning size={16} />
            <span>{(view() === "find" && searchError()) || error()}</span>
          </div>
        </Show>

        <div class="pkgs-list">
          <Show
            when={manager() !== ""}
            fallback={<div class="placeholder">{t("packages.noManager")}</div>}
          >
            <Show when={manager() !== null} fallback={<div class="placeholder">{t("common.loading")}</div>}>
              <Show
                when={listed().length}
                fallback={
                  <Show
                    when={view() === "find"}
                    fallback={
                      <div class="placeholder pkgs-empty">
                        <span>{filter() ? t("packages.noInstalledMatch") : t("packages.none")}</span>
                        <Show when={filter().trim().length >= 2}>
                          <button class="btn" onClick={() => find(filter())}>
                            {t("packages.findInstead", { query: filter().trim() })}
                          </button>
                        </Show>
                      </div>
                    }
                  >
                    <div class="placeholder">{searching() ? t("files.searching") : results() ? t("packages.noMatch", { query: query().trim() }) : t("packages.findHint")}</div>
                  </Show>
                }
              >
                <div class="upd-rows">
                  <For each={listed().slice(0, SHOWN)} keyed={(p) => `${p.name}.${p.arch ?? ""}`}>
                    {(p) => (
                      <div class="upd-row pkg-row">
                        <span class="upd-pkg">
                          <span class="upd-name">
                            {p().name}
                            <Show when={view() === "find" && p().installed}>
                              <span class="badge pkg-installed">{t("packages.installed")}</span>
                            </Show>
                          </span>
                          <span class="upd-sum muted">{p().summary}</span>
                        </span>
                        <span class="pkg-meta muted">
                          <span class="pkg-ver" title={p().arch ? `${p().version} (${p().arch})` : p().version}>
                            {p().version}
                          </span>
                          <Show when={p().size}>
                            <span>{formatSize(p().size!)}</span>
                          </Show>
                        </span>
                        <Show
                          when={p().installed}
                          fallback={
                            <button class="btn btn-small pkg-act" disabled={jobRunning() || !!planning()} onClick={() => ask("install", p())}>
                              {planning() === p().name ? t("admin.checking") : t("packages.install")}
                            </button>
                          }
                        >
                          <button class="btn btn-small pkg-act" disabled={jobRunning() || !!planning()} onClick={() => ask("remove", p())}>
                            {planning() === p().name ? t("admin.checking") : t("common.remove")}
                          </button>
                        </Show>
                      </div>
                    )}
                  </For>
                </div>
                <Show when={listed().length > SHOWN}>
                  <p class="muted pkgs-more">{t("packages.moreResults", { n: listed().length - SHOWN })}</p>
                </Show>
              </Show>
            </Show>
          </Show>
        </div>
      </section>

      <Show when={pending()}>
        {(p) => (
          <Sheet
            title={p().action === "install" ? t("packages.installTitle", { name: p().pkg.name }) : t("packages.removeTitle", { name: p().pkg.name })}
            confirm={p().action === "install" ? t("packages.install") : t("common.remove")}
            danger={p().action === "remove" || p().plan.remove.length > 0}
            wide
            onCancel={() => setPending(null)}
            onSubmit={confirm}
          >
            <PlanView plan={p().plan} main={p().pkg.name} />
          </Sheet>
        )}
      </Show>
    </div>
  );
}

function PlanView(props: { plan: PackagePlan; main: string }) {
  const others = (list: { name: string; version?: string }[]) => list.filter((i) => i.name !== props.main);
  const sections = () =>
    [
      { title: t("packages.alsoInstalled"), items: others(props.plan.install), cls: "" },
      { title: t("packages.updated"), items: others(props.plan.upgrade), cls: "" },
      { title: props.plan.remove.some((i) => i.name === props.main) ? t("packages.alsoRemoved") : t("packages.removed"), items: others(props.plan.remove), cls: "pkg-plan-remove" },
    ].filter((s) => s.items.length);
  return (
    <div class="pkg-plan">
      <For each={props.plan.warnings ?? []}>
        {(w) => (
          <div class="banner banner-err">
            <IconWarning size={16} />
            <span>{w}</span>
          </div>
        )}
      </For>
      <Show when={sections().length} fallback={<p class="muted">{t("packages.nothingElse")}</p>}>
        <For each={sections()}>
          {(s) => (
            <section>
              <h4 class={s.cls}>
                {s.title} <span class="muted">· {s.items.length}</span>
              </h4>
              <div class="pkg-plan-list">
                <For each={s.items}>
                  {(i) => (
                    <span title={i.version}>
                      {i.name}
                    </span>
                  )}
                </For>
              </div>
            </section>
          )}
        </For>
      </Show>
    </div>
  );
}
