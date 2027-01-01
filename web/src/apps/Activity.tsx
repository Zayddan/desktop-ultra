import { createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { api, formatMemory, formatSize, type HistoryRange, type HistorySpan, type Process, type ProcSnapshot, type Temps } from "../api";
import { withAdmin } from "../admin";
import { session, uiPrefs } from "../state";
import AreaChart, { type Point } from "../ui/chart";
import TimeChart, { niceMax, type Series } from "../ui/timechart";
import { IconSearch, IconStop } from "../ui/icons";
import { menuOfSelected } from "../ui/focus";
import { confirmAction, openMenu, openMenuAt, toast, toastError } from "../ui/overlays";
import type { WinState } from "../wm/store";
import { Toolbar } from "../ui/frame";
import { editMenu, useMenus } from "../wm/menus";
import { locale, t } from "../i18n";

const HISTORY = 60; // samples kept (2 s apart = 2 minutes)
const PERIOD = 2000;

type Span = "live" | HistorySpan;

const SPANS: { id: Span; label: string }[] = [
  { id: "live", label: t("activity.live") },
  { id: "1h", label: t("activity.hour") },
  { id: "24h", label: t("activity.day") },
  { id: "7d", label: t("activity.week") },
];

type SortKey = "name" | "user" | "cpu" | "rss" | "threads" | "pid";

const COLUMNS: { key: SortKey; label: string; num?: boolean }[] = [
  { key: "name", label: t("activity.process") },
  { key: "user", label: t("activity.user") },
  { key: "cpu", label: "% CPU", num: true },
  { key: "rss", label: t("widgets.memory"), num: true },
  { key: "threads", label: t("activity.threads"), num: true },
  { key: "pid", label: "PID", num: true },
];

export default function Activity(props: { win: WinState }) {
  const [snap, setSnap] = createSignal<ProcSnapshot | null>(null);
  const [cpuHist, setCpuHist] = createSignal<Point[]>([]);
  const [memHist, setMemHist] = createSignal<Point[]>([]);
  const [all, setAll] = createSignal(false);
  const [query, setQuery] = createSignal("");
  const [sort, setSort] = createSignal<{ key: SortKey; desc: boolean }>({ key: "cpu", desc: true });
  const [selected, setSelected] = createSignal<number | null>(null);
  const [error, setError] = createSignal("");
  let inflight = false;
  const [span, setSpan] = createSignal<Span>("live");
  const [hist, setHist] = createSignal<HistoryRange | null>(null);
  const [histError, setHistError] = createSignal("");

  const [temps, setTemps] = createSignal<Temps | null>(null);
  const chips = () => {
    const x = temps();
    if (!x) return [];
    const out = x.gpus.map((g, i) => ({ label: x.gpus.length > 1 ? `GPU ${i + 1}` : "GPU", name: g.name, temp: g.temp }));
    return x.cpu == null ? out : [{ label: "CPU", name: "", temp: x.cpu }, ...out];
  };

  async function loadTemps() {
    try {
      setTemps(await api.temps());
    } catch {
      setTemps(null);
    }
  }

  async function loadHistory(sp = span()) {
    if (sp === "live") return;
    try {
      const h = await api.history(sp);
      if (span() === sp) {
        setHist(h);
        setHistError("");
      }
    } catch (e) {
      setHistError(e instanceof Error ? e.message : String(e));
    }
  }

  function chooseSpan(sp: Span) {
    if (sp === span()) return;
    setHist(null);
    setSpan(sp);
    loadHistory(sp);
  }

  async function sample(showAll: boolean) {
    if (inflight) return;
    inflight = true;
    try {
      const s = await api.processes(showAll);
      setSnap(s);
      setError("");
      const push = (h: Point[], v: number) => {
        const next = h.concat({ t: s.time, v });
        return next.length > HISTORY ? next.slice(next.length - HISTORY) : next;
      };
      setCpuHist((h) => push(h, s.cpu));
      setMemHist((h) => push(h, s.memUsed));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      inflight = false;
    }
  }

  onSettled(() => {
    sample(all());
    loadTemps();
    const heat = setInterval(() => {
      if (!props.win.minimized && span() === "live") loadTemps();
    }, 5000);
    const t = setInterval(() => {
      if (!props.win.minimized) sample(all());
    }, PERIOD);
    // the server adds a point every minute
    const h = setInterval(() => {
      if (!props.win.minimized) loadHistory();
    }, 60_000);
    return () => {
      clearInterval(t);
      clearInterval(heat);
      clearInterval(h);
    };
  });

  const rows = createMemo(() => {
    const s = snap();
    if (!s) return [];
    const q = query().trim().toLowerCase();
    const list = q
      ? s.processes.filter((p) => p.name.toLowerCase().includes(q) || p.command.toLowerCase().includes(q) || String(p.pid) === q || p.user.toLowerCase() === q)
      : s.processes.slice();
    const { key, desc } = sort();
    const dir = desc ? -1 : 1;
    list.sort((a, b) => {
      const va = a[key];
      const vb = b[key];
      const c = typeof va === "string" ? va.localeCompare(vb as string) : (va as number) - (vb as number);
      return c ? c * dir : a.pid - b.pid;
    });
    return list;
  });

  const selectedProc = () => rows().find((p) => p.pid === selected()) ?? null;
  const mine = (p: Process) => p.user === session()?.user.name;

  function setSortKey(key: SortKey) {
    setSort((s) => (s.key === key ? { key, desc: !s.desc } : { key, desc: key !== "name" && key !== "user" }));
  }

  async function send(p: Process, signal: string) {
    const verbs: Record<string, [string, string, string]> = {
      TERM: [t("activity.quit"), t("activity.quitTitle", { name: p.name }), t("activity.quitText")],
      KILL: [t("activity.forceQuit"), t("activity.forceQuitTitle", { name: p.name }), t("activity.forceQuitText")],
      STOP: [t("activity.suspend"), "", ""],
      CONT: [t("activity.resume"), "", ""],
    };
    const [verb, title, msg] = verbs[signal];
    if (title && !(await confirmAction(title, mine(p) ? msg : `${msg}\n${t("activity.othersProcess", { user: p.user })}`, verb, signal === "KILL"))) return;
    try {
      const ok = await withAdmin(() => api.signal(p.pid, signal).then(() => true));
      if (ok) {
        toast(`${verb}: ${p.name} (${p.pid})`);
        setTimeout(() => sample(all()), 400);
      }
    } catch (e) {
      toastError(e);
    }
  }

  function rowMenu(e: MouseEvent, p: Process) {
    setSelected(p.pid);
    openMenu(e, [
      { header: `${p.name} — PID ${p.pid}` },
      { label: t("activity.quit"), action: () => send(p, "TERM") },
      { label: t("activity.forceQuit"), danger: true, action: () => send(p, "KILL") },
      "separator",
      p.state === "T" ? { label: t("activity.resume"), action: () => send(p, "CONT") } : { label: t("activity.suspend"), action: () => send(p, "STOP") },
    ]);
  }

  let search: HTMLInputElement | undefined;
  const showMine = (v: boolean) => {
    setAll(!v);
    sample(!v);
  };

  useMenus(() => props.win, () => {
    const p = selectedProc();
    return [
      editMenu(() => search?.focus()),
      {
        label: t("menus.view"),
        items: () => [
          { label: t("activity.mine"), checked: !all(), action: () => showMine(true) },
          { label: t("activity.all"), checked: all(), action: () => showMine(false) },
          "separator",
          {
            label: t("activity.history"),
            submenu: SPANS.map((sp) => ({ label: sp.label, checked: span() === sp.id, action: () => chooseSpan(sp.id) })),
          },
          {
            label: t("files.sortBy"),
            submenu: COLUMNS.map((c) => ({ label: c.label, checked: sort().key === c.key, action: () => setSortKey(c.key) })),
          },
        ],
      },
      {
        label: t("activity.process"),
        items: () => [
          { label: t("activity.quitProcess"), disabled: !p, action: () => p && send(p, "TERM") },
          { label: t("activity.forceQuitProcess"), disabled: !p, danger: true, action: () => p && send(p, "KILL") },
          "separator",
          p?.state === "T"
            ? { label: t("activity.resumeProcess"), action: () => send(p, "CONT") }
            : { label: t("activity.suspendProcess"), disabled: !p, action: () => p && send(p, "STOP") },
        ],
      },
    ];
  });

  const procId = (p: { pid: number }) => `w${props.win.id}-p${p.pid}`;
  function onTableKey(e: KeyboardEvent) {
    if (e.target !== e.currentTarget) return;
    const list = rows();
    const at = list.findIndex((p) => p.pid === selected());
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: list.length - 1 }[e.key];
    if (to === undefined || !list.length) return;
    e.preventDefault();
    const next = list[Math.max(0, Math.min(list.length - 1, to))];
    setSelected(next.pid);
    document.getElementById(procId(next))?.scrollIntoView({ block: "nearest" });
  }

  const cpuNow = () => cpuHist().at(-1)?.v ?? 0;
  const memTotal = () => snap()?.memTotal || 1;

  return (
    <div class="activity">
      <Toolbar app="activity">
        <div class="segmented segmented-text">
          <button class={{ on: !all() }} aria-pressed={!all() ? "true" : "false"} onClick={() => showMine(true)}>{t("activity.mine")}</button>
          <button class={{ on: all() }} aria-pressed={all() ? "true" : "false"} onClick={() => showMine(false)}>{t("activity.all")}</button>
        </div>
        <button
          class="btn btn-small"
          disabled={!selectedProc()}
          onClick={(e) => {
            const p = selectedProc();
            if (!p) return;
            openMenuAt(e.currentTarget, [
              { label: t("activity.quit"), action: () => send(p, "TERM") },
              { label: t("activity.forceQuit"), danger: true, action: () => send(p, "KILL") },
            ]);
          }}
        >
          <IconStop size={11} /> {t("activity.endProcess")}
        </button>
        <label class="search-field" data-no-drag>
          <IconSearch size={13} />
          <input ref={search} data-bwignore="true" data-1p-ignore="true" data-lpignore="true" placeholder={t("menubar.searchLabel")} value={query()} onInput={(e) => setQuery(e.currentTarget.value)} spellcheck={false} />
        </label>
      </Toolbar>
      <div class="act-span">
        <div class="segmented segmented-text">
          <For each={SPANS}>
            {(sp) => (
              <button class={{ on: span() === sp.id }} aria-pressed={span() === sp.id ? "true" : "false"} onClick={() => chooseSpan(sp.id)}>
                {sp.label}
              </button>
            )}
          </For>
        </div>
        <span class="muted">
          <Show when={span() !== "live" && hist()?.since && hist()!.since > hist()!.from + hist()!.step}>{t("activity.keptSince", { time: sinceText(hist()!.since) })}</Show>
        </span>
        <Show when={span() === "live" && chips().length}>
          <span class="act-temps" role="group" aria-label={t("disks.temperature")}>
            <For each={chips()} keyed={(c) => c.label}>
              {(c) => (
                <span title={c().name || undefined}>
                  <span class="muted">{c().label}</span> <strong>{Math.round(c().temp)} °C</strong>
                </span>
              )}
            </For>
          </span>
        </Show>
      </div>
      <Show when={span() !== "live"}>
        <HistoryCharts range={hist()} error={histError()} />
      </Show>
      <div class="act-charts" hidden={span() !== "live"}>
        <section class="act-card">
          <header>
            <span class="act-title">CPU</span>
            <span class="act-value">{cpuNow().toFixed(0)}%</span>
          </header>
          <AreaChart
            points={cpuHist()}
            capacity={HISTORY}
            max={100}
            ticks={[50, 100]}
            format={(v) => `${v.toFixed(v < 10 && v > 0 ? 1 : 0)}%`}
            label={t("activity.cpuUsage")}
          />
          <footer class="muted">
            {snap()?.cpus ? t("activity.cores", { count: snap()!.cpus }) : "…"}
            <Show when={snap()?.load?.length}> · {t("activity.load", { loads: snap()!.load!.map((l) => l.toFixed(2)).join("  ") })}</Show>
          </footer>
        </section>
        <section class="act-card">
          <header>
            <span class="act-title">{t("widgets.memory")}</span>
            <span class="act-value">{formatMemory(snap()?.memUsed ?? 0)}</span>
          </header>
          <AreaChart
            points={memHist()}
            capacity={HISTORY}
            max={memTotal()}
            ticks={[memTotal() / 2, memTotal()]}
            format={(v) => formatMemory(v)}
            label={t("activity.memUsed")}
          />
          <footer class="muted">
            {t("activity.of", { total: formatMemory(snap()?.memTotal ?? 0) })}
            <Show when={snap()?.swapTotal}> · {t("activity.swap", { used: formatMemory(snap()!.swapUsed), total: formatMemory(snap()!.swapTotal) })}</Show>
          </footer>
        </section>
      </div>


      <div
        class="act-table"
        tabindex="0"
        data-focus-first
        role="grid"
        aria-label={t("apps.activity.name")}
        aria-activedescendant={selectedProc() ? procId(selectedProc()!) : undefined}
        onKeyDown={onTableKey}
        onContextMenu={(e) => menuOfSelected(e, ".selected")}
      >
        <div class="act-row act-head" role="row">
          <For each={COLUMNS}>
            {(c) => (
              <span role="columnheader" aria-sort={sort().key === c.key ? (sort().desc ? "descending" : "ascending") : "none"}>
                <button class={{ num: !!c.num }} onClick={() => setSortKey(c.key)}>
                  {c.label}
                  <Show when={sort().key === c.key}>
                    <span aria-hidden="true">{sort().desc ? "▾" : "▴"}</span>
                  </Show>
                </button>
              </span>
            )}
          </For>
        </div>
        <Show when={error()}>
          <div class="placeholder">{error()}</div>
        </Show>
        <For each={rows()} keyed={(p) => p.pid}>
          {(p) => (
            <div
              id={procId(p())}
              role="row"
              aria-selected={selected() === p().pid ? "true" : "false"}
              class={["act-row", { selected: selected() === p().pid, other: !mine(p()) }]}
              onClick={() => setSelected(p().pid)}
              onDblClick={() => send(p(), "TERM")}
              onContextMenu={(e) => rowMenu(e, p())}
              title={p().command || p().name}
            >
              <span class="act-name" role="gridcell">
                {p().name}
                <Show when={p().state === "T"}>
                  <span class="badge">{t("activity.suspended")}</span>
                </Show>
              </span>
              <span role="gridcell">{p().user}</span>
              <span role="gridcell" class="num">{p().cpu.toFixed(1)}</span>
              <span role="gridcell" class="num">{formatMemory(p().rss)}</span>
              <span role="gridcell" class="num">{p().threads}</span>
              <span role="gridcell" class="num muted">{p().pid}</span>
            </div>
          )}
        </For>
      </div>
      <div class="statusbar">
        <span>{t("activity.processes", { count: rows().length })}</span>
        <span>{t("activity.every2s")}</span>
      </div>
    </div>
  );
}

