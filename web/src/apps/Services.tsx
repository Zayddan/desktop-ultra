import { createEffect, createMemo, createSignal, For, onSettled, Show, untrack } from "solid-js";
import { api, ApiError, formatMemory, type Service, type ServiceDetail } from "../api";
import { withAdmin } from "../admin";
import JournalView from "../ui/journal";
import { IconList, IconPlay, IconPlus, IconStop, IconWarning } from "../ui/icons";
import { rowKeys } from "../ui/focus";
import { confirmAction, openMenu, toast, toastError, type MenuItem } from "../ui/overlays";
import { provideState, type WinState } from "../wm/store";
import { Sidebar, SideItem, SideTitle, Toolbar } from "../ui/frame";
import { SearchField } from "../ui/searchfield";
import { SidePane } from "../ui/sidepane";
import { editMenu, useMenus } from "../wm/menus";
import { EditUnitSheet, NewUnitSheet } from "./UnitSheet";
import { session } from "../state";
import { t } from "../i18n";

type Filter = "active" | "all" | "failed";
type Tab = "logs" | "details" | "file";

const VIEWS: Record<Filter, string> = {
  active: t("services.activeList"),
  failed: t("services.failedList"),
  all: t("services.allList"),
};

export function stateTone(active: string) {
  if (active === "active") return "ok";
  if (active === "failed") return "err";
  if (active === "activating" || active === "deactivating" || active === "reloading") return "warn";
  return "off";
}

function stateText(active: string, sub: string) {
  if (active === "active") return sub === "running" ? t("services.running") : t("services.activeSub", { state: sub });
  if (active === "failed") return t("services.failed");
  return active === "inactive" ? t("services.stoppedState") : active;
}

const isUp = (active?: string) => active === "active" || active === "activating";

const short = (name: string) => name.replace(/\.service$/, "");

