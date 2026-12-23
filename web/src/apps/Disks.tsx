// Disks: mounted filesystems with their usage, and the block devices
// (disks, partitions, LVM, RAID…) behind them, the pools' and drives'
// health, and what takes space on each.
import { createEffect, createSignal, For, onSettled, Show } from "solid-js";
import { api, formatSize, type BlockDev, type Drive, type Filesystem, type Pool } from "../api";
import { errText } from "../ui/form";
import { launch } from "./registry";
import { Toolbar } from "../ui/frame";
import { useMenus } from "../wm/menus";
import type { WinState } from "../wm/store";
import { DiskUsage } from "./DiskUsage";
import { locale, t } from "../i18n";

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
  const [drives, setDrives] = createSignal<Drive[]>([]);
  const [pools, setPools] = createSignal<Pool[]>([]);
  const [smart, setSmart] = createSignal(true);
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
      const [d, h] = await Promise.all([api.disks(), api.drives()]);
      setFs(d.filesystems);
      setDevs(d.devices);
      setDrives(h.drives);
      setSmart(h.installed);
      setPools(h.pools);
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

      <Show when={pools().length}>
        <section class={["disk-section", { "disk-first": pools().some((p) => p.state !== "ok") }]}>
          <h3 class="pref-title">{t("disks.pools")}</h3>
          <div class="disk-fs">
            <For each={pools()} keyed={(p) => p.kind + p.name}>
              {(p) => <PoolCard pool={p()} />}
            </For>
          </div>
        </section>
      </Show>

      <Show when={drives().length}>
        <section class={["disk-section", { "disk-first": drives().some((d) => d.health && d.health.state !== "ok") }]}>
          <h3 class="pref-title">{t("disks.health")}</h3>
          <Show when={!smart()}>
            <div class="banner disk-smart">
              <span>{t("disks.needSmart")}</span>
              <button class="btn btn-small" onClick={() => launch("packages", { query: "smartmontools" })}>
                {t("disks.findSmart")}
              </button>
            </div>
          </Show>
          <div class="disk-fs">
            <For each={drives()} keyed={(d) => d.path}>
              {(d) => <DriveCard drive={d()} />}
            </For>
          </div>
        </section>
      </Show>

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

const TONE = { ok: "ok", worn: "warn", errors: "warn", failing: "err" };

function poweredOn(hours: number) {
  if (hours < 48) return t("server.hours", { count: hours });
  const days = Math.floor(hours / 24);
  return days < 730 ? t("disks.days", { count: days }) : t("disks.years", { count: Math.floor(days / 365) });
}

function DriveCard(props: { drive: Drive }) {
  const h = () => props.drive.health;
  const facts = () => {
    const x = h();
    const out: [string, string][] = [];
    if (x?.temp != null) out.push([t("disks.temperature"), `${x.temp} °C`]);
    if (x?.hours != null) out.push([t("disks.poweredOn"), poweredOn(x.hours)]);
    if (x?.used != null) out.push([t("disks.lifeUsed"), `${x.used}%`]);
    if (x?.badSectors != null) out.push([t(props.drive.tran === "nvme" ? "disks.dataErrors" : "disks.badSectors"), x.badSectors.toLocaleString(locale())]);
    if (props.drive.serial) out.push([t("disks.serial"), props.drive.serial]);
    return out;
  };
  return (
    <article class="disk-card">
      <header>
        <strong class="disk-drive-name" title={props.drive.model || props.drive.name}>{props.drive.model || props.drive.name}</strong>
        <span class="toolbar-spacer" />
        <Show when={props.drive.asleep}>
          <span class="badge">{t("disks.asleep")}</span>
        </Show>
        <span class="disk-state">
          <span class={["dot", h() ? TONE[h()!.state] : ""]} />
          {t(`disks.state.${h()?.state ?? "unknown"}`)}
        </span>
      </header>
      <div class="net-meta muted">
        {[props.drive.name, TRAN[props.drive.tran ?? ""] ?? props.drive.tran?.toUpperCase(), props.drive.rotational ? "HDD" : "SSD", formatSize(props.drive.size)].filter(Boolean).join(" · ")}
      </div>
      <Show when={h() && h()!.state !== "ok"}>
        <p class="disk-advice">{t(`disks.advice.${h()!.state}`)}</p>
      </Show>
      <Show when={facts().length}>
        <dl class="kv">
          <For each={facts()} keyed={(f) => f[0]}>
            {(f) => (
              <>
                <dt>{f()[0]}</dt>
                <dd>{f()[1]}</dd>
              </>
            )}
          </For>
        </dl>
      </Show>
    </article>
  );
}

