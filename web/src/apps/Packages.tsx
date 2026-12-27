// Packages: what's installed (what you installed, or everything), finding
// packages in the repositories, installing and removing them. Before any
// change, the package manager says what it would do (dependencies installed
// or removed along), and that's shown for confirmation.
import { createMemo, createSignal, For, onSettled, Show, untrack } from "solid-js";
import { api, formatSize, type Package, type PackagePlan } from "../api";
import { withAdmin } from "../admin";
import { jobRunning, onJobDone, startPackageJob } from "../packages";
import JobCard from "../ui/jobcard";
import { errText, Sheet } from "../ui/form";
import { IconSearch, IconWarning } from "../ui/icons";
import { toastError } from "../ui/overlays";
import { Toolbar } from "../ui/frame";
import type { WinState } from "../wm/store";
import { editMenu, useMenus } from "../wm/menus";
import { t } from "../i18n";

const SHOWN = 300; // rows drawn at once: refine the search for the rest

type Pending = { action: "install" | "remove"; pkg: Package; plan: PackagePlan };

export default function Packages(props: { win: WinState }) {
  const [installed, setInstalled] = createSignal<Package[]>([]);
  const [manager, setManager] = createSignal<string | null>(null);
  const [filter, setFilter] = createSignal<"manual" | "all">("manual");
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
      setInstalled(d.packages);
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
      setResults(d.packages);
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

  const shownInstalled = createMemo(() => {
    const list = filter() === "manual" ? installed().filter((p) => p.manual) : installed();
    const q = query().trim().toLowerCase();
    return q ? list.filter((p) => p.name.toLowerCase().includes(q) || p.summary.toLowerCase().includes(q)) : list;
  });
  const listed = () => (results() ?? shownInstalled());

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
    // opened to look for something (Containers: "docker")
    const q = untrack(() => props.win.props.query);
    if (typeof q === "string" && q) onQuery(q);
    return onJobDone((j) => {
      if (j.kind === "refresh") return;
      loadInstalled();
      if (results() && query().trim().length >= 2) search(query());
    });
  });

  let searchEl: HTMLInputElement | undefined;
  useMenus(() => props.win, () => [
    editMenu(() => searchEl?.focus()),
    {
      label: t("menus.view"),
      items: () => [
        { label: t("packages.byYou"), checked: results() === null && filter() === "manual", action: () => (onQuery(""), setFilter("manual")) },
        { label: t("packages.all"), checked: results() === null && filter() === "all", action: () => (onQuery(""), setFilter("all")) },
        "separator",
        { label: t("files.refresh"), action: loadInstalled },
      ],
    },
  ]);

  return (
    <div class="pkgs">
      <Toolbar
        app="packages"
        subtitle={
          searching()
            ? t("files.searching")
            : results()
              ? t(results()!.length >= 200 ? "packages.foundMany" : "packages.found", { count: results()!.length })
              : t("packages.count", { count: shownInstalled().length })
        }
      >
        <Show when={results() === null}>
          <div class="segmented segmented-text">
            <button class={{ on: filter() === "manual" }} aria-pressed={filter() === "manual" ? "true" : "false"} onClick={() => setFilter("manual")} title={t("packages.byYouTitle")}>
              {t("packages.byYou")}
            </button>
            <button class={{ on: filter() === "all" }} aria-pressed={filter() === "all" ? "true" : "false"} onClick={() => setFilter("all")}>
              {t("packages.all")}
            </button>
          </div>
        </Show>
        <label class="search-field" data-no-drag>
          <IconSearch size={13} />
          <input
            ref={searchEl}
            data-bwignore="true"
            data-1p-ignore="true"
            data-lpignore="true"
            placeholder={manager() === "dnf" ? t("packages.find") : t("packages.findShort")}
            value={query()}
            onInput={(e) => onQuery(e.currentTarget.value)}
            onKeyDown={(e) => e.key === "Escape" && onQuery("")}
            spellcheck={false}
          />
        </label>
      </Toolbar>

      <div class="pkgs-job">
        <JobCard />
      </div>

      <Show when={searchError() || (error() && manager() !== "")}>
        <div class="banner banner-err">
          <IconWarning size={16} />
          <span>{searchError() || error()}</span>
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
                <div class="placeholder">
                  {searching() ? t("files.searching") : results() ? t("packages.noMatch", { query: query().trim() }) : query() ? t("packages.noInstalledMatch") : t("packages.none")}
                </div>
              }
            >
              <div class="upd-rows">
                <For each={listed().slice(0, SHOWN)} keyed={(p) => `${p.name}.${p.arch ?? ""}`}>
                  {(p) => (
                    <div class="upd-row pkg-row">
                      <span class="upd-pkg">
                        <span class="upd-name">
                          {p().name}
                          <Show when={results() && p().installed}>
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
                          <button class="btn btn-small btn-primary pkg-act" disabled={jobRunning() || !!planning()} onClick={() => ask("install", p())}>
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
