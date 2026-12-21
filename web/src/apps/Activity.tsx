import { createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { api, formatSize, type HistoryRange, type HistorySpan, type Process, type ProcSnapshot } from "../api";
import { withAdmin } from "../admin";
import { session, uiPrefs } from "../state";
import AreaChart, { type Point } from "../ui/chart";
import TimeChart, { niceMax, type Series } from "../ui/timechart";
import { IconSearch, IconStop } from "../ui/icons";
import { confirmAction, openMenu, openMenuAt, toast, toastError } from "../ui/overlays";
import type { WinState } from "../wm/store";
import { Toolbar } from "../ui/frame";
import { editMenu, useMenus } from "../wm/menus";

const HISTORY = 60; // samples kept (2 s apart = 2 minutes)
const PERIOD = 2000;

type Span = "live" | HistorySpan;

const SPANS: { id: Span; label: string }[] = [
  { id: "live", label: "Live" },
  { id: "1h", label: "1 Hour" },
  { id: "24h", label: "24 Hours" },
  { id: "7d", label: "7 Days" },
];

type SortKey = "name" | "user" | "cpu" | "rss" | "threads" | "pid";

const COLUMNS: { key: SortKey; label: string; num?: boolean }[] = [
  { key: "name", label: "Process" },
  { key: "user", label: "User" },
  { key: "cpu", label: "% CPU", num: true },
  { key: "rss", label: "Memory", num: true },
  { key: "threads", label: "Threads", num: true },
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
    const t = setInterval(() => {
      if (!props.win.minimized) sample(all());
    }, PERIOD);
    // the server adds a point every minute
    const h = setInterval(() => {
      if (!props.win.minimized) loadHistory();
    }, 60_000);
    return () => {
      clearInterval(t);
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
      TERM: ["Quit", `Quit “${p.name}”?`, "The process is asked to exit cleanly."],
      KILL: ["Force Quit", `Force quit “${p.name}”?`, "The process is killed immediately; unsaved work is lost."],
      STOP: ["Suspend", "", ""],
      CONT: ["Resume", "", ""],
    };
    const [verb, title, msg] = verbs[signal];
    if (title && !(await confirmAction(title, `${msg}${mine(p) ? "" : `\nIt belongs to ${p.user}: administrative access is needed.`}`, verb, signal === "KILL"))) return;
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
      { label: "Quit", action: () => send(p, "TERM") },
      { label: "Force Quit", danger: true, action: () => send(p, "KILL") },
      "separator",
      p.state === "T" ? { label: "Resume", action: () => send(p, "CONT") } : { label: "Suspend", action: () => send(p, "STOP") },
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
        label: "View",
        items: () => [
          { label: "My Processes", checked: !all(), action: () => showMine(true) },
          { label: "All Processes", checked: all(), action: () => showMine(false) },
          "separator",
          {
            label: "History",
            submenu: SPANS.map((sp) => ({ label: sp.label, checked: span() === sp.id, action: () => chooseSpan(sp.id) })),
          },
          {
            label: "Sort By",
            submenu: COLUMNS.map((c) => ({ label: c.label, checked: sort().key === c.key, action: () => setSortKey(c.key) })),
          },
        ],
      },
      {
        label: "Process",
        items: () => [
          { label: "Quit Process", disabled: !p, action: () => p && send(p, "TERM") },
          { label: "Force Quit Process", disabled: !p, danger: true, action: () => p && send(p, "KILL") },
          "separator",
          p?.state === "T"
            ? { label: "Resume Process", action: () => send(p, "CONT") }
            : { label: "Suspend Process", disabled: !p, action: () => p && send(p, "STOP") },
        ],
      },
    ];
  });

  const cpuNow = () => cpuHist().at(-1)?.v ?? 0;
  const memTotal = () => snap()?.memTotal || 1;

  return (
    <div class="activity">
      <Toolbar app="activity">
        <div class="segmented segmented-text">
          <button class={{ on: !all() }} onClick={() => showMine(true)}>My Processes</button>
          <button class={{ on: all() }} onClick={() => showMine(false)}>All Processes</button>
        </div>
        <button
          class="btn btn-small"
          disabled={!selectedProc()}
          onClick={(e) => {
            const p = selectedProc();
            if (!p) return;
            openMenuAt(e.currentTarget, [
              { label: "Quit", action: () => send(p, "TERM") },
              { label: "Force Quit", danger: true, action: () => send(p, "KILL") },
            ]);
          }}
        >
          <IconStop size={11} /> End Process
        </button>
        <label class="search-field" data-no-drag>
          <IconSearch size={13} />
          <input ref={search} data-bwignore="true" data-1p-ignore="true" data-lpignore="true" placeholder="Search" value={query()} onInput={(e) => setQuery(e.currentTarget.value)} spellcheck={false} />
        </label>
      </Toolbar>
      <div class="act-span">
        <div class="segmented segmented-text">
          <For each={SPANS}>
            {(sp) => (
              <button class={{ on: span() === sp.id }} onClick={() => chooseSpan(sp.id)}>
                {sp.label}
              </button>
            )}
          </For>
        </div>
        <span class="muted">
          <Show when={span() !== "live" && hist()?.since && hist()!.since > hist()!.from + hist()!.step}>Kept since {sinceText(hist()!.since)}</Show>
        </span>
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
            label="CPU usage"
          />
          <footer class="muted">
            {snap()?.cpus ?? "…"} cores
            <Show when={snap()?.load?.length}> · load {snap()!.load!.map((l) => l.toFixed(2)).join("  ")}</Show>
          </footer>
        </section>
        <section class="act-card">
          <header>
            <span class="act-title">Memory</span>
            <span class="act-value">{formatSize(snap()?.memUsed ?? 0)}</span>
          </header>
          <AreaChart
            points={memHist()}
            capacity={HISTORY}
            max={memTotal()}
            ticks={[memTotal() / 2, memTotal()]}
            format={(v) => formatSize(v)}
            label="Memory used"
          />
          <footer class="muted">
            of {formatSize(snap()?.memTotal ?? 0)}
            <Show when={snap()?.swapTotal}> · swap {formatSize(snap()!.swapUsed)} of {formatSize(snap()!.swapTotal)}</Show>
          </footer>
        </section>
      </div>


      <div class="act-table">
        <div class="act-row act-head">
          <For each={COLUMNS}>
            {(c) => (
              <button class={{ num: !!c.num }} onClick={() => setSortKey(c.key)}>
                {c.label}
                <Show when={sort().key === c.key}>
                  <span>{sort().desc ? "▾" : "▴"}</span>
                </Show>
              </button>
            )}
          </For>
        </div>
        <Show when={error()}>
          <div class="placeholder">{error()}</div>
        </Show>
        <For each={rows()} keyed={(p) => p.pid}>
          {(p) => (
            <div
              class={["act-row", { selected: selected() === p().pid, other: !mine(p()) }]}
              onClick={() => setSelected(p().pid)}
              onDblClick={() => send(p(), "TERM")}
              onContextMenu={(e) => rowMenu(e, p())}
              title={p().command || p().name}
            >
              <span class="act-name">
                {p().name}
                <Show when={p().state === "T"}>
                  <span class="badge">suspended</span>
                </Show>
              </span>
              <span>{p().user}</span>
              <span class="num">{p().cpu.toFixed(1)}</span>
              <span class="num">{formatSize(p().rss)}</span>
              <span class="num">{p().threads}</span>
              <span class="num muted">{p().pid}</span>
            </div>
          )}
        </For>
      </div>
      <div class="statusbar">
        <span>{rows().length} {rows().length === 1 ? "process" : "processes"}</span>
        <span>Updated every 2 seconds</span>
      </div>
    </div>
  );
}

