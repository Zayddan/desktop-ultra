// Network: interfaces and addresses, routes and DNS, listening ports and
// the firewall, with its rules (ufw, firewalld) and the host name editable.
import { createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { api, formatSize, type NetIface, type NetworkInfo } from "../api";
import { adminUnlocked, requestAdmin, withAdmin } from "../admin";
import { errText } from "../ui/form";
import { IconInterfaces, IconLock, IconPorts, IconSearch, IconShield } from "../ui/icons";
import { askText, toast, toastError } from "../ui/overlays";
import type { WinState } from "../wm/store";
import { Sidebar, SideItem, Toolbar } from "../ui/frame";
import { editMenu, useMenus } from "../wm/menus";
import { FirewallPane } from "./FirewallPane";
import { hasText, t } from "../i18n";

type Tab = "interfaces" | "ports" | "firewall";

const KIND: Record<string, string> = {
  ethernet: t("network.ethernet"),
  wireless: "Wi-Fi",
  loopback: t("network.loopback"),
  bridge: t("network.bridge"),
  virtual: t("disks.virtual"),
  vpn: "VPN",
};

const speedText = (mbps?: number) => (!mbps ? "" : mbps >= 1000 ? `${mbps / 1000} Gb/s` : `${mbps} Mb/s`);
const rate = (bps: number) => t("units.perSecond", { size: bps < 1 ? t("units.b", { n: 0 }) : formatSize(Math.round(bps)) });

function tone(i: NetIface) {
  if (i.state === "up" || (i.kind === "loopback" && i.addrs.length)) return "ok";
  if (i.state === "down" || i.state === "lowerlayerdown") return "off";
  return "warn";
}

export default function Network(props: { win: WinState }) {
  const [data, setData] = createSignal<NetworkInfo | null>(null);
  const [error, setError] = createSignal("");
  const [tab, setTab] = createSignal<Tab>("interfaces");
  const [rates, setRates] = createSignal<Record<string, { rx: number; tx: number }>>({});
  const [portQuery, setPortQuery] = createSignal("");
  const [showLoop, setShowLoop] = createSignal(false);
  let last: { t: number; ifs: NetIface[] } | null = null;

  async function load() {
    try {
      const d = await api.network();
      const now = performance.now();
      if (last) {
        const dt = (now - last.t) / 1000;
        const r: Record<string, { rx: number; tx: number }> = {};
        for (const i of d.info.interfaces) {
          const p = last.ifs.find((x) => x.name === i.name);
          if (p && dt > 0) r[i.name] = { rx: Math.max(0, (i.rxBytes - p.rxBytes) / dt), tx: Math.max(0, (i.txBytes - p.txBytes) / dt) };
        }
        setRates(r);
      }
      last = { t: now, ifs: d.info.interfaces };
      setData(d);
      setError("");
    } catch (e) {
      setError(errText(e));
    }
  }

  onSettled(() => {
    load();
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  });

  const ifaces = createMemo(() => (data()?.info.interfaces ?? []).filter((i) => showLoop() || i.kind !== "loopback"));

  const ports = createMemo(() => {
    const q = portQuery().trim().toLowerCase();
    return (data()?.ports ?? []).filter(
      (p) => !q || String(p.port).includes(q) || (p.process ?? "").toLowerCase().includes(q) || p.addr.includes(q) || (p.user ?? "").includes(q)
    );
  });

  async function rename() {
    const cur = data()?.info.hostname ?? "";
    const name = await askText(t("network.renameTitle"), cur, {
      confirm: t("common.rename"),
      message: t("network.renameText"),
    });
    if (!name || name === cur) return;
    try {
      const ok = await withAdmin(async () => {
        await api.setHostname(name);
        return true;
      });
      if (ok) {
        toast(t("network.renamed", { name }));
        load();
      }
    } catch (e) {
      toastError(e);
    }
  }

  const scope = (addr: string) => {
    const ip = addr.split("/")[0];
    if (ip.startsWith("fe80:")) return t("network.linkLocal");
    if (ip.startsWith("127.") || ip === "::1") return t("network.loopbackScope");
    if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip) || /^f[cd]/i.test(ip)) return t("network.private");
    if (ip.startsWith("100.") && +ip.split(".")[1] >= 64 && +ip.split(".")[1] < 128) return "CGNAT / VPN";
    return t("network.public");
  };

  let portSearch: HTMLInputElement | undefined;
  useMenus(() => props.win, () => [
    editMenu(() => {
      setTab("ports");
      queueMicrotask(() => portSearch?.focus());
    }),
    {
      label: t("menus.view"),
      items: () => [
        { label: t("network.interfaces"), checked: tab() === "interfaces", action: () => setTab("interfaces") },
        { label: t("network.ports"), checked: tab() === "ports", action: () => setTab("ports") },
        { label: t("network.firewall"), checked: tab() === "firewall", action: () => setTab("firewall") },
        "separator",
        { label: t("network.showLoopback"), checked: showLoop(), action: () => setShowLoop((v) => !v) },
        { label: t("files.refresh"), action: load },
      ],
    },
    { label: t("network.server"), items: () => [{ label: t("network.renameServer"), disabled: !data(), action: rename }] },
  ]);

  return (
    <div class="network-app">
      <Sidebar app="network">
        <SideItem icon={<IconInterfaces size={16} />} label={t("network.interfaces")} count={data() ? ifaces().length : ""} current={tab() === "interfaces"} onClick={() => setTab("interfaces")} />
        <SideItem icon={<IconPorts size={16} />} label={t("network.ports")} current={tab() === "ports"} onClick={() => setTab("ports")} />
        <SideItem icon={<IconShield size={16} />} label={t("network.firewall")} current={tab() === "firewall"} onClick={() => setTab("firewall")} />
      </Sidebar>
    <div class="network app-main">
      <Toolbar
        title={data()?.info.hostname ?? "…"}
        subtitle={
          <Show when={data()} fallback={<span>{t("common.loading")}</span>}>
            <span>
              {data()!.info.gateways.length
                ? t("network.gateway", { list: data()!.info.gateways.map((g) => g.gateway).join(", ") })
                : t("network.noGateway")}
              {data()!.info.dns.length ? ` · DNS ${data()!.info.dns.join(", ")}` : ""}
              {data()!.info.resolver ? " " + t("network.via", { resolver: data()!.info.resolver! }) : ""}
            </span>
          </Show>
        }
      >
        <button class="btn btn-small" onClick={rename} disabled={!data()} title={t("network.renameServerTitle")}>
          {t("network.renameServer")}
        </button>
      </Toolbar>

      <Show when={error()}>
        <div class="placeholder">{error()}</div>
      </Show>

      <Show when={tab() === "interfaces"}>
        <div class="net-scroll">
          <div class="net-cards">
            <For each={ifaces()} keyed={(i) => i.name}>
              {(i) => (
                <article class="net-card">
                  <header>
                    <span class={["dot", tone(i())]} />
                    <strong>{i().name}</strong>
                    <span class="badge">{KIND[i().kind] ?? i().kind}</span>
                    <span class="toolbar-spacer" />
                    <span class="muted net-state">{hasText(`network.state.${i().state}`) ? t(`network.state.${i().state}`) : i().state}</span>
                  </header>
                  <div class="net-addrs">
                    <For each={i().addrs} keyed={(a) => a}>
                      {(a) => (
                        <div class="net-addr">
                          <code>{a()}</code>
                          <span class="muted">{scope(a())}</span>
                        </div>
                      )}
                    </For>
                    <Show when={!i().addrs.length}>
                      <span class="muted">{t("network.noAddress")}</span>
                    </Show>
                  </div>
                  <footer>
                    <span title={t("activity.received")}>↓ {rate(rates()[i().name]?.rx ?? 0)}</span>
                    <span title={t("activity.sent")}>↑ {rate(rates()[i().name]?.tx ?? 0)}</span>
                    <span class="toolbar-spacer" />
                    <span class="muted" title={t("network.sinceBoot")}>
                      {formatSize(i().rxBytes)} / {formatSize(i().txBytes)}
                    </span>
                  </footer>
                  <div class="net-meta muted">
                    {[i().mac, speedText(i().speed), `MTU ${i().mtu}`].filter(Boolean).join(" · ")}
                  </div>
                </article>
              )}
            </For>
          </div>
          <label class="acct-check net-loop">
            <input type="checkbox" checked={showLoop()} onChange={(e) => setShowLoop(e.currentTarget.checked)} /> {t("network.showLoopbackShort")}
          </label>
        </div>
      </Show>

      <Show when={tab() === "ports"}>
        <div class="act-bar">
          <label class="search-field">
            <IconSearch size={13} />
            <input
              ref={portSearch}
              data-bwignore="true"
              data-1p-ignore="true"
              data-lpignore="true"
              placeholder={t("network.filter")}
              value={portQuery()}
              onInput={(e) => setPortQuery(e.currentTarget.value)}
              spellcheck={false}
            />
          </label>
          <span class="toolbar-spacer" />
          <Show when={!adminUnlocked()}>
            <button class="btn btn-small" onClick={() => requestAdmin().then((ok) => void (ok && load()))}>
              <IconLock size={12} /> {t("network.showAll")}
            </button>
          </Show>
        </div>
        <div class="act-table net-ports">
          <div class="act-row act-head">
            <span>{t("network.protocol")}</span>
            <span>{t("logs.address")}</span>
            <span class="num">{t("network.port")}</span>
            <span>{t("network.program")}</span>
            <span>{t("activity.user")}</span>
          </div>
          <For each={ports()} keyed={(p) => `${p.proto}:${p.addr}:${p.port}`}>
            {(p) => (
              <div class="act-row">
                <span>{p().proto.toUpperCase()}</span>
                <span>
                  <code>{p().addr}</code>
                  <Show when={p().addr === "0.0.0.0" || p().addr === "::"}>
                    <span class="badge net-exposed" title={t("network.everyIfaceTitle")}>{t("network.allIfaces")}</span>
                  </Show>
                </span>
                <span class="num">{p().port}</span>
                <span title={p().pid ? `PID ${p().pid}` : ""}>{p().process ?? <span class="muted">—</span>}</span>
                <span>{p().user ?? ""}</span>
              </div>
            )}
          </For>
        </div>
        <Show when={!adminUnlocked()}>
          <p class="net-foot muted">{t("network.othersHidden")}</p>
        </Show>
      </Show>

      <Show when={tab() === "firewall"}>
        <Show
          when={data()?.firewall}
          fallback={
            <div class="placeholder">
              <IconLock size={22} />
              <span>{t("network.fwLocked")}</span>
              <button class="btn btn-primary" onClick={() => requestAdmin().then((ok) => void (ok && load()))}>
                {t("logs.unlock")}
              </button>
            </div>
          }
        >
          {(fw) => <FirewallPane fw={fw()} reload={load} />}
        </Show>
      </Show>
    </div>
    </div>
  );
}
