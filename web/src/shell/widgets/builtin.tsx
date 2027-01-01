// The desktop's own widgets. Each belongs to an app (System to Activity,
// Storage to Disks…): the gallery lists them under it, a click opens it,
// and hiding the app hides them.
import { createEffect, createMemo, createSignal, For, onSettled, Show, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import { api, formatMemory, formatSize, type Container, type ContainerStats, type Filesystem, type ProcSnapshot, type Service } from "../../api";
import { requestAdmin } from "../../admin";
import { dockerStatus } from "../../apps/ctrstatus";
import { launch } from "../../apps/registry";
import { session, uiPrefs, weekStartDay } from "../../state";
import type { MenuItem } from "../../ui/overlays";
import { editingWidgets, type WidgetInst, type WidgetSize } from "../../widgets";
import { locale, t } from "../../i18n";

export interface WidgetProps {
  inst: WidgetInst;
  size: WidgetSize;
  /** shown in the gallery: no editing */
  preview?: boolean;
  setConfig: (c: Record<string, unknown>) => void;
}

export interface BuiltinWidget {
  kind: string;
  name: string;
  description: string;
  sizes: WidgetSize[];
  /** the app it belongs to: an app key ("activity"), or "datetime" */
  source: string;
  /** what a click on it does */
  open?: (inst: WidgetInst) => void;
  render: (p: WidgetProps) => JSX.Element;
  /** extra items for its context menu */
  menu?: (inst: WidgetInst, setConfig: (c: Record<string, unknown>) => void) => MenuItem[];
  /** its card has its own background (the note) */
  tinted?: (inst: WidgetInst) => string | undefined;
}

// ---------- shared live data: one poll for all widgets showing it ----------

function shared<T>(start: (set: (v: T) => void) => () => void, init: T) {
  const [box, setBox] = createSignal<{ v: T }>({ v: init });
  let users = 0;
  let stop: (() => void) | null = null;
  return () => {
    onSettled(() => {
      if (users++ === 0) stop = start((v) => setBox({ v }));
      return () => {
        if (--users === 0) {
          stop?.();
          stop = null;
        }
      };
    });
    return () => box().v;
  };
}

function poll<T>(load: () => Promise<T>, ms: number, started?: (refresh: () => void) => void) {
  return shared<T | undefined>((set) => {
    let alive = true;
    let busy = false;
    const tick = async () => {
      if (busy || document.visibilityState !== "visible") return;
      busy = true;
      try {
        const v = await load();
        if (alive) set(v);
      } catch {
        /* keep the last value */
      } finally {
        busy = false;
      }
    };
    tick();
    started?.(tick);
    const t = setInterval(tick, ms);
    const onVisible = () => document.visibilityState === "visible" && tick();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, undefined);
}

const useNow = shared<Date>((set) => {
  const t = setInterval(() => set(new Date()), 1000);
  return () => clearInterval(t);
}, new Date());

const HISTORY = 40;
const push = (h: number[], v: number) => (h.length >= HISTORY ? [...h.slice(h.length - HISTORY + 1), v] : [...h, v]);

let cpuHist: number[] = [];
const useSystem = poll(async () => {
  const s: ProcSnapshot = await api.processes(false);
  cpuHist = push(cpuHist, s.cpu);
  return { cpu: s.cpu, memUsed: s.memUsed, memTotal: s.memTotal, load: s.load, cpus: s.cpus, hist: cpuHist };
}, 3000);

let lastNet: { t: number; rx: number; tx: number } | null = null;
let rxHist: number[] = [];
let txHist: number[] = [];
const useNetwork = poll(async () => {
  const d = await api.network();
  const ifs = d.info.interfaces.filter((i) => i.kind !== "loopback" && i.name !== "lo");
  const rx = ifs.reduce((a, i) => a + i.rxBytes, 0);
  const tx = ifs.reduce((a, i) => a + i.txBytes, 0);
  const now = performance.now();
  let rate: { rx: number; tx: number } | null = null;
  if (lastNet && now > lastNet.t) {
    const dt = (now - lastNet.t) / 1000;
    rate = { rx: Math.max(0, (rx - lastNet.rx) / dt), tx: Math.max(0, (tx - lastNet.tx) / dt) };
    rxHist = push(rxHist, rate.rx);
    txHist = push(txHist, rate.tx);
  }
  lastNet = { t: now, rx, tx };
  const addr = ifs.flatMap((i) => i.addrs).find((a) => /^\d+\.\d+\.\d+\.\d+/.test(a));
  return { rate, rxHist, txHist, addr: addr?.split("/")[0] ?? "" };
}, 3000);

const SKIP_FS = new Set(["tmpfs", "devtmpfs", "squashfs", "efivarfs", "ramfs", "overlay", "nsfs"]);
const useDisks = poll(async () => {
  const d = await api.disks();
  const seen = new Set<string>();
  const list = d.filesystems.filter((f) => {
    if (f.size <= 0 || SKIP_FS.has(f.type) || seen.has(f.device)) return false;
    seen.add(f.device);
    return true;
  });
  // the container's root is an overlay: keep "/" anyway
  const root = d.filesystems.find((f) => f.mount === "/");
  if (root && !list.includes(root)) list.unshift(root);
  return list.sort((a, b) => (a.mount === "/" ? -1 : b.mount === "/" ? 1 : a.mount.localeCompare(b.mount)));
}, 60000);

const useServices = poll(async () => (await api.services()).services, 20000);

const pct = (v: number) => `${Math.round(v)}%`;
/** a single container often uses less than 1% of the server */
const finePct = (v: number) => `${v < 10 ? v.toFixed(1) : Math.round(v)}%`;
const shortSize = (n: number) => (n < 1000 ? t("units.b", { n: Math.round(n) }) : formatSize(n));
const shortMemory = (n: number) => (n < 1024 ? t("units.b", { n: Math.round(n) }) : formatMemory(n));
const rate = (n: number) => t("units.perSecond", { size: shortSize(n) });

/** a ring from 0 to 1 */
function Ring(props: { value: number; size: number; label: string; text: string }) {
  const r = 42;
  const c = 2 * Math.PI * r;
  const v = () => Math.max(0, Math.min(1, props.value || 0));
  return (
    <div class="wg-ring" style={{ width: `${props.size}px` }}>
      <svg viewBox="0 0 100 100" width={props.size} height={props.size}>
        <circle cx="50" cy="50" r={r} class="wg-ring-track" />
        <circle
          cx="50"
          cy="50"
          r={r}
          class={["wg-ring-bar", { high: v() > 0.85 }]}
          stroke-dasharray={`${c * v()} ${c}`}
          transform="rotate(-90 50 50)"
        />
        <text x="50" y="57" text-anchor="middle" class="wg-ring-text">
          {props.text}
        </text>
      </svg>
      <span class="wg-ring-label">{props.label}</span>
    </div>
  );
}

/** a filled line chart of the last values */
function Spark(props: { values: number[]; max?: number; class?: string }) {
  const d = createMemo(() => {
    const v = props.values;
    if (v.length < 2) return { line: "", area: "" };
    const max = props.max ?? Math.max(1, ...v) * 1.15;
    const pts = v.map((y, i) => [((HISTORY - v.length + i) / (HISTORY - 1)) * 100, 30 - (Math.min(y, max) / max) * 28]);
    const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(2)} ${y.toFixed(2)}`).join("");
    return { line, area: `${line}L100 30L${pts[0][0].toFixed(2)} 30Z` };
  });
  return (
    <svg class={["wg-spark", props.class]} viewBox="0 0 100 30" preserveAspectRatio="none">
      <path d={d().area} class="wg-spark-area" />
      <path d={d().line} class="wg-spark-line" vector-effect="non-scaling-stroke" />
    </svg>
  );
}

function Bar(props: { value: number }) {
  const v = () => Math.max(0, Math.min(1, props.value || 0));
  return (
    <div class="wg-bar">
      <div class={["wg-bar-fill", { high: v() > 0.85 }]} style={{ width: `${v() * 100}%` }} />
    </div>
  );
}

const Waiting = () => <div class="wg-wait">…</div>;

const timeText = (d: Date) => d.toLocaleTimeString(locale(), { hour: uiPrefs.clock24 ? "2-digit" : "numeric", minute: "2-digit", hour12: !uiPrefs.clock24 });

function Clock(p: WidgetProps) {
  const now = useNow();
  const hand = (deg: number) => `rotate(${deg} 50 50)`;
  const angles = () => {
    const d = now();
    const s = d.getSeconds();
    const m = d.getMinutes() + s / 60;
    const h = (d.getHours() % 12) + m / 60;
    return { h: h * 30, m: m * 6, s: s * 6 };
  };
  return (
    <Show
      when={p.size === "small"}
      fallback={
        <div class="wg-pad wg-clock-digital">
          <div class="wg-title">{session()?.hostname ?? t("widgets.clock")}</div>
          <div class="wg-time">
            {timeText(now()).replace(/\s?[AP]M$/, "")}
            <Show when={!uiPrefs.clock24}>
              <span class="wg-ampm">{now().getHours() < 12 ? "AM" : "PM"}</span>
            </Show>
          </div>
          <div class="wg-sub">{now().toLocaleDateString(locale(), { weekday: "long", month: "long", day: "numeric" })}</div>
        </div>
      }
    >
      <div class="wg-clock">
        <svg viewBox="0 0 100 100">
          <circle cx="50" cy="50" r="47" class="wg-clock-face" />
          <For each={Array.from({ length: 12 }, (_, i) => i)}>
            {(i) => <line x1="50" y1="8" x2="50" y2={i % 3 === 0 ? "15" : "12"} class={["wg-clock-tick", { major: i % 3 === 0 }]} transform={hand(i * 30)} />}
          </For>
          <line x1="50" y1="50" x2="50" y2="27" class="wg-clock-h" transform={hand(angles().h)} />
          <line x1="50" y1="50" x2="50" y2="15" class="wg-clock-m" transform={hand(angles().m)} />
          <line x1="50" y1="58" x2="50" y2="12" class="wg-clock-s" transform={hand(angles().s)} />
          <circle cx="50" cy="50" r="2.6" class="wg-clock-pin" />
        </svg>
      </div>
    </Show>
  );
}

function Month(props: { now: Date; big?: boolean }) {
  const days = () => {
    const y = props.now.getFullYear();
    const m = props.now.getMonth();
    const lead = (new Date(y, m, 1).getDay() - weekStartDay() + 7) % 7;
    const count = new Date(y, m + 1, 0).getDate();
    return [...Array.from({ length: lead }, () => 0), ...Array.from({ length: count }, (_, i) => i + 1)];
  };
  const names = () => {
    const all = ["S", "M", "T", "W", "T", "F", "S"];
    const start = weekStartDay();
    return [...all.slice(start), ...all.slice(0, start)];
  };
  return (
    <div class={["wg-month", { big: props.big }]}>
      <div class="wg-month-name">{props.now.toLocaleDateString(locale(), { month: "long" }).toUpperCase()}</div>
      <div class="wg-month-grid">
        <For each={names()}>{(d) => <span class="wg-month-dow">{d}</span>}</For>
        <For each={days()}>{(d) => <span class={["wg-month-day", { today: d === props.now.getDate() }]}>{d || ""}</span>}</For>
      </div>
    </div>
  );
}

function Calendar(p: WidgetProps) {
  const now = useNow();
  const day = () => (
    <div class="wg-day">
      <div class="wg-day-dow">{now().toLocaleDateString(locale(), { weekday: "long" }).toUpperCase()}</div>
      <div class="wg-day-num">{now().getDate()}</div>
      <div class="wg-sub">{now().toLocaleDateString(locale(), { month: "long", year: "numeric" })}</div>
    </div>
  );
  return (
    <div class={["wg-pad", "wg-calendar", p.size]}>
      <Show when={p.size !== "large"} fallback={<Month now={now()} big />}>
        {day()}
        <Show when={p.size === "medium"}>
          <Month now={now()} />
        </Show>
      </Show>
    </div>
  );
}

function System(p: WidgetProps) {
  const sys = useSystem();
  return (
    <Show when={sys()} fallback={<Waiting />}>
      {(s) => (
        <Show
          when={p.size === "small"}
          fallback={
            <div class="wg-pad wg-system">
              <div class="wg-row">
                <div class="wg-title">CPU</div>
                <div class="wg-value">{pct(s().cpu)}</div>
              </div>
              <Spark values={s().hist} max={100} />
              <div class="wg-row">
                <div class="wg-title">{t("widgets.memory")}</div>
                <div class="wg-sub">
                  {t("widgets.of", { used: shortMemory(s().memUsed), total: shortMemory(s().memTotal) })}
                </div>
              </div>
              <Bar value={s().memUsed / s().memTotal} />
              <div class="wg-sub wg-foot">
                {t("widgets.load", { load: (s().load ?? []).map((l) => l.toFixed(2)).join("  ") || "—" })} · {t("widgets.cores", { count: s().cpus })}
              </div>
            </div>
          }
        >
          <div class="wg-pad wg-system-small">
            <div class="wg-title">{t("widgets.system")}</div>
            <div class="wg-rings">
              <Ring value={s().cpu / 100} size={58} label="CPU" text={pct(s().cpu)} />
              <Ring value={s().memUsed / s().memTotal} size={58} label={t("widgets.memory")} text={pct((s().memUsed / s().memTotal) * 100)} />
            </div>
          </div>
        </Show>
      )}
    </Show>
  );
}

const fsName = (f: Filesystem) => (f.mount === "/" ? t("widgets.system") : f.mount.split("/").pop() || f.mount);

function Storage(p: WidgetProps) {
  const disks = useDisks();
  return (
    <Show when={disks()} fallback={<Waiting />}>
      {(list) => (
        <Show
          when={p.size === "small"}
          fallback={
            <div class="wg-pad wg-storage">
              <div class="wg-title">{t("widgets.storage")}</div>
              <div class="wg-fs-list">
                <For each={list().slice(0, p.size === "large" ? 7 : 3)}>
                  {(f) => (
                    <div class="wg-fs">
                      <div class="wg-row">
                        <span class="wg-fs-name" title={f.mount}>
                          {fsName(f)}
                        </span>
                        <span class="wg-sub">{t("widgets.free", { size: shortSize(f.avail) })}</span>
                      </div>
                      <Bar value={f.used / f.size} />
                    </div>
                  )}
                </For>
              </div>
            </div>
          }
        >
          <Show when={list()[0]}>
            {(f) => (
              <div class="wg-pad wg-storage-small">
                <div class="wg-title">{t("widgets.storage")}</div>
                <Ring value={f().used / f().size} size={70} label="" text={pct((f().used / f().size) * 100)} />
                <div class="wg-sub wg-center">{t("widgets.free", { size: shortSize(f().avail) })}</div>
              </div>
            )}
          </Show>
        </Show>
      )}
    </Show>
  );
}

function Network(p: WidgetProps) {
  const net = useNetwork();
  return (
    <div class={["wg-pad", "wg-network", p.size]}>
      <div class="wg-title">{session()?.hostname ?? t("widgets.network")}</div>
      <div class="wg-rates">
        <div class="wg-rate">
          <span class="wg-arrow down">↓</span>
          <span class="wg-value">{net()?.rate ? rate(net()!.rate!.rx) : "…"}</span>
        </div>
        <div class="wg-rate">
          <span class="wg-arrow up">↑</span>
          <span class="wg-value">{net()?.rate ? rate(net()!.rate!.tx) : "…"}</span>
        </div>
      </div>
      <Show when={p.size !== "small"}>
        <div class="wg-spark-stack">
          <Spark values={net()?.rxHist ?? []} class="down" />
          <Spark values={net()?.txHist ?? []} class="up" />
        </div>
      </Show>
      <div class="wg-sub">{net()?.addr || " "}</div>
    </div>
  );
}

function Services(p: WidgetProps) {
  const list = useServices();
  const stats = () => {
    const l: Service[] = list() ?? [];
    return { running: l.filter((s) => s.active === "active").length, failed: l.filter((s) => s.active === "failed") };
  };
  return (
    <Show when={list()} fallback={<Waiting />}>
      <div class={["wg-pad", "wg-services", p.size]}>
        <div class="wg-title">{t("widgets.services")}</div>
        <div class="wg-row wg-services-head">
          <div>
            <div class="wg-big">{stats().running}</div>
            <div class="wg-sub">{t("widgets.running")}</div>
          </div>
          <Show
            when={stats().failed.length}
            fallback={
              <div class="wg-status ok">
                <span class="wg-dot" /> {t("widgets.allGood")}
              </div>
            }
          >
            <div class="wg-status bad">
              <span class="wg-dot" /> {t("widgets.failedCount", { count: stats().failed.length })}
            </div>
          </Show>
        </div>
        <Show when={p.size !== "small"}>
          <div class="wg-failed">
            <For each={stats().failed.slice(0, p.size === "large" ? 9 : 2)}>
              {(s) => (
                <div class="wg-failed-item" title={s.description}>
                  <span class="wg-dot" />
                  {s.name.replace(/\.service$/, "")}
                </div>
              )}
            </For>
            <Show when={!stats().failed.length}>
              <div class="wg-sub">{t("widgets.noFailed")}</div>
            </Show>
          </div>
        </Show>
      </div>
    </Show>
  );
}

type DockerView = { ok: true; list: Container[] } | { ok: false; text: string; locked?: boolean };

// the last list, for the menus and clicks, which aren't reactive
let knownContainers: Container[] = [];

let refreshDocker = () => {};
const useDocker = poll<DockerView>(async () => {
  const i = await api.dockerInfo();
  if (!i.installed) return { ok: false, text: t("widgets.noDocker") };
  if (i.running === false) return { ok: false, text: t("errors.docker_down") };
  if (i.locked) return { ok: false, text: t("widgets.dockerLocked"), locked: true };
  if (i.error) return { ok: false, text: i.error };
  knownContainers = (await api.containers()).containers;
  return { ok: true, list: knownContainers };
}, 10000, (refresh) => (refreshDocker = refresh));

// Docker measures each container for a second: only widgets that show
// figures ask for them.
const ctrCpuHist: Record<string, number[]> = {};
const useDockerStats = poll(async () => {
  const stats = (await api.containerStats()).stats;
  for (const id of Object.keys(ctrCpuHist)) if (!stats[id]) delete ctrCpuHist[id];
  for (const [id, s] of Object.entries(stats)) ctrCpuHist[id] = push(ctrCpuHist[id] ?? [], s.cpu);
  return { stats, hist: { ...ctrCpuHist } };
}, 10000);

function ctrProblem(c: Container) {
  if (c.state === "dead") return t("widgets.state.dead");
  if (c.state === "restarting") return t("widgets.state.restarting");
  if (c.health === "unhealthy") return t("widgets.state.unhealthy");
  if (c.failed) return t("widgets.state.failed");
  return "";
}

type Tone = "ok" | "warn" | "bad" | "off";
const ctrTone = (c: Container): Tone =>
  ctrProblem(c) ? "bad" : c.state === "running" ? (c.health === "starting" ? "warn" : "ok") : c.state === "paused" ? "warn" : "off";
const ctrLabel = (c: Container) =>
  ctrProblem(c) || (c.health === "starting" ? t("widgets.state.starting") : ({ running: t("widgets.state.running"), paused: t("widgets.state.paused"), exited: t("widgets.state.stopped"), created: t("widgets.state.created") } as Record<string, string>)[c.state] || c.state);

function ctrOrder(list: Container[], stats?: Record<string, ContainerStats>) {
  const rank = (c: Container) => (ctrProblem(c) ? 0 : c.state === "running" ? 1 : 2);
  return [...list].sort((a, b) => rank(a) - rank(b) || (stats?.[b.id]?.cpu ?? 0) - (stats?.[a.id]?.cpu ?? 0) || a.name.localeCompare(b.name));
}

function DockerMessage(props: { title: string; text: string; locked?: boolean }) {
  return (
    <div class="wg-pad">
      <div class="wg-title">{props.title}</div>
      <div class="wg-msg">{props.text}</div>
      <Show when={props.locked}>
        <button
          class="btn btn-small wg-unlock"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={async (e) => {
            e.stopPropagation();
            if (await requestAdmin()) refreshDocker();
          }}
        >
          {t("logs.unlock")}
        </button>
      </Show>
    </div>
  );
}

function CtrRows(props: { list: Container[]; max: number; mem?: boolean }) {
  const st = useDockerStats();
  const rows = () => ctrOrder(props.list, st()?.stats).slice(0, props.max);
  return (
    <div class="wg-ctr-rows">
      <For each={rows()} keyed={(c) => c.id}>
        {(c) => {
          const s = () => st()?.stats[c().id];
          return (
            <div class="wg-ctr-row" title={`${c().name} · ${c().image} · ${dockerStatus(c().status)}`}>
              <span class={["wg-dot", ctrTone(c())]} />
              <span class="wg-ctr-name">{c().name}</span>
              <Show when={c().state === "running" && !ctrProblem(c())} fallback={<span class="wg-ctr-num">{ctrLabel(c())}</span>}>
                <span class="wg-ctr-num">{s() ? finePct(s()!.cpu) : "…"}</span>
                <Show when={props.mem}>
                  <span class="wg-ctr-num wg-ctr-mem">{s() ? shortMemory(s()!.mem) : ""}</span>
                </Show>
              </Show>
            </div>
          );
        }}
      </For>
      <Show when={props.list.length > props.max}>
        <div class="wg-sub">{t("widgets.andMore", { n: props.list.length - props.max })}</div>
      </Show>
    </div>
  );
}

function Containers(p: WidgetProps) {
  const docker = useDocker();
  return (
    <Show when={docker()} fallback={<Waiting />}>
      {(d) => (
        <Show when={d().ok && d()} fallback={<DockerMessage title={t("widgets.containers")} text={(d() as { text: string }).text} locked={(d() as { locked?: boolean }).locked} />}>
          {(ok) => {
            const list = () => (ok() as { list: Container[] }).list;
            const running = () => list().filter((c) => c.state === "running").length;
            const problems = () => list().filter((c) => ctrProblem(c)).length;
            const head = (
              <>
                <div>
                  <div class="wg-big">{running()}</div>
                  <div class="wg-sub">{list().length ? t("widgets.runningOf", { count: list().length }) : t("widgets.noneYet")}</div>
                </div>
                <Show
                  when={problems()}
                  fallback={
                    <div class="wg-status ok">
                      <span class="wg-dot" /> {t("widgets.allGood")}
                    </div>
                  }
                >
                  <div class="wg-status bad">
                    <span class="wg-dot" /> {t("widgets.failingCount", { count: problems() })}
                  </div>
                </Show>
              </>
            );
            return (
              <Show
                when={p.size === "medium"}
                fallback={
                  <div class={["wg-pad", "wg-ctrs", p.size]}>
                    <div class="wg-title">{t("widgets.containers")}</div>
                    <div class="wg-row wg-ctrs-head">{head}</div>
                    <Show when={p.size === "large"}>
                      <CtrRows list={list()} max={9} mem />
                    </Show>
                  </div>
                }
              >
                <div class="wg-pad wg-ctrs medium">
                  <div class="wg-ctrs-left">
                    <div class="wg-title">{t("widgets.containers")}</div>
                    {head}
                  </div>
                  <CtrRows list={list()} max={5} />
                </div>
              </Show>
            );
          }}
        </Show>
      )}
    </Show>
  );
}

const pickedName = (inst: WidgetInst) => (typeof inst.config?.name === "string" ? (inst.config.name as string) : "");

/** the chosen container, or the first running one until one is chosen */
function pickContainer(list: Container[], name: string) {
  if (name) return list.find((c) => c.name === name);
  return ctrOrder(list).find((c) => c.state === "running") ?? list[0];
}

function OneContainer(p: WidgetProps) {
  const docker = useDocker();
  return (
    <Show when={docker()} fallback={<Waiting />}>
      {(d) => (
        <Show when={d().ok && d()} fallback={<DockerMessage title={t("widgets.container")} text={(d() as { text: string }).text} locked={(d() as { locked?: boolean }).locked} />}>
          {(ok) => {
            const c = () => pickContainer((ok() as { list: Container[] }).list, pickedName(p.inst));
            return (
              <Show
                when={c()}
                fallback={
                  <DockerMessage
                    title={pickedName(p.inst) || t("widgets.container")}
                    text={pickedName(p.inst) ? t("widgets.containerGone") : t("widgets.noContainersYet")}
                  />
                }
              >
                {(ctr) => <ContainerCard c={ctr()} size={p.size} />}
              </Show>
            );
          }}
        </Show>
      )}
    </Show>
  );
}

function ContainerCard(props: { c: Container; size: WidgetSize }) {
  const st = useDockerStats();
  const s = () => st()?.stats[props.c.id];
  const memShare = () => (s() && s()!.memLimit ? s()!.mem / s()!.memLimit : 0);
  const live = () => props.c.state === "running" && !ctrProblem(props.c);
  return (
    <div class={["wg-pad", "wg-ctr1", props.size]}>
      <div class="wg-row wg-ctr1-head">
        <div class="wg-title">{props.c.name}</div>
        <Show when={props.size !== "small"}>
          <div class={["wg-status", ctrTone(props.c)]}>
            <span class="wg-dot" /> {ctrLabel(props.c)}
          </div>
        </Show>
      </div>
      <Show
        when={live()}
        fallback={
          <div class="wg-ctr1-off">
            <div class={["wg-status", ctrTone(props.c)]}>
              <span class="wg-dot" /> {ctrLabel(props.c)}
            </div>
            <div class="wg-sub">{dockerStatus(props.c.status)}</div>
          </div>
        }
      >
        <Show
          when={props.size !== "small"}
          fallback={
            <div class="wg-rings">
              <Ring value={(s()?.cpu ?? 0) / 100} size={58} label="CPU" text={s() ? finePct(s()!.cpu) : "…"} />
              <Ring value={memShare()} size={58} label={t("widgets.memory")} text={s() ? shortMemory(s()!.mem) : "…"} />
            </div>
          }
        >
          <div class="wg-sub wg-ctr1-image">{props.c.image}</div>
          <div class="wg-row">
            <div class="wg-sub">CPU</div>
            <div class="wg-sub">{s() ? finePct(s()!.cpu) : "…"}</div>
          </div>
          <div class="wg-spark-stack">
            <Spark values={st()?.hist[props.c.id] ?? []} />
          </div>
          <div class="wg-row">
            <div class="wg-sub">{t("widgets.memory")}</div>
            <div class="wg-sub">{s() ? (s()!.memLimit ? t("widgets.of", { used: shortMemory(s()!.mem), total: shortMemory(s()!.memLimit) }) : shortMemory(s()!.mem)) : "…"}</div>
          </div>
          <Bar value={memShare()} />
        </Show>
      </Show>
    </div>
  );
}

export const NOTE_COLORS: Record<string, { name: string; light: string; dark: string }> = {
  yellow: { name: t("accents.yellow"), light: "#fff3a8", dark: "#5c5020" },
  orange: { name: t("accents.orange"), light: "#ffd9a8", dark: "#5e3d1c" },
  pink: { name: t("accents.pink"), light: "#ffd1e6", dark: "#5c2944" },
  violet: { name: t("accents.violet"), light: "#e3d9ff", dark: "#3d3166" },
  blue: { name: t("accents.blue"), light: "#cfe6ff", dark: "#1f3d5c" },
  green: { name: t("accents.green"), light: "#d4f5d0", dark: "#264d2a" },
  glass: { name: t("widgets.glass"), light: "", dark: "" },
};

function Note(p: WidgetProps) {
  const initial = untrack(() => (typeof p.inst.config?.text === "string" ? (p.inst.config.text as string) : ""));
  let ref: HTMLTextAreaElement | undefined;
  createEffect(editingWidgets, (on) => {
    if (on) ref?.blur();
  });
  return (
    <textarea
      ref={ref}
      class="wg-note"
      placeholder={t("widgets.writeNote")}
      value={initial}
      readonly={p.preview}
      tabindex={p.preview ? -1 : 0}
      spellcheck={false}
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      onInput={(e) => p.setConfig({ text: e.currentTarget.value })}
    />
  );
}

export const BUILTIN_WIDGETS: BuiltinWidget[] = [
  {
    kind: "clock",
    name: t("widgets.clock"),
    description: t("widgets.clockText"),
    sizes: ["small", "medium"],
    source: "datetime",
    open: () => launch("settings", { pane: "clock" }),
    render: Clock,
  },
  {
    kind: "calendar",
    name: t("widgets.calendar"),
    description: t("widgets.calendarText"),
    sizes: ["small", "medium", "large"],
    source: "datetime",
    open: () => launch("settings", { pane: "clock" }),
    render: Calendar,
  },
  {
    kind: "system",
    name: t("widgets.system"),
    description: t("widgets.systemText"),
    sizes: ["small", "medium"],
    source: "activity",
    open: () => launch("activity"),
    render: System,
  },
  {
    kind: "storage",
    name: t("widgets.storage"),
    description: t("widgets.storageText"),
    sizes: ["small", "medium", "large"],
    source: "disks",
    open: () => launch("disks"),
    render: Storage,
  },
  {
    kind: "network",
    name: t("widgets.network"),
    description: t("widgets.networkText"),
    sizes: ["small", "medium"],
    source: "network",
    open: () => launch("network"),
    render: Network,
  },
  {
    kind: "services",
    name: t("widgets.services"),
    description: t("widgets.servicesText"),
    sizes: ["small", "medium", "large"],
    source: "services",
    open: () => launch("services"),
    render: Services,
  },
  {
    kind: "containers",
    name: t("widgets.containers"),
    description: t("widgets.containersText"),
    sizes: ["small", "medium", "large"],
    source: "containers",
    open: () => launch("containers"),
    render: Containers,
  },
  {
    kind: "container",
    name: t("widgets.container"),
    description: t("widgets.containerText"),
    sizes: ["small", "medium"],
    source: "containers",
    open: (inst) => {
      const c = pickContainer(knownContainers, pickedName(inst));
      launch("containers", c?.project ? { project: c.project, container: undefined } : {});
    },
    render: OneContainer,
    menu: (inst, setConfig) => [
      {
        label: t("widgets.container"),
        submenu: knownContainers.length
          ? [...knownContainers]
              .sort((a, b) => a.name.localeCompare(b.name))
              .map((c) => ({ label: c.name, checked: pickedName(inst) === c.name, action: () => setConfig({ name: c.name }) }))
          : [{ label: t("widgets.noContainers"), action: () => {}, disabled: true }],
      },
    ],
  },
  {
    kind: "note",
    name: t("widgets.note"),
    description: t("widgets.noteText"),
    sizes: ["small", "medium", "large"],
    source: "editor",
    render: Note,
    tinted: (inst) => (typeof inst.config?.color === "string" ? (inst.config.color as string) : "yellow"),
    menu: (inst, setConfig) => [
      {
        label: t("widgets.color"),
        submenu: Object.entries(NOTE_COLORS).map(([id, c]) => ({
          label: c.name,
          checked: (inst.config?.color ?? "yellow") === id,
          action: () => setConfig({ color: id }),
        })),
      },
    ],
  },
];