const sinceText = (t: number) =>
  new Intl.DateTimeFormat("en", { weekday: "short", month: "short", day: "numeric", hour: uiPrefs.clock24 ? "2-digit" : "numeric", minute: "2-digit", hourCycle: uiPrefs.clock24 ? "h23" : "h12" }).format(t);

const rate = (v: number) => `${formatSize(v)}/s`;

function HistoryCharts(props: { range: HistoryRange | null; error: string }) {
  const time = createMemo(() => {
    const r = props.range;
    const week = r ? r.to - r.from > 2 * 86400_000 : false;
    return new Intl.DateTimeFormat("en", {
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
    return p ? `peak ${fmt(p.v)} at ${time().format(p.t)}` : "";
  };

  return (
    <Show
      when={props.range}
      fallback={<div class="act-charts act-hist"><div class="placeholder">{props.error || "Loading…"}</div></div>}
    >
      {(r) => (
        <Show
          when={r().points.length}
          fallback={<div class="act-charts act-hist"><div class="placeholder">The server keeps a point every minute: the first ones appear in a few minutes.</div></div>}
        >
          <div class="act-charts act-hist">
            <section class="act-card">
              <header>
                <span class="act-title">CPU</span>
                <span class="act-value">{average("cpu").toFixed(0)}%<small> average</small></span>
              </header>
              <TimeChart from={r().from} to={r().to} step={r().step} series={[{ label: "CPU", points: series("cpu") }]} max={100} ticks={[50, 100]} format={(v) => `${v.toFixed(v < 10 && v > 0 ? 1 : 0)}%`} time={time()} label="CPU usage history" />
              <footer class="muted">{peakText("cpu", (v) => `${v.toFixed(0)}%`)}</footer>
            </section>
            <section class="act-card">
              <header>
                <span class="act-title">Memory</span>
                <span class="act-value">{formatSize(average("mem"))}<small> average</small></span>
              </header>
              <TimeChart from={r().from} to={r().to} step={r().step} series={[{ label: "Memory", points: series("mem") }]} max={r().memTotal || 1} ticks={[r().memTotal / 2, r().memTotal]} format={(v) => formatSize(v)} time={time()} label="Memory used history" />
              <footer class="muted">{peakText("mem", formatSize)} · of {formatSize(r().memTotal)}</footer>
            </section>
            <PairCard title="Network" r={r()} time={time()} a={["Received", "netRx"]} b={["Sent", "netTx"]} series={series} average={average} />
            <PairCard title="Disk" r={r()} time={time()} a={["Read", "diskRead"]} b={["Written", "diskWrite"]} series={series} average={average} />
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
      <TimeChart from={props.r.from} to={props.r.to} step={props.r.step} series={data()} max={max()} ticks={[max() / 2, max()]} format={rate} time={props.time} label={`${props.title} history`} />
      <footer class="muted act-keys">
        <span><i class="tc-key" />{props.a[0]} {rate(props.average(props.a[1]))}</span>
        <span><i class="tc-key second" />{props.b[0]} {rate(props.average(props.b[1]))}</span>
        <span>average</span>
      </footer>
    </section>
  );
}
