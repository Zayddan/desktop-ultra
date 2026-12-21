import { createEffect, createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { api, ApiError, formatSize, type Service, type ServiceDetail } from "../api";
import { adminUnlocked, withAdmin } from "../admin";
import JournalView from "../ui/journal";
import { IconPlay, IconRefresh, IconSearch, IconStop, IconWarning } from "../ui/icons";
import { confirmAction, openMenu, toast, toastError } from "../ui/overlays";
import type { WinState } from "../wm/store";
import { Sidebar, Toolbar } from "../ui/frame";
import { editMenu, useMenus } from "../wm/menus";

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
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min ago`;
  return `${Math.floor(s / 86400)} days ago`;
}

function formatNs(ns: number) {
  const s = ns / 1e9;
  if (s < 1) return `${Math.round(s * 1000)} ms`;
  if (s < 120) return `${s.toFixed(1)} s`;
  if (s < 7200) return `${Math.round(s / 60)} min`;
  return `${(s / 3600).toFixed(1)} h`;
}

const ACTION_DONE: Record<string, string> = {
  start: "Started",
  stop: "Stopped",
  restart: "Restarted",
  reload: "Reloaded",
  enable: "Enabled at boot:",
  disable: "Disabled at boot:",
  mask: "Masked",
  unmask: "Unmasked",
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
        `${action === "stop" ? "Stop" : "Mask"} ${short(name)}?`,
        action === "stop"
          ? "Anything depending on this service may stop working."
          : "A masked service cannot be started at all, not even by other services.",
        action === "stop" ? "Stop" : "Mask",
        true
      );
      if (!ok) return;
    }
    setBusy(action);
    try {
      const d = await withAdmin(() => api.serviceAction(name, action));
      if (d) {
        if (selected() === name) setDetail(d);
        toast(`${ACTION_DONE[action] ?? "Done:"} ${short(name)}`);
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

  function onListKey(e: KeyboardEvent) {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const list = visible();
    if (!list.length) return;
    const i = list.findIndex((s) => s.name === selected());
    const next = e.key === "ArrowDown" ? Math.min(list.length - 1, i + 1) : Math.max(0, i - 1);
    select(list[next].name);
    queueMicrotask(() => listEl?.querySelector(".svc-row.selected")?.scrollIntoView({ block: "nearest" }));
  }

  function rowMenu(e: MouseEvent, s: Service) {
    select(s.name);
    const running = s.active === "active";
    openMenu(e, [
      { label: "Start", disabled: running, action: () => act("start") },
      { label: "Stop", disabled: !running, action: () => act("stop") },
      { label: "Restart", action: () => act("restart") },
      "separator",
      s.state === "enabled"
        ? { label: "Don't Start at Boot", action: () => act("disable") }
        : { label: "Start at Boot", disabled: s.state !== "disabled", action: () => act("enable") },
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
      editMenu(() => search?.focus()),
      {
        label: "View",
        items: () => [
          { label: "Active Services", checked: filter() === "active", action: () => setFilter("active") },
          { label: "Failed Services", checked: filter() === "failed", action: () => setFilter("failed") },
          { label: "All Services", checked: filter() === "all", action: () => setFilter("all") },
          "separator",
          { label: "Overview", checked: tab() === "overview", disabled: !detail(), action: () => setTab("overview") },
          { label: "Unit File", checked: tab() === "file", disabled: !detail()?.UnitFile, action: () => setTab("file") },
          "separator",
          { label: "Refresh", action: () => (loadList(), selected() && loadDetail(selected()!)) },
        ],
      },
      {
        label: "Service",
        items: () => [
          { label: "Start", disabled: none || isActive() || enabledState() === "masked", action: () => act("start") },
          { label: "Stop", disabled: none || !isActive(), action: () => act("stop") },
          { label: "Restart", disabled: none, action: () => act("restart") },
          { label: "Reload", disabled: none || !isActive() || detail()?.CanReload !== "yes", action: () => act("reload") },
          "separator",
          enabledState() === "enabled"
            ? { label: "Don't Start at Boot", disabled: none, action: () => act("disable") }
            : { label: "Start at Boot", disabled: none || !canToggleBoot(), action: () => act("enable") },
          enabledState() === "masked"
            ? { label: "Unmask", disabled: none, action: () => act("unmask") }
            : { label: "Mask…", disabled: none, danger: true, action: () => act("mask") },
        ],
      },
    ];
  });

  const info = createMemo(() => {
    const d = detail();
    if (!d) return [];
    const rows: [string, string][] = [];
    const add = (k: string, v: unknown) => v !== undefined && v !== "" && v !== 0 && rows.push([k, String(v)]);
    add("Main PID", d.MainPID);
    if (typeof d.MemoryCurrent === "number") add("Memory", formatSize(d.MemoryCurrent));
    if (typeof d.CPUUsageNSec === "number") add("CPU time", formatNs(d.CPUUsageNSec));
    add("Tasks", d.TasksCurrent);
    add("Type", d.Type);
    add("Runs as", d.User || "root");
    add("Restart policy", d.Restart);
    add("Restarts", d.NRestarts);
    add("Unit file", d.FragmentPath);
    add("Requires", d.Requires);
    add("Wanted by", d.WantedBy);
    add("Docs", d.Documentation);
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
            <input ref={search} data-bwignore="true" data-1p-ignore="true" data-lpignore="true" placeholder="Search services" value={query()} onInput={(e) => setQuery(e.currentTarget.value)} spellcheck={false} />
          </label>
          <div class="segmented segmented-text">
            <button class={{ on: filter() === "active" }} onClick={() => setFilter("active")}>Active</button>
            <button class={{ on: filter() === "failed" }} onClick={() => setFilter("failed")}>Failed</button>
            <button class={{ on: filter() === "all" }} onClick={() => setFilter("all")}>All</button>
          </div>
          </>
        }
        foot={
          <>
            <span>{counts().running} running</span>
            <Show when={counts().failed}>
              <button class="link-danger" onClick={() => setFilter("failed")}>
                {counts().failed} failed
              </button>
            </Show>
          </>
        }
      >
        <div class="svc-list" ref={listEl} tabindex="0" onKeyDown={onListKey}>
          <Show when={error()}>
            <div class="placeholder">{error()}</div>
          </Show>
          <For each={visible()} keyed={(s) => s.name}>
            {(s) => (
              <button
                class={["svc-row", { selected: selected() === s().name }]}
                onClick={() => select(s().name)}
                onContextMenu={(e) => rowMenu(e, s())}
              >
                <span class={["dot", stateTone(s().active)]} />
                <span class="svc-text">
                  <span class="svc-name">{short(s().name)}</span>
                  <span class="svc-desc">{s().description || "—"}</span>
                </span>
                <Show when={s().state === "enabled"}>
                  <span class="badge" title="Starts at boot">boot</span>
                </Show>
              </button>
            )}
          </For>
          <Show when={!error() && services().length > 0 && !visible().length}>
            <div class="placeholder">No matching services</div>
          </Show>
        </div>
      </Sidebar>

      <section class="svc-main app-main">
        <Show
          when={selected()}
          fallback={
            <>
              <Toolbar title="" />
              <div class="placeholder">Select a service to see its status and logs.</div>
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
                      {d().ActiveState === "active" ? (d().SubState === "running" ? "Running" : `Active (${d().SubState})`) : d().ActiveState === "failed" ? "Failed" : d().ActiveState === "inactive" ? "Stopped" : d().ActiveState}
                    </span>
                  )}
                </Show>
                <Show
                  when={isActive()}
                  fallback={
                    <button class="btn btn-primary" disabled={!!busy() || !detail() || enabledState() === "masked"} onClick={() => act("start")}>
                      <IconPlay size={13} /> {busy() === "start" ? "Starting…" : "Start"}
                    </button>
                  }
                >
                  <button class="btn" disabled={!!busy()} onClick={() => act("stop")}>
                    <IconStop size={12} /> {busy() === "stop" ? "Stopping…" : "Stop"}
                  </button>
                </Show>
                <button class="btn" disabled={!!busy() || !detail()} onClick={() => act("restart")}>
                  <IconRefresh size={14} /> {busy() === "restart" ? "Restarting…" : "Restart"}
                </button>
                <Show when={detail()?.CanReload === "yes" && isActive()}>
                  <button class="btn" disabled={!!busy()} onClick={() => act("reload")}>
                    Reload
                  </button>
                </Show>
              </Toolbar>

              <div class="svc-actions">
                <div class="segmented segmented-text">
                  <button class={{ on: tab() === "overview" }} onClick={() => setTab("overview")}>Overview</button>
                  <button class={{ on: tab() === "file" }} onClick={() => setTab("file")} disabled={!detail()?.UnitFile}>Unit File</button>
                </div>
                <span class="toolbar-spacer" />
                <Show
                  when={enabledState() !== "masked"}
                  fallback={
                    <button class="btn btn-small" disabled={!!busy()} onClick={() => act("unmask")}>
                      Unmask
                    </button>
                  }
                >
                  <label class={["boot-toggle", { disabled: !canToggleBoot() }]} title={canToggleBoot() ? "" : `Unit file state: ${enabledState() || "unknown"}`}>
                    <span>Start at boot</span>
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
                    This service failed{detail()?.Result && detail()?.Result !== "success" ? ` (${detail()?.Result})` : ""}. Its log below usually says why.
                  </span>
                </div>
              </Show>
              <Show when={!adminUnlocked()}>
                <p class="svc-note muted">Starting, stopping and boot settings ask for administrative access.</p>
              </Show>


              <Show
                when={tab() === "overview"}
                fallback={<pre class="unit-file">{String(detail()?.UnitFile ?? "")}</pre>}
              >
                <div class="svc-overview">
                  <dl class="kv">
                    <dt>Status</dt>
                    <dd>
                      {String(detail()?.ActiveState ?? "…")} ({String(detail()?.SubState ?? "")})
                      <Show when={since()}>{(d) => <span class="muted"> · since {ago(d())}</span>}</Show>
                    </dd>
                    <dt>At boot</dt>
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
                    <div class="svc-log-title">Log</div>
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
    </div>
  );
}
