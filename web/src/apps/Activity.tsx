import { createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { api, formatSize, type Process, type ProcSnapshot } from "../api";
import { withAdmin } from "../admin";
import { session } from "../state";
import AreaChart, { type Point } from "../ui/chart";
import { IconSearch, IconStop } from "../ui/icons";
import { confirmAction, openMenu, openMenuAt, toast, toastError } from "../ui/overlays";
import type { WinState } from "../wm/store";
import { Toolbar } from "../ui/frame";
import { editMenu, useMenus } from "../wm/menus";

const HISTORY = 60; // samples kept (2 s apart = 2 minutes)
const PERIOD = 2000;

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
    return () => clearInterval(t);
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
      <div class="act-charts">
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
