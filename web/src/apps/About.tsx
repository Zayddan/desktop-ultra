import { createSignal, For, onSettled, Show } from "solid-js";
import { api, formatDuration, formatSize, type SysInfo } from "../api";
import { session } from "../state";
import { AboutAppIcon } from "../ui/icons";
import type { WinState } from "../wm/store";
import { launch } from "./registry";

/** a used / total bar: the accent, then amber and red as it fills */
function Gauge(props: { label: string; used: number; total: number; detail: string; onOpen: () => void; open: string }) {
  const pct = () => (props.total ? Math.min(100, (props.used / props.total) * 100) : 0);
  return (
    <div class="about-gauge">
      <div class="about-gauge-head">
        <span class="about-gauge-label">{props.label}</span>
        <span class="about-gauge-pct">{pct().toFixed(0)}%</span>
      </div>
      <div class="about-bar" role="meter" aria-label={props.label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct())}>
        <div class={["about-bar-fill", { warn: pct() > 75, crit: pct() > 90 }]} style={{ width: `${pct()}%` }} />
      </div>
      <div class="about-gauge-foot">
        <span class="muted">{props.detail}</span>
        <button class="link-btn" onClick={props.onOpen}>
          {props.open}
        </button>
      </div>
    </div>
  );
}

export default function About(_props: { win: WinState }) {
  const [info, setInfo] = createSignal<SysInfo | null>(null);
  const [error, setError] = createSignal("");

  const load = () =>
    api.sysInfo().then(
      (i) => (setInfo(i), setError("")),
      (e) => setError(String(e?.message ?? e)),
    );

  onSettled(() => {
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  });

  const specs = () => {
    const i = info();
    if (!i) return [];
    return [
      ["Processor", i.cpu ? `${i.cpu}` : "—"],
      ["Cores", `${i.cpus} · ${i.arch}`],
      ["Memory", formatSize(i.memTotal)],
      ["Kernel", i.kernel ? `Linux ${i.kernel}` : "—"],
      ["Up For", formatDuration(i.uptime)],
      // the 1-minute load average per core: 100% = every core busy, above = processes waiting
      ["Load", i.load?.length && i.cpus ? `${Math.round((i.load[0] / i.cpus) * 100)}%` : "—", i.load?.length ? `Load average over 1, 5 and 15 minutes: ${i.load.map((l) => l.toFixed(2)).join(", ")} (${i.cpus} cores)` : ""],
    ];
  };

  return (
    <div class="about" data-drag-region>
      <div class="about-hero">
        <AboutAppIcon size={84} />
        <h1>{info()?.hostname ?? session()?.hostname}</h1>
        <p>{info()?.os ?? "Loading…"}</p>
      </div>

      <Show when={error()}>
        <p class="about-error">{error()}</p>
      </Show>

      <Show when={info()}>
        {(i) => (
          <>
            <dl class="about-specs">
              <For each={specs()} keyed={(r) => r[0]}>
                {(r) => (
                  <div class="about-spec">
                    <dt>{r()[0]}</dt>
                    <dd title={r()[2] || r()[1]}>{r()[1]}</dd>
                  </div>
                )}
              </For>
            </dl>
            <div class="about-gauges">
              <Gauge
                label="Memory"
                used={i().memTotal - i().memAvailable}
                total={i().memTotal}
                detail={`${formatSize(i().memTotal - i().memAvailable)} of ${formatSize(i().memTotal)} used`}
                open="Activity"
                onOpen={() => launch("activity")}
              />
              <Gauge
                label="Disk"
                used={i().diskTotal - i().diskFree}
                total={i().diskTotal}
                detail={`${formatSize(i().diskFree)} free of ${formatSize(i().diskTotal)}`}
                open="Disks"
                onOpen={() => launch("disks")}
              />
            </div>
          </>
        )}
      </Show>

      <p class="about-foot">Desktop Ultra {session()?.version ?? ""}</p>
    </div>
  );
}
