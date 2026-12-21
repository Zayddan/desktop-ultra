// Disks: mounted filesystems with their usage, and the block devices
// (disks, partitions, LVM, RAID…) behind them, and what takes space on each.
import { createEffect, createSignal, For, onSettled, Show } from "solid-js";
import { api, formatSize, type BlockDev, type Filesystem } from "../api";
import { errText } from "../ui/form";
import { launch } from "./registry";
import { Toolbar } from "../ui/frame";
import { useMenus } from "../wm/menus";
import type { WinState } from "../wm/store";
import { DiskUsage } from "./DiskUsage";
import { t } from "../i18n";

const pct = (f: Filesystem) => (f.size ? Math.round(((f.size - f.avail) / f.size) * 100) : 0);
const level = (p: number) => (p >= 90 ? "crit" : p >= 75 ? "warn" : "");

const TYPE: Record<string, string> = { disk: t("about.disk"), part: t("disks.partition"), lvm: t("disks.lvm"), crypt: t("disks.encrypted"), rom: t("disks.optical"), raid1: "RAID 1", raid0: "RAID 0", raid5: "RAID 5", raid6: "RAID 6", raid10: "RAID 10", loop: t("disks.loop"), md: "RAID" };
const TRAN: Record<string, string> = { nvme: "NVMe", sata: "SATA", usb: "USB", sas: "SAS", ata: "ATA", virtio: t("disks.virtual") };

function describe(d: BlockDev) {
  const bits = [TYPE[d.type] ?? d.type];
  if (d.type === "disk") {
    if (d.tran) bits.push(TRAN[d.tran] ?? d.tran.toUpperCase());
    bits.push(d.rotational ? "HDD" : "SSD");
    if (d.removable) bits.push("removable");
  }
  if (d.fstype) bits.push(d.fstype);
  if (d.label) bits.push(`“${d.label}”`);
  return bits.join(" · ");
}

export default function Disks(props: { win: WinState }) {
  const [fs, setFs] = createSignal<Filesystem[]>([]);
  const [devs, setDevs] = createSignal<BlockDev[]>([]);
  const [error, setError] = createSignal("");
  const [loaded, setLoaded] = createSignal(false);
  const [usageOf, setUsageOf] = createSignal<string | null>(null);

  // opened from an alert about a full disk
  createEffect(
    () => props.win.props.usage as string | undefined,
    (m) => {
      if (m) setUsageOf(m);
    }
  );

  async function load() {
    try {
      const d = await api.disks();
      setFs(d.filesystems);
      setDevs(d.devices);
      setError("");
    } catch (e) {
      setError(errText(e));
    } finally {
      setLoaded(true);
    }
  }

  onSettled(() => {
    load();
    const t = setInterval(load, 10000);
    return () => clearInterval(t);
  });

  useMenus(() => props.win, () => [
    { label: t("menus.view"), items: () => [{ label: t("files.refresh"), action: load }] },
    {
      label: t("menus.go"),
      items: () =>
        fs().length
          ? fs().map((f) => ({ label: f.mount, hint: f.type, action: () => launch("files", { path: f.mount }) }))
          : [{ label: t("disks.noFs"), disabled: true, action: () => {} }],
    },
  ]);

  return (
    <div class="disks-app">
    <Toolbar app="disks" subtitle={loaded() ? `${t("disks.fsCount", { count: fs().length })} · ${t("disks.devCount", { count: devs().length })}` : t("common.loading")} />
    <Show when={usageOf()} keyed>
      {(m) => <DiskUsage mount={m} onClose={() => setUsageOf(null)} />}
    </Show>
    <div class="disks" hidden={!!usageOf()}>
      <Show when={error()}>
        <div class="banner banner-err">
          <span>{error()}</span>
        </div>
      </Show>

      <section class="disk-section">
        <h3 class="pref-title">{t("widgets.storage")}</h3>
        <div class="disk-fs">
          <For each={fs()} keyed={(f) => f.mount}>
            {(f) => (
              <article class="disk-card">
                <header>
                  <button class="disk-mount" title={t("disks.openInFiles")} onClick={() => launch("files", { path: f().mount })}>
                    {f().mount}
                  </button>
                  <Show when={f().readOnly}>
                    <span class="badge">{t("disks.readOnly")}</span>
                  </Show>
                  <span class="toolbar-spacer" />
                  <span class="disk-pct">{pct(f())}%</span>
                </header>
                <div class="meter" role="meter" aria-valuenow={pct(f())} aria-valuemin={0} aria-valuemax={100} aria-label={t("disks.usedLabel", { mount: f().mount })}>
                  <div class={["meter-fill", level(pct(f()))]} style={{ width: `${pct(f())}%` }} />
                </div>
                <footer>
                  <span>
                    {t("about.usedOf", { used: formatSize(f().size - f().avail), total: formatSize(f().size) })}
                  </span>
                  <span class="toolbar-spacer" />
                  <span class="muted">{t("disks.free", { size: formatSize(f().avail) })}</span>
                </footer>
                <button class="link-btn disk-usage-link" onClick={() => setUsageOf(f().mount)}>
                  {t("disks.whatUses")}
                </button>
                <div class="net-meta muted">
                  {f().device} · {f().type}
                  {f().inodes ? " · " + t("disks.inodes", { pct: Math.round(((f().inodes - f().inodesFree) / f().inodes) * 100) }) : ""}
                </div>
              </article>
            )}
          </For>
          <Show when={loaded() && !fs().length && !error()}>
            <div class="placeholder">{t("disks.noneFound")}</div>
          </Show>
        </div>
      </section>

      <section class="disk-section">
        <h3 class="pref-title">{t("disks.devices")}</h3>
        <Show when={devs().length} fallback={<p class="muted disk-none">{loaded() ? t("disks.noDevices") : t("common.loading")}</p>}>
          <div class="disk-tree">
            <For each={devs()} keyed={(d) => d.path || d.name}>
              {(d) => <DevRow dev={d()} depth={0} />}
            </For>
          </div>
        </Show>
      </section>
    </div>
    </div>
  );
}

function DevRow(props: { dev: BlockDev; depth: number }) {
  return (
    <>
      <div class={["disk-dev", { top: props.depth === 0 }]} style={{ "padding-left": `${12 + props.depth * 20}px` }}>
        <span class="disk-dev-name">
          <strong>{props.dev.name}</strong>
          <Show when={props.depth === 0 && (props.dev.vendor || props.dev.model)}>
            <span class="muted"> {[props.dev.vendor, props.dev.model].filter(Boolean).join(" ")}</span>
          </Show>
        </span>
        <span class="disk-dev-kind muted">{describe(props.dev)}</span>
        <span class="disk-dev-mount">
          <For each={props.dev.mounts} keyed={(m) => m}>
            {(m) => <code>{m()}</code>}
          </For>
        </span>
        <span class="num">{formatSize(props.dev.size)}</span>
      </div>
      <For each={props.dev.children ?? []} keyed={(c) => c.path || c.name}>
        {(c) => <DevRow dev={c()} depth={props.depth + 1} />}
      </For>
    </>
  );
}
