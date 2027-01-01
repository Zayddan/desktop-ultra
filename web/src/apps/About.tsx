import { createSignal, For, onSettled, Show } from "solid-js";
import { api, formatDuration, formatMemory, formatSize, type SysInfo } from "../api";
import { session } from "../state";
import { AboutAppIcon } from "../ui/icons";
import type { WinState } from "../wm/store";
import { launch } from "./registry";
import { t } from "../i18n";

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
      [t("about.processor"), i.cpu ? `${i.cpu}` : "—"],
      [t("about.cores"), `${i.cpus} · ${i.arch}`],
      [t("widgets.memory"), formatMemory(i.memTotal)],
      [t("about.kernel"), i.kernel ? `Linux ${i.kernel}` : "—"],
      [t("about.upFor"), formatDuration(i.uptime)],
      // the 1-minute load average per core: 100% = every core busy, above = processes waiting
      [t("about.load"), i.load?.length && i.cpus ? `${Math.round((i.load[0] / i.cpus) * 100)}%` : "—", i.load?.length ? t("about.loadHint", { loads: i.load.map((l) => l.toFixed(2)).join(" · "), count: i.cpus }) : ""],
    ];
  };

  return (
    <div class="about" data-drag-region>
      <div class="about-hero">
        <AboutAppIcon size={84} />
        <h1>{info()?.hostname ?? session()?.hostname}</h1>
        <p>{info()?.os ?? t("common.loading")}</p>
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
                label={t("widgets.memory")}
                used={i().memTotal - i().memAvailable}
                total={i().memTotal}
                detail={t("about.usedOf", { used: formatMemory(i().memTotal - i().memAvailable), total: formatMemory(i().memTotal) })}
                open={t("apps.activity.name")}
                onOpen={() => launch("activity")}
              />
              <Gauge
                label={t("about.disk")}
                used={i().diskTotal - i().diskFree}
                total={i().diskTotal}
                detail={t("about.freeOf", { free: formatSize(i().diskFree), total: formatSize(i().diskTotal) })}
                open={t("apps.disks.name")}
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