const KIND = { raid: "Linux RAID", zfs: "ZFS", btrfs: "Btrfs" };
const POOL_TONE = { ok: "ok", errors: "warn", degraded: "err", failed: "err" };
const MEMBER_TONE = { ok: "ok", failed: "err", missing: "err", rebuilding: "warn", spare: "", offline: "" };

function levelName(level: string) {
  const raid = /^raid(z?)(\w*)$/.exec(level);
  if (raid) return raid[1] ? `RAID-Z${raid[2] || 1}` : `RAID ${raid[2]}`;
  if (level === "mirror") return t("disks.mirror");
  if (level.startsWith("draid")) return "dRAID";
  return t("disks.noRedundancy");
}

function PoolCard(props: { pool: Pool }) {
  const p = () => props.pool;
  const advice = () => {
    if (p().state === "ok") return "";
    if (p().state === "degraded" && p().action === "rebuild") return t("disks.poolAdvice.rebuilding");
    if (p().state === "errors" && p().damaged) return t("disks.poolAdvice.damaged");
    return t(`disks.poolAdvice.${p().state}`);
  };
  /** what to run in a terminal next */
  const command = () => {
    if (p().state !== "errors" || p().kind === "raid") return "";
    if (p().damaged) return `sudo zpool status -v ${p().name}`;
    return p().kind === "zfs" ? `sudo zpool clear ${p().name}` : `sudo btrfs device stats -z ${/^[\w./-]+$/.test(p().mount ?? "") ? p().mount : `'${p().mount}'`}`;
  };
  return (
    <article class="disk-card">
      <header>
        <strong class="disk-drive-name" title={p().name}>{p().name}</strong>
        <span class="toolbar-spacer" />
        <span class="disk-state">
          <span class={["dot", POOL_TONE[p().state]]} />
          {t(`disks.poolState.${p().state}`)}
        </span>
      </header>
      <div class="net-meta muted">
        {[KIND[p().kind], p().level && levelName(p().level!), p().size && formatSize(p().size!)].filter(Boolean).join(" · ")}
      </div>
      <Show when={advice()}>
        <p class="disk-advice">{advice()}</p>
      </Show>
      <Show when={command()}>
        <code class="disk-command">{command()}</code>
      </Show>
      <Show when={p().action}>
        <div class="disk-work">
          <span>
            {t(`disks.action.${p().action}`)}
            {p().progress != null ? ` · ${Math.floor(p().progress!)}%` : ""}
          </span>
          <Show when={p().progress != null}>
            <div class="meter" role="meter" aria-valuenow={Math.floor(p().progress!)} aria-valuemin={0} aria-valuemax={100} aria-label={t(`disks.action.${p().action}`)}>
              <div class="meter-fill" style={{ width: `${p().progress}%` }} />
            </div>
          </Show>
        </div>
      </Show>
      <ul class="disk-members">
        <For each={p().devices} keyed={false}>
          {(d) => (
            <li>
              <span class={["dot", d().state === "ok" && d().errors ? "warn" : MEMBER_TONE[d().state]]} />
              <span class="disk-member-name" title={d().name}>{d().name || t("disks.goneDrive")}</span>
              <span class="muted">
                {[(d().state !== "ok" || !d().errors) && t(`disks.member.${d().state}`), d().errors && t("disks.errorCount", { count: d().errors! })].filter(Boolean).join(" · ")}
              </span>
            </li>
          )}
        </For>
      </ul>
    </article>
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
