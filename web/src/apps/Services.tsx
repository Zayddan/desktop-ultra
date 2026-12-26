import { createEffect, createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { api, ApiError, formatSize, type Service, type ServiceDetail } from "../api";
import { adminUnlocked, withAdmin } from "../admin";
import JournalView from "../ui/journal";
import { IconPlay, IconPlus, IconRefresh, IconSearch, IconStop, IconWarning } from "../ui/icons";
import { confirmAction, openMenu, toast, toastError } from "../ui/overlays";
import type { WinState } from "../wm/store";
import { Sidebar, Toolbar } from "../ui/frame";
import { editMenu, useMenus } from "../wm/menus";
import { EditUnitSheet, NewUnitSheet } from "./UnitSheet";
import { session } from "../state";
import { t } from "../i18n";

type Filter = "active" | "all" | "failed";

export function stateTone(active: string) {
  if (active === "active") return "ok";
  if (active === "failed") return "err";
  if (active === "activating" || active === "deactivating" || active === "reloading") return "warn";
  return "off";
}

const short = (name: string) => name.replace(/\.service$/, "");

/** "Thu 2026-12-17 21:07:20 UTC" → Date (best effort). */
function parseTs(s: unknown): Date | null {
  if (typeof s !== "string" || !s) return null;
  const m = s.match(/(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(?: (\S+))?/);
  if (!m) return null;
  const d = new Date(`${m[1]}T${m[2]}${m[3] === "UTC" ? "Z" : ""}`);
  return isNaN(d.getTime()) ? null : d;
}

function ago(d: Date) {
  const s = Math.max(0, Math.round((Date.now() - d.getTime()) / 1000));
  if (s < 60) return t("services.agoS", { n: s });
  if (s < 3600) return t("services.agoM", { n: Math.floor(s / 60) });
  if (s < 86400) return t("services.agoHm", { h: Math.floor(s / 3600), m: Math.floor((s % 3600) / 60) });
  return t("services.agoD", { count: Math.floor(s / 86400) });
}

function formatNs(ns: number) {
  const s = ns / 1e9;
  if (s < 1) return `${Math.round(s * 1000)} ms`;
  if (s < 120) return `${s.toFixed(1)} s`;
  if (s < 7200) return `${Math.round(s / 60)} min`;
  return `${(s / 3600).toFixed(1)} h`;
}

const ACTION_DONE: Record<string, string> = {
  start: "services.started",
  stop: "services.stopped",
  restart: "services.restarted",
  reload: "services.reloaded",
  enable: "services.enabled",
  disable: "services.disabled",
  mask: "services.masked",
  unmask: "services.unmasked",
};

export default function Services(props: { win: WinState }) {
  const [services, setServices] = createSignal<Service[]>([]);
  const [error, setError] = createSignal("");
  const [query, setQuery] = createSignal("");
  const [filter, setFilter] = createSignal<Filter>("active");
  const [selected, setSelected] = createSignal<string | null>(null);
  const [detail, setDetail] = createSignal<ServiceDetail | null>(null);
  const [busy, setBusy] = createSignal<string | null>(null);
  const [tab, setTab] = createSignal<"overview" | "file">("overview");
  const [sheet, setSheet] = createSignal<"new" | "edit" | null>(null);
  let listEl: HTMLDivElement | undefined;

  async function loadList() {
    try {
      const r = await api.services();
      setServices(r.services);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function loadDetail(name: string) {
    try {
      const d = await api.service(name);
      if (selected() === name) setDetail(d);
    } catch (e) {
      if (selected() === name && !(e instanceof ApiError && e.status === 503)) toastError(e);
    }
  }

  // initial unit (opened from elsewhere) and list
  createEffect(
    () => props.win.props.unit as string | undefined,
    (unit) => {
      if (unit) {
        setFilter("all");
        select(unit);
      }
    }
  );

  onSettled(() => {
    loadList();
    const t = setInterval(() => {
      loadList();
      const s = selected();
      if (s) loadDetail(s);
    }, 4000);
    return () => clearInterval(t);
  });

  function select(name: string) {
    if (selected() === name) return;
    setSelected(name);
    setDetail(null);
    setTab("overview");
    loadDetail(name);
  }

  const visible = createMemo(() => {
    const q = query().trim().toLowerCase();
    const f = filter();
    return services().filter((s) => {
      if (f === "active" && s.active !== "active" && s.active !== "activating" && s.active !== "failed") return false;
      if (f === "failed" && s.active !== "failed") return false;
      return !q || s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q);
    });
  });

  const counts = createMemo(() => {
    const list = services();
    return {
      running: list.filter((s) => s.sub === "running").length,
      failed: list.filter((s) => s.active === "failed").length,
    };
  });

  async function act(action: string) {
    const name = selected();
    if (!name || busy()) return;
    if (action === "stop" || action === "mask") {
      const ok = await confirmAction(
        t(action === "stop" ? "services.stopTitle" : "services.maskTitle", { name: short(name) }),
        action === "stop"
          ? t("services.stopText")
          : t("services.maskText"),
        action === "stop" ? t("services.stop") : t("services.mask"),
        true
      );
      if (!ok) return;
    }
    setBusy(action);
    try {
      const d = await withAdmin(() => api.serviceAction(name, action));
      if (d) {
        if (selected() === name) setDetail(d);
        toast(t(ACTION_DONE[action] ?? "services.done", { name: short(name) }));
        loadList();
      }
    } catch (e) {
      toastError(e);
      loadDetail(name);
      loadList();
    } finally {
      setBusy(null);
    }
  }

  async function saved() {
    const name = selected();
    setSheet(null);
    if (!name) return;
    const running = isActive();
    await loadDetail(name);
    if (running && (await confirmAction(t("services.applyTitle", { name: short(name) }), t("services.applyText"), t("updates.restart")))) act("restart");
  }

  async function remove() {
    const name = selected();
    if (!name || !(await confirmAction(t("tasks.deleteTitle", { name: short(name) }), t("services.deleteText"), t("common.delete"), true))) return;
    setBusy("delete");
    try {
      if (await withAdmin(() => api.deleteUnit(name).then(() => true))) {
        toast(t("tasks.deleted", { name: short(name) }));
        setSelected(null);
        setDetail(null);
      }
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
      loadList();
    }
  }

  function onListKey(e: KeyboardEvent) {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const list = visible();
    if (!list.length) return;
    const i = list.findIndex((s) => s.name === selected());
    const next = e.key === "ArrowDown" ? Math.min(list.length - 1, i + 1) : Math.max(0, i - 1);
    select(list[next].name);
    queueMicrotask(() => {
      const row = listEl?.querySelector<HTMLElement>(".svc-row.selected");
      row?.scrollIntoView({ block: "nearest" });
      row?.focus({ preventScroll: true });
    });
  }

  function rowMenu(e: MouseEvent, s: Service) {
    select(s.name);
    const running = s.active === "active";
    openMenu(e, [
      { label: t("services.start"), disabled: running, action: () => act("start") },
      { label: t("services.stop"), disabled: !running, action: () => act("stop") },
      { label: t("updates.restart"), action: () => act("restart") },
      "separator",
      s.state === "enabled"
        ? { label: t("services.noBoot"), action: () => act("disable") }
        : { label: t("services.atBoot"), disabled: s.state !== "disabled", action: () => act("enable") },
    ]);
  }

  const enabledState = () => String(detail()?.UnitFileState ?? "");
  const canToggleBoot = () => enabledState() === "enabled" || enabledState() === "disabled";
  const isActive = () => detail()?.ActiveState === "active" || detail()?.ActiveState === "activating";
  const since = () => parseTs(isActive() ? detail()?.ActiveEnterTimestamp : detail()?.InactiveEnterTimestamp);

  let search: HTMLInputElement | undefined;
  useMenus(() => props.win, () => {
    const none = !detail() || !!busy();
    return [
      { label: t("menus.file"), items: () => [{ label: t("services.new"), action: () => setSheet("new") }] },
      editMenu(() => search?.focus()),
      {
        label: t("menus.view"),
        items: () => [
          { label: t("services.activeList"), checked: filter() === "active", action: () => setFilter("active") },
          { label: t("services.failedList"), checked: filter() === "failed", action: () => setFilter("failed") },
          { label: t("services.allList"), checked: filter() === "all", action: () => setFilter("all") },
          "separator",
          { label: t("services.overview"), checked: tab() === "overview", disabled: !detail(), action: () => setTab("overview") },
          { label: t("services.unitFile"), checked: tab() === "file", disabled: !detail()?.UnitFile, action: () => setTab("file") },
          "separator",
          { label: t("files.refresh"), action: () => (loadList(), selected() && loadDetail(selected()!)) },
        ],
      },
      {
        label: t("services.service"),
        items: () => [
          { label: t("services.start"), disabled: none || isActive() || enabledState() === "masked", action: () => act("start") },
          { label: t("services.stop"), disabled: none || !isActive(), action: () => act("stop") },
          { label: t("updates.restart"), disabled: none, action: () => act("restart") },
          "separator",
          { label: t("tasks.edit"), disabled: none || !detail()?.Editing, action: () => setSheet("edit") },
          { label: t("tasks.delete"), danger: true, disabled: none || detail()?.Editing !== "file", action: remove },
          "separator",
          { label: t("services.reload"), disabled: none || !isActive() || detail()?.CanReload !== "yes", action: () => act("reload") },
          "separator",
          enabledState() === "enabled"
            ? { label: t("services.noBoot"), disabled: none, action: () => act("disable") }
            : { label: t("services.atBoot"), disabled: none || !canToggleBoot(), action: () => act("enable") },
          enabledState() === "masked"
            ? { label: t("services.unmask"), disabled: none, action: () => act("unmask") }
            : { label: t("services.maskEllipsis"), disabled: none, danger: true, action: () => act("mask") },
        ],
      },
    ];
  });

  const info = createMemo(() => {
    const d = detail();
    if (!d) return [];
    const rows: [string, string][] = [];
    const add = (k: string, v: unknown) => v !== undefined && v !== "" && v !== 0 && rows.push([k, String(v)]);
    add(t("services.mainPid"), d.MainPID);
    if (typeof d.MemoryCurrent === "number") add(t("widgets.memory"), formatSize(d.MemoryCurrent));
    if (typeof d.CPUUsageNSec === "number") add(t("services.cpuTime"), formatNs(d.CPUUsageNSec));
    add(t("services.tasks"), d.TasksCurrent);
    add(t("services.type"), d.Type);
    add(t("services.runsAs"), d.User || "root");
    add(t("services.restartPolicy"), d.Restart);
    add(t("services.restarts"), d.NRestarts);
    add(t("services.unitFileRow"), d.FragmentPath);
    add(t("services.requires"), d.Requires);
    add(t("services.wantedBy"), d.WantedBy);
    add(t("services.docs"), d.Documentation);
    return rows;
  });

  return (
    <div class="services">
      <Sidebar
        app="services"
        class="svc-side"
        top={
          <>
          <label class="search-field svc-search" data-no-drag>
            <IconSearch size={13} />
            <input ref={search} data-bwignore="true" data-1p-ignore="true" data-lpignore="true" placeholder={t("services.search")} value={query()} onInput={(e) => setQuery(e.currentTarget.value)} spellcheck={false} />
          </label>
          <div class="segmented segmented-text">
            <button class={{ on: filter() === "active" }} aria-pressed={filter() === "active" ? "true" : "false"} onClick={() => setFilter("active")}>{t("services.active")}</button>
            <button class={{ on: filter() === "failed" }} aria-pressed={filter() === "failed" ? "true" : "false"} onClick={() => setFilter("failed")}>{t("services.failed")}</button>
            <button class={{ on: filter() === "all" }} aria-pressed={filter() === "all" ? "true" : "false"} onClick={() => setFilter("all")}>{t("services.all")}</button>
          </div>
          </>
        }
        foot={
          <>
            <span>{t("services.runningCount", { count: counts().running })}</span>
            <Show when={counts().failed}>
              <button class="link-danger" onClick={() => setFilter("failed")}>
                {t("services.failedCount", { count: counts().failed })}
              </button>
            </Show>
            <button class="btn btn-small" onClick={() => setSheet("new")}>
              <IconPlus size={12} /> {t("services.new")}
            </button>
          </>
        }
      >
        <div class="svc-list" ref={listEl} tabindex="0" data-focus-first role="group" aria-label={t("apps.services.name")} onKeyDown={onListKey}>
          <Show when={error()}>
            <div class="placeholder">{error()}</div>
          </Show>
          <For each={visible()} keyed={(s) => s.name}>
            {(s) => (
              <button
                class={["svc-row", { selected: selected() === s().name }]}
                aria-current={selected() === s().name ? "true" : undefined}
                onClick={() => select(s().name)}
                onContextMenu={(e) => rowMenu(e, s())}
              >
                <span class={["dot", stateTone(s().active)]} />
                <span class="svc-text">
                  <span class="svc-name">{short(s().name)}</span>
                  <span class="svc-desc">{s().description || "—"}</span>
                </span>
                <Show when={s().state === "enabled"}>
                  <span class="badge" title={t("services.startsAtBoot")}>{t("services.bootBadge")}</span>
                </Show>
              </button>
            )}
          </For>
          <Show when={!error() && services().length > 0 && !visible().length}>
            <div class="placeholder">{t("services.noMatch")}</div>
          </Show>
        </div>
      </Sidebar>

      <section class="svc-main app-main">
        <Show
          when={selected()}
          fallback={
            <>
              <Toolbar title="" />
              <div class="placeholder">{t("services.selectHint")}</div>
            </>
          }
        >
          {(name) => (
            <>
              <Toolbar title={short(name())} subtitle={String(detail()?.Description ?? "")}>
                <Show when={detail()}>
                  {(d) => (
                    <span class={["pill", stateTone(d().ActiveState)]}>
                      <span class={["dot", stateTone(d().ActiveState)]} />
                      {d().ActiveState === "active" ? (d().SubState === "running" ? t("services.running") : t("services.activeSub", { state: d().SubState })) : d().ActiveState === "failed" ? t("services.failed") : d().ActiveState === "inactive" ? t("services.stoppedState") : d().ActiveState}
                    </span>
                  )}
                </Show>
                <Show
                  when={isActive()}
                  fallback={
                    <button class="btn btn-primary" disabled={!!busy() || !detail() || enabledState() === "masked"} onClick={() => act("start")}>
                      <IconPlay size={13} /> {busy() === "start" ? t("services.starting") : t("services.start")}
                    </button>
                  }
                >
                  <button class="btn" disabled={!!busy()} onClick={() => act("stop")}>
                    <IconStop size={12} /> {busy() === "stop" ? t("services.stopping") : t("services.stop")}
                  </button>
                </Show>
                <button class="btn" disabled={!!busy() || !detail()} onClick={() => act("restart")}>
                  <IconRefresh size={14} /> {busy() === "restart" ? t("services.restarting") : t("updates.restart")}
                </button>
                <Show when={detail()?.CanReload === "yes" && isActive()}>
                  <button class="btn" disabled={!!busy()} onClick={() => act("reload")}>
                    {t("services.reload")}
                  </button>
                </Show>
              </Toolbar>

              <div class="svc-actions">
                <div class="segmented segmented-text">
                  <button class={{ on: tab() === "overview" }} aria-pressed={tab() === "overview" ? "true" : "false"} onClick={() => setTab("overview")}>{t("services.overview")}</button>
                  <button class={{ on: tab() === "file" }} aria-pressed={tab() === "file" ? "true" : "false"} onClick={() => setTab("file")} disabled={!detail()?.UnitFile}>{t("services.unitFile")}</button>
                </div>
                <Show when={detail()?.Editing}>
                  <button class="btn btn-small" disabled={!!busy()} onClick={() => setSheet("edit")}>{t("tasks.edit")}</button>
                </Show>
                <Show when={detail()?.Editing === "file"}>
                  <button class="btn btn-small" disabled={!!busy()} onClick={remove}>{t("tasks.delete")}</button>
                </Show>
                <span class="toolbar-spacer" />
                <Show
                  when={enabledState() !== "masked"}
                  fallback={
                    <button class="btn btn-small" disabled={!!busy()} onClick={() => act("unmask")}>
                      {t("services.unmask")}
                    </button>
                  }
                >
                  <label class={["boot-toggle", { disabled: !canToggleBoot() }]} title={canToggleBoot() ? "" : t("services.unitState", { state: enabledState() || "unknown" })}>
                    <span>{t("services.startAtBoot")}</span>
                    <button
                      class={["switch", { on: enabledState() === "enabled" }]}
                      role="switch"
                      aria-checked={enabledState() === "enabled" ? "true" : "false"}
                      disabled={!canToggleBoot() || !!busy()}
                      onClick={() => act(enabledState() === "enabled" ? "disable" : "enable")}
                    >
                      <span />
                    </button>
                  </label>
                </Show>
              </div>

              <Show when={detail()?.ActiveState === "failed"}>
                <div class="banner banner-err">
                  <IconWarning size={15} />
                  <span>
                    {detail()?.Result && detail()?.Result !== "success" ? t("services.failedWhy", { result: String(detail()?.Result) }) : t("services.failedText")}
                  </span>
                </div>
              </Show>
              <Show when={!adminUnlocked()}>
                <p class="svc-note muted">{t("services.adminNote")}</p>
              </Show>


              <Show
                when={tab() === "overview"}
                fallback={<pre class="unit-file">{String(detail()?.UnitFile ?? "") + (detail()?.Editing === "override" && detail()?.EditText ? `\n# ${t("services.yourChanges")}\n${detail()!.EditText}` : "")}</pre>}
              >
                <div class="svc-overview">
                  <dl class="kv">
                    <dt>{t("services.status")}</dt>
                    <dd>
                      {String(detail()?.ActiveState ?? "…")} ({String(detail()?.SubState ?? "")})
                      <Show when={since()}>{(d) => <span class="muted"> · {t("services.since", { ago: ago(d()) })}</span>}</Show>
                    </dd>
                    <dt>{t("services.atBootRow")}</dt>
                    <dd>{enabledState() || "—"}</dd>
                    <For each={info()} keyed={(r) => r[0]}>
                      {(r) => (
                        <>
                          <dt>{r()[0]}</dt>
                          <dd title={r()[1]}>{r()[1]}</dd>
                        </>
                      )}
                    </For>
                  </dl>
                  <div class="svc-log">
                    <div class="svc-log-title">{t("services.log")}</div>
                    <For each={[name()]} keyed={(n) => n}>
                      {(n) => <JournalView unit={n()} compact lines={150} />}
                    </For>
                  </div>
                </div>
              </Show>
            </>
          )}
        </Show>
      </section>

      <Show when={sheet() === "edit" && detail()}>
        {(d) => <EditUnitSheet detail={d()} onClose={() => setSheet(null)} onSaved={saved} />}
      </Show>
      <Show when={sheet() === "new"}>
        <NewUnitSheet
          me={session()?.user?.name ?? "root"}
          onClose={() => setSheet(null)}
          onSaved={(name) => {
            setSheet(null);
            setFilter("all");
            loadList();
            select(name);
          }}
        />
      </Show>
    </div>
  );
}