const sinceText = (t: number) =>
  new Intl.DateTimeFormat(locale(), { weekday: "short", month: "short", day: "numeric", hour: uiPrefs.clock24 ? "2-digit" : "numeric", minute: "2-digit", hourCycle: uiPrefs.clock24 ? "h23" : "h12" }).format(t);

const rate = (v: number) => t("units.perSecond", { size: formatSize(v) });

function HistoryCharts(props: { range: HistoryRange | null; error: string }) {
  const time = createMemo(() => {
    const r = props.range;
    const week = r ? r.to - r.from > 2 * 86400_000 : false;
    return new Intl.DateTimeFormat(locale(), {
      weekday: week ? "short" : undefined,
      month: week ? "short" : undefined,
      day: week ? "numeric" : undefined,
      hour: uiPrefs.clock24 ? "2-digit" : "numeric",
      minute: "2-digit",
      hourCycle: uiPrefs.clock24 ? "h23" : "h12",
    });
  });
  const col = (name: string) => props.range?.metrics.indexOf(name) ?? -1;
  const series = (name: string): Point[] => {
    const i = col(name);
    return i < 0 ? [] : (props.range?.points ?? []).map((p) => ({ t: p.t, v: p.avg[i] }));
  };
  const peak = (name: string) => {
    const i = col(name);
    let best: { v: number; t: number } | null = null;
    for (const p of props.range?.points ?? []) if (i >= 0 && (!best || p.max[i] > best.v)) best = { v: p.max[i], t: p.t };
    return best;
  };
  const average = (name: string) => {
    const pts = series(name);
    return pts.length ? pts.reduce((a, p) => a + p.v, 0) / pts.length : 0;
  };
  const peakText = (name: string, fmt: (v: number) => string) => {
    const p = peak(name);
    return p ? t("activity.peak", { value: fmt(p.v), time: time().format(p.t) }) : "";
  };

  return (
    <Show
      when={props.range}
      fallback={<div class="act-charts act-hist"><div class="placeholder">{props.error || t("common.loading")}</div></div>}
    >
      {(r) => (
        <Show
          when={r().points.length}
          fallback={<div class="act-charts act-hist"><div class="placeholder">{t("activity.firstPoints")}</div></div>}
        >
          <div class="act-charts act-hist">
            <section class="act-card">
              <header>
                <span class="act-title">CPU</span>
                <span class="act-value">{average("cpu").toFixed(0)}%<small> {t("activity.average")}</small></span>
              </header>
              <TimeChart from={r().from} to={r().to} step={r().step} series={[{ label: "CPU", points: series("cpu") }]} max={100} ticks={[50, 100]} format={(v) => `${v.toFixed(v < 10 && v > 0 ? 1 : 0)}%`} time={time()} label={t("activity.cpuHistory")} />
              <footer class="muted">{peakText("cpu", (v) => `${v.toFixed(0)}%`)}</footer>
            </section>
            <section class="act-card">
              <header>
                <span class="act-title">{t("widgets.memory")}</span>
                <span class="act-value">{formatMemory(average("mem"))}<small> {t("activity.average")}</small></span>
              </header>
              <TimeChart from={r().from} to={r().to} step={r().step} series={[{ label: t("widgets.memory"), points: series("mem") }]} max={r().memTotal || 1} ticks={[r().memTotal / 2, r().memTotal]} format={(v) => formatMemory(v)} time={time()} label={t("activity.memHistory")} />
              <footer class="muted">{peakText("mem", formatMemory)} · {t("activity.of", { total: formatMemory(r().memTotal) })}</footer>
            </section>
            <PairCard title={t("widgets.network")} r={r()} time={time()} a={[t("activity.received"), "netRx"]} b={[t("activity.sent"), "netTx"]} series={series} average={average} />
            <PairCard title={t("about.disk")} r={r()} time={time()} a={[t("activity.read"), "diskRead"]} b={[t("activity.written"), "diskWrite"]} series={series} average={average} />
          </div>
        </Show>
      )}
    </Show>
  );
}

function PairCard(props: {
  title: string;
  r: HistoryRange;
  time: Intl.DateTimeFormat;
  a: [string, string];
  b: [string, string];
  series: (name: string) => Point[];
  average: (name: string) => number;
}) {
  const data = createMemo((): Series[] => [
    { label: props.a[0], points: props.series(props.a[1]) },
    { label: props.b[0], points: props.series(props.b[1]) },
  ]);
  const max = createMemo(() => niceMax(Math.max(0, ...data().flatMap((s) => s.points.map((p) => p.v)))));
  return (
    <section class="act-card">
      <header>
        <span class="act-title">{props.title}</span>
      </header>
      <TimeChart from={props.r.from} to={props.r.to} step={props.r.step} series={data()} max={max()} ticks={[max() / 2, max()]} format={rate} time={props.time} label={t("activity.historyOf", { name: props.title })} />
      <footer class="muted act-keys">
        <span><i class="tc-key" />{props.a[0]} {rate(props.average(props.a[1]))}</span>
        <span><i class="tc-key second" />{props.b[0]} {rate(props.average(props.b[1]))}</span>
        <span>{t("activity.average")}</span>
      </footer>
    </section>
  );
}
