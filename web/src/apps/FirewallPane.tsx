// The firewall tab of Network: ufw and firewalld rules can be added and
// removed; the ports the server is reached on stay open.
import { createSignal, For, Show } from "solid-js";
import { api, type Firewall, type FwChange, type FwRule } from "../api";
import { withAdmin } from "../admin";
import { errText, Field, Sheet } from "../ui/form";
import { IconLock, IconPlus } from "../ui/icons";
import { confirmAction, toast, toastError } from "../ui/overlays";

const ACTION: Record<string, string> = { allow: "Allow", deny: "Deny", reject: "Reject", limit: "Limit" };

function portText(r: FwRule) {
  if (r.service) return r.service;
  if (!r.port) return "Every port";
  return r.port.replace(":", "–");
}

const protoText = (p: string) => (p ? p.toUpperCase() : "TCP + UDP");

export function FirewallPane(props: { fw: Firewall; reload: () => void }) {
  const [adding, setAdding] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const [rule, setRule] = createSignal<FwChange>({ port: "", proto: "tcp", from: "", action: "allow" });
  const ufw = () => props.fw.tool === "ufw";
  const kept = () => (props.fw.protected ?? []).join(", ");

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
      toast(rule().action === "allow" ? `Port ${rule().port} is open.` : `Port ${rule().port} is closed.`);
      props.reload();
    } catch (e) {
      const msg = errText(e);
      setError(msg.charAt(0).toUpperCase() + msg.slice(1));
    } finally {
      setBusy(false);
    }
  }

  async function remove(r: FwRule) {
    const what = `${ACTION[r.action] ?? r.action} ${portText(r)}${r.from ? ` from ${r.from}` : ""}`;
    if (!(await confirmAction(`Remove “${what}”?`, r.action === "allow" ? "The port stops being reachable through this rule." : "The port is no longer blocked by this rule.", "Remove", true))) return;
    run(() => api.firewallRemove(r.id), "Rule removed.");
  }

  async function toggle() {
    if (props.fw.active) {
      if (!(await confirmAction("Turn the firewall off?", "Every open port becomes reachable from the network.", "Turn Off", true))) return;
      run(() => api.firewallEnable(false), "The firewall is off.");
    } else {
      if (!(await confirmAction("Turn the firewall on?", `Only the ports its rules allow stay reachable. ${kept()} stay open, so you can still reach this server.`, "Turn On"))) return;
      run(() => api.firewallEnable(true), "The firewall is on.");
    }
  }

  return (
    <div class="net-fw">
      <div class="acct-admin">
        <div>
          <strong>{props.fw.tool ? props.fw.tool : "No firewall tool found"}</strong>
          <p class="muted">
            {props.fw.tool
              ? props.fw.active
                ? "Active: only the traffic its rules allow gets in."
                : "Installed but inactive: every open port is reachable."
              : "Neither ufw, firewalld nor nftables is set up: every open port is reachable. Install ufw to manage rules here."}
          </p>
        </div>
        <span class={["pill", props.fw.active ? "ok" : "warn"]}>
          <span class={["dot", props.fw.active ? "ok" : "warn"]} />
          {props.fw.active ? "Active" : "Inactive"}
        </span>
        <Show when={ufw()}>
          <button class={["btn", { "btn-primary": !props.fw.active }]} onClick={toggle}>
            {props.fw.active ? "Turn Off…" : "Turn On…"}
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
          <h3 class="pref-title">Rules</h3>
          <span class="toolbar-spacer" />
          <button class="btn btn-small" onClick={() => (setError(""), setRule({ port: "", proto: "tcp", from: "", action: "allow" }), setAdding(true))}>
            <IconPlus size={12} /> Add Rule…
          </button>
        </div>
        <div class="act-table fw-rules">
          <div class="act-row act-head">
            <span>Action</span>
            <span>Port</span>
            <span>Protocol</span>
            <span>From</span>
            <span />
          </div>
          <For each={props.fw.list ?? []} keyed={(r) => r.id}>
            {(r) => (
              <div class="act-row">
                <span>
                  <span class={["pill", r().action === "allow" || r().action === "limit" ? "ok" : "err"]}>{ACTION[r().action] ?? r().action}</span>
                  <Show when={r().out}>
                    <span class="badge">outgoing</span>
                  </Show>
                </span>
                <span>{portText(r())}</span>
                <span>{r().service ? "" : protoText(r().proto)}</span>
                <span>{r().from || <span class="muted">Anywhere</span>}</span>
                <span class="fw-act">
                  <Show
                    when={!r().keeps}
                    fallback={
                      <span class="muted" title="This rule is how you reach this server: add another for its port before removing it">
                        <IconLock size={12} />
                      </span>
                    }
                  >
                    <button class="icon-btn" title="Remove Rule" onClick={() => remove(r())}>
                      ✕
                    </button>
                  </Show>
                </span>
              </div>
            )}
          </For>
          <Show when={!props.fw.list?.length}>
            <div class="placeholder">No rules yet.</div>
          </Show>
        </div>
        <p class="net-foot muted">Ports {kept()} are how you reach this server: they can't be closed from here.</p>
        <details class="fw-raw">
          <summary>As {props.fw.tool} shows them</summary>
          <pre class="unit-file">{props.fw.rules}</pre>
        </details>
      </Show>

      <Show when={adding()}>
        <Sheet title="Add a Firewall Rule" confirm={rule().action === "allow" ? "Open Port" : "Close Port"} danger={rule().action === "deny"} busy={busy()} disabled={!rule().port.trim()} error={error()} onCancel={() => setAdding(false)} onSubmit={add}>
          <Show when={ufw()}>
            <Field label="Action">
              <select class="select" value={rule().action} onChange={(e) => setRule((r) => ({ ...r, action: e.currentTarget.value as FwChange["action"] }))}>
                <option value="allow">Allow: open the port</option>
                <option value="deny">Deny: close the port</option>
              </select>
            </Field>
          </Show>
          <Field label="Port" hint="A number, or a range like 8000:8100">
            <input class="input mono" inputmode="numeric" placeholder="8080" value={rule().port} onInput={(e) => setRule((r) => ({ ...r, port: e.currentTarget.value.trim() }))} />
          </Field>
          <Field label="Protocol">
            <select class="select" value={rule().proto} onChange={(e) => setRule((r) => ({ ...r, proto: e.currentTarget.value as FwChange["proto"] }))}>
              <option value="tcp">TCP</option>
              <option value="udp">UDP</option>
              <option value="">TCP and UDP</option>
            </select>
          </Field>
          <Show when={ufw()}>
            <Field label="From" hint="Leave empty for anywhere, or give an address (192.168.1.10) or a network (10.0.0.0/8)">
              <input class="input mono" placeholder="Anywhere" value={rule().from} onInput={(e) => setRule((r) => ({ ...r, from: e.currentTarget.value.trim() }))} />
            </Field>
          </Show>
        </Sheet>
      </Show>
    </div>
  );
}
