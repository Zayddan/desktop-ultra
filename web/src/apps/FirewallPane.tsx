// The firewall tab of Network: ufw and firewalld rules can be added and
// removed; the ports the server is reached on stay open.
import { createSignal, For, Show } from "solid-js";
import { api, type Firewall, type FwChange, type FwRule } from "../api";
import { withAdmin } from "../admin";
import { errText, Field, Sheet } from "../ui/form";
import { IconLock, IconPlus } from "../ui/icons";
import { confirmAction, toast, toastError } from "../ui/overlays";
import { t } from "../i18n";
import { launch } from "./registry";

const ACTION: Record<string, string> = { allow: t("firewall.allow"), deny: t("firewall.deny"), reject: t("firewall.reject"), limit: t("firewall.limit") };

const portNumbers = (r: FwRule) => r.port.replaceAll(":", "–").replaceAll(",", ", ");

function portText(r: FwRule) {
  if (r.service) return r.service;
  if (!r.port) return t("firewall.everyPort");
  return portNumbers(r);
}

const protoText = (p: string) => (p ? p.toUpperCase() : "TCP + UDP");

export function FirewallPane(props: { fw: Firewall; reload: () => void }) {
  const [adding, setAdding] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const [rule, setRule] = createSignal<FwChange>({ port: "", proto: "tcp", from: "", action: "allow" });
  const ufw = () => props.fw.tool === "ufw";
  const kept = () => (props.fw.protected ?? []).join(", ");
  const closesSSH = () => {
    const { action, port, proto } = rule();
    const [from, to = from] = port.split(":").map(Number);
    return action === "deny" && proto !== "udp" && (props.fw.ssh ?? []).some((p) => from <= p && p <= to);
  };

  async function run(op: () => Promise<unknown>, done: string) {
    const ok = await withAdmin(async () => {
      await op();
      return true;
    }).catch((e) => {
      toastError(e);
      return false;
    });
    if (ok) toast(done);
    props.reload();
    return !!ok;
  }

  async function add() {
    setBusy(true);
    setError("");
    try {
      const ok = await withAdmin(async () => {
        await api.firewallAdd(rule());
        return true;
      });
      if (!ok) return;
      setAdding(false);
      toast(t(rule().action === "allow" ? "firewall.opened" : "firewall.closed", { port: rule().port }));
      props.reload();
    } catch (e) {
      const msg = errText(e);
      setError(msg.charAt(0).toUpperCase() + msg.slice(1));
    } finally {
      setBusy(false);
    }
  }

  async function remove(r: FwRule) {
    const what = `${ACTION[r.action] ?? r.action} ${portText(r)}${r.from ? " " + t("firewall.fromAddr", { from: r.from }) : ""}`;
    if (!(await confirmAction(t("firewall.removeTitle", { rule: what }), r.ssh ? t("firewall.closesSSH") : r.action === "allow" ? t("firewall.removeAllowText") : t("firewall.removeDenyText"), t("common.remove"), true))) return;
    run(() => api.firewallRemove(r.id), t("firewall.removed"));
  }

  async function toggle() {
    if (props.fw.active) {
      if (!(await confirmAction(t("firewall.offTitle"), t("firewall.offText"), t("firewall.turnOff"), true))) return;
      run(() => api.firewallEnable(false), t("firewall.isOff"));
    } else {
      if (!(await confirmAction(t("firewall.onTitle"), t("firewall.onText", { ports: [...(props.fw.protected ?? []), ...(props.fw.ssh ?? [])].sort((a, b) => a - b).join(", ") }), t("firewall.turnOn")))) return;
      run(() => api.firewallEnable(true), t("firewall.isOn"));
    }
  }

  return (
    <div class="net-fw">
      <div class="acct-admin">
        <div>
          <strong>{props.fw.tool ? props.fw.tool : t("firewall.noTool")}</strong>
          <p class="muted">
            {props.fw.tool
              ? props.fw.active
                ? t("firewall.activeText")
                : t("firewall.inactiveText")
              : t("firewall.noneText")}
          </p>
        </div>
        <span class={["pill", props.fw.active ? "ok" : "warn"]}>
          <span class={["dot", props.fw.active ? "ok" : "warn"]} />
          {props.fw.active ? t("firewall.activeState") : t("firewall.inactive")}
        </span>
        <Show when={!props.fw.tool}>
          <button class="btn" onClick={() => launch("packages", { query: "ufw" })}>
            {t("disks.findSmart")}
          </button>
        </Show>
        <Show when={ufw()}>
          <button class={["btn", { "btn-primary": !props.fw.active }]} onClick={toggle}>
            {props.fw.active ? t("firewall.turnOffEllipsis") : t("firewall.turnOnEllipsis")}
          </button>
        </Show>
      </div>

      <Show
        when={props.fw.managed}
        fallback={
          <Show when={props.fw.rules}>
            <pre class="unit-file">{props.fw.rules}</pre>
          </Show>
        }
      >
        <div class="fw-head">
          <h3 class="pref-title">{t("firewall.rules")}</h3>
          <span class="toolbar-spacer" />
          <button class="btn btn-small" onClick={() => (setError(""), setRule({ port: "", proto: "tcp", from: "", action: "allow" }), setAdding(true))}>
            <IconPlus size={12} /> {t("firewall.addRule")}
          </button>
        </div>
        <div class="act-table fw-rules">
          <div class="act-row act-head">
            <span>{t("firewall.action")}</span>
            <span>{t("network.port")}</span>
            <span>{t("network.protocol")}</span>
            <span>{t("firewall.from")}</span>
            <span />
          </div>
          <For each={props.fw.list ?? []} keyed={(r) => r.id}>
            {(r) => (
              <div class="act-row">
                <span>
                  <span class={["pill", r().action === "allow" || r().action === "limit" ? "ok" : "err"]}>{ACTION[r().action] ?? r().action}</span>
                  <Show when={r().out}>
                    <span class="badge">{t("firewall.outgoing")}</span>
                  </Show>
                </span>
                <span title={r().service ? `${r().service} ${portNumbers(r())}` : undefined}>
                  {portText(r())}
                  <Show when={r().service && r().port}>
                    <span class="muted"> {portNumbers(r())}</span>
                  </Show>
                </span>
                <span>{r().service && !r().port ? "" : protoText(r().proto)}</span>
                <span>{r().from || <span class="muted">{t("firewall.anywhere")}</span>}</span>
                <span class="fw-act">
                  <Show
                    when={!r().keeps}
                    fallback={
                      <span class="muted" title={t("firewall.lockedTitle")}>
                        <IconLock size={12} />
                      </span>
                    }
                  >
                    <button class="icon-btn" title={t("firewall.removeRule")} onClick={() => remove(r())}>
                      ✕
                    </button>
                  </Show>
                </span>
              </div>
            )}
          </For>
          <Show when={!props.fw.list?.length}>
            <div class="placeholder">{t("firewall.noRules")}</div>
          </Show>
        </div>
        <p class="net-foot muted">{t("firewall.keptNote", { ports: kept() })}</p>
        <details class="fw-raw">
          <summary>{t("firewall.asShown", { tool: props.fw.tool })}</summary>
          <pre class="unit-file">{props.fw.rules}</pre>
        </details>
      </Show>

      <Show when={adding()}>
        <Sheet title={t("firewall.addTitle")} confirm={rule().action === "allow" ? t("firewall.openPort") : t("firewall.closePort")} danger={rule().action === "deny"} busy={busy()} disabled={!rule().port.trim()} error={error()} onCancel={() => setAdding(false)} onSubmit={add}>
          <Show when={ufw()}>
            <Field label={t("firewall.action")}>
              <select class="select" value={rule().action} onChange={(e) => setRule((r) => ({ ...r, action: e.currentTarget.value as FwChange["action"] }))}>
                <option value="allow">{t("firewall.allowOption")}</option>
                <option value="deny">{t("firewall.denyOption")}</option>
              </select>
            </Field>
          </Show>
          <Field label={t("network.port")} hint={t("firewall.portHint")}>
            <input class="input mono" inputmode="numeric" placeholder="8080" value={rule().port} onInput={(e) => setRule((r) => ({ ...r, port: e.currentTarget.value.trim() }))} />
          </Field>
          <Show when={closesSSH()}>
            <p class="field-hint fw-warn">{t("firewall.closesSSH")}</p>
          </Show>
          <Field label={t("network.protocol")}>
            <select class="select" value={rule().proto} onChange={(e) => setRule((r) => ({ ...r, proto: e.currentTarget.value as FwChange["proto"] }))}>
              <option value="tcp">TCP</option>
              <option value="udp">UDP</option>
              <option value="">{t("firewall.tcpUdp")}</option>
            </select>
          </Field>
          <Show when={ufw()}>
            <Field label={t("firewall.from")} hint={t("firewall.fromHint")}>
              <input class="input mono" placeholder={t("firewall.anywhere")} value={rule().from} onInput={(e) => setRule((r) => ({ ...r, from: e.currentTarget.value.trim() }))} />
            </Field>
          </Show>
        </Sheet>
      </Show>
    </div>
  );
}
