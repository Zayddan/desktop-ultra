// Network: interfaces and addresses, routes and DNS, listening ports and
// the firewall. Read-only apart from the host name.
import { createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { api, formatSize, type NetIface, type NetworkInfo } from "../api";
import { adminUnlocked, requestAdmin, withAdmin } from "../admin";
import { errText } from "../ui/form";
import { IconInterfaces, IconLock, IconPorts, IconSearch, IconShield } from "../ui/icons";
import { askText, toast, toastError } from "../ui/overlays";
import type { WinState } from "../wm/store";
import { Sidebar, SideItem, Toolbar } from "../ui/frame";
import { editMenu, useMenus } from "../wm/menus";

type Tab = "interfaces" | "ports" | "firewall";

const KIND: Record<string, string> = {
  ethernet: "Ethernet",
  wireless: "Wi-Fi",
  loopback: "Loopback",
  bridge: "Bridge",
  virtual: "Virtual",
  vpn: "VPN",
};

const speedText = (mbps?: number) => (!mbps ? "" : mbps >= 1000 ? `${mbps / 1000} Gb/s` : `${mbps} Mb/s`);
const rate = (bps: number) => (bps < 1 ? "0 B/s" : `${formatSize(Math.round(bps))}/s`);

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
    const name = await askText("Rename this server", cur, {
      confirm: "Rename",
      message: "Letters, digits and hyphens. Other machines may know it by its old name until their DNS cache expires.",
    });
    if (!name || name === cur) return;
    try {
      const ok = await withAdmin(async () => {
        await api.setHostname(name);
        return true;
      });
      if (ok) {
        toast(`This server is now ${name}`);
        load();
      }
    } catch (e) {
      toastError(e);
    }
  }

  const scope = (addr: string) => {
    const ip = addr.split("/")[0];
    if (ip.startsWith("fe80:")) return "link-local";
    if (ip.startsWith("127.") || ip === "::1") return "loopback";
    if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip) || /^f[cd]/i.test(ip)) return "private";
    if (ip.startsWith("100.") && +ip.split(".")[1] >= 64 && +ip.split(".")[1] < 128) return "CGNAT / VPN";
    return "public";
  };

  let portSearch: HTMLInputElement | undefined;
  useMenus(() => props.win, () => [
    editMenu(() => {
      setTab("ports");
      queueMicrotask(() => portSearch?.focus());
    }),
    {
      label: "View",
      items: () => [
        { label: "Interfaces", checked: tab() === "interfaces", action: () => setTab("interfaces") },
        { label: "Open Ports", checked: tab() === "ports", action: () => setTab("ports") },
        { label: "Firewall", checked: tab() === "firewall", action: () => setTab("firewall") },
        "separator",
        { label: "Show Loopback", checked: showLoop(), action: () => setShowLoop((v) => !v) },
        { label: "Refresh", action: load },
      ],
    },
    { label: "Server", items: () => [{ label: "Rename Server…", disabled: !data(), action: rename }] },
  ]);

  return (
    <div class="network-app">
      <Sidebar app="network">
        <SideItem icon={<IconInterfaces size={16} />} label="Interfaces" count={data() ? ifaces().length : ""} current={tab() === "interfaces"} onClick={() => setTab("interfaces")} />
        <SideItem icon={<IconPorts size={16} />} label="Open Ports" current={tab() === "ports"} onClick={() => setTab("ports")} />
        <SideItem icon={<IconShield size={16} />} label="Firewall" current={tab() === "firewall"} onClick={() => setTab("firewall")} />
      </Sidebar>
    <div class="network app-main">
      <Toolbar
        title={data()?.info.hostname ?? "…"}
        subtitle={
          <Show when={data()} fallback={<span>Loading…</span>}>
            <span>
              {data()!.info.gateways.length
                ? `Gateway ${data()!.info.gateways.map((g) => g.gateway).join(", ")}`
                : "No default gateway"}
              {data()!.info.dns.length ? ` · DNS ${data()!.info.dns.join(", ")}` : ""}
              {data()!.info.resolver ? ` (via ${data()!.info.resolver})` : ""}
            </span>
          </Show>
        }
      >
        <button class="btn btn-small" onClick={rename} disabled={!data()} title="Change this server's name">
          Rename Server…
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
                    <span class="muted net-state">{i().state}</span>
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
                      <span class="muted">No address</span>
                    </Show>
                  </div>
                  <footer>
                    <span title="Received">↓ {rate(rates()[i().name]?.rx ?? 0)}</span>
                    <span title="Sent">↑ {rate(rates()[i().name]?.tx ?? 0)}</span>
                    <span class="toolbar-spacer" />
                    <span class="muted" title="Received / sent since boot">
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
            <input type="checkbox" checked={showLoop()} onChange={(e) => setShowLoop(e.currentTarget.checked)} /> Show loopback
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
              placeholder="Filter by port, program or user"
              value={portQuery()}
              onInput={(e) => setPortQuery(e.currentTarget.value)}
              spellcheck={false}
            />
          </label>
          <span class="toolbar-spacer" />
          <Show when={!adminUnlocked()}>
            <button class="btn btn-small" onClick={() => requestAdmin().then((ok) => void (ok && load()))}>
              <IconLock size={12} /> Show all programs
            </button>
          </Show>
        </div>
        <div class="act-table net-ports">
          <div class="act-row act-head">
            <span>Protocol</span>
            <span>Address</span>
            <span class="num">Port</span>
            <span>Program</span>
            <span>User</span>
          </div>
          <For each={ports()} keyed={(p) => `${p.proto}:${p.addr}:${p.port}`}>
            {(p) => (
              <div class="act-row">
                <span>{p().proto.toUpperCase()}</span>
                <span>
                  <code>{p().addr}</code>
                  <Show when={p().addr === "0.0.0.0" || p().addr === "::"}>
                    <span class="badge net-exposed" title="Listens on every network interface">all interfaces</span>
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
          <p class="net-foot muted">Programs run by other users show once administrative access is unlocked.</p>
        </Show>
      </Show>

      <Show when={tab() === "firewall"}>
        <Show
          when={data()?.firewall}
          fallback={
            <div class="placeholder">
              <IconLock size={22} />
              <span>Reading the firewall needs administrative access.</span>
              <button class="btn btn-primary" onClick={() => requestAdmin().then((ok) => void (ok && load()))}>
                Unlock…
              </button>
            </div>
          }
        >
          {(fw) => (
            <div class="net-fw">
              <div class="acct-admin">
                <div>
                  <strong>{fw().tool ? fw().tool : "No firewall tool found"}</strong>
                  <p class="muted">
                    {fw().tool
                      ? fw().active
                        ? "Active: only the traffic its rules allow gets in."
                        : "Installed but inactive: every open port above is reachable."
                      : "Neither ufw, firewalld nor nftables is set up: every open port above is reachable."}
                  </p>
                </div>
                <span class={["pill", fw().active ? "ok" : "warn"]}>
                  <span class={["dot", fw().active ? "ok" : "warn"]} />
                  {fw().active ? "Active" : "Inactive"}
                </span>
              </div>
              <Show when={fw().rules}>
                <pre class="unit-file">{fw().rules}</pre>
              </Show>
            </div>
          )}
        </Show>
      </Show>
    </div>
    </div>
  );
}
