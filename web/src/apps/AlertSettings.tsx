// Settings › Alerts: what the server watches for, what it found, and where
// alerts go besides the menu bar (this browser's notifications, a webhook).
import { createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { api, type AlertRule, type AlertRuleKey, type AlertRules, type AlertsState, type WebhookFormat } from "../api";
import { withAdmin } from "../admin";
import { openAlert } from "../alerts";
import { session, uiPrefs } from "../state";
import type { AppId } from "../wm/store";
import { errText, Hero, Switch, TextInput, Tile } from "../ui/form";
import { G } from "../ui/glyphs";
import { confirmAction, toast } from "../ui/overlays";
import { inString, PLACEHOLDERS, render, sample, STARTER } from "./webhookmessage";

const FORMATS: { id: WebhookFormat; label: string }[] = [
  { id: "slack", label: "Slack" },
  { id: "discord", label: "Discord" },
  { id: "ntfy", label: "ntfy" },
  { id: "json", label: "JSON" },
];

const FORMAT_HINT: Record<WebhookFormat, string> = {
  slack: "An incoming webhook address from your Slack workspace.",
  discord: "A channel's webhook address, from its Integrations settings.",
  ntfy: "A topic address, such as https://ntfy.sh/your-secret-topic: alerts arrive as push notifications on your phone.",
  json: "Any address that accepts a JSON POST. Send the standard message, or write the one the service expects.",
};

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


interface RuleInfo {
  key: AlertRuleKey;
  title: string;
  hint: string;
  thresholds?: number[];
  minutes?: number[];
}

const SECTIONS: { title: string; rules: RuleInfo[] }[] = [
  {
    title: "System",
    rules: [
      { key: "cpu", title: "High CPU", hint: "The processor stays busy.", thresholds: [70, 80, 90, 95], minutes: [5, 10, 15, 30, 60] },
      { key: "memory", title: "Memory running out", hint: "Programs use most of the memory.", thresholds: [70, 80, 90, 95], minutes: [5, 10, 15, 30, 60] },
      { key: "disk", title: "Disk filling up", hint: "A disk or partition is nearly full.", thresholds: [80, 85, 90, 95] },
    ],
  },
  {
    title: "Services and containers",
    rules: [
      { key: "services", title: "A service fails", hint: "A systemd service crashes or can't start." },
      { key: "containers", title: "A container stops on an error", hint: "It exits with an error, restarts over and over, or turns unhealthy. One you stop is left alone." },
      { key: "images", title: "A container image has a newer version", hint: "For running containers, the registry is asked every 6 hours." },
    ],
  },
  {
    title: "Updates",
    rules: [
      { key: "security", title: "Security updates", hint: "Fixes for vulnerabilities are ready to install." },
      { key: "updates", title: "Any update", hint: "Every package with a newer version, not only security fixes." },
      { key: "reboot", title: "A restart is needed", hint: "An update only takes effect after the server restarts." },
    ],
  },
];

/** the rule an alert comes from, as the server decides it */
function ruleOf(id: string): AlertRuleKey {
  if (id === "updates:security") return "security";
  if (id === "updates:reboot") return "reboot";
  const map: Record<string, AlertRuleKey> = { cpu: "cpu", memory: "memory", disk: "disk", service: "services", container: "containers", image: "images", updates: "updates" };
  return map[id.split(":")[0]] ?? "services";
}

const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const clock = (t: number) =>
  new Intl.DateTimeFormat("en", { weekday: "short", hour: uiPrefs.clock24 ? "2-digit" : "numeric", minute: "2-digit", hourCycle: uiPrefs.clock24 ? "h23" : "h12" }).format(t);
const ago = (t: number, now: number) => {
  const m = Math.round((now - t) / 60_000);
  return m < 1 ? "just now" : m === 1 ? "a minute ago" : m < 60 ? `${m} minutes ago` : `on ${clock(t)}`;
};

export function AlertSettings() {
  const [state, setState] = createSignal<AlertsState | null>(null);
  const [rules, setRules] = createSignal<AlertRules | null>(null);
  const [loadError, setLoadError] = createSignal("");
  const [rulesError, setRulesError] = createSignal("");
  const [now, setNow] = createSignal(Date.now());
  let saving = 0;

  async function load() {
    try {
      const st = await api.alertsState();
      setState(st);
      setLoadError("");
      // a change being saved wins over what the server had a moment ago
      if (!saving) setRules(st.rules);
    } catch (e) {
      setLoadError(errText(e));
    }
  }
  onSettled(() => {
    load();
    const t = setInterval(() => {
      setNow(Date.now());
      load();
    }, 15_000);
    return () => clearInterval(t);
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  // the rules being saved: a signal's new value only shows after the update
  let draft: AlertRules | null = null;
  function change(key: AlertRuleKey, patch: Partial<AlertRule>) {
    const cur = draft ?? rules();
    if (!cur) return;
    const next = { ...cur, [key]: { ...cur[key], ...patch } };
    draft = next;
    setRules(next);
    setRulesError("");
    saving++;
    clearTimeout(timer);
    // several clicks in a row are one save, and one password prompt
    timer = setTimeout(async () => {
      draft = null;
      try {
        const ok = await withAdmin(async () => {
          await api.setAlertRules(next);
          return true;
        });
        if (!ok) setRules(state()?.rules ?? null);
        else setTimeout(load, 1500);
      } catch (e) {
        setRulesError(errText(e));
        setRules(state()?.rules ?? null);
      } finally {
        saving--;
      }
    }, 400);
  }

  const firing = createMemo(() => {
    const m = new Map<AlertRuleKey, number>();
    for (const a of state()?.alerts ?? []) m.set(ruleOf(a.id), (m.get(ruleOf(a.id)) ?? 0) + 1);
    return m;
  });

  const host = () => session()?.hostname ?? "the server";

  return (
    <div class="settings-scroll al-page" aria-label="Alerts">
      <Summary state={state()} error={loadError()} now={now()} host={host()} />

      <For each={SECTIONS}>
        {(sec) => (
          <section class="pref-group">
            <h3 class="pref-title">{sec.title}</h3>
            <div class="pref-box">
              <For each={sec.rules}>
                {(r) => <RuleRow info={r} rule={rules()?.[r.key]} firing={firing().get(r.key) ?? 0} onChange={(p) => change(r.key, p)} />}
              </For>
            </div>
          </section>
        )}
      </For>
      <p class={["pref-note al-note", { err: !!rulesError() }]}>
        {rulesError() || `Checked every 2 minutes on ${host()}, even when no one is signed in. These settings apply to everyone and need administrative access to change.`}
      </p>

      <section class="pref-group">
        <h3 class="pref-title">Send alerts to</h3>
        <div class="pref-box">
          <div class="al-rule">
            <Tile glyph={G.menubar} />
            <div class="al-rule-text">
              <strong>Menu bar</strong>
              <small>A warning sign next to the clock, for everyone signed in.</small>
            </div>
            <span class="al-always">Always</span>
          </div>
          <BrowserRow />
          <WebhookRow state={state()} now={now()} reload={load} />
        </div>
      </section>
    </div>
  );
}

function Summary(props: { state: AlertsState | null; error: string; now: number; host: string }) {
  const list = () => props.state?.alerts ?? [];
  const title = () => {
    const n = list().length;
    if (!props.state) return props.error ? "Alerts can't be read" : "Checking…";
    if (!props.state.checked) return "Checking…";
    return n === 0 ? "Everything looks fine" : n === 1 ? "1 thing needs attention" : `${n} things need attention`;
  };
  return (
    <Hero
      glyph={list().length ? G.warn : G.ok}
      tone={list().length ? "err" : props.state?.checked ? "ok" : "off"}
      title={title()}
      subtitle={props.error || (props.state?.checkedAt ? `${props.host} was checked ${ago(props.state.checkedAt, props.now)}.` : `Looking at ${props.host}.`)}
    >
      <Show when={list().length}>
        <ul class="al-firing">
          <For each={list()}>
            {(a) => (
              <li>
                <span class={["dot", a.critical ? "err" : "warn"]} />
                <span class="al-firing-text">{a.text}</span>
                <button class="btn btn-small" onClick={() => openAlert({ ...a, app: a.app as AppId })}>
                  Open
                </button>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </Hero>
  );
}

function RuleRow(props: { info: RuleInfo; rule: AlertRule | undefined; firing: number; onChange: (p: Partial<AlertRule>) => void }) {
  const on = () => !!props.rule?.on;
  return (
    <div class={["al-rule", { off: !on() }]}>
      <Tile glyph={G[props.info.key]} tone={on() ? undefined : "off"} />
      <div class="al-rule-text">
        <strong>
          {props.info.title}
          <Show when={props.firing && on()}>
            <span class="al-now">{props.firing > 1 ? `${props.firing} now` : "Now"}</span>
          </Show>
        </strong>
        <small>{props.info.hint}</small>
        <Show when={on() && props.info.thresholds}>
          <div class="al-params">
            <span>{props.info.key === "disk" ? "When more than" : "Above"}</span>
            <Pick value={props.rule?.threshold ?? 90} options={props.info.thresholds!} label={(v) => `${v}%`} onChange={(v) => props.onChange({ threshold: v })} />
            <Show when={props.info.minutes} fallback={<span>full</span>}>
              <span>for</span>
              <Pick value={props.rule?.minutes ?? 10} options={props.info.minutes!} label={(v) => (v === 60 ? "1 hour" : `${v} minutes`)} onChange={(v) => props.onChange({ minutes: v })} />
            </Show>
          </div>
        </Show>
      </div>
      <Switch on={on()} onChange={(v) => props.onChange({ on: v })} label={props.info.title} />
    </div>
  );
}

function Pick(props: { value: number; options: number[]; label: (v: number) => string; onChange: (v: number) => void }) {
  // a value set by hand in the file still shows
  const opts = () => (props.options.includes(props.value) ? props.options : [...props.options, props.value].sort((a, b) => a - b));
  return (
    <select class="select al-pick" value={String(props.value)} onChange={(e) => props.onChange(Number(e.currentTarget.value))}>
      <For each={opts()}>{(v) => <option value={String(v)}>{props.label(v)}</option>}</For>
    </select>
  );
}

function BrowserRow() {
  const [perm, setPerm] = createSignal("Notification" in window ? Notification.permission : "unsupported");
  const hint = () =>
    perm() === "granted"
      ? "When this tab is in the background, alerts also show as notifications."
      : perm() === "denied"
        ? "Blocked: allow notifications for this site in the browser's settings."
        : perm() === "unsupported"
          ? "This browser has no notifications."
          : "Get a notification when this tab is in the background.";
  return (
    <div class="al-rule">
      <Tile glyph={G.bell} tone={perm() === "granted" ? undefined : "off"} />
      <div class="al-rule-text">
        <strong>This browser</strong>
        <small>{hint()}</small>
      </div>
      <Show when={perm() === "default"} fallback={<span class="al-always">{perm() === "granted" ? "On" : "Off"}</span>}>
        <button
          class="btn btn-small"
          onClick={async () => {
            await Notification.requestPermission();
            setPerm(Notification.permission);
          }}
        >
          Allow…
        </button>
      </Show>
    </div>
  );
}

function WebhookRow(props: { state: AlertsState | null; now: number; reload: () => Promise<void> }) {
  const hook = () => props.state?.webhook;
  const [open, setOpen] = createSignal(false);
  const [url, setUrl] = createSignal("");
  const [format, setFormat] = createSignal<WebhookFormat | null>(null);
  const [resolved, setResolved] = createSignal<boolean | null>(null);
  // the saved message and headers, read with administrative access on Edit
  const [saved, setSaved] = createSignal({ template: "", headers: "" });
  const [custom, setCustom] = createSignal(false);
  const [template, setTemplate] = createSignal("");
  const [headers, setHeaders] = createSignal("");
  const [busy, setBusy] = createSignal("");
  const [error, setError] = createSignal("");
  let area: HTMLTextAreaElement | undefined;

  const fmt = () => format() ?? hook()?.format ?? "slack";
  const res = () => resolved() ?? !!hook()?.resolved;
  const sentTemplate = () => (fmt() === "json" && custom() ? template() : "");
  const sentHeaders = () => (fmt() === "json" || fmt() === "ntfy" ? headers().trim() : "");
  const preview = createMemo(() => (fmt() === "json" && custom() ? render(template(), sample(session()?.hostname ?? "server")) : null));
  const changed = () =>
    !!url().trim() ||
    (!!hook()?.set && (fmt() !== hook()?.format || res() !== !!hook()?.resolved || sentTemplate() !== saved().template || sentHeaders() !== saved().headers));

  const pill = (): { tone: "ok" | "err" | ""; text: string } => {
    const h = hook();
    if (!h?.set) return { tone: "", text: "Not set up" };
    if (h.lastError) return { tone: "err", text: "Failing" };
    return { tone: "ok", text: h.lastSent ? `Sent ${ago(h.lastSent, props.now)}` : "Ready" };
  };

  function typeUrl(v: string) {
    setUrl(v);
    const f = guessFormat(v.trim());
    if (f) setFormat(f);
  }

  function fillForm(sec: { template: string; headers: string }) {
    setSaved(sec);
    setCustom(!!sec.template);
    setTemplate(sec.template || STARTER);
    setHeaders(sec.headers);
  }

  async function edit() {
    setError("");
    if (!hook()?.set) {
      fillForm({ template: "", headers: "" });
      return setOpen(true);
    }
    try {
      const sec = await withAdmin(() => api.alertWebhookSecrets());
      if (!sec) return;
      fillForm(sec);
      setOpen(true);
    } catch (e) {
      setError(sentence(errText(e)));
    }
  }

  function close() {
    setUrl("");
    setFormat(null);
    setResolved(null);
    setError("");
    setOpen(false);
  }

  function insert(name: string, text: boolean) {
    const el = area;
    const token = `{{${name}}}`;
    if (!el) return setTemplate((t) => t + token);
    // a text placeholder outside quotes gets its own
    const ins = text && !inString(el.value.slice(0, el.selectionStart)) ? `"${token}"` : token;
    el.focus();
    // in the field itself, so the cursor stays after it
    el.setRangeText(ins, el.selectionStart, el.selectionEnd, "end");
    setTemplate(el.value);
  }

  async function run(what: string, fn: () => Promise<void>) {
    setBusy(what);
    setError("");
    try {
      await withAdmin(fn);
    } catch (e) {
      setError(sentence(errText(e)));
    } finally {
      setBusy("");
    }
  }

  const save = () =>
    run("save", async () => {
      await api.setAlertWebhook({ url: url().trim(), format: fmt(), resolved: res(), template: sentTemplate(), headers: sentHeaders() });
      close();
      toast("Alerts will be sent to the webhook");
      await props.reload();
    });

  const test = () =>
    run("test", async () => {
      await api.testAlertWebhook({ url: url().trim(), format: fmt(), template: sentTemplate(), headers: sentHeaders() });
      toast("Test sent: check that it arrived");
    });

  async function remove() {
    if (!(await confirmAction("Stop sending alerts to the webhook?", "Its address, message and headers are forgotten. Alerts still show in the menu bar.", "Remove", true))) return;
    run("remove", async () => {
      await api.setAlertWebhook({ url: "", format: fmt(), resolved: false, clear: true });
      close();
      await props.reload();
    });
  }

  const invalid = () => {
    const p = preview();
    return !!p && "error" in p;
  };

  return (
    <div class="al-webhook">
      <div class="al-rule">
        <Tile glyph={G.link} tone={hook()?.set ? undefined : "off"} />
        <div class="al-rule-text">
          <strong>Webhook</strong>
          <small>
            <Show when={hook()?.set} fallback="A chat channel, your phone or any service, sent by the server itself.">
              {FORMATS.find((f) => f.id === hook()?.format)?.label}
              {hook()?.custom ? " (custom message)" : ""} · <span class="al-mono">{hook()?.host}</span>
            </Show>
          </small>
        </div>
        <span class={["pill al-pill", pill().tone]}>
          <span class={["dot", pill().tone]} />
          {pill().text}
        </span>
        <Show when={!open()}>
          <button class="btn btn-small" onClick={edit}>
            {hook()?.set ? "Edit…" : "Set Up…"}
          </button>
        </Show>
      </div>
      <Show when={(hook()?.lastError || error()) && !open()}>
        <p class="al-webhook-err">{error() || sentence(hook()!.lastError!)}</p>
      </Show>
      <Show when={open()}>
        <div class="al-webhook-form">
          <div class="segmented segmented-text">
            <For each={FORMATS}>
              {(f) => (
                <button class={{ on: fmt() === f.id }} onClick={() => setFormat(f.id)}>
                  {f.label}
                </button>
              )}
            </For>
          </div>
          <TextInput
            value={url()}
            onInput={typeUrl}
            mono
            autofocus
            placeholder={hook()?.set ? "Paste a new address to replace the saved one" : fmt() === "ntfy" ? "https://ntfy.sh/…" : "https://…"}
          />
          <small class="al-hint">{FORMAT_HINT[fmt()]} The address is a secret: once saved it is never shown again.</small>

          <Show when={fmt() === "json"}>
            <div class="al-field">
              <div class="al-field-head">
                <span>Message</span>
                <div class="segmented segmented-text">
                  <button class={{ on: !custom() }} onClick={() => setCustom(false)}>
                    Standard
                  </button>
                  <button class={{ on: custom() }} onClick={() => setCustom(true)}>
                    Custom
                  </button>
                </div>
              </div>
              <Show
                when={custom()}
                fallback={<small class="al-hint">Fields: host, title, text, critical, resolved, alerts, url and time. Choose Custom for a service that expects its own.</small>}
              >
                <textarea
                  ref={area}
                  class={["input mono al-code", { bad: invalid() }]}
                  rows={10}
                  spellcheck={false}
                  value={template()}
                  onInput={(e) => setTemplate(e.currentTarget.value)}
                  aria-label="Message"
                />
                <div class="al-chips" aria-label="Placeholders">
                  <For each={PLACEHOLDERS}>
                    {(p) => (
                      <button class="al-chip" title={`${p.hint}${p.text ? " (text, between quotes)" : " (a JSON value)"}`} onClick={() => insert(p.name, p.text)}>
                        {`{{${p.name}}}`}
                      </button>
                    )}
                  </For>
                </div>
                <Show when={preview()}>
                  {(pv) => (
                    <Show when={"body" in pv()} fallback={<p class="al-webhook-err">{(pv() as { error: string }).error}</p>}>
                      <div class="al-preview">
                        <span>Preview, for a container that stopped</span>
                        <pre>{(pv() as { body: string }).body}</pre>
                      </div>
                    </Show>
                  )}
                </Show>
              </Show>
            </div>
          </Show>

          <Show when={fmt() === "json" || fmt() === "ntfy"}>
            <div class="al-field">
              <div class="al-field-head">
                <span>Extra headers</span>
              </div>
              <textarea
                class="input mono al-code"
                rows={2}
                spellcheck={false}
                placeholder="Authorization: Bearer …"
                value={headers()}
                onInput={(e) => setHeaders(e.currentTarget.value)}
                aria-label="Extra headers"
              />
              <small class="al-hint">One per line, as Name: value. For a token the service asks for.</small>
            </div>
          </Show>

          <label class="al-check">
            <Switch on={res()} onChange={setResolved} label="Also tell when a problem is resolved" />
            <span>Also tell when a problem is resolved</span>
          </label>
          <Show when={error()}>
            <p class="al-webhook-err">{error()}</p>
          </Show>
          <div class="al-actions">
            <Show when={hook()?.set}>
              <button class="btn btn-small" disabled={!!busy()} onClick={remove}>
                Remove…
              </button>
            </Show>
            <span class="toolbar-spacer" />
            <button class="btn btn-small" disabled={!!busy()} onClick={close}>
              Cancel
            </button>
            <button class="btn btn-small" disabled={!!busy() || invalid() || (!url().trim() && !hook()?.set)} onClick={test}>
              {busy() === "test" ? "Sending…" : "Send Test"}
            </button>
            <button class="btn btn-small btn-primary" disabled={!!busy() || invalid() || !changed()} onClick={save}>
              {busy() === "save" ? "Saving…" : "Save"}
            </button>
          </div>
        </div>
      </Show>
    </div>
  );
}