const toDate = (ms: unknown) => (typeof ms === "number" ? new Date(ms) : null);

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
  const opened = untrack(() => props.win.props);
  const [filter, setFilter] = createSignal<Filter>(opened.view in VIEWS ? opened.view : opened.unit ? "all" : "active");
  const [selected, setSelected] = createSignal<string | null>(null);
  const [detail, setDetail] = createSignal<ServiceDetail | null>(null);
  const [busy, setBusy] = createSignal<string | null>(null);
  const [tab, setTab] = createSignal<Tab>("logs");
  const [sheet, setSheet] = createSignal<"new" | "edit" | null>(null);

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

  createEffect(
    () => props.win.id,
    (id) => provideState(id, () => ({ view: filter(), unit: selected() ?? undefined }))
  );
  // a service to show, asked by another app
  createEffect(
    () => ({ unit: props.win.props.unit as string | undefined, asked: props.win.asked }),
    ({ unit, asked }) => {
      if (!unit) return;
      if (asked) {
        setFilter("all");
        setQuery("");
      }
      select(unit);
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

  function select(name: string | null) {
    if (selected() === name) return;
    setSelected(name);
    setDetail(null);
    if (tab() === "file") setTab("details");
    if (name) loadDetail(name);
  }

  const visible = createMemo(() => {
    const q = query().trim().toLowerCase();
    const f = filter();
    return services().filter((s) => {
      if (f === "active" && !isUp(s.active)) return false;
      if (f === "failed" && s.active !== "failed") return false;
      return !q || s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q);
    });
  });

  const counts = createMemo(() => {
    const list = services();
    return {
      running: list.filter((s) => s.sub === "running").length,
      active: list.filter((s) => isUp(s.active)).length,
      failed: list.filter((s) => s.active === "failed").length,
    };
  });

  async function act(action: string, name = selected()) {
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
      if (selected() === name) loadDetail(name);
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

  const menu = (s: Service): MenuItem[] => [
    ...(isUp(s.active)
      ? [
          { label: t("services.stop"), disabled: !!busy(), action: () => act("stop", s.name) },
          { label: t("updates.restart"), disabled: !!busy(), action: () => act("restart", s.name) },
        ]
      : [{ label: t("services.start"), disabled: !!busy() || s.state === "masked", action: () => act("start", s.name) }]),
    s.state === "enabled"
      ? { label: t("services.noBoot"), disabled: !!busy(), action: () => act("disable", s.name) }
      : { label: t("services.atBoot"), disabled: !!busy() || s.state !== "disabled", action: () => act("enable", s.name) },
    "separator",
    {
      label: t("ctr.showLogs"),
      action: () => {
        select(s.name);
        setTab("logs");
      },
    },
  ];

  const enabledState = () => String(detail()?.UnitFileState ?? "");
  const canToggleBoot = () => enabledState() === "enabled" || enabledState() === "disabled";
  const isActive = () => isUp(detail()?.ActiveState);
  const since = () => toDate(isActive() ? detail()?.ActiveEnterTimestamp : detail()?.InactiveEnterTimestamp);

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
          { label: t("apps.logs.name"), checked: tab() === "logs", disabled: !detail(), action: () => setTab("logs") },
          { label: t("ctr.details"), checked: tab() === "details", disabled: !detail(), action: () => setTab("details") },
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
    add(t("services.description"), d.Description);
    add(t("services.status"), `${d.ActiveState} (${d.SubState})`);
    add(t("services.atBootRow"), d.UnitFileState);
    add(t("services.mainPid"), d.MainPID);
    if (typeof d.MemoryCurrent === "number") add(t("widgets.memory"), formatMemory(d.MemoryCurrent));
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
      <Sidebar app="services">
        <SideTitle>{t("apps.services.name")}</SideTitle>
        <SideItem icon={<IconPlay size={16} />} label={VIEWS.active} count={counts().active || undefined} current={filter() === "active"} onClick={() => setFilter("active")} />
        <SideItem icon={<IconWarning size={16} />} label={VIEWS.failed} count={counts().failed || undefined} alert={counts().failed > 0} current={filter() === "failed"} onClick={() => setFilter("failed")} />
        <SideItem icon={<IconList size={16} />} label={VIEWS.all} count={services().length || undefined} current={filter() === "all"} onClick={() => setFilter("all")} />
      </Sidebar>

      <section class="app-main">
        <Toolbar title={VIEWS[filter()]} subtitle={services().length ? t("services.runningCount", { count: counts().running }) : t("common.loading")}>
          <button class="btn btn-primary" onClick={() => setSheet("new")}>
            <IconPlus size={13} /> {t("services.new")}
          </button>
          <SearchField ref={(el) => (search = el)} value={query()} onInput={setQuery} placeholder={t("services.search")} />
        </Toolbar>
        <div class={["ctr-split", { "has-pane": !!selected() }]}>
          <div class="ctr-list" onKeyDown={rowKeys}>
            <Show when={error()}>
              <div class="placeholder">{error()}</div>
            </Show>
            <Show when={!error() && services().length > 0 && !visible().length}>
              <div class="placeholder">{query() || filter() !== "failed" ? t("services.noMatch") : t("services.noFailed")}</div>
            </Show>
            <Show when={visible().length}>
              <div class="upd-rows">
                <For each={visible()} keyed={(s) => s.name}>
                  {(s) => (
                    <div
                      data-row
                      data-unit={s().name}
                      tabindex="0"
                      role="group"
                      aria-label={`${short(s().name)}, ${stateText(s().active, s().sub)}`}
                      class={["ctr-row", { selected: selected() === s().name }]}
                      onClick={() => select(selected() === s().name ? null : s().name)}
                      onContextMenu={(e) => openMenu(e, menu(s()))}
                    >
                      <span class={["ctr-dot", stateTone(s().active)]} />
                      <span class="ctr-name">
                        <strong>{short(s().name)}</strong>
                        <span class="svc-desc">{s().description || "—"}</span>
                      </span>
                      <Show when={s().state === "enabled"}>
                        <span class="badge" title={t("services.startsAtBoot")}>{t("services.bootBadge")}</span>
                      </Show>
                      <span class="ctr-status muted">{stateText(s().active, s().sub)}</span>
                      <span class="ctr-acts" onClick={(e) => e.stopPropagation()}>
                        <Show
                          when={isUp(s().active)}
                          fallback={
                            <button class="icon-btn" title={t("services.start")} disabled={!!busy() || s().state === "masked"} onClick={() => act("start", s().name)}>
                              <IconPlay size={13} />
                            </button>
                          }
                        >
                          <button class="icon-btn" title={t("services.stop")} disabled={!!busy()} onClick={() => act("stop", s().name)}>
                            <IconStop size={13} />
                          </button>
                        </Show>
                        <button class="icon-btn" title={t("users.more")} onClick={(e) => openMenu(e, menu(s()))}>
                          ⋯
                        </button>
                      </span>
                    </div>
                  )}
                </For>
              </div>
            </Show>
          </div>
          <Show when={selected()}>
            {(name) => (
              <SidePane widthKey="services.paneWidth" class="svc-pane" label={short(name())}>
                <header class="ctr-pane-head">
                  <span class={["ctr-dot", stateTone(detail()?.ActiveState ?? "")]} />
                  <div class="ctr-pane-title">
                    <h3>{short(name())}</h3>
                    <p class="muted">
                      {detail() ? stateText(detail()!.ActiveState, detail()!.SubState) : t("common.loading")}
                      <Show when={since()}>{(d) => <> · {t("services.since", { ago: ago(d()) })}</>}</Show>
                    </p>
                  </div>
                  <button class="icon-btn" title={t("common.close")} onClick={() => select(null)}>
                    ✕
                  </button>
                </header>
                <div class="ctr-pane-acts">
                  <Show
                    when={isActive()}
                    fallback={
                      <button class="btn btn-small" disabled={!!busy() || !detail() || enabledState() === "masked"} onClick={() => act("start")}>
                        {busy() === "start" ? t("services.starting") : t("services.start")}
                      </button>
                    }
                  >
                    <button class="btn btn-small" disabled={!!busy()} onClick={() => act("stop")}>
                      {busy() === "stop" ? t("services.stopping") : t("services.stop")}
                    </button>
                  </Show>
                  <button class="btn btn-small" disabled={!!busy() || !detail() || enabledState() === "masked"} onClick={() => act("restart")}>
                    {busy() === "restart" ? t("services.restarting") : t("updates.restart")}
                  </button>
                  <Show when={detail()?.CanReload === "yes" && isActive()}>
                    <button class="btn btn-small" disabled={!!busy()} onClick={() => act("reload")}>
                      {t("services.reload")}
                    </button>
                  </Show>
                  <Show when={detail()?.Editing}>
                    <button class="btn btn-small" disabled={!!busy()} onClick={() => setSheet("edit")}>{t("tasks.edit")}</button>
                  </Show>
                  <Show when={detail()?.Editing === "file"}>
                    <button class="btn btn-small ctr-remove" disabled={!!busy()} onClick={remove}>{t("tasks.delete")}</button>
                  </Show>
                  <Show
                    when={enabledState() !== "masked"}
                    fallback={
                      <button class="btn btn-small" disabled={!!busy()} onClick={() => act("unmask")}>
                        {t("services.unmask")}
                      </button>
                    }
                  >
                    <label class={["boot-toggle", "svc-boot", { disabled: !canToggleBoot() }]} title={canToggleBoot() ? "" : t("services.unitState", { state: enabledState() || "unknown" })}>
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
                <div class="ctr-pane-tabs">
                  <div class="segmented segmented-text">
                    <button class={{ on: tab() === "logs" }} aria-pressed={tab() === "logs" ? "true" : "false"} onClick={() => setTab("logs")}>{t("apps.logs.name")}</button>
                    <button class={{ on: tab() === "details" }} aria-pressed={tab() === "details" ? "true" : "false"} onClick={() => setTab("details")}>{t("ctr.details")}</button>
                    <button class={{ on: tab() === "file" }} aria-pressed={tab() === "file" ? "true" : "false"} onClick={() => setTab("file")} disabled={!detail()?.UnitFile}>{t("services.unitFile")}</button>
                  </div>
                </div>
                <Show when={tab() === "logs"}>
                  <div class="svc-log">
                    <For each={[name()]} keyed={(n) => n}>
                      {(n) => <JournalView unit={n()} compact lines={150} />}
                    </For>
                  </div>
                </Show>
                <Show when={tab() === "details"}>
                  <div class="ctr-details">
                    <section>
                      <For each={info()} keyed={(r) => r[0]}>
                        {(r) => (
                          <div class="ctr-kv">
                            <span class="muted">{r()[0]}</span>
                            <span>{r()[1]}</span>
                          </div>
                        )}
                      </For>
                    </section>
                  </div>
                </Show>
                <Show when={tab() === "file"}>
                  <pre class="unit-file">{String(detail()?.UnitFile ?? "") + (detail()?.Editing === "override" && detail()?.EditText ? `\n# ${t("services.yourChanges")}\n${detail()!.EditText}` : "")}</pre>
                </Show>
              </SidePane>
            )}
          </Show>
        </div>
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
