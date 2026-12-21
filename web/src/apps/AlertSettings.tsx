// Settings › Alerts: where the server's alerts go besides the menu bar, a
// notification from this browser and a webhook (chat, phone push…).
import { createSignal, onSettled, Show } from "solid-js";
import { api, type WebhookFormat, type WebhookStatus } from "../api";
import { withAdmin } from "../admin";
import { session, uiPrefs } from "../state";
import { errText, Group, Row, Switch, TextInput } from "../ui/form";
import { confirmAction, toast } from "../ui/overlays";

const FORMATS: { id: WebhookFormat; label: string }[] = [
  { id: "slack", label: "Slack" },
  { id: "discord", label: "Discord" },
  { id: "ntfy", label: "ntfy" },
  { id: "json", label: "JSON (any other service)" },
];

function guessFormat(url: string): WebhookFormat | null {
  let host = "";
  try {
    host = new URL(url).host;
  } catch {
    return null;
  }
  if (host === "hooks.slack.com") return "slack";
  if (/(^|\.)discord(app)?\.com$/.test(host)) return "discord";
  if (/(^|\.)ntfy\./.test(host) || host === "ntfy.sh") return "ntfy";
  return null;
}

export function AlertSettings() {
  const [status, setStatus] = createSignal<WebhookStatus | null>(null);
  const [loadError, setLoadError] = createSignal("");
  const [url, setUrl] = createSignal("");
  const [format, setFormat] = createSignal<WebhookFormat>("json");
  const [resolved, setResolved] = createSignal(false);
  const [busy, setBusy] = createSignal("");
  const [error, setError] = createSignal("");
  const [permission, setPermission] = createSignal("Notification" in window ? Notification.permission : "unsupported");

  // refill the form only when asked: the periodic reload must not undo an edit
  async function load(fill = false) {
    try {
      const st = await api.alertsState();
      setStatus(st.webhook);
      setLoadError("");
      if (fill && st.webhook.set) {
        setFormat(st.webhook.format ?? "json");
        setResolved(!!st.webhook.resolved);
      }
    } catch (e) {
      setLoadError(errText(e));
    }
  }
  onSettled(() => {
    load(true);
    // the server tells the result of a delivery a moment later
    const t = setInterval(() => load(), 15_000);
    return () => clearInterval(t);
  });

  const changed = () => {
    const st = status();
    if (!st) return false;
    if (url().trim()) return true;
    return st.set && (format() !== (st.format ?? "json") || resolved() !== !!st.resolved);
  };

  function typeUrl(v: string) {
    setUrl(v);
    const f = guessFormat(v.trim());
    if (f) setFormat(f);
  }

  async function run(what: string, fn: () => Promise<void>) {
    setBusy(what);
    setError("");
    try {
      await withAdmin(fn);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy("");
    }
  }

  const save = () =>
    run("save", async () => {
      await api.setAlertWebhook({ url: url().trim(), format: format(), resolved: resolved() });
      setUrl("");
      toast("Alerts will be sent to the webhook");
      setTimeout(() => load(true), 1500);
    });

  const test = () =>
    run("test", async () => {
      await api.testAlertWebhook({ url: url().trim(), format: format() });
      toast("Test sent: check that it arrived");
    });

  async function remove() {
    if (!(await confirmAction("Stop sending alerts to the webhook?", "Alerts stay in the menu bar.", "Remove", true))) return;
    run("remove", async () => {
      await api.setAlertWebhook({ url: "", format: format(), resolved: false, clear: true });
      setUrl("");
      setResolved(false);
      await load(true);
    });
  }

  const when = (t: number) =>
    new Intl.DateTimeFormat("en", { weekday: "short", hour: uiPrefs.clock24 ? "2-digit" : "numeric", minute: "2-digit", hourCycle: uiPrefs.clock24 ? "h23" : "h12" }).format(t);

  const statusHint = () => {
    const st = status();
    if (!st?.set) return "Not set up";
    if (st.lastError) return `Last delivery failed: ${st.lastError}`;
    return st.lastSent ? `Last alert sent ${when(st.lastSent)}` : "Nothing sent yet";
  };

  async function askNotify() {
    await Notification.requestPermission();
    setPermission(Notification.permission);
  }

  return (
    <>
      <div class="settings-scroll" aria-label="Alerts">
        <p class="settings-foot muted alerts-intro">
          Every 2 minutes, even when no one is signed in, {session()?.hostname ?? "the server"} checks for disks over 90% full, failed services,
          security updates to install and a restart needed after an update. What it finds shows in the menu bar.
        </p>
        <Group title="In this browser">
          <Row
            label="Notify me when the tab is in the background"
            hint={
              permission() === "granted"
                ? "On"
                : permission() === "denied"
                  ? "Blocked: allow notifications for this site in the browser's settings"
                  : permission() === "unsupported"
                    ? "This browser has no notifications"
                    : undefined
            }
          >
            <Show when={permission() === "default"}>
              <button class="btn btn-small" onClick={askNotify}>
                Allow…
              </button>
            </Show>
          </Row>
        </Group>
        <Group
          title="Webhook"
          note={loadError() || "Sends each new alert to a chat channel or a push service, by the server itself. Its address is a secret: once saved it is never shown again."}
        >
          <Row label="Status" hint={statusHint()}>
            <Show when={status()?.set}>
              <span class="muted alerts-host">{status()!.host}</span>
            </Show>
          </Row>
          <Row label="Address" stack>
            <TextInput
              value={url()}
              onInput={typeUrl}
              mono
              placeholder={status()?.set ? "Paste a new address to replace the saved one" : "https://hooks.slack.com/services/…"}
            />
          </Row>
          <Row label="Format">
            <select class="select" value={format()} onChange={(e) => setFormat(e.currentTarget.value as WebhookFormat)}>
              {FORMATS.map((f) => (
                <option value={f.id}>{f.label}</option>
              ))}
            </select>
          </Row>
          <Row label="Also tell when a problem is resolved">
            <Switch on={resolved()} onChange={setResolved} label="Also tell when a problem is resolved" />
          </Row>
        </Group>
      </div>
      <footer class="settings-bar">
        <span class={["settings-problem", { muted: !error() }]}>{error() || "Changing the webhook needs administrative access."}</span>
        <span class="toolbar-spacer" />
        <Show when={status()?.set}>
          <button class="btn" disabled={!!busy()} onClick={remove}>
            Remove
          </button>
        </Show>
        <button class="btn" disabled={!!busy() || (!url().trim() && !status()?.set)} onClick={test}>
          {busy() === "test" ? "Sending…" : "Send Test"}
        </button>
        <button class="btn btn-primary" disabled={!!busy() || !changed()} onClick={save}>
          {busy() === "save" ? "Saving…" : "Save"}
        </button>
      </footer>
    </>
  );
}
